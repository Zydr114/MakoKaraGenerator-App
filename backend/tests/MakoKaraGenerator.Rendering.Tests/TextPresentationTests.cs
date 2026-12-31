using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Persistence;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Rendering.Skia;
using MakoKaraGenerator.Scripting.Projection;

namespace MakoKaraGenerator.Rendering.Tests;

public sealed class TextPresentationTests
{
    internal static Project CaptionProject(LyricsDocument? lyrics = null)
    {
        var project = Project.Create("标题", new() { CanvasWidth = 640, CanvasHeight = 360, OutputDurationUs = 3_000_000 }, lyrics);
        var tree = project.LyricPresentation;
        var node = new SceneContainerDefinition
        {
            Id = "title", StyleOverride = new() { FontFamilyName = "DejaVu Sans", FontSizePx = 48,
                UnsungColor = RgbaColor.White, Stroke = null, Glow = null, Shadow = null },
            TextBlock = new()
            {
                Timing = new() { Mode = TextBlockTimeMode.Custom, StartUs = 200_000, EndUs = 1_000_000 },
                Rows = [
                    new() { Id = "first", Spans = [
                        new() { Id = "large", Text = "Ti" },
                        new() { Id = "small", Text = "tle", StyleOverride = new() { FontSizePx = 24 } },
                    ] },
                    new() { Id = "second", Spans = [new() { Id = "credits", Text = "AB" }] },
                ],
            },
        };
        return project with { LyricPresentation = tree with { Nodes = [.. tree.Nodes, node] } };
    }

    internal static Task<EffectPackageContents> ClusterExit() => EffectPackageStorage.ReadSupportedDirectoryAsync(
        Path.Combine(AppContext.BaseDirectory, "effect-packages-v2", "ClusterExit"));

    internal static Project Attach(Project source, EffectPackageContents package, string export) =>
        source with { Effects = new([package], [new()
        {
            Id = "caption-effect", Name = "caption", PackageId = package.PackageId, Revision = package.Revision,
            ExportId = export, Binding = new(ProjectEffectBindingKind.Node, "title"),
        }]) };

    [Fact]
    public void 重复引用大字段的隐藏字幕只登记来源且不会预先生成逐字对象()
    {
        var project = CaptionProject();
        var tree = project.LyricPresentation;
        var title = tree.FindNode("title")!;
        var row = new TextBlockRow { Id = "repeated", Spans = [.. Enumerable.Range(0, 16)
            .Select(i => new TextBlockSpan { Id = "s" + i, FieldId = "field" })] };
        var nodes = Enumerable.Range(0, 4).Select(i => title with
        {
            Id = "b" + i, TextBlock = title.TextBlock! with { Rows = [row] },
        });
        var snapshot = ProjectSnapshot.FromProject(project with { LyricPresentation = tree with
        {
            Nodes = [.. tree.Nodes.Remove(title), .. nodes],
            SongFields = [new("field", "字段", new string('A', 4096))],
        } });
        using var geometry = new SkiaSceneGeometry();
        _ = geometry.GetSceneFrame(ProjectSnapshot.FromProject(project), 0);
        long before = GC.GetAllocatedBytesForCurrentThread();
        var scene = geometry.GetSceneFrame(snapshot, 0);
        long allocated = GC.GetAllocatedBytesForCurrentThread() - before;
        Assert.Empty(scene.Lines);
        // 约 0.5 MiB 正文。为布局与来源索引预留余量，完整展开逐字对象则远超此量。
        Assert.True(allocated < 8 * 1024 * 1024, $"空白帧分配了 {allocated} 字节");
        var catalog = TextPresentationCatalog.For(snapshot);
        Assert.Equal(4, catalog.Rows.Length);
        Assert.All(catalog.Rows, r => Assert.Equal(65536, r.Line.Text.Length));
        Assert.Equal(65536, catalog.Rows[3].Line.Tokens.Length);
        Assert.Equal(65536, catalog.Rows[3].Sample(300_000).Frame.Tokens.Length);
    }

