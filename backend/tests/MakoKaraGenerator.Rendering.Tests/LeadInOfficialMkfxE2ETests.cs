using System.Text.Json;
using System.Text.Json.Nodes;
using MakoKaraGenerator.Backend.Rendering;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Media;
using MakoKaraGenerator.Core.Persistence;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Time;
using MakoKaraGenerator.Media;
using MakoKaraGenerator.Rendering.Abstractions;
using MakoKaraGenerator.Rendering.Skia;
using MakoKaraGenerator.Runtime.Hosting;
using MakoKaraGenerator.Scripting.Compilation;
using SkiaSharp;

namespace MakoKaraGenerator.Rendering.Tests;

public sealed class LeadInOfficialMkfxE2ETests
{
    private const int Width = 1280;
    private const int Height = 720;
    private const long SingingStartUs = 4_000_000;
    private const long FirstLineEndUs = 8_000_000;
    private const string CueId = "opening";
    private static readonly RgbaColor Purple = new(177, 108, 244);
    private static readonly RgbaColor Stroke = new(53, 25, 83);
    private static readonly RgbaColor VideoColor = new(20, 24, 35);
    private static readonly Lazy<ScriptCompiler> Compiler = new(() =>
        new(Path.Combine(AppContext.BaseDirectory, "script-refs", "net10.0")));

    [Fact]
    public async Task ReferenceVideoKeepsBothSlotsVisibleAndBarsStableAcrossSingingStart()
    {
        var project = CreateProject(LeadInStyleSpec.VolumeBars) with
        {
            Background = BackgroundSource.ForVideo(Path.GetFullPath("reference-video.mp4")),
        };
        var snapshot = ProjectSnapshot.FromProject(project);
        using var videos = new ReferenceVideo();
        await using var session = await new ProjectRenderSessionFactory(Compiler.Value, videos, renderBackend: "cpu")
            .CreateAsync(snapshot);
        using var geometry = new SkiaSceneGeometry();
        var scene = geometry.GetSceneFrame(snapshot, 50_000);
        var first = FirstLine(scene);
        var second = Assert.Single(scene.Lines.Where(line => line.Frame.Line!.Id == "second"));
        Assert.NotEqual(first.SlotId, second.SlotId);
        Assert.Equal(new TimeRange(0, SingingStartUs), first.LeadIn!.ActiveRange);
        var bars = first.LeadIn.Geometry!.UnitRects;
        Assert.Equal(4, bars.Length);
        Assert.Equal(3, bars[0].Height / bars[^1].Height, 8);
        Assert.All(bars, bar => Assert.Equal(bars[0].CenterY, bar.CenterY, 8));
        var barArea = BarArea(first);
        var firstText = TextArea(first);
        var secondText = TextArea(second);

        foreach (long time in new long[] { 50_000, 200_000, 500_000, 1_000_000, 2_250_000, 3_900_000 })
        {
            using var frame = await session.RenderAsync(RenderRequest.At(snapshot, time));
            Assert.Equal(VideoColor, Pixel(frame, 0, 0));
            Assert.True(CountPixels(frame, firstText, VideoColor) > 100, $"First line at {time} µs");
            Assert.True(CountPixels(frame, secondText, VideoColor) > 100, $"Second line at {time} µs");
            Assert.Equal(4, FirstLine(geometry.GetSceneFrame(snapshot, time)).LeadIn!.Units.Length);
            if (time == 500_000)
                Assert.Equal(0, CountPixels(frame, barArea, VideoColor));
            else
                Assert.All(bars, bar => Assert.NotEqual(VideoColor, Pixel(frame, first, bar)));
            if (time is 50_000 or 500_000 or 2_250_000)
                Dump(frame, $"volume-bars-{time:D7}");
        }

        using var preSinging = await session.RenderAsync(RenderRequest.At(snapshot, 3_850_000));
        for (int step = 0; step < bars.Length; step++)
        {
            long time = 3_100_000 + step * 250_000;
            using var frame = await session.RenderAsync(RenderRequest.At(snapshot, time));
            for (int index = 0; index < bars.Length; index++)
                Assert.Equal(index <= step ? Purple : RgbaColor.White, Pixel(frame, first, bars[index]));
            Dump(frame, $"volume-bars-{time:D7}");
        }
        Assert.True(CountColor(preSinging, barArea, Stroke) > 50);

        foreach (long time in new long[] { SingingStartUs, 4_001_000, 5_000_000, 6_000_000 })
        {
            var singing = FirstLine(geometry.GetSceneFrame(snapshot, time));
            Assert.Equal(first.Geometry, singing.Geometry);
            Assert.Equal(bars.ToArray(), singing.LeadIn!.Geometry!.UnitRects.ToArray());
            using var frame = await session.RenderAsync(RenderRequest.At(snapshot, time));
            AssertRegionEqual(preSinging, frame, barArea);
            if (time == 5_000_000)
                Dump(frame, $"volume-bars-{time:D7}");
        }
    }

