using System.Diagnostics;
using System.Globalization;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Persistence;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Time;
using MakoKaraGenerator.Export;
using MakoKaraGenerator.Media;
using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.Rendering.Skia;
using MakoKaraGenerator.Runtime.Hosting;
using MakoKaraGenerator.Scripting.Compilation;
using SkiaSharp;

namespace MakoKaraGenerator.Backend.Worker.Tests;

public sealed class GpuZeroCopyExportTests : IDisposable
{
    private readonly TemporaryDirectory _directory = new();

    public void Dispose() => _directory.Dispose();

    [Fact]
    [Trait("Category", "RequiresVulkan")]
    public async Task LinuxVulkan零拷贝导出无音轨与带音轨均验证通过且像素准确()
    {
        if (!OperatingSystem.IsLinux())
            return;

        Project project = CreateProject();
        using var videos = new FfmpegVideoFrameProvider();
        var compiler = new ScriptCompiler(Path.Combine(AppContext.BaseDirectory, "script-refs", "net10.0"));
        var sessionFactory = new ProjectRenderSessionFactory(
            compiler,
            videos,
            renderBackend: "vulkan",
            graphPixelChecks: false);
        using var fallbackPipeline = new SkiaRenderPipeline(new SkiaTextLayoutEngine());
        var exporter = new VideoExporter(fallbackPipeline, new FfmpegMediaProbe(), new FfmpegMediaEncoder(), sessionFactory);

        // 1. 无音轨导出 + 预览采样回调
        string silentOut = Path.Combine(_directory.Path, "zerocopy_silent.mp4");
        int previewCount = 0;
        ExportReport silentReport = await exporter.ExportAsync(project, new VideoExportOptions
        {
            OutputPath = silentOut,
            IncludeAudio = false,
            VideoEncoder = ExportVideoEncoder.Vaapi,
            Quality = ExportQuality.Standard,
            RenderQuality = RenderQuality.Final,
            OnPreviewSample = _ => Interlocked.Increment(ref previewCount),
        });

        Assert.True(silentReport.IsVerified, $"无音轨零拷贝成片未通过校验：{string.Join("; ", silentReport.Warnings)}");
        Assert.Equal(60, silentReport.FramesWritten);
        Assert.Contains("Vulkan DMA-BUF zero-copy", silentReport.EncoderSettings, StringComparison.Ordinal);
        Assert.True(previewCount >= 1, "低频导出预览回调应至少触发一次。");

        string framePath = Path.Combine(_directory.Path, "frame30.png");
        await ExtractFrameAsync(silentOut, framePath, frameIndex: 30);
        using SKBitmap bitmap = SKBitmap.Decode(framePath)
            ?? throw new InvalidOperationException("无法解码零拷贝导出的视频帧。");
        Assert.Equal(640, bitmap.Width);
        Assert.Equal(360, bitmap.Height);
        // 角落应接近纯蓝背景 #1030A0 (R=16, G=48, B=160)，中间应有亮色歌词像素。
        SKColor corner = bitmap.GetPixel(4, 4);
        Assert.InRange(corner.Red, 0, 36);
        Assert.InRange(corner.Green, 28, 68);
        Assert.InRange(corner.Blue, 140, 180);
        int paintedLyricsPixels = 0;
        byte maxR = 0, maxG = 0, maxB = 0;
        for (int y = 0; y < bitmap.Height; y++)
            for (int x = 0; x < bitmap.Width; x++)
            {
                SKColor c = bitmap.GetPixel(x, y);
                if (c.Red > maxR) maxR = c.Red;
                if (c.Green > maxG) maxG = c.Green;
                if (c.Blue > maxB) maxB = c.Blue;
                if (Math.Abs(c.Red - corner.Red) > 30 || Math.Abs(c.Green - corner.Green) > 30 || Math.Abs(c.Blue - corner.Blue) > 30)
                    paintedLyricsPixels++;
            }
        Assert.True(paintedLyricsPixels > 100, $"预期零拷贝画面包含歌词像素，实际仅 {paintedLyricsPixels}（corner={corner}, maxRGB=({maxR},{maxG},{maxB})）。");

        // 与标准 Skia 渲染同帧逐像素比对（证明无上下翻转、无错位、无色彩通道错乱）。
        using RenderFrame referenceFrame = fallbackPipeline.Render(new RenderRequest
        {
            Project = ProjectSnapshot.FromProject(project),
            TimeUs = 1_000_000,
            Quality = RenderQuality.Final,
        });
        ReadOnlySpan<byte> refBgra = referenceFrame.Pixels;
        long totalAbsDiff = 0;
        for (int y = 0; y < bitmap.Height; y++)
        {
            int row = y * bitmap.Width * 4;
            for (int x = 0; x < bitmap.Width; x++)
            {
                SKColor c = bitmap.GetPixel(x, y);
                int idx = row + x * 4;
                totalAbsDiff += Math.Abs(c.Blue - refBgra[idx])
                    + Math.Abs(c.Green - refBgra[idx + 1])
                    + Math.Abs(c.Red - refBgra[idx + 2]);
            }
        }
        double mae = totalAbsDiff / (double)(bitmap.Width * bitmap.Height * 3);
        Assert.True(mae < 4.0, $"零拷贝成片与标准渲染同帧 MAE={mae:F2} 过高，可能存在几何翻转或色偏。");

        // 2. 带音轨导出（验证 -c:v copy 极速音轨封装）
        string audioPath = Path.Combine(_directory.Path, "tone.wav");
        await RunFfmpegAsync("-hide_banner", "-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=2", "-y", audioPath);
        Project projectWithAudio = project with { AudioPath = audioPath };
        string muxedOut = Path.Combine(_directory.Path, "zerocopy_audio.mp4");
        ExportReport audioReport = await exporter.ExportAsync(projectWithAudio, new VideoExportOptions
        {
            OutputPath = muxedOut,
            IncludeAudio = true,
            VideoEncoder = ExportVideoEncoder.Vaapi,
            Quality = ExportQuality.Standard,
            RenderQuality = RenderQuality.Final,
        });

        Assert.True(audioReport.IsVerified, $"带音轨零拷贝成片未通过校验：{string.Join("; ", audioReport.Warnings)}");
        Assert.Equal(60, audioReport.FramesWritten);
        Assert.Equal("h264", audioReport.VideoCodecName);
        Assert.Equal("aac", audioReport.AudioCodecName);
        Assert.Contains("Vulkan DMA-BUF zero-copy", audioReport.EncoderSettings, StringComparison.Ordinal);
    }

