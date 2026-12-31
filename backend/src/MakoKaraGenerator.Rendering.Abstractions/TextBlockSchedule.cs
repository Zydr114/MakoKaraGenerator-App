using System.Collections.Immutable;
using System.Runtime.CompilerServices;
using MakoKaraGenerator.Core.Projects;

namespace MakoKaraGenerator.Rendering;

/// <summary>一个独立的文本块。绑定后的文字、时间和参考框只属于当前快照，不生成任何歌词行。</summary>
public sealed record ScheduledTextBlock(string NodeId, SceneTextBlock Content, TextBlockRange Range, SceneTreeGeometry Reference,
    ImmutableArray<ImmutableArray<PresetStyleResolution>> SpanStyles)
{
    /// <summary>各行基准样式，保留片段覆盖前的继承来源。</summary>
    public ImmutableArray<PresetStyleResolution> RowStyles { get; init; } = [];
}

/// <summary>按场景顺序解析启用且有正文的文本块。帧复用、几何和绘制共享同一份时间规则。</summary>
public static class TextBlockSchedule
{
    private sealed record Schedule(ImmutableArray<ScheduledTextBlock> Blocks);
    private static readonly ConditionalWeakTable<ProjectSnapshot, Schedule> Schedules = new();

    /// <summary>取得不可变快照对应的文本块序列；调用者按时刻筛选，布局参考模式不筛选。</summary>
    public static ImmutableArray<ScheduledTextBlock> For(ProjectSnapshot snapshot)
        => Schedules.GetValue(snapshot, static source => Build(source, default)).Blocks;

    internal static ImmutableArray<ScheduledTextBlock> For(ProjectSnapshot snapshot, CancellationToken token) =>
        token.CanBeCanceled ? Schedules.GetValue(snapshot, source => Build(source, token)).Blocks : For(snapshot);

    private static Schedule Build(ProjectSnapshot snapshot, CancellationToken token)
    {
        var tree = snapshot.LyricPresentation;
        if (!tree.Nodes.Any(node => node.TextBlock is { Enabled: true })) return new([]);
        tree = tree.WithDefaultPrograms(snapshot.Lyrics);
        var composition = snapshot.Composition;
        var geometry = SceneTreeGeometryResolver.Resolve(tree.Nodes, composition.CanvasWidth, composition.CanvasHeight);
        var resolver = PresetSceneStyleProjection.Resolver(snapshot);
        var blocks = ImmutableArray.CreateBuilder<ScheduledTextBlock>();
        foreach (var node in tree.Nodes)
        {
            token.ThrowIfCancellationRequested();
            if (node.TextBlock is not { Enabled: true } block) continue;
            var rows = TextBlockResolver.ResolveRows(block, tree.SongFields);
            if (rows.IsEmpty) continue;
            var range = TextBlockResolver.ResolveTime(block.Timing, snapshot.Lyrics, tree, composition, snapshot.TextBlockPreviewAudioDurationUs);
            var basis = resolver.ResolveTextBlock(PresetSceneStyleProjection.NodePath(snapshot, node.Id));
            var parents = rows.Select(row => resolver.ResolveTextBlockChild(basis, node.Id, row)).ToImmutableArray();
            var styles = rows.Select((row, index) =>
            {
                var parent = parents[index];
                return row.Spans.Select(span => resolver.ResolveTextBlockChild(parent, node.Id, row, span)).ToImmutableArray();
            }).ToImmutableArray();
            blocks.Add(new(node.Id, block with { Rows = rows }, range, geometry[node.Id], styles) { RowStyles = parents });
        }
        return new(blocks.ToImmutable());
    }
}