    [SkippableFact]
    [Trait("Category", "RequiresVulkan")]
    public async Task DirectionalFadeMovesAndFadesEveryBarWithItsLyricLine()
    {
        var package = await LoadPackage("DirectionalFadeTransition");
        Skip.If(package is null, "需要相邻的官方效果包样例仓库。");
        var snapshot = WithController(CreateProject(LeadInStyleSpec.VolumeBars), package, "directional-fade-transition");
        using var videos = new FfmpegVideoFrameProvider();
        await using var session = await OpenOfficialSession(snapshot, videos);
        using var entrance = await Render(session, snapshot, 80_000);
        using var settled = await Render(session, snapshot, 1_000_000);
        using var beforeExit = await Render(session, snapshot, FirstLineEndUs - 1);
        using var exiting = await Render(session, snapshot, FirstLineEndUs + 180_000);
        using var extinct = await Render(session, snapshot, FirstLineEndUs + 400_000);
        using var released = await Render(session, snapshot, FirstLineEndUs + 1_500_000);

        var settledTokens = FirstTokens(settled);
        var entranceTokens = FirstTokens(entrance);
        var exitTokens = FirstTokens(exiting);
        AssertPrefixTokens(settledTokens);
        double enterY = AssertVerticalTranslation(settledTokens, entranceTokens, 1, 32);
        double exitY = AssertVerticalTranslation(FirstTokens(beforeExit), exitTokens, -32, -1);
        Assert.All(settledTokens.Take(5), token => Assert.Equal(255, PeakAlpha(settled, Bounds(Ink(token)))));
        AssertIntermediateAlpha(entrance, entranceTokens, enterY);
        AssertIntermediateAlpha(exiting, exitTokens, exitY);
        Assert.Equal(0, CountPixels(extinct, Bounds(FirstTokens(beforeExit).SelectMany(Ink), 40), RgbaColor.Transparent));
        Assert.DoesNotContain(released.Inspection!.Lines, line => line.LineId == "first");
        Dump(entrance, "directional-fade-entrance");
        Dump(exiting, "directional-fade-exit");
    }

    [SkippableFact]
    [Trait("Category", "RequiresVulkan")]
    public async Task WordFlipUsesIndividualBarAndLyricTokenGeometry()
    {
        var package = await LoadPackage("WordFlipTransition");
        Skip.If(package is null, "需要相邻的官方效果包样例仓库。");
        var snapshot = WithController(CreateProject(LeadInStyleSpec.VolumeBars), package, "word-flip-transition");
        using var videos = new FfmpegVideoFrameProvider();
        await using var session = await OpenOfficialSession(snapshot, videos);
        using var staggered = await Render(session, snapshot, 300_000);
        using var settled = await Render(session, snapshot, 1_100_000);

        var tokens = FirstTokens(staggered);
        var baseline = FirstTokens(settled);
        AssertPrefixTokens(baseline);
        var ratios = tokens.Take(5).Zip(baseline, (animated, original) =>
        {
            Assert.Equal(original.TokenId, animated.TokenId);
            double ratio = PolygonArea(Ink(animated)) / PolygonArea(Ink(original));
            Assert.InRange(ratio, .01, .999);
            Assert.True(PeakAlpha(staggered, Bounds(Ink(animated))) > 0);
            return ratio;
        }).ToArray();
        Assert.True(ratios.Zip(ratios.Skip(1)).All(pair => pair.First > pair.Second),
            "The four bars and first lyric token should have distinct, left-to-right flip progress.");
    }