    [Theory]
    [Trait("Category", "RequiresVulkan")]
    [InlineData(1)]
    [InlineData(2)]
    public async Task LinuxVulkan零拷贝单路与多路CursorTrail效果导出均包含粒子且像素一致(int vulkanLanes)
    {
        if (!OperatingSystem.IsLinux())
            return;

        string? previousEnv = Environment.GetEnvironmentVariable("MAKO_EXPORT_VULKAN_LANES");
        Environment.SetEnvironmentVariable("MAKO_EXPORT_VULKAN_LANES", vulkanLanes.ToString(CultureInfo.InvariantCulture));
        try
        {
            var package = await EffectPackageStorage.ReadSupportedDirectoryAsync(
                Path.Combine(AppContext.BaseDirectory, "effect-packages-v2", "CursorTrail"));
            var row = LyricLine.Create(
                "row",
                "AB",
                new TimeRange(0, 800_000),
                TimingStatus.Edited,
                [
                    LyricToken.Create("a", "A", new TimeRange(0, 400_000), TimingStatus.Edited),
                    LyricToken.Create("b", "B", new TimeRange(400_000, 800_000), TimingStatus.Edited),
                ]);
            Project project = Project.Create(
                $"zerocopy-cursortrail-lanes-{vulkanLanes}",
                Composition.Create(320, 180, FrameRate.Fps30, outputDurationUs: 800_000),
                LyricsDocument.Create([row]),
                styleOverride: LyricStyleOverride.FromStyle(LyricStyle.Default with
                {
                    FontFamilyName = "DejaVu Sans",
                    FontSizePx = 40,
                    SungColor = RgbaColor.White,
                    UnsungColor = RgbaColor.White,
                    Stroke = null,
                    Shadow = null,
                    Glow = null,
                }));
            project = project with
            {
                Effects = new([package], [new()
                {
                    Id = "particles",
                    Name = "particles",
                    PackageId = package.PackageId,
                    Revision = package.Revision,
                    ExportId = Assert.Single(EffectPackageDefinition.Read(package).Controllers).Id,
                    Seed = 17,
                }]),
            };

            using var videos = new FfmpegVideoFrameProvider();
            var compiler = new ScriptCompiler(Path.Combine(AppContext.BaseDirectory, "script-refs", "net10.0"));
            var sessionFactory = new ProjectRenderSessionFactory(
                compiler,
                videos,
                renderBackend: "vulkan",
                graphPixelChecks: false);
            using var fallbackPipeline = new SkiaRenderPipeline(new SkiaTextLayoutEngine());
            var exporter = new VideoExporter(fallbackPipeline, new FfmpegMediaProbe(), new FfmpegMediaEncoder(), sessionFactory);

            string outputPath = Path.Combine(_directory.Path, $"zerocopy_cursortrail_{vulkanLanes}.mp4");
            ExportReport report = await exporter.ExportAsync(project, new VideoExportOptions
            {
                OutputPath = outputPath,
                IncludeAudio = false,
                VideoEncoder = ExportVideoEncoder.Vaapi,
                Quality = ExportQuality.High,
                RenderQuality = RenderQuality.Final,
            });

            Assert.True(report.IsVerified, $"lanes={vulkanLanes} 零拷贝效果成片未通过校验：{string.Join("; ", report.Warnings)}");
            Assert.Equal(24, report.FramesWritten);
            Assert.Equal(0, report.FailedFrames);
            Assert.Contains("Vulkan DMA-BUF zero-copy", report.EncoderSettings, StringComparison.Ordinal);

            // 验证第 15 帧包含 CursorTrail 红色粒子且与 CPU 标准参考渲染像素一致。
            string decodedPath = Path.Combine(_directory.Path, $"cursortrail_{vulkanLanes}_f15.png");
            await ExtractFrameAsync(outputPath, decodedPath, frameIndex: 15);
            using SKBitmap decoded = SKBitmap.Decode(decodedPath)
                ?? throw new InvalidOperationException("无法解码零拷贝效果成片帧。");

            var snapshot = ProjectSnapshot.FromProject(project);
            var compiled = await CompiledProjectEffects.CompileAsync(snapshot, compiler, new PackageImageValidator());
            Assert.True(compiled.Succeeded);
            var sourceFactory = compiled.CreateFactory(static () => new SkiaRenderPipeline());
            await using var source = await sourceFactory.CreateAsync(snapshot);
            var prepared = await source.PrepareAsync(500_000, MakoKaraGenerator.Scripting.OutputMode.Opaque, RenderTarget.FromComposition(snapshot.Composition));
            using var expected = fallbackPipeline.Render(RenderRequest.At(snapshot, 500_000) with { PreparedFrame = prepared });

            long totalDiff = 0;
            int coloredParticlePixels = 0;
            for (int y = 0; y < decoded.Height; y++)
            {
                for (int x = 0; x < decoded.Width; x++)
                {
                    Assert.True(expected.TryGetPixel(x, y, out var refPx));
                    SKColor actualPx = decoded.GetPixel(x, y);
                    if (actualPx.Red > actualPx.Green + 30) coloredParticlePixels++;
                    totalDiff += Math.Abs(refPx.Red - actualPx.Red)
                        + Math.Abs(refPx.Green - actualPx.Green)
                        + Math.Abs(refPx.Blue - actualPx.Blue);
                }
            }
            double mae = totalDiff / (double)(decoded.Width * decoded.Height * 3);
            Assert.True(coloredParticlePixels > 20, $"lanes={vulkanLanes} 零拷贝画面缺失 CursorTrail 粒子像素（仅 {coloredParticlePixels}）。");
            Assert.True(mae < 9.0, $"lanes={vulkanLanes} 零拷贝效果帧与参考帧 MAE={mae:F2} 过高。");
        }
        finally
        {
            Environment.SetEnvironmentVariable("MAKO_EXPORT_VULKAN_LANES", previousEnv);
        }
    }

