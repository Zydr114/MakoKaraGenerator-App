using System.Diagnostics;
using System.Globalization;
using MakoKaraGenerator.Application;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Persistence;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Time;
using MakoKaraGenerator.Media;
using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.Rendering.Skia;
using SkiaSharp;

namespace MakoKaraGenerator.Export.Tests;

/// <summary>
/// 成片内容的测试：导出的视频里必须真的画着歌词。
/// </summary>
/// <remarks>
/// 尺寸、编码器、时长都能"看起来对"却拍出一片纯色——只有把画面抽出来看才算验证过。
/// 所以这里导出后用 FFmpeg 抽一帧，再逐像素确认它<b>不是</b>纯背景色。
/// </remarks>
public sealed class ExportedFrameTests : IDisposable
{
    private const int Width = 320;
    private const int Height = 180;
    private const double DurationSeconds = 1d;

    private readonly TemporaryDirectory _directory = new();

    /// <inheritdoc/>
    public void Dispose() => _directory.Dispose();

    [Fact]
    public async Task 导出的画面里有歌词而不只是背景色()
    {
        string output = Path.Combine(_directory.Path, "content.mp4");

        // 背景用纯蓝、歌词用默认样式（浅色）：反差足够大，一眼能分辨。
        Project project = Project.Create(
            "画面内容",
            Composition.Create(
                Width,
                Height,
                FrameRate.Fps30,
                RgbaColor.Parse("#0000FF"),
                outputDurationUs: (long)(DurationSeconds * 1_000_000d)),
            CreateLyrics());

        using SkiaRenderPipeline pipeline = new(new SkiaTextLayoutEngine());
        VideoExporter exporter = new(pipeline, new FfmpegMediaProbe(), new FfmpegMediaEncoder());

        await exporter.ExportAsync(project, new VideoExportOptions { OutputPath = output, IncludeAudio = false });

        string framePath = Path.Combine(_directory.Path, "frame.png");

        await ExtractFrameAsync(output, framePath, frameIndex: 15);

        using SKBitmap bitmap = SKBitmap.Decode(framePath)
            ?? throw new InvalidOperationException("抽出来的帧无法解码。");

        int painted = 0;

        for (int y = 0; y < bitmap.Height; y++)
        {
            for (int x = 0; x < bitmap.Width; x++)
            {
                SKColor pixel = bitmap.GetPixel(x, y);

                // 背景是纯蓝：只要出现明显不同的像素，就说明歌词层被画进去了。
                if (pixel.Blue < 200 || pixel.Red > 40 || pixel.Green > 40)
                {
                    painted++;
                }
            }
        }

        Assert.True(
            painted > 200,
            string.Create(CultureInfo.InvariantCulture, $"画面里几乎没有歌词：与背景不同的像素只有 {painted} 个。"));
    }

    [Fact]
    public async Task 无歌词的混排片头保存重开后按展示区间导出()
    {
        var project = Project.Create("Title", Composition.Create(Width, Height, FrameRate.Fps30, RgbaColor.Black, 1_000_000));
        var tree = project.LyricPresentation;
        var title = new SceneContainerDefinition
        {
            Id = "card",
            StyleOverride = new() { FontSizePx = 32, UnsungColor = RgbaColor.White },
            TextBlock = new()
            {
                Timing = new() { Mode = TextBlockTimeMode.Custom, StartUs = 0, EndUs = 500_000 },
                Rows = [new() { Id = "title", Spans = [
                    new() { Id = "name", Text = "Title" },
                    new() { Id = "version", Text = " 2026", StyleOverride = new() { FontSizePx = 18 } },
                ] }],
            },
        };
        ProjectStore.Save(project with { LyricPresentation = tree with { Nodes = tree.Nodes.Add(title) } }, _directory.Path);
        var restored = ProjectStore.Load(_directory.Path).Project!;
        Assert.Empty(restored.Lyrics.AllLines);

        using var pipeline = new SkiaRenderPipeline();
        var exporter = new VideoExporter(pipeline, new FfmpegMediaProbe(), new FfmpegMediaEncoder());
        string output = Path.Combine(_directory.Path, "title.mp4");
        await exporter.ExportAsync(restored, new VideoExportOptions { OutputPath = output, IncludeAudio = false });
        foreach (int frame in new[] { 14, 15 })
        {
            string path = Path.Combine(_directory.Path, $"title-{frame}.png");
            await ExtractFrameAsync(output, path, frame);
            using var image = SKBitmap.Decode(path)!;
            bool visible = image.Pixels.Any(pixel => pixel.Red > 128);
            Assert.Equal(frame < 15, visible);
        }
    }