    [SkippableFact]
    [Trait("Category", "RequiresVulkan")]
    public async Task WordScatterWaitsForTheExitReplicaBeforeMovingBars()
    {
        var package = await LoadPackage("WordScatterExit");
        Skip.If(package is null, "需要相邻的官方效果包样例仓库。");
        var project = CreateProject(LeadInStyleSpec.VolumeBars);
        var snapshot = WithController(project, package, "word-scatter-exit");
        using var videos = new FfmpegVideoFrameProvider();
        await using var session = await OpenOfficialSession(snapshot, videos);
        using var geometry = new SkiaSceneGeometry();
        var layout = FirstLine(geometry.GetSceneFrame(snapshot, SingingStartUs));
        Assert.False(layout.LeadIn!.Style.Effects.SyncSingingEmphasis);
        var area = BarArea(layout);
        var baseline = ProjectSnapshot.FromProject(project);
        await using var reference = await OpenOfficialSession(baseline, videos);
        using var settled = await Render(session, snapshot, SingingStartUs);
        var initial = FirstTokens(settled);
        AssertPrefixTokens(initial);
        foreach (long time in new long[] { 3_500_000, 3_850_000, SingingStartUs, 4_250_000, 4_500_000 })
        {
            using var frame = await Render(session, snapshot, time);
            using var expected = await reference.RenderAsync(RenderRequest.At(baseline, time) with { TransparentBackground = true });
            Assert.Equal(initial.Take(4).Select(Ink), FirstTokens(frame).Take(4).Select(Ink));
            AssertRegionEqual(expected, frame, area);
        }

        using var exiting = await Render(session, snapshot, FirstLineEndUs + 250_000);
        var scattered = FirstTokens(exiting);
        AssertPrefixTokens(scattered);
        foreach (var (animated, original) in scattered.Take(4).Append(scattered[^1])
                     .Zip(initial.Take(4).Append(initial[^1])))
        {
            Assert.Equal(original.TokenId, animated.TokenId);
            Assert.True(Ink(animated).Where((_, i) => i % 2 == 1).Average() >
                        Ink(original).Where((_, i) => i % 2 == 1).Average() + 5);
            Assert.True(PolygonArea(Ink(animated)) < PolygonArea(Ink(original)));
            Assert.True(PeakAlpha(exiting, Bounds(Ink(animated))) > 0);
        }
        using var released = await Render(session, snapshot, FirstLineEndUs + 1_500_000);
        Assert.Empty(FirstTokens(released));
        Assert.Equal(0, CountPixels(released, Bounds(scattered.SelectMany(Ink), 30), RgbaColor.Transparent));
    }

