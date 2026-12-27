using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Persistence;
using MakoKaraGenerator.Core.Projects;

namespace MakoKaraGenerator.Application.Tests;

public sealed class BasicLayoutAlignmentTests
{
    private static readonly BasicLayoutNames Names = new("双行", ["左", "右"], "所选", "保留");
    private static readonly LyricLocalTransform Manual = new()
    {
        OffsetXRatio = .12, OffsetYRatio = -.03, RotationDegrees = 12, Scale = 1.2,
    };

    [Theory]
    [InlineData(.05, .275)]
    [InlineData(.30, .15)]
    [InlineData(.599, .0005)]
    [InlineData(.60, 0)]
    [InlineData(.85, 0)]
    public async Task 双中心在长句临界值连续回到两端且重复套用不累加(double width, double offset)
    {
        var source = SetManual(ExclusiveDisplayFixture.Create(), "line-0");
        var candidate = await Apply(source, null, true, Widths(width));
        var tree = candidate.LyricPresentation;
        var upper = tree.FindLine("line-0")!.LocalTransform!;
        Assert.Equal(offset, upper.OffsetXRatio, 12);
        Assert.Equal(Manual with { OffsetXRatio = upper.OffsetXRatio }, upper);
        if (offset == 0) Assert.Null(tree.FindLine("line-1"));
        else Assert.Equal(-offset, tree.FindLine("line-1")!.LocalTransform!.OffsetXRatio, 12);
        Assert.Same(candidate, await Apply(candidate, null, true, Widths(width)));
        Assert.Same(candidate, await Apply(candidate, null, null, null));

        using TemporaryDirectory directory = new();
        ProjectStore.Save(candidate, directory.Path);
        var restored = ProjectStore.Load(directory.Path).Project!;
        Assert.Equal(tree, restored.LyricPresentation);
        Assert.Same(restored, await Apply(restored, null, true, Widths(width)));
    }

    [Fact]
    public async Task 跨片段重算使用候选调度且选区外的单句保持不变()
    {
        var source = await Apply(ExclusiveDisplayFixture.Create(), null, false, null);
        source = SetManual(SetManual(source, "line-0"), "line-2");
        var selected = new[] { "line-1", "line-2", "line-3" };
        int calls = 0;
        var result = await Apply(source, selected, true, (project, branch, ids, _) =>
        {
            calls++;
            Assert.Same(source, project);
            Assert.Equal("primary", branch);
            Assert.Equal(selected, ids);
            return Task.FromResult<IReadOnlyDictionary<string, double>?>(new Dictionary<string, double>
            {
                ["line-3"] = .30, ["line-2"] = .10, ["line-1"] = .20,
            });
        });

        Assert.Equal(1, calls);
        var tree = result.LyricPresentation;
        Assert.Equal(source.LyricPresentation.Nodes, tree.Nodes);
        Assert.Equal(source.LyricPresentation.Programs, tree.Programs);
        Assert.Equal(Manual, tree.FindLine("line-0")!.LocalTransform);
        // 第一句已在下槽，片段与下一默认段均从上槽开始。
        Assert.Equal(-.20, tree.FindLine("line-1")!.LocalTransform!.OffsetXRatio, 12);
        Assert.Equal(Manual with { OffsetXRatio = .25 }, tree.FindLine("line-2")!.LocalTransform);
        Assert.Equal(.15, tree.FindLine("line-3")!.LocalTransform!.OffsetXRatio, 12);
        Assert.Null(tree.FindLine("line-4"));
        var reset = await Apply(result, selected, false, null);
        Assert.Equal(Manual with { OffsetXRatio = 0 }, reset.LyricPresentation.FindLine("line-2")!.LocalTransform);
        Assert.Equal(Manual, reset.LyricPresentation.FindLine("line-0")!.LocalTransform);
        Assert.Same(reset, await Apply(reset, selected, false, null));
    }

    [Fact]
    public async Task 间奏后从上槽重新对齐且重算不覆盖自定义调度()
    {
        var lyrics = LyricsDocument.Create([
            LyricLine.Create("a", "A", new(0, 2_000_000), TimingStatus.Edited),
            LyricLine.Create("b", "B", new(10_000_000, 12_000_000), TimingStatus.Edited),
            LyricLine.Create("c", "C", new(12_000_000, 14_000_000), TimingStatus.Edited)]);
        var source = await Apply(Project.Create("段落", lyrics: lyrics), null, true, Widths(.20));
        var tree = source.LyricPresentation;
        Assert.Equal(.20, tree.FindLine("a")!.LocalTransform!.OffsetXRatio, 12);
        Assert.Equal(.20, tree.FindLine("b")!.LocalTransform!.OffsetXRatio, 12);
        Assert.Equal(-.20, tree.FindLine("c")!.LocalTransform!.OffsetXRatio, 12);
        var program = tree.FindProgram("primary")!;
        var container = tree.FindNode(program.DefaultContainerId)!;
        var schedule = container.Layout!.SlotAnimation!;
        Assert.Equal(SlotRetentionPolicy.UntilSlotReplacement, schedule.RetentionPolicy);
        var custom = container with { Layout = container.Layout with
            { SlotAnimation = schedule with { RetentionPolicy = SlotRetentionPolicy.UntilLineEnd, RevealProgress = .75 } } };
        var adjusted = source with { LyricPresentation = tree with
            { Nodes = tree.Nodes.Replace(container, custom), Programs = [program with { Paragraphs = null }] } };
        var result = await Apply(adjusted, null, true, Widths(.20));
        Assert.Equal(adjusted.LyricPresentation.Nodes, result.LyricPresentation.Nodes);
        Assert.Equal(adjusted.LyricPresentation.Programs, result.LyricPresentation.Programs);
        Assert.Equal(-.20, result.LyricPresentation.FindLine("b")!.LocalTransform!.OffsetXRatio, 12);
    }