    [Fact]
    public async Task 智能双行保存重开后成片与原预览保留相同的短句中心()
    {
        var lyrics = LyricsDocument.Create([
            LyricLine.Create("a", "MM", new(0, 800_000), TimingStatus.Edited),
            LyricLine.Create("b", "MMMM", new(800_000, 1_000_000), TimingStatus.Edited),
        ]);
        var source = Project.Create("智能双行", Composition.Create(Width, Height, FrameRate.Fps30, RgbaColor.Black, 1_000_000),
            lyrics, styleOverride: new() { FontSizePx = 20, UnsungColor = RgbaColor.White, SungColor = RgbaColor.White });
        using var geometry = new SkiaSceneGeometry();
        var (layout, error) = await BasicLayoutOperation.PreviewAsync(source, lyrics.PrimaryBranchId, BasicLayoutPreset.KaraokeDouble,
            null, new("双行", ["左", "右"], "所选", "保留"), true, (candidate, id, _, _) =>
            {
                var tree = candidate.LyricPresentation;
                var rows = LyricDisplayScheduleBuilder.Build(candidate.Lyrics.PrimaryBranch!, tree.FindProgram(id)!, tree);
                return Task.FromResult<IReadOnlyDictionary<string, double>?>(
                    geometry.MeasureSlotLineWidthRatios(ProjectSnapshot.FromProject(candidate), id, rows));
            });
        Assert.Null(error);
        using SkiaRenderPipeline pipeline = new();
        using var preview = pipeline.Render(RenderRequest.At(ProjectSnapshot.FromProject(layout.Result), 500_000));

        ProjectStore.Save(layout.Result, _directory.Path);
        var restored = ProjectStore.Load(_directory.Path).Project!;
        string output = Path.Combine(_directory.Path, "smart.mp4"), path = Path.Combine(_directory.Path, "smart.png");
        var exporter = new VideoExporter(pipeline, new FfmpegMediaProbe(), new FfmpegMediaEncoder());
        await exporter.ExportAsync(restored, new VideoExportOptions { OutputPath = output, IncludeAudio = false });
        await ExtractFrameAsync(output, path, 15);
        using var frame = SKBitmap.Decode(path)!;
        foreach (var (cx, cy) in new[] { (.35, .68), (.65, .85) })
        {
            int left = Width, right = -1, expected = 0, matching = 0;
            int centerY = (int)Math.Round(cy * Height);
            for (int y = centerY - 13; y <= centerY + 13; y++)
            for (int x = 0; x < Width; x++)
            {
                if (preview.PixelMemory.Span[y * preview.Stride + x * 4 + 2] < 180) continue;
                expected++;
                if (frame.GetPixel(x, y).Red < 120) continue;
                matching++;
                left = Math.Min(left, x);
                right = Math.Max(right, x);
            }
            Assert.True(expected > 20 && matching >= expected * .9, $"中心 {cx} 的成片与预览不一致：{matching}/{expected}");
            Assert.InRange((left + right + 1) / 2d, cx * Width - 2, cx * Width + 2);
        }
    }