    [SkippableFact]
    [Trait("Category", "RequiresVulkan")]
    public async Task UtopiaEmphasizesTheBarWhoseFillSliceIsCurrent()
    {
        var package = await LoadPackage("UtopiaEmphasis");
        Skip.If(package is null, "需要相邻的官方效果包样例仓库。");
        var style = LeadInStyleSpec.VolumeBars with { Effects = new() { SyncSingingEmphasis = true } };
        var snapshot = WithController(CreateProject(style), package, "utopia-emphasis");
        const long time = 3_100_000;
        var compiled = await V2DirectAndMaterialPackageFixture.Compile(snapshot, Compiler.Value);
        await using var evaluator = await V2DirectAndMaterialPackageFixture.Factory(snapshot, compiled).CreateAsync(snapshot);
        var prepared = await V2DirectAndMaterialPackageFixture.Prepare(evaluator, snapshot, time);
        var lead = FirstLine(prepared.Scene).LeadIn!;
        var active = Assert.Single(lead.Units.Where(unit => unit.ActiveSlice?.Contains(time) == true));
        Assert.Equal(0, active.Index);
        var transform = Assert.Single(prepared.TokenTransforms);
        Assert.Equal(active.SyntheticTokenId, transform.Target.TokenId.Value);
        Assert.InRange(transform.LocalMatrix.A, 1.1, 1.6);
        var modulation = Assert.Single(prepared.TokenStyles);
        Assert.Equal(transform.Target, modulation.Target);
        Assert.NotNull(modulation.Update.Sung.Glow);

        using var videos = new FfmpegVideoFrameProvider();
        await using var session = await OpenOfficialSession(snapshot, videos);
        using var frame = await Render(session, snapshot, time);
        var tokens = FirstTokens(frame);
        AssertPrefixTokens(tokens);
        Assert.True(PolygonArea(Ink(tokens[0])) > PolygonArea(Ink(tokens[1])));
        Assert.True(PeakAlpha(frame, Bounds(Ink(tokens[0]))) > 200);
    }

    [SkippableFact]
    [Trait("Category", "RequiresVulkan")]
    public async Task AdaptiveChromeFoilDrawsMetalAndLeavesNoPixelsAtTheBlinkTrough()
    {
        var package = await LoadPackage("AdaptiveChromeFoil");
        Skip.If(package is null, "需要相邻的官方效果包样例仓库。");
        var style = LeadInStyleSpec.VolumeBars with { Effects = new() { SyncSingingEmphasis = true } };
        var snapshot = WithController(CreateProject(style), package, "adaptive-chrome-foil");
        var plan = ProjectMediaDependencyResolver.Resolve(snapshot.Effects, snapshot.StyleOverride, snapshot.Lyrics,
            snapshot.LyricPresentation, snapshot.PresetApplications);
        var input = Assert.IsType<MediaFeatureInput.NoMedia>(ProjectRuntimeMediaOutputs.TransparentNoMedia(snapshot));
        snapshot = snapshot with { MediaFeatureInput = input };
        using var sampler = new MediaFeatureSampler(input, plan, null, new MediaWorkingSetBudget(MediaAbCapacityV1.MaximumRuntimeCpuCacheBytes));
        using var videos = new FfmpegVideoFrameProvider();
        await using var session = await OpenOfficialSession(snapshot, videos, new ProjectMediaFeatureBinding(sampler));
        using var geometry = new SkiaSceneGeometry();
        var line = FirstLine(geometry.GetSceneFrame(snapshot, 0));
        using var peak = await Render(session, snapshot, 0);
        using var nextPeak = await Render(session, snapshot, 1_000_000);
        using var trough = await Render(session, snapshot, 500_000);
        using var singing = await Render(session, snapshot, 5_000_000);

        Assert.Equal(0, CountPixels(trough, BarArea(line), RgbaColor.Transparent));
        var bars = line.LeadIn!.Geometry!.UnitRects;
        Assert.Contains(bars, bar => Pixel(peak, line, bar) != Pixel(nextPeak, line, bar));
        foreach (var bar in bars)
        {
            var top = Pixel(peak, line, bar with { Bottom = bar.CenterY });
            var bottom = Pixel(peak, line, bar with { Top = bar.CenterY });
            Assert.Equal(255, top.Alpha);
            Assert.Equal(255, bottom.Alpha);
            Assert.NotEqual(RgbaColor.White, top);
            Assert.NotEqual(top, bottom);
            var sung = Pixel(singing, line, bar);
            Assert.Equal(255, sung.Alpha);
            Assert.NotEqual(Purple, sung);
        }
    }

