using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Rendering;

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

        var first = Key(0, false);
        Assert.Equal(first, Key(999_999, false));
        var both = Key(1_000_000, false);
        var second = Key(2_000_000, false);
        var blank = Key(3_000_000, true);
        Assert.Equal(4, new[] { first, both, second, blank }.Distinct().Count());
    }
}