    [Fact]
    public async Task 自动分段保存重开后成片和预览同帧保留末两句并在间奏清屏()
    {
        static LyricLine Row(string id, long startUs) =>
            LyricLine.Create(id, id, new(startUs, startUs + 200_000), TimingStatus.Edited);
        var lyrics = LyricsDocument.Create([Row("AAA", 0), Row("BBB", 200_000), Row("CCC", 400_000),
            Row("DDD", 1_400_000), Row("EEE", 1_600_000)]);
        var tree = LyricPresentationDefinition.FromBranches([new()
        {
            BranchId = lyrics.PrimaryBranchId,
            SlotSequenceProfile = SlotSequenceAnimationProfile.Default with { RetentionPolicy = SlotRetentionPolicy.UntilSlotReplacement },
        }]);
        var program = tree.Programs[0] with { Paragraphs = new() { GapThresholdUs = 800_000, LeadUs = 100_000 } };
        var project = Project.Create("自动分段", Composition.Create(Width, Height, FrameRate.Fps30, RgbaColor.Black, 2_000_000),
            lyrics, styleOverride: new() { FontSizePx = 22, UnsungColor = RgbaColor.White, SungColor = RgbaColor.White }) with
            { LyricPresentation = tree with { Programs = [program] } };
        var snapshot = ProjectSnapshot.FromProject(project);
        ProjectStore.Save(project, _directory.Path);
        var restored = ProjectStore.Load(_directory.Path).Project!;
        using var pipeline = new SkiaRenderPipeline();
        var exporter = new VideoExporter(pipeline, new FfmpegMediaProbe(), new FfmpegMediaEncoder());
        string output = Path.Combine(_directory.Path, "paragraphs.mp4");
        await exporter.ExportAsync(restored, new VideoExportOptions { OutputPath = output, IncludeAudio = false });

        // 0.5s 的奇数段尾、0.6s 的间奏起点、1.3s 的段首预显、1.7s 的双句段尾、1.8s 的共同退出。
        foreach (var (frameIndex, upper, lower) in new[] { (15, true, true), (18, false, false), (39, true, false),
                     (51, true, true), (54, false, false) })
        {
            string path = Path.Combine(_directory.Path, $"paragraphs-{frameIndex}.png");
            await ExtractFrameAsync(output, path, frameIndex);
            using var frame = SKBitmap.Decode(path)!;
            using var preview = pipeline.Render(RenderRequest.At(snapshot, frameIndex * 1_000_000L / 30));
            foreach (var (top, visible) in new[] { (0, upper), (Height / 2, lower) })
            {
                int expected = 0, actual = 0, matching = 0;
                for (int y = top; y < top + Height / 2; y++)
                for (int x = 0; x < Width; x++)
                {
                    bool live = preview.PixelMemory.Span[y * preview.Stride + x * 4 + 2] > 180;
                    bool encoded = frame.GetPixel(x, y).Red > 120;
                    if (live) expected++;
                    if (encoded) actual++;
                    if (live && encoded) matching++;
                }
                if (visible)
                    Assert.True(expected > 20 && matching >= expected * .9, $"第 {frameIndex} 帧 y={top} 预览与成片不一致 {matching}/{expected}");
                else
                    Assert.Equal((0, 0), (expected, actual));
            }
        }
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task 成片同帧包含双行注音和静态翻译且与预览像素位置一致(bool transformContainer)
    {
        var first = LyricLine.Create("first", "字", new TimeRange(0, 900_000), TimingStatus.Edited,
            [LyricToken.Create("base", "字", new TimeRange(0, 900_000), TimingStatus.Edited)]) with
        { RubyAnnotations = [RubyAnnotation.Create("ruby", "base", "zi")] };
        var second = LyricLine.Create("second", "第二行", new TimeRange(800_000, 1_000_000), TimingStatus.Edited);
        var lyrics = LyricsDocument.Create([first, second]);
        var primary = lyrics.PrimaryBranch!;
        var translated = LyricBranch.Create("translation", "翻译", LyricBranchRole.Translation,
            [LyricLine.Create("translated", "TRANSLATED") with { PrimaryLineId = "second" }], timingMode: LyricBranchTimingMode.FollowPrimary) with
        { StyleOverride = new() { FontSizePx = 12 } };
        var project = Project.Create("场景成片", Composition.Create(Width, Height, FrameRate.Fps30, RgbaColor.Parse("#0000FF"), 1_000_000),
            lyrics with { Branches = [primary, translated] }, styleOverride: new() { FontSizePx = 24, UnsungColor = RgbaColor.White, SungColor = RgbaColor.White }) with
        { LyricPresentation = LyricPresentationDefinition.FromBranches([new() { BranchId = primary.Id,
            SlotSequenceProfile = SlotSequenceAnimationProfile.Default },
            new() { BranchId = translated.Id, DefaultPlacement = ScenePlacement.Create(new(.5, .86)), SafeArea = NormalizedSafeArea.Translation }]) };
        if (transformContainer) project = PresentationEditor.SetBranch(project, project.LyricPresentation.Resolve(primary.Id) with
            { Placement = ScenePlacement.Create(new(.55, .47), rotationDegrees: 5, scale: .9) });
        string output = Path.Combine(_directory.Path, "scene.mp4"), framePath = Path.Combine(_directory.Path, "scene.png");
        using SkiaRenderPipeline pipeline = new();
        VideoExporter exporter = new(pipeline, new FfmpegMediaProbe(), new FfmpegMediaEncoder());
        await exporter.ExportAsync(project, new VideoExportOptions { OutputPath = output, IncludeAudio = false });
        await ExtractFrameAsync(output, framePath, 15);
        using SKBitmap bitmap = SKBitmap.Decode(framePath)!;
        using var preview = pipeline.Render(RenderRequest.At(ProjectSnapshot.FromProject(project), 500_000) with { TransparentBackground = true });
        foreach ((int top, int bottom) in new[] { (0, 90), (91, 137), (138, 179) })
        {
            int expected = 0, matching = 0;
            for (int y = top; y <= bottom; y++) for (int x = 0; x < Width; x++)
            {
                if (preview.PixelMemory.Span[y * preview.Stride + x * 4 + 3] <= 180) continue;
                expected++;
                var pixel = bitmap.GetPixel(x, y);
                if (pixel.Red > 120 && pixel.Green > 120) matching++;
            }
            Assert.True(expected > 20, $"区域 {top}–{bottom} 没有对应歌词层");
            Assert.True(matching >= expected * .9, $"区域 {top}–{bottom} 成片与预览位置不一致：{matching}/{expected}");
        }
    }

    [Fact]
    public async Task 独占案例切换前居中及恢复后成片与预览保持一致()
    {
        var original = ExclusiveDisplayFixture.Create();
        var project = original with { Composition = original.Composition with { CanvasWidth = Width, CanvasHeight = Height },
            StyleOverride = (original.StyleOverride ?? LyricStyleOverride.Empty) with { FontSizePx = 22 } };
        using SkiaRenderPipeline pipeline = new();
        var exporter = new VideoExporter(pipeline, new FfmpegMediaProbe(), new FfmpegMediaEncoder());
        string output = Path.Combine(_directory.Path, "exclusive.mp4");
        await exporter.ExportAsync(project, new VideoExportOptions { OutputPath = output, IncludeAudio = false });
        foreach (int frameIndex in new[] { 105, 150, 225 })
        {
            long timeUs = frameIndex * 1_000_000L / 30;
            using var preview = pipeline.Render(RenderRequest.At(ProjectSnapshot.FromProject(project), timeUs));
            string path = Path.Combine(_directory.Path, "exclusive-" + frameIndex + ".png");
            await ExtractFrameAsync(output, path, frameIndex);
            using var bitmap = SKBitmap.Decode(path)!;
            int expected = 0, matching = 0;
            for (int y = 0; y < Height; y++) for (int x = 0; x < Width; x++)
            {
                int offset = y * preview.Stride + x * 4;
                var pixels = preview.PixelMemory.Span;
                if (pixels[offset + 2] < 120) continue;
                expected++;
                var actual = bitmap.GetPixel(x, y);
                if (Math.Abs(actual.Red - pixels[offset + 2]) + Math.Abs(actual.Green - pixels[offset + 1])
                    + Math.Abs(actual.Blue - pixels[offset]) < 130) matching++;
            }
            Assert.True(expected > 40, "预览没有绘制歌词");
            Assert.True(matching > expected * .9, $"帧 {frameIndex} 与预览不一致：{matching}/{expected}");
        }
    }

    [Fact]
    public async Task 通用双槽居中三槽成片含全部槽位并与同帧预览一致()
    {
        var original = GeneralDisplayFixture.Create();
        var project = original with { Composition = original.Composition with { CanvasWidth = Width,CanvasHeight = Height },
            StyleOverride = (original.StyleOverride ?? LyricStyleOverride.Empty) with { FontSizePx = 22 } };
        using SkiaRenderPipeline pipeline = new();
        var exporter = new VideoExporter(pipeline,new FfmpegMediaProbe(),new FfmpegMediaEncoder());
        string output = Path.Combine(_directory.Path,"generic.mp4");
        await exporter.ExportAsync(project,new VideoExportOptions { OutputPath = output,IncludeAudio = false });
        foreach (int frameIndex in new[] { 90,150,330 })
        {
            long timeUs = frameIndex * 1_000_000L / 30;
            using var preview = pipeline.Render(RenderRequest.At(ProjectSnapshot.FromProject(project),timeUs));
            string path = Path.Combine(_directory.Path,"generic-"+frameIndex+".png"); await ExtractFrameAsync(output,path,frameIndex);
            using var bitmap = SKBitmap.Decode(path)!; int expected = 0,matching = 0;
            for (int y = 0;y < Height;y++) for (int x = 0;x < Width;x++)
            {
                int offset = y * preview.Stride + x * 4; var bytes = preview.PixelMemory.Span;
                if (bytes[offset+2] < 120) continue; expected++; var actual = bitmap.GetPixel(x,y);
                if (Math.Abs(actual.Red-bytes[offset+2])+Math.Abs(actual.Green-bytes[offset+1])+Math.Abs(actual.Blue-bytes[offset]) < 130) matching++;
            }
            Assert.True(expected > 60); Assert.True(matching > expected * .9,$"帧 {frameIndex}: {matching}/{expected}");
            if (frameIndex == 330) Assert.Equal(3,pipeline.GetSceneFrame(ProjectSnapshot.FromProject(project),timeUs).Lines.Count(l => l.Branch.Id == "primary"));
        }
    }

    [Theory]
    [InlineData(24)]
    [InlineData(30)]
    public async Task 前奏完整案例不同帧率成片与同帧预览包含相同行内提示和歌词(int fps)
    {
        var leadInStyle = LeadInStyleSpec.VolumeBars with
        {
            Shape = LeadInShapeSpec.Default with { SizeMode = LeadInSizeMode.FixedPx, FixedSizePx = 16 },
            // Keep the narrow bars neutral so H.264 chroma subsampling does not dominate the geometry comparison.
            Appearance = new() { Mode = LeadInAppearanceMode.Custom, Custom = SceneTextAppearance.Default },
            Animation = LeadInAnimationSpec.Default with { Mode = LeadInAnimationMode.DiscreteSteps },
        };
        var original = LeadInFixture.Create(true, true, style: leadInStyle);
        TimeRange? ScaleTime(TimeRange? time) => time is { } range ? new(range.StartUs/10,range.EndUs/10) : null;
        var lyrics=original.Lyrics with { Branches=[..original.Lyrics.Branches.Select(branch => branch with
        { Lines=[..branch.Lines.Select(line => line with { Time=ScaleTime(line.Time),
            Tokens=[..line.Tokens.Select(token => token with { Time=ScaleTime(token.Time) })] })] })] };
        var tree=original.LyricPresentation;
        var project=original with { Lyrics=lyrics,Composition=original.Composition with
            { CanvasWidth=Width,CanvasHeight=Height,FrameRate=new(fps,1),OutputDurationUs=5_700_000 },
            StyleOverride = (original.StyleOverride ?? LyricStyleOverride.Empty) with { FontSizePx=22 },LyricPresentation=tree with
            {
                Programs = [.. tree.Programs.Select(program => program with
                { LeadIns = [.. program.LeadIns.Select(cue => cue with { DurationUs = cue.DurationUs / 10 })] })],
            }
        };
        using SkiaRenderPipeline pipeline=new();
        var exporter=new VideoExporter(pipeline,new FfmpegMediaProbe(),new FfmpegMediaEncoder());
        string output=Path.Combine(_directory.Path,"lead-in-"+fps+".mp4");
        await exporter.ExportAsync(project,new VideoExportOptions { OutputPath=output,IncludeAudio=false });
        var snapshot=ProjectSnapshot.FromProject(project);
        int checkedLeadInUnits = 0;
        foreach (double seconds in new double[] {.95,1.0,1.15,1.21,3.72,3.81,4.01,4.65})
        {
            int index=(int)Math.Round(seconds*fps); long at=index*1_000_000L/fps;
            using var preview=pipeline.Render(RenderRequest.At(snapshot,at));
            var scene=pipeline.GetSceneFrame(snapshot,at);
            string path=Path.Combine(_directory.Path,"lead-in-"+fps+"-"+index+".png");
            await ExtractFrameAsync(output,path,index); using var bitmap=SKBitmap.Decode(path)!;
            int expected=0,matching=0;
            for (int y=0;y<Height;y++) for (int x=0;x<Width;x++)
            {
                int offset=y*preview.Stride+x*4; var bytes=preview.PixelMemory.Span;
                if (bytes[offset+2]<60) continue; expected++; var actual=bitmap.GetPixel(x,y);
                if (Math.Abs(actual.Red-bytes[offset+2])+Math.Abs(actual.Green-bytes[offset+1])+Math.Abs(actual.Blue-bytes[offset])<100) matching++;
            }
            Assert.True(expected>40); Assert.True(matching>expected*.9,$"{fps}fps 帧 {index}: {matching}/{expected}");
            foreach (var line in scene.Lines.Where(line => line.LeadIn?.Geometry is not null))
            {
                Assert.True(line.Geometry!.WorldMatrix!.Value.TryInverse(out var inverse));
                foreach (var rect in line.LeadIn!.Geometry!.UnitRects)
                {
                    int unitExpected = 0, unitMatching = 0;
                    for (int y = 0; y < Height; y++) for (int x = 0; x < Width; x++)
                    {
                        int offset = y * preview.Stride + x * 4;
                        var bytes = preview.PixelMemory.Span;
                        var local = inverse.Map(new(x + .5, y + .5));
                        if (bytes[offset + 2] < 70 || local.X < rect.Left || local.X > rect.Right
                            || local.Y < rect.Top || local.Y > rect.Bottom) continue;
                        unitExpected++;
                        var actual = bitmap.GetPixel(x, y);
                        if (Math.Abs(actual.Red - bytes[offset + 2]) + Math.Abs(actual.Green - bytes[offset + 1])
                            + Math.Abs(actual.Blue - bytes[offset]) < 100) unitMatching++;
                    }
                    Assert.True(unitExpected > 10);
                    Assert.True(unitMatching > unitExpected * .9, $"{line.LeadIn.CueId} at frame {index}, {fps} fps: {unitMatching}/{unitExpected}");
                    checkedLeadInUnits++;
                }
            }
        }
        Assert.True(checkedLeadInUnits > 0);
    }

    /// <summary>用 FFmpeg 抽出指定帧。</summary>
    private static async Task ExtractFrameAsync(string videoPath, string framePath, int frameIndex)
    {
        ProcessStartInfo startInfo = new("ffmpeg")
        {
            RedirectStandardError = true,
            RedirectStandardOutput = true,
        };

        foreach (string argument in new[]
                 {
                     "-hide_banner", "-loglevel", "error",
                     "-i", videoPath,
                     "-vf", string.Create(CultureInfo.InvariantCulture, $"select=eq(n\\,{frameIndex})"),
                     "-frames:v", "1",
                     "-y", framePath,
                 })
        {
            startInfo.ArgumentList.Add(argument);
        }

        using Process process = Process.Start(startInfo)
            ?? throw new InvalidOperationException("无法启动 ffmpeg。");

        string errors = await process.StandardError.ReadToEndAsync().ConfigureAwait(false);
        await process.WaitForExitAsync().ConfigureAwait(false);

        Assert.True(process.ExitCode == 0, $"抽帧失败：{errors}");
    }

    private static LyricsDocument CreateLyrics()
    {
        long durationUs = (long)(DurationSeconds * 1_000_000d);

        return LyricsDocument.Create(
        [
            LyricLine.Create(
                "l1",
                "夜空中最亮的星",
                new TimeRange(0, durationUs),
                TimingStatus.Edited,
                [
                    LyricToken.Create(
                        "t1",
                        "夜空中最亮的星",
                        new TimeRange(0, durationUs),
                        TimingStatus.Edited),
                ]),
        ]);
    }
}