    [SkippableFact]
    [Trait("Category", "RequiresVulkan")]
    public async Task AboveDotsFadeInWithTheRubyFamilyAndExtinguishWithoutMovingText()
    {
        var package = await LoadPackage("DirectionalFadeTransition");
        Skip.If(package is null, "需要相邻的官方效果包样例仓库。");
        var snapshot = WithController(CreateProject(LeadInStyleSpec.AboveDots, ruby: true), package, "directional-fade-transition");
        using var videos = new FfmpegVideoFrameProvider();
        await using var session = await OpenOfficialSession(snapshot, videos);
        using var entrance = await Render(session, snapshot, 80_000);
        using var settled = await Render(session, snapshot, 400_000);
        using var last = await Render(session, snapshot, SingingStartUs - 1);
        using var singing = await Render(session, snapshot, SingingStartUs);

        var atRest = FirstTokens(settled);
        var arriving = FirstTokens(entrance);
        AssertPrefixTokens(atRest);
        double offset = AssertVerticalTranslation(atRest, arriving, 1, 32);
        AssertIntermediateAlpha(entrance, arriving, offset);
        foreach (var (frame, tokens) in new[] { (entrance, arriving), (settled, atRest) })
        {
            var ruby = Assert.Single(tokens[4].Ruby).Ink!;
            var dots = Bounds(tokens.Take(4).SelectMany(Ink));
            Assert.True(dots.Bottom < Bounds(ruby).Top);
            Assert.True(CountPixels(frame, Bounds(ruby), RgbaColor.Transparent) > 20);
        }
        var dotArea = Bounds(atRest.Take(4).SelectMany(Ink), 3);
        var sung = FirstTokens(singing);
        Assert.Equal(atRest.Skip(4).Select(token => token.TokenId), sung.Select(token => token.TokenId));
        Assert.Equal(atRest.Skip(4).Select(Ink), sung.Select(Ink));
        Assert.Equal(Assert.Single(atRest[4].Ruby).Ink, Assert.Single(sung[0].Ruby).Ink);
        Assert.Equal(0, CountPixels(last, dotArea, RgbaColor.Transparent));
        Assert.Equal(0, CountPixels(singing, dotArea, RgbaColor.Transparent));
        Dump(entrance, "above-dots-ruby-entrance");
        Dump(settled, "above-dots-ruby");
    }

    private static Project CreateProject(LeadInStyleSpec style, bool ruby = false)
    {
        var first = Line("first", "出会った日のこと", SingingStartUs, FirstLineEndUs, firstTokenUs: 750_000);
        if (ruby)
            first = first with { RubyAnnotations = [RubyAnnotation.Create("reading", first.Tokens[0].Id, "で")] };
        var second = Line("second", "昨日のこと", FirstLineEndUs, 12_000_000);
        var project = Project.Create("Reference karaoke co-display",
            Composition.Create(Width, Height, FrameRate.Fps30, RgbaColor.Black, 12_000_000),
            LyricsDocument.Create([first, second]), styleOverride: LyricStyleOverride.FromStyle(LyricStyle.Default with
            {
                FontFamilyName = "Noto Sans CJK JP",
                FontSizePx = 56,
                UnsungColor = RgbaColor.White,
                SungColor = Purple,
                Stroke = StrokeSpec.Create(Stroke, 4),
                Shadow = null,
                Glow = null,
            }));
        project = PresentationEditor.SetBranch(project, new()
        {
            BranchId = "primary",
            SlotSequenceProfile = SlotSequenceAnimationProfile.Default with
            {
                RevealMode = SlotRevealMode.LeadBeforeNextStart,
                RevealLeadUs = FirstLineEndUs,
                MaxVisibleLines = 2,
            },
        });
        project = LeadInFixture.WithStyle(project, style);
        string programId = project.LyricPresentation.FindProgram("primary")!.Id;
        Assert.True(LeadInEditor.TrySetLeadIn(project, programId, new()
        {
            Id = CueId,
            TargetLineId = first.Id,
            DurationUs = SingingStartUs,
        }, out var withCue, out var report), report.ToSummary());
        return withCue;

        static LyricLine Line(string id, string text, long start, long end, long? firstTokenUs = null)
        {
            long firstEnd = start + (firstTokenUs ?? (end - start) / text.Length);
            long Boundary(int index) => index == 0 ? start : firstEnd + (end - firstEnd) * (index - 1) / (text.Length - 1);
            return LyricLine.Create(id, text, new(start, end), TimingStatus.Edited,
                [.. text.Select((character, index) => LyricToken.Create($"{id}-{index}", character.ToString(),
                    new(Boundary(index), Boundary(index + 1)), TimingStatus.Edited))]);
        }
    }

