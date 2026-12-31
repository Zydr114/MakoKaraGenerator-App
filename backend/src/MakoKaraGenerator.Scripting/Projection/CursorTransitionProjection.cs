using MakoKaraGenerator.Rendering;

namespace MakoKaraGenerator.Scripting.Projection;

// 与 Current 共用源／装载投影；不整形，不创建另一份显示计划或作者状态。
internal static class CursorTransitionProjection
{
    private sealed record Segment(SourceLine Line, TimeRange Range, TokenId? Token);
    private sealed class Load(FrameLine binding, long startUs)
    {
        internal FrameLine Binding { get; } = binding;
        internal long StartUs { get; } = startUs;
        internal long? EndUs { get; set; }
    }

    // AddDisplay 已根据生产采样器按时间顺序给出所有真实装载边界。每次重入保留自己的半开区间。
    private static Dictionary<LineId, List<Load>> VisibleLoads(List<TimelineEvent> events, CancellationToken token)
    {
        Dictionary<LineId, List<Load>> loads = [];
        Dictionary<BindingId, Load> active = [];
        foreach (var item in events)
        {
            token.ThrowIfCancellationRequested();
            if (item is BindingEntered entered)
            {
                var load = new Load(entered.Binding, entered.TimeUs);
                if (!loads.TryGetValue(entered.Binding.LineId, out var line)) loads[entered.Binding.LineId] = line = [];
                line.Add(load);
                active[entered.Binding.BindingId] = load;
            }
            else if (item is BindingLeft left && active.Remove(left.Binding.BindingId, out var load))
                load.EndUs = left.TimeUs;
        }
        return loads;
    }

    public static void Add(ProjectSnapshot snapshot, ContentCatalog content, ReplayReason reason,
        List<TimelineEvent> events, CancellationToken cancellationToken)
    {
        Dictionary<long, (CursorTrackId TrackId, CursorIdentity Identity)[]> sources = [];
        var loads = VisibleLoads(events, cancellationToken);
        var lyricsById = snapshot.Lyrics.AllLines.ToDictionary(static line => new LineId(line.Id));
        foreach (var branch in content.Branches)
        {
            List<Segment[]> previousGroup = [], group = [];
            foreach (var line in content.Lines.Where(line => line.BranchId == branch.Id))
            {
                cancellationToken.ThrowIfCancellationRequested();
                var tokens = line.TokenIds.Select(content.GetToken).Where(static token => token.TimeRange is not null).ToArray();
                var lyrics = tokens.Where(static token => !LeadInSyntheticTokenId.IsSynthetic(token.Id.Value)).ToArray();
                // Source order is visual order. In a right-to-left cue the cursor visits the prefix in reverse.
                var prefix = tokens.Where(static token => LeadInSyntheticTokenId.IsSynthetic(token.Id.Value))
                    .OrderBy(static token => token.TimeRange!.Value.StartUs);
                Segment[] segments = [.. prefix.Concat(lyrics).Select(token => new Segment(line, token.TimeRange!.Value, token.Id))];
                if (lyrics.Length == 0 && line.TimeRange is { } range)
                    segments = [.. segments, new Segment(line, range, null)];
                if (segments.Length == 0) { FlushGroup(); previousGroup = []; continue; }
                if (group.Count != 0 && group[0][0].Range.StartUs != segments[0].Range.StartUs) FlushGroup();
                group.Add(segments);
                for (int index = 1; index < segments.Length; index++) Connect(segments[index - 1], segments[index]);
            }
            FlushGroup();
            void FlushGroup()
            {
                foreach (var before in previousGroup) foreach (var after in group) Connect(before[^1], after[0]);
                previousGroup = group; group = [];
            }
        }
        void Connect(Segment from, Segment to)
        {
            if (to.Range.StartUs < from.Range.StartUs) return; // 源顺序不授予逆时间接续。
            var before = Endpoint(from, from.Range.EndUs - 1);
            var after = Endpoint(to, to.Range.StartUs).ToArray();
            foreach (var left in before) foreach (var right in after)
            {
                cancellationToken.ThrowIfCancellationRequested();
                if (left.TrackId != right.TrackId || from.Line.Id == to.Line.Id && left.Identity.BindingId != right.Identity.BindingId) continue;
                var order = new EventSourceOrder(content.GetBranch(to.Line.BranchId).SourceOrder, to.Line.SourceOrder,
                    to.Token is { } token ? content.GetToken(token).SourceOrder : -1);
                events.Add(new CursorTransitionEvent(left.TrackId, left.Identity, right.Identity, to.Range.StartUs,
                    from.Line.Id == to.Line.Id ? CursorTransitionReason.TokenChange : CursorTransitionReason.LineChange, order, reason));
            }
        }
        IEnumerable<(CursorTrackId TrackId, CursorIdentity Identity)> Endpoint(Segment segment, long timeUs)
        {
            cancellationToken.ThrowIfCancellationRequested();
            // 行级头与合成前奏还依赖分支策略、提示采样等上下文，继续使用完整场景。
            if (segment.Token is not { } token || LeadInSyntheticTokenId.IsSynthetic(token.Value)
                || !lyricsById.TryGetValue(segment.Line.Id, out var line))
            {
                foreach (var item in At(timeUs))
                    if (Matches(item.Identity, segment)) yield return item;
                yield break;
            }
            if (!loads.TryGetValue(segment.Line.Id, out var candidates)) yield break;
            var performance = LyricSampler.SampleLine(line, timeUs);
            if (!performance.TokensMatchLineText) yield break;
            foreach (var load in candidates)
            {
                cancellationToken.ThrowIfCancellationRequested();
                var binding = load.Binding;
                if (load.StartUs > timeUs || load.EndUs <= timeUs || binding.BranchId != segment.Line.BranchId) continue;
                foreach (var sampled in performance.Tokens)
                {
                    if (line.Tokens[sampled.Index].Id != token.Value) continue;
                    var identity = PlaybackProjection.CurrentToken(binding.BranchId, binding.LineId, binding.BindingId, line, sampled);
                    if (identity is not null && Matches(identity, segment))
                        yield return (StableIdentities.CursorTrack(binding.BranchId, binding.ProgramId), identity);
                }
            }
        }
        (CursorTrackId TrackId, CursorIdentity Identity)[] At(long timeUs)
        {
            cancellationToken.ThrowIfCancellationRequested();
            if (!sources.TryGetValue(timeUs, out var result))
            {
                var scene = LyricSceneSampler.SampleFrame(snapshot, timeUs, cancellationToken);
                result = [.. PlaybackProjection.GetSources(snapshot, scene),
                    .. LeadInCursorProjection.Current(scene).Select(cursor => (cursor.TrackId, cursor.Identity))];
                sources.Add(timeUs, result);
            }
            return result;
        }
    }
    private static bool Matches(CursorIdentity identity, Segment segment)
        => identity.LineId == segment.Line.Id && identity.TokenId == segment.Token && identity.TimeRange == segment.Range;
}
