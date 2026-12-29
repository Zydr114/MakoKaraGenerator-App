using System.Collections.Immutable;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Rendering;

namespace MakoKaraGenerator.Scripting.Projection;

/// <summary>把不可变源文档投影为中立目录；不返回 Core 对象，也不修改源数据。</summary>
public static class ContentProjection
{
    /// <summary>取得完整源目录；源身份或时间非法时拒绝，不裁成当前可见集合。</summary>
    public static ContentCatalog Create(ProjectSnapshot snapshot)
    {
        ArgumentNullException.ThrowIfNull(snapshot);
        var performers = ImmutableArray.CreateBuilder<SourcePerformer>(snapshot.Performers.Length);
        Dictionary<string, SourcePerformer> byId = new(StringComparer.Ordinal);
        foreach (var performer in snapshot.Performers)
        {
            var color = performer.Color;
            var source = new SourcePerformer(new(performer.Id), performer.Name,
                new(color.Red / 255d, color.Green / 255d, color.Blue / 255d, color.Alpha / 255d), performers.Count);
            performers.Add(source);
            byId.Add(performer.Id, source);
        }

        List<SourceBranch> branches = []; List<SourceLine> lines = [];
        List<SourceToken> tokens = []; List<SourceRuby> ruby = [];
        var tree = snapshot.LyricPresentation.WithDefaultPrograms(snapshot.Lyrics);
        foreach (var branch in TextPresentationCatalog.For(snapshot).Branches)
        {
            BranchId branchId = new(branch.Id);
            var branchPerformers = Resolve(branch.Lyric is { } source ? PerformerColorResolver.ResolvePerformerIds(source) : []);
            var lineIds = ImmutableArray.CreateBuilder<LineId>(branch.Lines.Length);
            var program = branch.Lyric is null ? null : tree.FindProgram(branch.Id);
            Dictionary<string, LyricLeadIn> cues = new(StringComparer.Ordinal);
            if (program is not null)
                foreach (var cue in program.LeadIns)
                    if (cue.Enabled && cue.ResolveStyle(program).Effects.ParticipateInTextEffects)
                        cues.Add(cue.TargetLineId, cue);

            foreach (var line in branch.Lines)
            {
                LineId lineId = new(line.Id);
                var linePerformers = line.Lyric is { PerformerIds: not null } lyric
                    ? Resolve(PerformerColorResolver.ResolvePerformerIds(branch.Lyric!, lyric)) : branchPerformers;
                List<TokenId> tokenIds = [];
                if (program is not null && line.Lyric is { } leadInLine && cues.TryGetValue(line.Id, out var cue)
                    && LeadInTiming.ActiveRange(leadInLine, cue.DurationUs, cue.ResolveStyle(program).Animation) is { } activeRange)
                {
                    var leadIn = LeadInAnimationEvaluator.Evaluate(program, cue, leadInLine, activeRange, activeRange.StartUs);
                    foreach (var unit in leadIn.Units)
                    {
                        var time = leadIn.Style.Effects.SyncSingingEmphasis ? Range(unit.ActiveSlice) : null;
                        AddToken(new(unit.SyntheticTokenId), unit.Text ?? string.Empty, time,
                            time is null ? SourceTimingStatus.Missing : SourceTimingStatus.Edited, linePerformers, false);
                    }
                }
                foreach (var token in line.Tokens)
                {
                    var tokenPerformers = token.Lyric is { PerformerIds: not null } word
                        ? Resolve(PerformerColorResolver.ResolvePerformerIds(branch.Lyric!, line.Lyric!, word)) : linePerformers;
                    AddToken(new(token.Id), token.Text, Range(token.Time), Status(token.Lyric?.TimingStatus ?? TimingStatus.Missing),
                        tokenPerformers, token.Lyric?.PerformerIds is not null);
                }

                var rubyIds = ImmutableArray.CreateBuilder<RubyId>(line.RubyAnnotations.Length);
                foreach (var annotation in line.RubyAnnotations)
                {
                    RubyId id = new(annotation.Id);
                    var sourceSegments = annotation.EffectiveSegments;
                    var segments = ImmutableArray.CreateBuilder<SourceRubySegment>(sourceSegments.Count);
                    foreach (var segment in sourceSegments)
                        segments.Add(new(segment.Id, segment.Text, Range(segment.Time), Status(segment.TimingStatus)));
                    ruby.Add(new SourceRuby(id, lineId, new(annotation.BaseTokenId), annotation.Text, annotation.Language)
                        { Segments = segments.MoveToImmutable() });
                    rubyIds.Add(id);
                }
                lines.Add(new(lineId, branchId, line.Text, Range(line.Time), Status(line.Lyric?.TimingStatus ?? TimingStatus.Missing), lineIds.Count,
                    [.. tokenIds], rubyIds.MoveToImmutable())
                {
                    PerformerIds = linePerformers.Ids, PerformerColors = linePerformers.Colors,
                    HasExplicitPerformers = line.Lyric?.PerformerIds is not null,
                });
                lineIds.Add(lineId);

                void AddToken(TokenId id, string text, TimeRange? time, SourceTimingStatus status,
                    (ImmutableArray<PerformerId> Ids, ImmutableArray<ColorRgba> Colors) singers, bool isExplicit)
                {
                    tokens.Add(new(id, branchId, lineId, text, time, status, tokenIds.Count)
                    {
                        PerformerIds = singers.Ids, PerformerColors = singers.Colors, HasExplicitPerformers = isExplicit,
                    });
                    tokenIds.Add(id);
                }
            }
            branches.Add(new(branchId, branch.Name, branch.Role.ToString(), branches.Count, lineIds.MoveToImmutable())
            {
                PerformerIds = branchPerformers.Ids, PerformerColors = branchPerformers.Colors,
                HasExplicitPerformers = branch.Lyric?.PerformerIds is not null,
            });
        }
        return new([.. branches], [.. lines], [.. tokens], [.. ruby], performers.MoveToImmutable());

        (ImmutableArray<PerformerId> Ids, ImmutableArray<ColorRgba> Colors) Resolve(ImmutableArray<string> ids)
        {
            if (ids.IsDefaultOrEmpty) return ([], []);
            var resolved = ImmutableArray.CreateBuilder<PerformerId>(ids.Length);
            var colors = ImmutableArray.CreateBuilder<ColorRgba>(ids.Length);
            foreach (string id in ids)
            {
                if (string.IsNullOrWhiteSpace(id) || !byId.TryGetValue(id, out var performer)) continue;
                resolved.Add(performer.Id);
                colors.Add(performer.Color);
            }
            return (resolved.DrainToImmutable(), colors.DrainToImmutable());
        }
    }