    private static Project CreateProject()
    {
        const long durationUs = 2_000_000;
        LyricsDocument lyrics = LyricsDocument.Create(
        [
            LyricLine.Create(
                "l1",
                "零拷贝导出验证",
                new TimeRange(0, durationUs),
                TimingStatus.Edited,
                [
                    LyricToken.Create("t1", "零拷贝", new TimeRange(0, 1_000_000), TimingStatus.Edited),
                    LyricToken.Create("t2", "导出验证", new TimeRange(1_000_000, durationUs), TimingStatus.Edited),
                ]),
        ]);
        return Project.Create(
            "zerocopy-test",
            Composition.Create(640, 360, FrameRate.Fps30, RgbaColor.Parse("#1030A0"), outputDurationUs: durationUs),
            lyrics);
    }

    private static async Task ExtractFrameAsync(string videoPath, string framePath, int frameIndex)
        => await RunFfmpegAsync(
            "-hide_banner", "-loglevel", "error",
            "-i", videoPath,
            "-vf", string.Create(CultureInfo.InvariantCulture, $"select=eq(n\\,{frameIndex})"),
            "-frames:v", "1",
            "-y", framePath);

    private static async Task RunFfmpegAsync(params string[] args)
    {
        ProcessStartInfo info = new("ffmpeg") { RedirectStandardError = true, RedirectStandardOutput = true };
        foreach (string arg in args) info.ArgumentList.Add(arg);
        using Process p = Process.Start(info) ?? throw new InvalidOperationException("无法启动 ffmpeg。");
        string stderr = await p.StandardError.ReadToEndAsync();
        await p.WaitForExitAsync();
        Assert.True(p.ExitCode == 0, $"ffmpeg 失败：{stderr}");
    }
}
