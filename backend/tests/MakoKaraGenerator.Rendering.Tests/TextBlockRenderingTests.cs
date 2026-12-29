using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Rendering.Skia;

namespace MakoKaraGenerator.Rendering.Tests;

public sealed class TextBlockRenderingTests
{
    private static readonly RgbaColor Red = new(255, 0, 0), Green = new(0, 255, 0), Blue = new(0, 0, 255);

    private static SceneTextBlock Example() => new()
    {
        Timing = new() { Mode = TextBlockTimeMode.FullDuration },
        Layout = new() { MainAlign = StackAlignment.Start, CrossAlign = StackAlignment.Start, PaddingPx = 18, GapPx = 10 },
        Rows =
        [
            new() { Id = "title", SpaceAfterPx = 6, Spans = [new() { Id = "value", FieldId = "title" }] },
            new() { Id = "hidden", SpaceAfterPx = 80, Spans =
                [new() { Id = "label", Text = "NO" }, new() { Id = "value", FieldId = "empty" }] },
            new() { Id = "credits", StyleOverride = new() { UnsungColor = Green }, Spans =
                [new() { Id = "label", Text = "HH" }, new() { Id = "name", FieldId = "artist",
                    StyleOverride = new() { FontSizePx = 24, UnsungColor = Blue, IsBold = true } }] },
        ],
    };

    private static ProjectSnapshot Snapshot(SceneTextBlock block, string title = "HHHHHH", LyricStyleOverride? style = null)
    {
        var project = Project.Create("文字", new() { CanvasWidth = 640, CanvasHeight = 360, OutputDurationUs = 10_000_000 });
        var tree = project.LyricPresentation;
        return ProjectSnapshot.FromProject(project with
        {
            LyricPresentation = tree with
            {
                SongFields = [new("title", "歌名", title), new("artist", "歌手", "HH"), new("empty", "作曲", "")],
                Nodes = [.. tree.Nodes, new() { Id = "block", TextBlock = block,
                    StyleOverride = style ?? new() { FontSizePx = 48, UnsungColor = Red } }],
            },
        });
    }

    private static RenderRequest Request(ProjectSnapshot snapshot, long timeUs = 0)
        => RenderRequest.At(snapshot, timeUs) with { TransparentBackground = true };

    private readonly record struct Bounds(int Left, int Top, int Right, int Bottom);

    private static Bounds Ink(RenderFrame frame, int channel)
    {
        var pixels = frame.PixelMemory.Span;
        int left = frame.Width, top = frame.Height, right = -1, bottom = -1;
        for (int y = 0; y < frame.Height; y++)
        for (int x = 0; x < frame.Width; x++)
        {
            int index = y * frame.Stride + x * 4;
            if (pixels[index + channel] < 128) continue;
            left = Math.Min(left, x); right = Math.Max(right, x);
            top = Math.Min(top, y); bottom = Math.Max(bottom, y);
        }
        Assert.True(right >= left && bottom >= top, $"通道 {channel} 没有可见文字。");
        return new(left, top, right + 1, bottom + 1);
    }

    [Fact]
    public void 节点透明度为零时各行和片段在透明画布上没有墨迹()
    {
        using var pipeline = new SkiaRenderPipeline();
        using var frame = pipeline.Render(Request(Snapshot(Example(), style: new() { Opacity = 0 })));
        Assert.False(frame.PixelMemory.Span.ContainsAnyExcept((byte)0));
    }

    [Fact]
    public void 同排版跨颜色共享整形且字号改变时保留全行索引()
    {
        using var geometry = new SkiaSceneGeometry();
        var block = Example() with { Rows = [new() { Id = "r", Spans = [
            new() { Id = "left", Text = "A" },
            new() { Id = "right", Text = "V", StyleOverride = new() { UnsungColor = Green } },
            new() { Id = "name", Text = "H", StyleOverride = new() { FontSizePx = 23 } },
        ] }] };
        var snapshot = Snapshot(block);
        var schedule = Assert.Single(TextBlockSchedule.For(snapshot));
        var row = Assert.Single(geometry.GetBlockLayout(schedule).Rows);
        Assert.Equal(3, row.Runs.Length);
        var left = row.Runs[0];
        var right = row.Runs[1];
        var name = row.Runs[2];
        Assert.Same(left.Shaped, right.Shaped);
        var lyric = LyricLine.Create("line", "AV", new(0, 1_000_000), TimingStatus.Edited);
        Assert.Same(left.Shaped, geometry.GetLineLayout(lyric, left.Style).Run.Shaped);
        Assert.Equal(0, Assert.Single(left.DrawUnitIndices));
        Assert.Equal(1, Assert.Single(right.DrawUnitIndices));
        Assert.Equal(2, name.Run.SourceRange(0).Start);
        Assert.Equal(2, name.Run.DrawUnitStart);
        Assert.Equal(23, name.Options.FontSizePx);
        Assert.Equal(left.Shaped.Width + left.Options.LetterSpacingPx, name.OffsetX);
        using var pipeline = new SkiaRenderPipeline();
        using var frame = pipeline.Render(Request(snapshot));
        Assert.True(Ink(frame, 1).Left > Ink(frame, 2).Left);
    }

