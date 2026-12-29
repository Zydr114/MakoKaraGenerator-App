using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Media;
using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.Scripting.Compilation;

namespace MakoKaraGenerator.Runtime.Hosting.Tests;

public sealed class TextBlockFrameCacheTests
{
    [Fact]
    public void 布局参考不为堆叠容器添加代表歌词()
    {
        var snapshot = ProjectSnapshot.FromProject(Project.Create("布局参考"));
        var tree = snapshot.LyricPresentation;
        var stack = new SceneContainerDefinition { Id = "stack", Layout = new() { Kind = LyricContainerLayoutKind.Stack, Stack = new() } };
        snapshot = snapshot with { LyricPresentation = tree with { Nodes = tree.Nodes.Add(stack) } };
        var reference = LayoutReferenceScene.CreateSnapshot(snapshot);
        Assert.Single(reference.Lyrics.AllLines);
        Assert.NotEqual(stack.Id, Assert.Single(LayoutReferenceScene.Sample(reference).Lines).ContainerId);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task 纯文本片头的透明导出会话与测量在快门边界保持一致(bool shutter)
    {
        var project = Project.Create("片头", new()
        {
            CanvasWidth = 320, CanvasHeight = 180, OutputDurationUs = 4_000_000,
            MotionBlur = new() { Enabled = shutter, ShutterAngle = 360, SampleCount = 4 },
        });
        var block = new SceneContainerDefinition
        {
            Id = "card",
            TextBlock = new()
            {
                Timing = new() { Mode = TextBlockTimeMode.Custom, StartUs = 0, EndUs = 1_000_000 },
                Rows = [new() { Id = "title", Spans = [new() { Id = "field", FieldId = "title" }] }],
            },
        };
        var tree = project.LyricPresentation;
        var snapshot = ProjectSnapshot.FromProject(project with
        {
            LyricPresentation = tree with { Nodes = tree.Nodes.Add(block), SongFields = [new("title", "歌名", "Music")] },
        });
        using var videos = new FfmpegVideoFrameProvider();
        var compiler = new ScriptCompiler(Path.Combine(AppContext.BaseDirectory, "script-refs", "net10.0"));
        var factory = new ProjectRenderSessionFactory(compiler, videos, renderBackend: "cpu", graphPixelChecks: false);
        await using var session = await factory.CreateAsync(snapshot);
        var request = RenderRequest.At(snapshot, 1_000_000) with { TransparentBackground = true };
        using var title = await session.RenderAsync(request with { TimeUs = 500_000 });
        Assert.True(title.Pixels.ContainsAnyExcept((byte)0));
        using var blank = await session.RenderAsync(request with { TimeUs = 1_500_000 });
        Assert.False(blank.Pixels.ContainsAnyExcept((byte)0));
        using var edge = await session.RenderAsync(request);
        Assert.Equal(shutter, edge.Pixels.ContainsAnyExcept((byte)0));
        Assert.False(edge.Pixels.SequenceEqual(title.Pixels));
        using var measured = await ((ISceneMeasurementSession)session).MeasureAsync(request, layoutReference: false);
        Assert.True(measured.Frame.Pixels.SequenceEqual(edge.Pixels));
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public void 静态帧按可见文本块区分且不将纯文本块当作透明空帧(bool transparent)
    {
        static SceneContainerDefinition Block(string id, long start, long end) => new()
        {
            Id = id,
            TextBlock = new()
            {
                Timing = new() { Mode = TextBlockTimeMode.Custom, StartUs = start, EndUs = end },
                Rows = [new() { Id = "row", Spans = [new() { Id = "label", Text = id }] }],
            },
        };
        var project = Project.Create("文本块缓存", new() { OutputDurationUs = 5_000_000 });
        var tree = project.LyricPresentation;
        var snapshot = ProjectSnapshot.FromProject(project with
        {
            LyricPresentation = tree with
            {
                Nodes = [.. tree.Nodes, Block("intro", 0, 2_000_000), Block("corner", 1_000_000, 3_000_000)],
            },
        });
        string? Key(long timeUs, bool expectedEmpty)
        {
            var request = RenderRequest.At(snapshot, timeUs) with { TransparentBackground = transparent };
            var key = ProjectRenderSession.TryComputeStaticFrameKey(snapshot, request, request.ResolveTarget(), null, out bool empty);
            Assert.NotNull(key);
            Assert.Equal(expectedEmpty, empty);
            Assert.Equal(transparent && expectedEmpty, ProjectRenderSession.IsDefinitelyEmptyTransparentFrame(request, null, empty));
            return key;
        }

        using var geometry = new Rendering.Skia.SkiaSceneGeometry();
        var scene = geometry.GetSceneFrame(snapshot, 0);
        var row = Assert.Single(scene.Lines);
        Assert.Equal("intro", row.ParentId);
        Assert.Equal("intro", row.Content.Text);
        Assert.Null(row.Content.Lyric);
        Assert.Null(row.Frame.Line);
        Assert.Null(row.Branch.Lyric);
        Assert.Equal(row.Content.Id, Assert.Single(scene.LineGeometries).Target.LineId.Value);
        Assert.Equal(row.Content.Tokens.Length, scene.TokenGeometries.Length);
        var prepared = new PreparedRenderFrame(snapshot, 0, Scripting.OutputMode.Transparent, RenderTarget.FromComposition(snapshot.Composition), scene, []);
        var request = RenderRequest.At(snapshot, 0) with { TransparentBackground = true };
        Assert.False(ProjectRenderSession.IsDefinitelyEmptyTransparentFrame(request, prepared, sampledSceneEmpty: true));

        var first = Key(0, false);
        Assert.Equal(first, Key(999_999, false));
        var both = Key(1_000_000, false);
        var second = Key(2_000_000, false);
        var blank = Key(3_000_000, true);
        Assert.Equal(4, new[] { first, both, second, blank }.Distinct().Count());
    }

    [Fact]
    public async Task 同一文字行在热切换快照后重用身份但不沿用内容和排版缓存()
    {
        var project = Project.Create("字幕热切换", new() { CanvasWidth = 320, CanvasHeight = 180, OutputDurationUs = 1_000_000 });
        var tree = project.LyricPresentation;
        ProjectSnapshot Snapshot(string name, float size)
        {
            var block = new SceneContainerDefinition
            {
                Id = "credit",
                TextBlock = new()
                {
                    Timing = new() { Mode = TextBlockTimeMode.Custom, StartUs = 0, EndUs = 1_000_000 },
                    Rows = [new() { Id = "row", Spans = [
                        new() { Id = "name", Text = name, StyleOverride = new() { FontSizePx = size } },
                    ] }],
                },
            };
            return ProjectSnapshot.FromProject(project with { LyricPresentation = tree with { Nodes = tree.Nodes.Add(block) } });
        }

        using var videos = new FfmpegVideoFrameProvider();
        var compiler = new ScriptCompiler(Path.Combine(AppContext.BaseDirectory, "script-refs", "net10.0"));
        var factory = new ProjectRenderSessionFactory(compiler, videos, renderBackend: "cpu", graphPixelChecks: false);
        var first = Snapshot("AAA", 20);
        await using var session = (ProjectRenderSession)await factory.CreateAsync(first);
        async Task<byte[]> Render(ProjectSnapshot snapshot)
        {
            using var frame = await session.RenderAsync(RenderRequest.At(snapshot, 100_000) with { TransparentBackground = true });
            Assert.True(frame.Pixels.ContainsAnyExcept((byte)0));
            return frame.Pixels.ToArray();
        }

        var previous = await Render(first);
        var bindingId = Assert.Single(LyricSceneSampler.Sample(first, 100_000)).BindingId;
        foreach (var snapshot in new[] { Snapshot("BBB", 20), Snapshot("BBB", 40) })
        {
            Assert.Equal(bindingId, Assert.Single(LyricSceneSampler.Sample(snapshot, 100_000)).BindingId);
            Assert.Null(await session.CommitFastHotSwapAsync(snapshot, null, CancellationToken.None));
            var current = await Render(snapshot);
            Assert.False(previous.AsSpan().SequenceEqual(current));
            Assert.Equal(current, await Render(snapshot));
            previous = current;
        }
    }

    [Fact]
    public void 无演唱时钟的混排长行按装载复用缓存()
    {
        var project = Project.Create("纯文字", new() { OutputDurationUs = 1_000_000 });
        var tree = project.LyricPresentation;
        var block = new SceneContainerDefinition
        {
            Id = "credits",
            TextBlock = new()
            {
                Timing = new() { Mode = TextBlockTimeMode.Custom, StartUs = 0, EndUs = 1_000_000 },
                Rows = [new() { Id = "name", Spans = [
                    new() { Id = "role", Text = "Title" },
                    new() { Id = "description", Text = new string('a', 4096), StyleOverride = new() { FontSizePx = 24 } },
                ] }],
            },
        };
        var snapshot = ProjectSnapshot.FromProject(project with { LyricPresentation = tree with { Nodes = tree.Nodes.Add(block) } });
        string Key(long timeUs)
        {
            var request = RenderRequest.At(snapshot, timeUs) with { TransparentBackground = true };
            var key = ProjectRenderSession.TryComputeStaticFrameKey(snapshot, request, request.ResolveTarget(), null, out bool empty);
            Assert.False(empty);
            Assert.NotNull(key);
            return key;
        }

        var key = Key(0);
        Assert.Equal(key, Key(999_999));
        Assert.True(key.Length < 4096);
    }
}