    private static async Task<EffectPackageContents?> LoadPackage(string name)
    {
        foreach (string start in new[] { AppContext.BaseDirectory, Directory.GetCurrentDirectory() })
        {
            for (var directory = new DirectoryInfo(start); directory is not null; directory = directory.Parent)
            {
                if (!File.Exists(Path.Combine(directory.FullName, "backend", "MakoKaraGenerator.slnx")))
                    continue;
                string root = Path.GetFullPath(Path.Combine(directory.FullName, "..", "MakoKaraGenerator-OfficialMkfxSamples"));
                if (!Directory.Exists(root)) break;
                string current = Path.Combine(root, "packages", name);
                // 断言针对 2.0 原包的默认参数。新版同名方向淡入默认原地，不能替代旧版上下位移夹具。
                foreach (string path in new[] { Path.Combine(root, "archive", "legacy-packages", name), current, Path.Combine(current, "package") })
                {
                    string manifestPath = Path.Combine(path, "manifest.json");
                    if (!File.Exists(manifestPath)) continue;
                    // 只迁移测试副本的声明。原包必须被应用拒绝，文件与摘要仍经正式读取器验证。
                    var manifest = JsonNode.Parse(await File.ReadAllBytesAsync(manifestPath))!.AsObject();
                    if (manifest["sdkVersion"]!.GetValue<string>() != "2.0.0")
                        return await EffectPackageStorage.ReadSupportedDirectoryAsync(path);
                    var failure = await Assert.ThrowsAsync<EffectPackageException>(() => EffectPackageStorage.ReadSupportedDirectoryAsync(path));
                    Assert.Equal("PackageProfileMismatch", failure.Code);
                    manifest["sdkVersion"] = EffectPackageProfiles.V2.SdkVersion;
                    var files = Directory.EnumerateFiles(path, "*", SearchOption.AllDirectories)
                        .Where(file => file != manifestPath)
                        .Select(file => KeyValuePair.Create(Path.GetRelativePath(path, file).Replace('\\', '/'),
                            (ReadOnlyMemory<byte>)File.ReadAllBytes(file)));
                    return EffectPackageContents.CreateSupported(JsonSerializer.SerializeToUtf8Bytes(manifest), files);
                }
                throw new FileNotFoundException($"官方样例仓库缺少 {name} 的清单。");
            }
        }
        return null;
    }

    private static ProjectSnapshot WithController(Project project, EffectPackageContents package, string exportId) =>
        ProjectSnapshot.FromProject(project with { Effects = new([package], [new()
        {
            Id = exportId,
            Name = exportId,
            PackageId = package.PackageId,
            Revision = package.Revision,
            ExportId = exportId,
            Binding = new(ProjectEffectBindingKind.Lines, ids: ["first"]),
        }]) });

    private static ValueTask<IRenderFrameSession> OpenOfficialSession(ProjectSnapshot snapshot, IVideoFrameProvider videos,
        ProjectMediaFeatureBinding? media = null) =>
        new ProjectRenderSessionFactory(Compiler.Value, videos, renderBackend: "vulkan", mediaBinding: media).CreateAsync(snapshot);

    private static async Task<RenderFrame> Render(IRenderFrameSession session, ProjectSnapshot snapshot, long time)
    {
        var frame = await session.RenderAsync(RenderRequest.At(snapshot, time) with
        {
            TransparentBackground = true,
            Inspect = true,
        });
        Assert.True(frame.Inspection?.Prepared);
        Assert.Empty(frame.SceneDiagnostics);
        Assert.Empty(frame.MaterialDiagnostics);
        Assert.Empty(frame.ImageEffectDiagnostics);
        return frame;
    }

