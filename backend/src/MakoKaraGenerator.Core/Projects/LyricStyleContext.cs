using MakoKaraGenerator.Core.Lyrics;

namespace MakoKaraGenerator.Core.Projects;

/// <summary>按分支的实际片段及显示计划定位样式目标。批量校验共用同一份计划。</summary>
public sealed class LyricStyleContext
{
    private readonly LyricPresentationDefinition _tree;
    private readonly LyricDisplayProgram _program;
    private readonly Dictionary<string, LyricDisplayClip> _clips;
    private readonly Dictionary<string, int> _slots;

    /// <summary>索引行的实际装载位置，未排入槽位的行使用容器。</summary>
    public LyricStyleContext(LyricPresentationDefinition tree, LyricBranch branch, LyricDisplayProgram program)
    {
        _tree = tree;
        _program = program;
        _clips = program.Clips.SelectMany(clip => clip.LineIds.Select(id => (id, clip)))
            .ToDictionary(pair => pair.id, pair => pair.clip, StringComparer.Ordinal);
        var policy = program.AnimationPolicy ?? (branch.Role == LyricBranchRole.Primary
            ? LyricBranchAnimationPolicy.Karaoke : LyricBranchAnimationPolicy.Static);
        _slots = branch.TimingMode == LyricBranchTimingMode.Independent && policy == LyricBranchAnimationPolicy.Karaoke
            ? LyricDisplayScheduleBuilder.Build(branch, program, tree).Where(item => item.SlotIndex >= 0)
                .ToDictionary(item => item.Line.Id, item => item.SlotIndex, StringComparer.Ordinal) : [];
    }

    /// <summary>返回真实装载的片段、容器及槽位（自由布局时为容器本身）。</summary>
    public (LyricDisplayClip? Clip, string ContainerId, string NodeId) Locate(string lineId)
    {
        var clip = _clips.GetValueOrDefault(lineId);
        var container = clip?.ContainerId ?? _program.DefaultContainerId;
        if (!_slots.TryGetValue(lineId, out int slot)) return (clip, container, container);
        var layout = _tree.FindNode(container)?.Layout;
        if (layout is null || slot >= layout.SlotIds.Length) throw new ArgumentException("该行实际槽位已失效。");
        return (clip, container, layout.SlotIds[slot]);
    }

    /// <summary>稳定的实际歌词文本节点 ID。</summary>
    public static string TextNodeId(string branchId, string lineId) =>
        "branch/" + Uri.EscapeDataString(branchId) + "/display/text/" + Uri.EscapeDataString(lineId);

    /// <summary>按根到目标顺序返回持久节点路径，拒绝失效父链。</summary>
    public static List<string> NodePath(LyricPresentationDefinition tree, string nodeId)
    {
        List<string> path = [];
        HashSet<string> visited = new(StringComparer.Ordinal);
        for (string? id = nodeId; id is not null;)
        {
            if (!visited.Add(id) || tree.FindNode(id) is not { } node) throw new ArgumentException("样式节点父链循环或失效。");
            path.Add(id);
            id = node.ParentId;
        }
        path.Reverse();
        return path;
    }
}
