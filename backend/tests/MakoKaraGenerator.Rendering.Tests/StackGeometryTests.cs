using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Validation;

namespace MakoKaraGenerator.Rendering.Tests;

public sealed class StackGeometryTests
{
    private static SceneContainerDefinition Parent(StackDirection direction = StackDirection.Vertical) => new()
    {
        Id = "group",
        Layout = new() { Kind = LyricContainerLayoutKind.Stack, Stack = new()
        {
            Direction = direction, CrossAlign = StackAlignment.End, MainAlign = StackAlignment.Start, GapPx = 12, PaddingPx = 8,
        } },
    };
    private static SceneContainerDefinition Child(string id, double w, double h) => new()
    {
        Id = id, ParentId = "group", ReferenceRect = new(w, h),
        Placement = ScenePlacement.Create(new(.12, .4), ScenePlacementAnchor.TopLeft),
    };

    [Theory]
    [InlineData(StackDirection.Vertical, 742, 8, 492, 120)]
    [InlineData(StackDirection.Horizontal, 8, 292, 270, 192)]
    public void 横纵堆叠按树序使用子框尺寸且先声明子项也可解析(StackDirection direction, int x1, int y1, int x2, int y2)
    {
        var first = Child("a", .25, .25) with { TextBlock = new() };
        var second = Child("b", .5, .5);
        var parent = Parent(direction);
        var nodes = SceneTreeGeometryResolver.Resolve([first, parent, second], 1000, 400);
        Assert.Equal(new(x1, y1), nodes["a"].Pivot);
        Assert.Equal(new(x2, y2), nodes["b"].Pivot);
        var reversed = SceneTreeGeometryResolver.Resolve([parent, second, first], 1000, 400);
        Assert.NotEqual(nodes["a"].Pivot, reversed["a"].Pivot);
        var free = SceneTreeGeometryResolver.Resolve([first, parent with { Layout = null }, second], 1000, 400);
        Assert.Equal(new(120, 160), free["a"].Pivot);
    }

    [Fact]
    public void 嵌套组按旋转缩放后的外接矩形居中且保留子项枢轴()
    {
        var parent = Parent() with { Placement = ScenePlacement.Create(new(.75, .25), rotationDegrees: -15, scale: .6) };
        var child = Child("child", .2, .25) with
        {
            Layout = new() { Kind = LyricContainerLayoutKind.Stack, Stack = new() },
            Placement = ScenePlacement.Create(new(0, 0), ScenePlacementAnchor.BottomRight, 90, .5),
        };
        var inner = Child("inner", .5, .5) with { ParentId = child.Id };
        var next = Child("next", .2, .25);
        var geometry = SceneTreeGeometryResolver.Resolve([parent, child, inner, next], 1000, 400);
        var basis = geometry["group"].WorldMatrix;
        // 旋转并缩放后宽 50 高 100，右边距 8，顶部 8。原右下角位于外接框左下。
        Check(geometry["child"].Pivot, 942, 108);
        Check(geometry["inner"].WorldMatrix.Map(new(50, 25)), 967, 58);
        Check(geometry["next"].Pivot, 792, 120);
        void Check(CanvasPoint world, int x, int y)
        {
            var actual = basis.Unmap(world);
            Assert.Equal(x, actual.X, 8);
            Assert.Equal(y, actual.Y, 8);
        }
    }

    [Fact]
    public void 歌词调度与文本块使用相同堆叠空间且互不占用时间()
    {
        var lyrics = LyricsDocument.Create([LyricLine.Create("v", "正文", new(500_000, 1_500_000), TimingStatus.Edited)]);
        var project = Project.Create("测试", new() { CanvasWidth = 1000, CanvasHeight = 400, OutputDurationUs = 2_000_000 }, lyrics);
        var tree = project.LyricPresentation;
        var program = tree.Programs.Single();
        var title = Child("title", .25, .25) with { TextBlock = new()
        {
            Rows = [new() { Id = "r", Spans = [new() { Id = "text", Text = "曲名" }] }],
        } };
        tree = tree with { Nodes = [Parent(), title, Child(program.RootContainerId, .5, .5), tree.FindNode(program.DefaultContainerId)!] };
        project = project with { LyricPresentation = tree };
        Assert.False(PresentationValidator.Validate(project).HasErrors);
        var source = ProjectSnapshot.FromProject(project);
        var before = LyricSceneSampler.SampleFrame(source, 499_999);
        var after = LyricSceneSampler.SampleFrame(source, 500_000);
        var caption = Assert.Single(before.Lines);
        Assert.Equal(title.Id, caption.ParentId);
        Assert.Null(caption.Content.Lyric);
        Assert.Equal("曲名", caption.Content.Text);
        var line = Assert.Single(after.Lines);
        Assert.NotNull(line.Content.Lyric);
        var group = SceneTreeGeometryResolver.Resolve(tree.Nodes, 1000, 400);
        Assert.Equal(group[program.DefaultContainerId].WorldMatrix, line.ContainerMatrix);
        Assert.Equal(new(492, 120), line.ContainerMatrix.Map(new(0, 0)));
        var block = Assert.Single(TextBlockSchedule.For(source));
        Assert.Equal(group[title.Id], block.Reference);
        Assert.True(block.Range.IsVisible(before.TimeUs));
        Assert.False(block.Range.IsVisible(after.TimeUs));
    }
}