    private static SceneLineSample FirstLine(SceneFrame scene) =>
        Assert.Single(scene.Lines.Where(line => line.Frame.Line!.Id == "first"));

    private static RenderInspectionToken[] FirstTokens(RenderFrame frame) =>
        [.. frame.Inspection!.Tokens.Where(token => token.LineId == "first")];

    private static void AssertPrefixTokens(RenderInspectionToken[] tokens) =>
        Assert.Equal(Enumerable.Range(0, 4).Select(index => $"__mako_leadin__/{CueId}/{index}").Append("first-0"),
            tokens.Take(5).Select(token => token.TokenId));

    private static double[] Ink(RenderInspectionToken token) => Assert.IsType<double[]>(token.Ink);

    private static double AssertVerticalTranslation(RenderInspectionToken[] original, RenderInspectionToken[] moved, double min, double max)
    {
        Assert.Equal(original.Select(token => token.TokenId), moved.Select(token => token.TokenId));
        double offset = Ink(moved[0])[1] - Ink(original[0])[1];
        Assert.InRange(offset, min, max);
        foreach (var (source, target) in original.Zip(moved))
        {
            Assert.Equal(Ink(source).Length, Ink(target).Length);
            for (int i = 0; i < Ink(source).Length; i++)
                Assert.InRange(Math.Abs(Ink(target)[i] - Ink(source)[i] - (i % 2 == 0 ? 0 : offset)), 0, .02);
        }
        return offset;
    }

    private static void AssertIntermediateAlpha(RenderFrame frame, RenderInspectionToken[] tokens, double offset)
    {
        foreach (var token in tokens.Take(5))
        {
            var bounds = Bounds(Ink(token));
            Assert.InRange(PeakAlpha(frame, bounds), 8, 247);
        }
        // The tallest bar's old leading edge is clear while its translated center is painted.
        var bar = Bounds(Ink(tokens[0]));
        int oldLeadingEdge = offset > 0 ? bar.Top - (int)Math.Abs(offset) + 4 : bar.Bottom + (int)Math.Abs(offset) - 4;
        Assert.Equal(0, Pixel(frame, bar.MidX, oldLeadingEdge).Alpha);
    }

    private static double PolygonArea(double[] corners)
    {
        double twiceArea = 0;
        for (int index = 0; index < corners.Length; index += 2)
        {
            int next = (index + 2) % corners.Length;
            twiceArea += corners[index] * corners[next + 1] - corners[index + 1] * corners[next];
        }
        return Math.Abs(twiceArea) / 2;
    }

    private static SKRectI BarArea(SceneLineSample line)
    {
        var area = line.LeadIn!.Geometry!;
        return Area(line.Geometry!, area.GroupLeft - 5, area.GroupTop - 5, area.GroupRight + 5, area.GroupBottom + 5);
    }

    private static SKRectI TextArea(SceneLineSample line)
    {
        var geometry = line.Geometry!;
        return Area(geometry, geometry.EffectiveBaseTopLeft.X, geometry.EffectiveBaseTopLeft.Y,
            geometry.EffectiveBaseBottomRight.X, geometry.EffectiveBaseBottomRight.Y);
    }

    private static SKRectI Area(LineRenderGeometry geometry, double left, double top, double right, double bottom)
    {
        var a = geometry.Transform(new(left, top));
        var b = geometry.Transform(new(right, bottom));
        return Bounds([a.X, a.Y, b.X, b.Y]);
    }

    private static SKRectI Bounds(IEnumerable<double> polygon, int padding = 0)
    {
        var points = polygon.Chunk(2).ToArray();
        return new((int)Math.Floor(points.Min(point => point[0])) - padding,
            (int)Math.Floor(points.Min(point => point[1])) - padding,
            (int)Math.Ceiling(points.Max(point => point[0])) + padding,
            (int)Math.Ceiling(points.Max(point => point[1])) + padding);
    }