    /// <summary>投影共享采样器的元素进度；Missing 不填零或假装行进度。</summary>
    public static PerformanceSample TokenPerformance(LyricToken token, TokenSample sample, long timeUs, bool tokensMatchLineText)
    {
        ArgumentNullException.ThrowIfNull(token);
        return TokenPerformance(token.Time, sample, timeUs, tokensMatchLineText);
    }

    internal static PerformanceSample TokenPerformance(Core.Time.TimeRange? timeRange, TokenSample sample, long timeUs, bool tokensMatchLineText)
    {
        ArgumentOutOfRangeException.ThrowIfNegative(timeUs);
        TimeRange? range = Range(timeRange);
        bool available = tokensMatchLineText && range is not null
            && sample.Source == Rendering.ProgressSource.FromToken;
        return new(range, range?.DurationUs, range is { } time ? timeUs - time.StartUs : null,
            available ? sample.Progress : null, available && sample.IsCurrent, available && sample.IsSung,
            available ? ProgressSource.Token : range is null ? ProgressSource.Missing : ProgressSource.Unavailable);
    }

    /// <summary>投影注音片段的独立时间性能；视觉的基础元素 fallback 不伪造注音自身时间。</summary>
    public static PerformanceSample RubySegmentPerformance(RubyTextSegment segment, RubyTextSegmentSample sample, long timeUs)
    {
        ArgumentNullException.ThrowIfNull(segment);
        ArgumentOutOfRangeException.ThrowIfNegative(timeUs);
        TimeRange? range = Range(segment.Time);
        bool available = range is not null && sample.Source == Rendering.ProgressSource.FromRubySegment;
        return new(range, range?.DurationUs, range is { } time ? timeUs - time.StartUs : null,
            available ? sample.Progress : null, available && sample.IsCurrent, available && sample.IsSung,
            available ? ProgressSource.RubySegment : range is null ? ProgressSource.Missing : ProgressSource.Unavailable);
    }

    /// <summary>行级依据由共享采样器取得；不为缺时间的元素复制这个进度。</summary>
    public static PerformanceSample LinePerformance(LyricLine line, long timeUs)
    {
        ArgumentNullException.ThrowIfNull(line);
        ArgumentOutOfRangeException.ThrowIfNegative(timeUs);
        TimeRange? range = Range(line.Time);
        var sampled = LyricSampler.ComputeLineProgress(line, timeUs);
        return new(range, range?.DurationUs, range is { } time ? timeUs - time.StartUs : null,
            range is not null ? sampled.Progress : null, range?.Contains(timeUs) == true,
            range is { } ended && timeUs >= ended.EndUs, range is null ? ProgressSource.Missing : ProgressSource.Line);
    }

    private static TimeRange? Range(Core.Time.TimeRange? range)
        => range is { } time ? new(time.StartUs, time.EndUs) : null;

    private static SourceTimingStatus Status(TimingStatus status) => status switch
    {
        TimingStatus.Missing => SourceTimingStatus.Missing,
        TimingStatus.Imported => SourceTimingStatus.Imported,
        TimingStatus.Estimated => SourceTimingStatus.Estimated,
        TimingStatus.Edited => SourceTimingStatus.Edited,
        TimingStatus.Confirmed => SourceTimingStatus.Confirmed,
        TimingStatus.Invalid => SourceTimingStatus.Invalid,
        _ => throw new ArgumentOutOfRangeException(nameof(status)),
    };
}