    [Fact]
    public void 混排行按整形区间组装且保留空白与每个字簇的真实字号()
    {
        using var geometry = new SkiaSceneGeometry();
        var block = Example() with { Rows = [new() { Id = "r", Spans = [
            new() { Id = "base", Text = "a" },
            new() { Id = "mark", Text = "\u0301V", StyleOverride = new() { UnsungColor = Green } },
            new() { Id = "pad", Text = " ", StyleOverride = new() { FontSizePx = 13 } },
            new() { Id = "name", Text = "HH", StyleOverride = new() { FontSizePx = 23 } },
        ] }] };
        var row = Assert.Single(geometry.GetBlockLayout(Assert.Single(TextBlockSchedule.For(Snapshot(block)))).Rows);
        Assert.Equal(3, row.ShapeRuns.Length);
        var layout = SkiaSceneGeometry.LineLayout.Compose(row.ShapeRuns);
        Assert.Equal("a\u0301V HH", layout.Shaped.Text);
        Assert.Equal(row.ShapeRuns.Sum(run => run.Shaped.DrawUnits.Length), layout.Shaped.DrawUnits.Length);
        var seen = 0;
        foreach (var run in row.ShapeRuns)
        {
            Assert.Equal(seen, run.DrawUnitStart);
            foreach (var unit in run.Shaped.DrawUnits)
            {
                Assert.Same(run.Options, layout.OptionsAt(seen));
                var actual = layout.Shaped.DrawUnits[seen++];
                Assert.Equal(unit.Utf16Start + run.Utf16Start, actual.Utf16Start);
                Assert.Equal(unit.X + run.OffsetX, actual.X);
                Assert.Equal(unit.Glyphs.Length, actual.Glyphs.Length);
                foreach (var (source, glyph) in unit.Glyphs.Zip(actual.Glyphs))
                {
                    Assert.Equal(source.GlyphId, glyph.GlyphId);
                    Assert.Equal(source.X + run.OffsetX, glyph.X);
                    Assert.Equal(source.InkBounds?.Left + run.OffsetX, glyph.InkBounds?.Left);
                }
            }
        }
        Assert.Equal(4, layout.Shaped.DrawUnits[^2].Utf16Start);
        Assert.Equal(23, layout.OptionsAt(seen - 1).FontSizePx);
    }

    [Fact]
    public void 组合音标跨字号边界不会被拆成独立字形()
    {
        using var geometry = new SkiaSceneGeometry();
        var block = Example() with { Rows = [new() { Id = "r", Spans = [
            new() { Id = "left", Text = "a" },
            new() { Id = "right", Text = "\u0301B", StyleOverride = new() { FontSizePx = 24 } },
        ] }] };
        var row = Assert.Single(geometry.GetBlockLayout(Assert.Single(TextBlockSchedule.For(Snapshot(block)))).Rows);
        Assert.Equal("a\u0301", row.Runs[0].Shaped.Text);
        Assert.Equal("B", row.Runs[1].Shaped.Text);
        Assert.Equal(2, row.Runs[1].Run.Utf16Start);
    }

    [Theory]
    [InlineData(StackAlignment.Start)]
    [InlineData(StackAlignment.Center)]
    [InlineData(StackAlignment.End)]
    public void 片段与行继承样式并按整行对齐_隐藏空字段后只保留相邻行间距(StackAlignment alignment)
    {
        using var pipeline = new SkiaRenderPipeline();
        var block = Example();
        block = block with { Layout = block.Layout with { CrossAlign = alignment } };
        using var frame = pipeline.Render(Request(Snapshot(block)));
        var title = Ink(frame, 2); var label = Ink(frame, 1); var artist = Ink(frame, 0);
        Assert.InRange(title.Top, 19, 21); // 内边距 18 + 引擎保留的 2px 装饰余量。
        Assert.InRange(label.Top - title.Bottom, 18, 22); // 基础行距 10 + 段后 6 + 两侧各 2。
        Assert.True(artist.Left > label.Right);
        Assert.InRange(Math.Abs(artist.Bottom - label.Bottom), 0, 2);
        Assert.True(artist.Bottom - artist.Top < label.Bottom - label.Top);
        switch (alignment)
        {
            case StackAlignment.Start:
                Assert.InRange(label.Left, 19, 21); Assert.InRange(title.Left, 19, 21);
                break;
            case StackAlignment.Center:
                Assert.InRange(label.Left + artist.Right, 638, 642); Assert.InRange(title.Left + title.Right, 638, 642);
                break;
            case StackAlignment.End:
                Assert.InRange(artist.Right, 619, 621); Assert.InRange(title.Right, 619, 621);
                break;
        }
    }

