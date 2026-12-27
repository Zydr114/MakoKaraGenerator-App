using System.IO.Compression;
using MakoKaraGenerator.Application;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Time;
using MakoKaraGenerator.Rendering.Skia;
using MakoKaraGenerator.Scripting.Execution;
using Xunit.Abstractions;

namespace MakoKaraGenerator.Rendering.Tests;

/// <summary>准备一次后关闭脚本会话，在同一设备和新设备上交替顺序重绘，逐字节比较编码前的预乘 BGRA。</summary>
public sealed class FrozenShutterReplayTests(ITestOutputHelper output)
{
    [Fact]
    public async Task ReplayingFrozenSamplesDoesNotReenterTheEvaluator()
    {
        var request = ShutterPreparationTests.Request(count: 8);
        await using var source = new ShutterPreparationTests.Source(request.Project);
        var frozen = await PreparedShutterExposure.PrepareAsync(request, source);
        Replay([frozen], [], gpu: false, devices: 2, passes: 2);
        Assert.Equal(8, source.Times.Count);
    }

    // 手动压力复现。MAKO_REPLAY_RIDGES 指向 ridges.mkfx，MAKO_REPLAY_FONT 指向 DevKit 的
    // src/MkfxCli/Assets/NotoSerifCJK-Regular.ttc.br。默认不执行外部包，不向普通测试引入偶发失败。
    [SkippableFact]
    [Trait("Category", "RequiresVulkan")]
    public async Task ReplayRidgesAcrossVulkanDevices()
    {
        string? archive = Environment.GetEnvironmentVariable("MAKO_REPLAY_RIDGES");
        string? font = Environment.GetEnvironmentVariable("MAKO_REPLAY_FONT");
        Skip.If(archive is null || font is null, "Set MAKO_REPLAY_RIDGES and MAKO_REPLAY_FONT to run the GPU replay.");
        var package = await EffectPackageTransfer.ReadSupportedArchiveAsync(archive!);
        Assert.Equal("kairo.tide.ridges", package.PackageId);
        using var file = File.OpenRead(font!);
        using var brotli = new BrotliStream(file, CompressionMode.Decompress);
        using var buffer = new MemoryStream();
        await brotli.CopyToAsync(buffer);
        ReadOnlyMemory<byte>[] fonts = [buffer.ToArray()];
        var families = SkiaTextLayoutEngine.ReadFixedFontFamilies(fonts[0]);
        string family = families.FirstOrDefault(f => f.Equals("Noto Serif CJK SC", StringComparison.OrdinalIgnoreCase)) ?? families[0];
        var snapshot = Snapshot(package, family);
        var compiled = await BaseMaterialPackageFixture.Compile(snapshot);
        Assert.True(compiled.Succeeded);
        var factory = new PureFrameSourceFactory(compiled.Effects, snapshot.EffectInputsFingerprint!,
            () => new SkiaSceneGeometry(new SkiaTextLayoutEngine(fonts), true, null, null),
            sourceMaterials: compiled.SourceMaterials);
        List<RenderRequest> requests = [];
        await using (var source = await factory.CreateAsync(snapshot))
        {
            foreach (bool transparent in new[] { true, false })
            foreach (long time in new long[] { 2_273_000, 2_980_000, 3_391_000, 3_120_000, 2_484_000 })
            {
                var request = RenderRequest.At(snapshot, time) with { Quality = RenderQuality.Final, TransparentBackground = transparent };
                var frozen = await PreparedShutterExposure.PrepareAsync(request, source);
                Assert.Equal(8, frozen.Exposure!.Samples.Length);
                Assert.Contains(frozen.Exposure.Samples, row => row.Frame is { Replacements.IsEmpty: false });
                requests.Add(frozen);
            }
        }
        output.WriteLine($"package={package.Revision} font={family}");
        int devices = int.Parse(Environment.GetEnvironmentVariable("MAKO_REPLAY_DEVICES") ?? "10",
            System.Globalization.CultureInfo.InvariantCulture);
        Assert.InRange(devices, 1, 100);
        Replay(requests, fonts, gpu: true, devices: devices, passes: 12);
    }

