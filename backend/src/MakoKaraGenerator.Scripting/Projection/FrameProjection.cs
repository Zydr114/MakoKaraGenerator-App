using System.Collections.Immutable;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Rendering;

namespace MakoKaraGenerator.Scripting.Projection;

/// <summary>共享 SceneFrame 的中立脚本输入投影，不再生成另一套显示调度。</summary>
public static class FrameProjection
{
    /// <summary>当前提示真实文字及目标句；标记不持有源字或 occurrence。</summary>
    public static ImmutableArray<FrameMark> Marks(SceneFrame scene, SceneCatalog catalog)
        => MarksFromLines(scene, Lines(scene, catalog));

    internal static ImmutableArray<FrameMark> MarksFromLines(SceneFrame scene, ImmutableArray<FrameLine> projectedLines)
    {
        var lines = projectedLines.ToDictionary(static line => line.BindingId);
        return [.. scene.TextMarks.Select(mark => new FrameMark(new(new(mark.NodeId), new(mark.CueId), new(mark.Geometry.BindingId!)),
            lines[new(mark.Geometry.BindingId!)], new(mark.ContainerId), mark.Text, mark.IsElapsed, mark.Opacity))];
    }
    /// <summary>真实组运行父树及可见性；不把持久父关系覆盖成装载关系。</summary>
    public static ImmutableArray<FrameGroup> Groups(SceneFrame scene)
    {
        ArgumentNullException.ThrowIfNull(scene);
        return [.. scene.Elements.Where(static node => node.Kind == SceneElementKind.Group && node.SourceNodeId is null).Select(node => new FrameGroup(new(new(node.Id)),
            node.ParentId is { } parent ? new(parent) : null, node.IsVisible, node.Opacity))];
    }
    /// <summary>真实源行及当前父槽位装载；未知演唱时间不变成假起唱。</summary>
    public static ImmutableArray<FrameLine> Lines(SceneFrame scene, SceneCatalog catalog)
    {
        ArgumentNullException.ThrowIfNull(scene); ArgumentNullException.ThrowIfNull(catalog);
        if (scene.Lines.IsEmpty) return [];
        var result = ImmutableArray.CreateBuilder<FrameLine>(scene.Lines.Length);
        foreach (var line in scene.Lines)
        {
            ProgramId programId = default;
            foreach (var program in catalog.Programs)
            {
                if (program.BranchId.Value == line.Branch.Id) { programId = program.Id; break; }
            }
            result.Add(new FrameLine(new(line.Content.Id), new(line.Branch.Id), new(line.BindingId!),
                new(line.SourceElementId), new(line.ExitReplica is { SourceNodePath.Length: >= 2 } exit ? exit.SourceNodePath[^2] : line.ParentId), programId,
                line.DisplayClipId is { } clip ? new(clip) : null, line.CueId is { } cue ? new(cue) : null,
                PhaseAt(line.Content, scene.TimeUs, line.DisplayPhase == SceneDisplayPhase.Preparation,
                    line.Presentation?.SlotSequenceProfile?.RetentionPolicy == SlotRetentionPolicy.UntilSlotReplacement),
                1d));
        }
        return result.MoveToImmutable();
    }

    // 换槽保留以演唱结束为界，行尾可能留有空白。场景和只读索引共用同一判定。
    internal static DisplayPhase PhaseAt(TextLineContent line, long timeUs, bool preparing, bool untilReplacement)
    {
        if (preparing) return DisplayPhase.Preparing;
        var range = untilReplacement && line.Lyric is { } lyric ? LeadInTiming.Occupancy(lyric) : line.Time;
        return timeUs >= range?.EndUs ? DisplayPhase.Retained : DisplayPhase.Performing;
    }

    /// <summary>按源顺序投影本帧的前奏与歌词元素；输出绑定由实例再筛选。</summary>
    public static ImmutableArray<FrameToken> Tokens(SceneFrame scene)
    {
        ArgumentNullException.ThrowIfNull(scene);
        var tokens = ImmutableArray.CreateBuilder<FrameToken>(scene.TokenGeometries.IsDefault ? 0 : scene.TokenGeometries.Length);
        foreach (SceneLineSample line in scene.Lines)
        {
            var source = line.Content;
            BranchId branchId = new(line.Branch.Id); LineId lineId = new(source.Id);
            BindingId bindingId = new(line.BindingId!);
            if (line.LeadIn is { Style.Effects.ParticipateInTextEffects: true } leadIn)
            {
                foreach (var unit in leadIn.Units)
                {
                    TokenId tokenId = new(unit.SyntheticTokenId);
                    PerformanceSample performance;
                    OccurrenceId? occurrence = null;
                    if (leadIn.Style.Effects.SyncSingingEmphasis && unit.ActiveSlice is { } slice)
                    {
                        TimeRange range = new(slice.StartUs, slice.EndUs);
                        performance = new(range, range.DurationUs, scene.TimeUs - slice.StartUs, slice.ProgressAt(scene.TimeUs),
                            slice.Contains(scene.TimeUs), scene.TimeUs >= slice.EndUs, ProgressSource.Token);
                        occurrence = StableIdentities.Occurrence(branchId, lineId, tokenId, range);
                    }
                    else performance = new(null, null, null, null, false, false, ProgressSource.Missing);
                    tokens.Add(new() { TokenId = tokenId, BranchId = branchId, LineId = lineId, BindingId = bindingId,
                        SourceText = unit.Text ?? string.Empty, Performance = performance, OccurrenceId = occurrence,
                        WithRuby = new(tokenId, bindingId), BaseOnly = new(tokenId, bindingId) });
                }
            }
            // 演唱输入来自同一个 LyricSampler；Static／FollowPrimary 的绘制状态可能刻意清零。
            // 该视觉策略不能抹去源区间或将静态对象假装为未定时。
            // 无演唱来源的行复用自身的文字单元采样。
            TextFrameSample performanceFrame = source.Lyric is not { } lyric || line.ExitReplica is null
                && line.AnimationPolicy == LyricBranchAnimationPolicy.Karaoke
                && line.Frame.TimeUs == scene.TimeUs
                && (line.Frame.LineProgress > 0 || line.Frame.Tokens.Any(static t => t.Source != Rendering.ProgressSource.Unavailable))
                ? line.Frame
                : LyricSampler.SampleLine(lyric, scene.TimeUs);
            foreach (TokenSample sampled in performanceFrame.Tokens)
            {
                var token = source.Tokens[sampled.Index];
                TokenId tokenId = new(token.Id);
                var performance = ContentProjection.TokenPerformance(token.Time, sampled, scene.TimeUs, performanceFrame.TokensMatchLineText);
                tokens.Add(new() { TokenId = tokenId, BranchId = branchId, LineId = lineId, BindingId = bindingId,
                    OccurrenceId = performance.TimeRange is { } range
                        ? StableIdentities.Occurrence(branchId, lineId, tokenId, range) : null,
                    SourceText = token.Text, Performance = performance,
                    WithRuby = new(tokenId, bindingId), BaseOnly = new(tokenId, bindingId) });
            }
        }
        return tokens.DrainToImmutable();
    }
}