    [Fact]
    public void 片头按主歌词采样且布局参考在时段外仍可编辑()
    {
        using var pipeline = new SkiaRenderPipeline();
        var block = Example() with { Timing = new() { Mode = TextBlockTimeMode.BeforeFirstSung, EndOffsetUs = -500_000 } };
        var snapshot = Snapshot(block);
        using var missing = pipeline.MeasureAndRender(Request(snapshot), false);
        Assert.False(missing.Scene.Elements.Single(element => element.Id == "block").IsVisible);
        Assert.False(missing.Frame.PixelMemory.Span.ContainsAnyExcept((byte)0));
        var source = snapshot with { Lyrics = LyricsDocument.Create([LyricLine.Create("line", "Hello", new(2_000_000, 4_000_000), TimingStatus.Edited)]) };
        using var before = pipeline.MeasureAndRender(Request(source, 1_499_999), false);
        Assert.Equal(2, before.Scene.Lines.Length);
        Assert.All(before.Scene.Lines, row =>
        {
            Assert.Equal("block", row.ParentId);
            Assert.Null(row.Content.Lyric);
        });
        var element = before.Scene.Elements.Single(item => item.Id == "block");
        Assert.True(element.IsVisible);
        Assert.Equal(before.Scene.Lines.SelectMany(row => row.Geometry!.Corners()), element.WorldCorners);
        Assert.Equal(before.Scene.LineGeometries.SelectMany(line => line.BaseGeometry.WorldInkCorners),
            before.Scene.GroupGeometries.Single(group => group.Target.NodeId.Value == "block").WorldInkCorners);
        Assert.True(before.Frame.PixelMemory.Span.ContainsAnyExcept((byte)0));
        using var after = pipeline.MeasureAndRender(Request(source, 1_500_000), false);
        Assert.False(after.Frame.PixelMemory.Span.ContainsAnyExcept((byte)0));
        using var reference = pipeline.MeasureAndRender(Request(source, 5_000_000), true);
        Assert.True(reference.Scene.Elements.Single(item => item.Id == "block").IsVisible);
        Assert.InRange(Ink(reference.Frame, 2).Top, 19, 21);
    }

    [Fact]
    public void 长标题按固定参考框等比缩小且缩略预览和准备帧共享测量()
    {
        using var pipeline = new SkiaRenderPipeline();
        var block = Example();
        var snapshot = Snapshot(block with { Layout = new() }, new string('H', 32));
        var tree = snapshot.LyricPresentation;
        var node = tree.Nodes[^1] with { ReferenceRect = new(.5, .5), Placement = ScenePlacement.Create(new(.1, .2), ScenePlacementAnchor.TopLeft) };
        snapshot = snapshot with { LyricPresentation = tree with { Nodes = tree.Nodes.SetItem(tree.Nodes.Length - 1, node) } };
        var request = Request(snapshot);
        using var native = pipeline.MeasureAndRender(request, false);
        var ink = Ink(native.Frame, 2);
        Assert.InRange(ink.Left, 63, 66);
        Assert.InRange(ink.Right, 382, 385);
        using var preview = pipeline.Render(request with { Target = new() { PixelWidth = 320, PixelHeight = 180 } });
        var reduced = Ink(preview, 2);
        Assert.InRange(Math.Abs(reduced.Left * 2 - ink.Left), 0, 3);
        Assert.InRange(Math.Abs(reduced.Top * 2 - ink.Top), 0, 3);
        var prepared = new PreparedRenderFrame(snapshot, 0, Scripting.OutputMode.Transparent, request.ResolveTarget(), native.Scene, []);
        using var result = pipeline.MeasureAndRender(request with { PreparedFrame = prepared }, false);
        Assert.True(native.Frame.PixelMemory.Span.SequenceEqual(result.Frame.PixelMemory.Span));
        Assert.True(native.Scene.Elements.Single(item => item.Id == "block").WorldCorners.AsSpan().SequenceEqual(
            result.Scene.Elements.Single(item => item.Id == "block").WorldCorners.AsSpan()));
    }