    [Fact]
    public async Task 并发首次读取与逆序采样不会改变字幕身份或覆盖重名歌词()
    {
        const string reserved = "caption/title/row/first/unit/0";
        var lyrics = LyricsDocument.Create([LyricLine.Create("line", "A", new(0, 1_000_000), TimingStatus.Edited,
            [LyricToken.Create(reserved, "A", new(0, 1_000_000), TimingStatus.Edited)])]);
        var snapshot = ProjectSnapshot.FromProject(CaptionProject(lyrics));
        var rows = TextPresentationCatalog.For(snapshot).Rows;
        _ = rows[1].Sample(900_000);
        var reads = await Task.WhenAll(Enumerable.Range(0, 8).Select(i => Task.Run(() =>
            rows[0].Sample(800_000 - i).Content.Tokens)));
        Assert.All(reads, tokens => Assert.True(tokens == rows[0].Line.Tokens));
        Assert.Equal("_" + reserved, reads[0][0].Id);
        Assert.False(rows[0].Line.ContainsUnit(reserved));
        var copy = TextPresentationCatalog.For(snapshot with { }).Rows;
        Assert.Equal(copy[0].Line.Tokens.Select(t => t.Id), reads[0].Select(t => t.Id));
        Assert.Equal(copy[1].Line.Tokens.Select(t => t.Id), rows[1].Line.Tokens.Select(t => t.Id));
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task 祖先是否要求后代范围都不改变源展示行(bool descendants)
    {
        var project = Attach(CaptionProject(), await ClusterExit(), "cluster-exit");
        var tree = project.LyricPresentation;
        var child = tree.FindNode("title")!;
        var root = new SceneContainerDefinition { Id = "credits" };
        var effect = Assert.Single(project.Effects.Instances);
        var ancestor = effect with { Id = "ancestor", Binding = new(ProjectEffectBindingKind.Node, root.Id, includeDescendants: descendants) };
        var snapshot = ProjectSnapshot.FromProject(project with
        {
            LyricPresentation = tree with { Nodes = [root, child with { ParentId = root.Id }] },
            Effects = new(project.Effects.Packages, [ancestor]),
        });
        Assert.Equal(2, TextPresentationCatalog.For(snapshot).Rows.Length);
        var both = snapshot with { Effects = new(project.Effects.Packages, [ancestor, effect]) };
        Assert.Equal(2, TextPresentationCatalog.For(both).Rows.Length);
        Assert.Equal(TextPresentationCatalog.For(snapshot).Rows.Select(row => row.BindingId),
            TextPresentationCatalog.For(both).Rows.Select(row => row.BindingId));
    }

    [Fact]
    public async Task 连字边界相同的导出通道复用时间线而变更边界会失效()
    {
        var snapshot = LigatureSnapshot(await ClusterExit());
        using var geometry = new SkiaSceneGeometry();
        var cache = new PreviewProjectionCache();
        ProjectSnapshot Measure() => PreviewProjectionCache.BindPresentation(snapshot,
            TextPresentationCatalog.Measure(snapshot, geometry, default));
        static TimelineProjection Get(ProjectSnapshot view) =>
            PreviewProjectionCache.Timeline(view, Scripting.AudioFeatures.NotAnalyzed, default);
        ProjectSnapshot first;
        TimelineProjection timeline;
        using (cache.Bind(snapshot, "caption"))
        {
            first = Measure();
            timeline = Get(first);
            Assert.Same(first, Measure());
            Assert.Same(timeline, Get(Measure()));
        }
        snapshot = snapshot with { };
        using (cache.Bind(snapshot, "caption", colorContinuation: true))
        {
            var next = Measure();
            Assert.NotSame(first, next);
            Assert.Same(timeline, Get(next));
            var split = PreviewProjectionCache.BindPresentation(snapshot, snapshot);
            Assert.Same(snapshot, split);
            Assert.NotSame(timeline, Get(split));
            Assert.Equal(6, Get(split).Content.Tokens.Length);
            Assert.Equal(4, Get(Measure()).Content.Tokens.Length);
        }
    }

    private static ProjectSnapshot LigatureSnapshot(EffectPackageContents package)
    {
        var project = Attach(CaptionProject(), package, "cluster-exit");
        var tree = project.LyricPresentation;
        var node = tree.FindNode("title")!;
        var row = new TextBlockRow { Id = "test", Spans = [
            new() { Id = "start", Text = "of" }, new() { Id = "end", Text = "fice" },
        ] };
        var block = node with { TextBlock = node.TextBlock! with { Rows = [row] },
            StyleOverride = node.StyleOverride! with { FontFamilyName = TestFonts.LigatureFfi } };
        return ProjectSnapshot.FromProject(project with
            { LyricPresentation = tree with { Nodes = tree.Nodes.Replace(node, block) } });
    }

    [Fact]
    public async Task 从连字排版视图派生新快照不会带入旧内容或字簇边界()
    {
        var snapshot = LigatureSnapshot(await ClusterExit());
        using var geometry = new SkiaSceneGeometry();
        var view = TextPresentationCatalog.Measure(snapshot, geometry, default);
        Assert.Same(view, TextPresentationCatalog.Measure(view, geometry, default));
        var edited = view with { LyricPresentation = CaptionProject().LyricPresentation };
        var frame = geometry.GetSceneFrame(edited, 300_000);
        Assert.Equal(["Title", "AB"], frame.Lines.Select(line => line.Content.Text));
        Assert.Equal(7, frame.TokenGeometries.Length);
        Assert.Equal(4, Assert.Single(TextPresentationCatalog.For(view).Rows).Line.Tokens.Length);
    }

    [Fact]
    public async Task 缓存管线与内部排版后端提供一致的连字写入目标()
    {
        var snapshot = LigatureSnapshot(await ClusterExit());
        using var renderer = new SkiaRenderPipeline();
        var cached = new CachedRenderPipeline(renderer);
        var view = TextPresentationCatalog.Measure(snapshot, cached, default);
        var row = Assert.Single(TextPresentationCatalog.For(view).Rows);
        var frame = cached.GetSceneFrame(snapshot, 300_000);
        Assert.Equal(["o", "ffi", "c", "e"], row.Line.Tokens.Select(unit => unit.Text));
        Assert.Equal(row.Line.Tokens.Select(unit => unit.Id),
            frame.TokenGeometries.Select(geometry => geometry.WithRuby.TokenId.Value));
    }

    [Fact]
    public async Task 字幕会话先合并真实连字再分配独立写入目标且保持原始快照()
    {
        var snapshot = LigatureSnapshot(await ClusterExit());
        using var geometry = new SkiaSceneGeometry();
        var view = TextPresentationCatalog.Measure(snapshot, geometry, default);
        var projected = Assert.Single(TextPresentationCatalog.For(view).Rows);
        Assert.Equal(["o", "ffi", "c", "e"], projected.Line.Tokens.Select(t => t.Text));
        Assert.Equal(6, Assert.Single(TextPresentationCatalog.For(snapshot).Rows).Line.Tokens.Length);
        var frame = geometry.GetSceneFrame(view, 300_000);
        var shaped = geometry.GetRichTextLayout(projected).Shaped;
        var originX = (float)Assert.Single(frame.Lines).Geometry!.OriginX;
        int start = 0;
        Assert.Equal(projected.Line.Tokens.Length, frame.TokenGeometries.Length);
        for (int i = 0; i < frame.TokenGeometries.Length; i++)
        {
            var token = frame.TokenGeometries[i];
            Assert.True(token.BaseGeometry.CanTransformIndependently);
            int end = start + projected.Line.Tokens[i].Text.Length;
            var span = SkiaSceneGeometry.ResolveTokenWipeSpan(shaped, start, end);
            Assert.Equal(originX + span.InkLeft, token.ProgressPath!.StartX);
            Assert.Equal(originX + span.InkRight, token.ProgressPath.EndX);
            start = end;
        }
        Assert.Same(snapshot.Lyrics, view.Lyrics);
    }

    [Fact]
    public async Task 无歌词的展示行保留各片段样式和半开时段且启停效果不改变行目录()
    {
        var project = CaptionProject();
        var snapshot = ProjectSnapshot.FromProject(Attach(project, await ClusterExit(), "cluster-exit"));
        var plain = snapshot with { Effects = ProjectEffects.Empty };
        var rows = TextPresentationCatalog.For(snapshot).Rows;
        Assert.Equal(2, rows.Length);
        Assert.Empty(snapshot.Lyrics.AllLines);
        Assert.Empty(LyricSceneSampler.Sample(snapshot, 199_999));
        var scene = LyricSceneSampler.SampleFrame(snapshot, 200_000);
        Assert.Equal(2, scene.Lines.Length);
        Assert.Empty(LyricSceneSampler.Sample(snapshot, 1_000_000));
        Assert.Equal(rows.Select(row => row.BindingId), LyricSceneSampler.Sample(plain, 500_000).Select(row => row.BindingId));
        Assert.Contains(SceneDefinitionBuilder.Build(plain).Elements, node => node.Id == rows[0].ElementId);
        Assert.DoesNotContain(SceneDefinitionBuilder.BuildEditable(plain).Elements, node => node.Id == rows[0].ElementId);
        Assert.All(rows, row =>
        {
            Assert.Null(row.Branch.Lyric);
            Assert.Null(row.Line.Lyric);
            Assert.Null(row.Line.Time);
            Assert.All(row.Line.Tokens, token => Assert.Null(token.Lyric));
            Assert.All(row.Line.Tokens, token => Assert.Null(token.Time));
            var sample = Assert.Single(scene.Lines, line => line.BindingId == row.BindingId);
            Assert.True(sample.Frame.HasLine);
            Assert.Same(row.Line, sample.Frame.Content);
            Assert.Null(sample.Presentation);
            Assert.Equal("title", sample.ParentId);
            Assert.Equal(200_000L, sample.LoadStartUs);
            Assert.All(sample.Frame.Tokens, token => Assert.Equal(ProgressSource.Unavailable, token.Source));
            Assert.Equal(ProgressSource.Unavailable, sample.Frame.LineProgressSource);
            Assert.Contains(scene.Definition.Elements, element => element.Id == sample.ElementId && element.ParentId == "title");
        });
        var styles = StaticStyleProjection.LoadedSourceStyles(snapshot, scene);
        Assert.Equal([48f, 48f, 24f, 24f, 24f], rows[0].Line.Tokens.Select(token =>
            styles[new(new(token.Id), new(rows[0].BindingId))].FontSizePx));
    }

    [Fact]
    public async Task 跨片段扩展字素不拆分且行与元素身份不受片段划分影响()
    {
        var project = Attach(CaptionProject(), await ClusterExit(), "cluster-exit");
        var tree = project.LyricPresentation;
        var node = tree.FindNode("title")!;
        var first = node.TextBlock!.Rows[0];
        TextLinePresentation Row(params string[] parts)
        {
            var row = first with { Spans = [.. parts.Select((text, i) => new TextBlockSpan { Id = "s" + i, Text = text })] };
            var block = node.TextBlock with { Rows = [row] };
            return Assert.Single(TextPresentationCatalog.For(ProjectSnapshot.FromProject(project with
            {
                LyricPresentation = tree with { Nodes = tree.Nodes.Replace(node, node with { TextBlock = block }) },
            })).Rows);
        }
        var split = Row("a", "\u0301", "👩", "\u200d", "🔬");
        var whole = Row("a\u0301👩\u200d🔬");
        Assert.Equal(whole.BindingId, split.BindingId);
        Assert.Equal(["a\u0301", "👩\u200d🔬"], split.Line.Tokens.Select(token => token.Text));
        Assert.Equal(whole.Line.Tokens.Select(token => token.Id), split.Line.Tokens.Select(token => token.Id));
    }
}