    private static RgbaColor Pixel(RenderFrame frame, SceneLineSample line, LeadInUnitRect rect)
    {
        var point = line.Geometry!.Transform(new(rect.CenterX, rect.CenterY));
        return Pixel(frame, (int)point.X, (int)point.Y);
    }

    private static RgbaColor Pixel(RenderFrame frame, int x, int y)
    {
        Assert.True(frame.TryGetPixel(x, y, out var color), $"Pixel ({x}, {y}) is outside the frame.");
        return color;
    }

    private static int CountPixels(RenderFrame frame, SKRectI area, RgbaColor background) =>
        Count(frame, area, color => color != background);

    private static int CountColor(RenderFrame frame, SKRectI area, RgbaColor color) =>
        Count(frame, area, pixel => pixel.Alpha == color.Alpha && Near(pixel.Red, color.Red)
            && Near(pixel.Green, color.Green) && Near(pixel.Blue, color.Blue));

    private static bool Near(byte actual, byte expected)
        => Math.Abs(SkiaTestReadback.Decode(actual / 255d) - SkiaTestReadback.Decode(expected / 255d)) <= 1 / 255d;

    private static int Count(RenderFrame frame, SKRectI area, Func<RgbaColor, bool> matches)
    {
        int count = 0;
        for (int y = area.Top; y < area.Bottom; y++)
        for (int x = area.Left; x < area.Right; x++)
            if (matches(Pixel(frame, x, y))) count++;
        return count;
    }

    private static byte PeakAlpha(RenderFrame frame, SKRectI area)
    {
        byte peak = 0;
        for (int y = area.Top; y < area.Bottom; y++)
        for (int x = area.Left; x < area.Right; x++)
            peak = Math.Max(peak, frame.GetRow(y)[x * 4 + 3]);
        return peak;
    }

    private static void AssertRegionEqual(RenderFrame expected, RenderFrame actual, SKRectI area)
    {
        for (int y = area.Top; y < area.Bottom; y++)
        {
            var left = expected.GetRow(y).Slice(area.Left * 4, area.Width * 4);
            var right = actual.GetRow(y).Slice(area.Left * 4, area.Width * 4);
            Assert.True(left.SequenceEqual(right), $"Pixel row {y} changed inside {area} at {actual.TimeUs} µs.");
        }
    }

    private static void Dump(RenderFrame frame, string name)
    {
        string? directory = Environment.GetEnvironmentVariable("MAKO_DUMP_LEADIN_PROOF_DIR");
        if (string.IsNullOrWhiteSpace(directory)) return;
        Directory.CreateDirectory(directory);
        using var image = SKImage.FromPixelCopy(new(frame.Width, frame.Height, SKColorType.Bgra8888, SKAlphaType.Premul),
            frame.Pixels, frame.Stride);
        using var png = image.Encode(SKEncodedImageFormat.Png, 100);
        using var file = File.Create(Path.Combine(directory, name + ".png"));
        png.SaveTo(file);
    }

    private sealed class ReferenceVideo : IVideoFrameProvider, IVideoFrameSource
    {
        public long DurationUs => 12_000_000;
        public double FrameRate => 30;
        public int Width => 16;
        public int Height => 9;
        public string? LastError => null;

        public IVideoFrameSource Open(string path, out string? failureReason)
        {
            failureReason = null;
            return this;
        }

        public bool TryGetFrame(long sourceTimeUs, out VideoFrame? frame)
        {
            var pixels = new byte[Width * Height * 4];
            for (int index = 0; index < pixels.Length; index += 4)
            {
                pixels[index] = VideoColor.Blue;
                pixels[index + 1] = VideoColor.Green;
                pixels[index + 2] = VideoColor.Red;
                pixels[index + 3] = 255;
            }
            // A moving marker in the bottom row distinguishes video frames from the composition color.
            int marker = ((Height - 1) * Width + (int)(sourceTimeUs / 100_000 % Width)) * 4;
            pixels[marker] = 55;
            frame = new VideoFrame(Width, Height, Width * 4, pixels);
            return true;
        }

        public void Dispose() { }
    }
}