    private void Replay(List<RenderRequest> requests, ReadOnlyMemory<byte>[] fonts, bool gpu, int devices, int passes)
    {
        Dictionary<(long TimeUs, bool Transparent), byte[]> reference = [];
        int differences = 0, pairs = 0;
        for (int session = 0; session < devices; session++)
        {
            using var device = BaseMaterialRuntimeTests.Device(gpu);
            if (session == 0) output.WriteLine(device.Info.ToString());
            using var renderer = new SkiaRenderPipeline(new SkiaTextLayoutEngine(fonts), null, null, null, true, device, false);
            foreach (var group in requests.GroupBy(request => request.TransparentBackground))
            for (int pass = 0; pass < passes; pass++)
            foreach (var request in (session + pass) % 2 == 0 ? group.AsEnumerable() : group.OrderBy(r => r.TimeUs))
            {
                using var frame = renderer.Render(request);
                Assert.False(frame.DiagnosticSnapshot.HasError);
                Assert.Empty(frame.MaterialDiagnostics);
                Assert.Empty(frame.ImageEffectDiagnostics);
                var key = (request.TimeUs, request.TransparentBackground);
                if (!reference.TryGetValue(key, out var expected))
                {
                    reference.Add(key, frame.PixelMemory.ToArray());
                    continue;
                }
                pairs++;
                var actual = frame.PixelMemory.Span;
                Assert.Equal(expected.Length, actual.Length);
                int offset = actual.CommonPrefixLength(expected);
                if (offset == actual.Length) continue;
                differences++;
                if (differences > 10) continue;
                int pixel = offset / 4;
                output.WriteLine($"session={session} pass={pass} timeUs={request.TimeUs} transparent={request.TransparentBackground} " +
                    $"first=({pixel % frame.Width},{pixel / frame.Width}) BGRA={Convert.ToHexString(expected.AsSpan(pixel * 4, 4))}" +
                    $"->{Convert.ToHexString(actual.Slice(pixel * 4, 4))}");
            }
        }
        Assert.Equal(requests.Count * (devices * passes - 1), pairs);
        output.WriteLine($"{differences}/{pairs} differing pairs");
        Assert.Equal(0, differences);
    }

    private static ProjectSnapshot Snapshot(EffectPackageContents package, string family)
    {
        var project = Project.Create("Frozen shutter replay", Composition.Create(960, 540, FrameRate.Fps30,
            new(20, 26, 44), 10_000_000) with { MotionBlur = new() { Enabled = true, ShutterAngle = 180, SampleCount = 8 } },
            LyricsDocument.Create([Line(0, "这 是穿过晚风的最后一班车", 1_000_000, 3_000_000), Line(1, "风把口袋里的星星吹向你", 3_000_000, 4_800_000)]),
            styleOverride: LyricStyleOverride.FromStyle(LyricStyle.Default with
            {
                FontFamilyName = family, FontSizePx = 59, UnsungFill = new() { Color = new(242, 244, 248, 255) },
                SungFill = new() { Color = new(255, 120, 170, 255) }, Stroke = new() { Color = new(26, 28, 38, 255), WidthPx = 3 },
            }));
        return ProjectSnapshot.FromProject(project with
        {
            Effects = new([package], [new()
            {
                Id = "mkfx-verify-ridges", Name = "ridges", PackageId = package.PackageId, Revision = package.Revision,
                ExportId = "ridges", Binding = new(ProjectEffectBindingKind.Project), Subscription = new("project"), Seed = 7,
            }]),
        });

        static LyricLine Line(int row, string text, long start, long end)
        {
            long step = (end - start) / text.Length;
            return LyricLine.Create($"line-{row}", text, new(start, end), TimingStatus.Edited,
                [.. text.Select((ch, i) => LyricToken.Create($"r{row}t{i}", ch.ToString(),
                    new(start + i * step, i == text.Length - 1 ? end : start + (i + 1) * step), TimingStatus.Edited))]);
        }
    }
}
