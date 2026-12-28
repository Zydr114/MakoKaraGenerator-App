using MakoKaraGenerator.Core.Projects;

namespace MakoKaraGenerator.Backend.Rendering.Tests;

public sealed class TextBlockSnapshotTests
{
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void Worker往返保留字段与文本排版且不修改歌词(bool packages)
    {
        var source = packages ? PackageSnapshotContractFixture.Create() : StaticSnapshotFixture.Create();
        var scene = source.LyricPresentation;
        SceneContainerDefinition group = new()
        {
            Id = "stack", Layout = new() { Kind = LyricContainerLayoutKind.Stack,
                Stack = new() { Direction = StackDirection.Horizontal, MainAlign = StackAlignment.End, PaddingPx = 3 } },
        };
        SceneContainerDefinition title = new()
        {
            Id = "block", ParentId = group.Id, TextBlock = new()
            {
                Layout = new() { GapPx = 18, CrossAlign = StackAlignment.Start },
                Timing = new() { Mode = TextBlockTimeMode.FullDuration, EndOffsetUs = -100 },
                StyleOverride = new() { FontWeight = 700 },
                Rows = [new() { Id = "row", HideWhenEmpty = true, SpaceAfterPx = 9, StyleOverride = new() { FontSizePx = 47 },
                    Spans = [new() { Id = "name", FieldId = "title", StyleOverride = new() { UnsungColor = RgbaColor.White } }] }],
            },
        };
        var snapshot = source with { LyricPresentation = scene with
            { SongFields = [new("title", "曲名", "测试")], Nodes = scene.Nodes.Add(group).Add(title) } };
        var restored = packages ? PackageProjectSnapshotCodec.Decode(PackageProjectSnapshotCodec.Encode(snapshot))
            : StaticProjectSnapshotCodec.Decode(StaticProjectSnapshotCodec.Encode(snapshot));
        Assert.Equal(snapshot.LyricPresentation, restored.LyricPresentation);
        Assert.Equal(source.Lyrics, restored.Lyrics);
    }
}