    [Fact]
    public async Task 未打轴行只有显式关闭才清除水平微调()
    {
        var seed = ExclusiveDisplayFixture.Create();
        var source = SetManual(Project.Create("未打轴", seed.Composition,
            LyricsDocument.Create([LyricLine.Create("one", "歌词")])), "one");
        var smart = await Apply(source, null, true, null);
        Assert.Equal(Manual, smart.LyricPresentation.FindLine("one")!.LocalTransform);
        var reset = await Apply(smart, null, false, null);
        Assert.Equal(Manual with { OffsetXRatio = 0 }, reset.LyricPresentation.FindLine("one")!.LocalTransform);
    }

    [Fact]
    public async Task 无法测量或回执缺行时连同新容器一起回滚()
    {
        var source = ExclusiveDisplayFixture.Create();
        foreach (var measure in new MeasureSlotLineWidths?[] { null, Widths(double.NaN), Widths(-1),
            (_, _, _, _) => Task.FromResult<IReadOnlyDictionary<string, double>?>(new Dictionary<string, double>()) })
        {
            var (preview, error) = await BasicLayoutOperation.PreviewAsync(source, "primary",
                BasicLayoutPreset.KaraokeDouble, ["line-1"], Names, true, measure);
            Assert.Equal(BasicLayoutErrorCode.MeasurementFailed, error?.Code);
            Assert.Same(source, preview.Result);
            Assert.Empty(preview.NewClipIds);
        }
    }

    [Fact]
    public async Task 旧工程的槽位在主动重新套用后才换成新坐标()
    {
        var source = await Apply(ExclusiveDisplayFixture.Create(), null, null, null);
        var tree = source.LyricPresentation;
        string container = tree.FindProgram("primary")!.DefaultContainerId;
        var slots = tree.FindNode(container)!.Layout!.SlotIds;
        var nodes = tree.Nodes.ToBuilder();
        for (int i = 0; i < slots.Length; i++)
        {
            var slot = tree.FindNode(slots[i])!;
            nodes[nodes.IndexOf(slot)] = slot with { Placement = slot.Placement with
                { Position = new(slot.Placement.Position.X, i == 0 ? .60 : .80) } };
        }
        var old = source with { LyricPresentation = tree with { Nodes = nodes.ToImmutable() } };
        using TemporaryDirectory directory = new();
        ProjectStore.Save(old, directory.Path);
        var loaded = ProjectStore.Load(directory.Path).Project!;
        Assert.Equal(old.LyricPresentation, loaded.LyricPresentation);
        Assert.Null(BasicLayoutOperation.Recognize(loaded.LyricPresentation, container));
        var fresh = (await Apply(loaded, null, true, Widths(.20))).LyricPresentation;
        Assert.Equal(BasicLayoutPreset.KaraokeDouble,
            BasicLayoutOperation.Recognize(fresh, fresh.FindProgram("primary")!.DefaultContainerId));
        Assert.Equal(.60, fresh.FindNode(slots[0])!.Placement.Position.Y);
    }

    private static Project SetManual(Project project, string id)
    {
        Assert.True(SceneTreeEditor.TrySetLocalTransform(project, "primary", id, Manual, out var result, out var report),
            report.ToSummary());
        return result;
    }

    private static MeasureSlotLineWidths Widths(double width) => (project, branch, ids, _) =>
    {
        var tree = project.LyricPresentation;
        var program = tree.FindProgram(branch)!;
        foreach (var id in ids)
        {
            var clip = program.Clips.FirstOrDefault(item => item.LineIds.Contains(id));
            Assert.Equal(BasicLayoutPreset.KaraokeDouble, BasicLayoutOperation.Recognize(tree, clip?.ContainerId ?? program.DefaultContainerId));
        }
        return Task.FromResult<IReadOnlyDictionary<string, double>?>(ids.ToDictionary(id => id, _ => width));
    };

    private static async Task<Project> Apply(Project project, string[]? scope, bool? smart, MeasureSlotLineWidths? measure)
    {
        var (preview, error) = await BasicLayoutOperation.PreviewAsync(project, "primary",
            BasicLayoutPreset.KaraokeDouble, scope, Names, smart, measure);
        Assert.Null(error);
        return preview.Result;
    }
}