    [Theory]
    [InlineData(StackDirection.Horizontal)]
    [InlineData(StackDirection.Vertical)]
    public void 堆叠组按参考框排列文本块和子组_隐藏兄弟块不影响其余位置(StackDirection direction)
    {
        using var pipeline = new SkiaRenderPipeline();
        var block = Example() with { Layout = new(), Rows = [new() { Id = "row", Spans = [new() { Id = "span", Text = "H" }] }] };
        var snapshot = Snapshot(block);
        var tree = snapshot.LyricPresentation;
        var group = new SceneContainerDefinition
        {
            Id = "stack", Layout = new() { Kind = LyricContainerLayoutKind.Stack, Stack = new() { Direction = direction, GapPx = 20 } },
        };
        var child = new SceneContainerDefinition { Id = "child", ParentId = group.Id, ReferenceRect = new(.25, .25) };
        var first = tree.Nodes[^1] with { ParentId = group.Id, ReferenceRect = child.ReferenceRect,
            TextBlock = block with { Timing = new() { Mode = TextBlockTimeMode.Custom, EndUs = 1_000_000 } } };
        var second = new SceneContainerDefinition { Id = "second", ParentId = child.Id,
            TextBlock = block, StyleOverride = new() { FontSizePx = 48, UnsungColor = Blue } };
        snapshot = snapshot with { LyricPresentation = tree with
            { Nodes = [.. tree.Nodes.RemoveAt(tree.Nodes.Length - 1), group, first, child, second] } };
        using var before = pipeline.MeasureAndRender(Request(snapshot), false);
        using var after = pipeline.MeasureAndRender(Request(snapshot, 1_000_000), false);
        var a = Ink(before.Frame, 2);
        var b = Ink(before.Frame, 0);
        Assert.Equal(direction == StackDirection.Horizontal ? 180 : 0, b.Left - a.Left);
        Assert.Equal(direction == StackDirection.Vertical ? 110 : 0, b.Top - a.Top);
        Assert.Equal(b, Ink(after.Frame, 0));
        Assert.Equal(8, before.Scene.Elements.Single(item => item.Id == group.Id).WorldCorners.Length);
        Assert.Equal(4, after.Scene.Elements.Single(item => item.Id == group.Id).WorldCorners.Length);
    }

    [Fact]
    public void 整行渐变与多重描边阴影辉光均参与静态合成()
    {
        using var pipeline = new SkiaRenderPipeline();
        var gradient = GradientSpec.Create([new(0, Red), new(.5, Red), new(.5, Blue), new(1, Blue)],
            coordinateSpace: GradientCoordinateSpace.Line);
        LyricStyleOverride style = new() { FontSizePx = 60, UnsungGradientSpec = OptionalValue.Set<GradientSpec?>(gradient) };
        var block = Example() with
        {
            Layout = new(),
            Rows = [new() { Id = "row", Spans = [new() { Id = "label", Text = "HH" },
                new() { Id = "name", Text = "HH", StyleOverride = new() { IsBold = true } }] }],
        };
        using var plain = pipeline.Render(Request(Snapshot(block, style: style)));
        Assert.True(Ink(plain, 2).Right <= Ink(plain, 0).Left + 1);
        var outlined = style with
            { UnsungStrokes = [StrokeSpec.Create(Green, 2), StrokeSpec.Create(RgbaColor.White, 3)] };
        var shadowed = outlined with
            { ShadowSpec = OptionalValue.Set<ShadowSpec?>(ShadowSpec.Create(Green, distancePx: 6, blurRadiusPx: 2)) };
        var glowing = shadowed with
            { Glow = OptionalValue.Set<GlowSpecOverride?>(new() { Color = Red, BlurRadiusPx = 4, SpreadPx = 2 }) };
        using var withStroke = pipeline.Render(Request(Snapshot(block, style: outlined)));
        using var withShadow = pipeline.Render(Request(Snapshot(block, style: shadowed)));
        using var withGlow = pipeline.Render(Request(Snapshot(block, style: glowing)));
        Assert.False(plain.PixelMemory.Span.SequenceEqual(withStroke.PixelMemory.Span));
        Assert.False(withStroke.PixelMemory.Span.SequenceEqual(withShadow.PixelMemory.Span));
        Assert.False(withShadow.PixelMemory.Span.SequenceEqual(withGlow.PixelMemory.Span));
    }
}
