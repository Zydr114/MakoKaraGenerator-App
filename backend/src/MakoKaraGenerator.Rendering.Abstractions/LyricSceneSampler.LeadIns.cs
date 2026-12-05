using System.Collections.Immutable;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Time;

namespace MakoKaraGenerator.Rendering;

/// <summary>源歌词的展示阶段，显示和演唱事件分离。</summary>
public enum SceneDisplayPhase
{
    /// <summary>正常源时间显示或演唱。</summary>
    Performance,
    /// <summary>前奏提前显示，演唱进度保持为零。</summary>
    Preparation,
}

/// <summary>随目标行显示的前奏装载，只读时间与目标关联。</summary>
public sealed record SceneLeadInSample
{
    /// <summary>前奏身份。</summary>
    public required string CueId { get; init; }
    /// <summary>显示程序。</summary>
    public required string ProgramId { get; init; }
    /// <summary>提示容器。</summary>
    public required string ContainerId { get; init; }
    /// <summary>目标文本的稳定场景节点。</summary>
    public required string TargetElementId { get; init; }
    /// <summary>与演唱阶段连续的目标装载身份。</summary>
    public required string TargetBindingId { get; init; }
    /// <summary>源分支。</summary>
    public required string BranchId { get; init; }
    /// <summary>目标源行。</summary>
    public required string TargetLineId { get; init; }
    /// <summary>完整半开准备时间。</summary>
    public TimeRange Range { get; init; }
    /// <summary>已经过的步骤数。</summary>
    public int ElapsedMarks { get; init; }
    /// <summary>归一化倒计时进度（0..1）。</summary>
    public double NormalizedProgress { get; init; }
    /// <summary>闪烁阶段的全体透明度调制倍率（0..1）。</summary>
    public double BlinkOpacity { get; init; } = 1;
}

public static partial class LyricSceneSampler
{
    private static ImmutableArray<SceneLeadInSample> SampleLeadIns(ProjectSnapshot snapshot, SceneFrame frame)
    {
        return [.. frame.Lines.Where(line => line.LeadIn is not null).Select(line =>
        {
            var leadIn = line.LeadIn!;
            return new SceneLeadInSample
            {
                CueId = leadIn.CueId, ProgramId = leadIn.ProgramId, ContainerId = line.DisplayContainerId ?? line.ContainerId,
                TargetElementId = line.ElementId, TargetBindingId = line.BindingId!, BranchId = leadIn.BranchId,
                TargetLineId = leadIn.TargetLineId, Range = leadIn.ActiveRange,
                ElapsedMarks = leadIn.Units.Count(unit => unit.IsElapsed), NormalizedProgress = leadIn.NormalizedProgress,
                BlinkOpacity = leadIn.GroupBlinkOpacity,
            };
        })];
    }

    private static ImmutableArray<SceneLineSample> SamplePreparedProgram(ProjectSnapshot snapshot, LyricBranch branch, LyricDisplayProgram program, long timeUs)
    {
        var active = LyricDisplayScheduleBuilder.Build(branch, program, snapshot.LyricPresentation).Where(item => item.Contains(timeUs)).ToArray();
        if (active.Length > 0 && active.All(item => item.SlotIndex < 0 && item.LeadIn is null)
            && !AllowsConcurrentStaticLines(branch, snapshot.LyricPresentation.ResolveDisplay(branch.Id, active[0].Segment.ContainerId(program))))
            active = [active.OrderBy(item => item.Line.Time!.Value.StartUs).ThenBy(item => item.SourceIndex).Last()];
        return [.. active.Select(occurrence =>
        {
            string containerId = occurrence.Segment.ContainerId(program);
            var presentation = snapshot.LyricPresentation.ResolveDisplay(branch.Id, containerId);
            SceneLineSample sample;
            if (presentation.SlotSequenceProfile is { } profile)
            {
                int segmentIndex = Array.FindIndex(occurrence.Segment.Lines.ToArray(), line => line.Id == occurrence.Line.Id);
                sample = CreateSlotSample(snapshot, branch, occurrence.Segment, presentation, profile,
                    new(segmentIndex, occurrence.Line.Id, occurrence.SlotIndex, 0, occurrence.RevealTimeUs, occurrence.HideTimeUs), timeUs);
            }
            else
            {
                sample = CreateSample(snapshot, branch, LyricSampler.SampleLine(occurrence.Line, timeUs, occurrence.SourceIndex)) with
                { DisplayContainerId = containerId, Presentation = presentation, DisplayClipId = occurrence.Segment.Clip?.Id,
                    Placement = presentation.DefaultPlacement, BindingId = BindingId(program, occurrence.Segment, containerId, occurrence.Line.Id) };
            }
            if (occurrence.LeadIn is not { Enabled: true } cue || occurrence.Preparation is not { } range) return sample;
            bool visible = timeUs < range.EndUs || cue.ResolveStyle(program).Retention == LeadInRetentionMode.StayWithLine;
            var leadIn = visible ? LeadInAnimationEvaluator.Evaluate(program, cue, occurrence.Line, range, timeUs) : null;
            sample = sample with { CueId = cue.Id, LeadIn = leadIn };
            if (timeUs >= (occurrence.Line.Time?.StartUs ?? long.MaxValue)) return sample;
            return sample with { DisplayPhase = SceneDisplayPhase.Preparation, Frame = sample.Frame with
            { LineProgress = 0, LineProgressSource = ProgressSource.Unavailable, CurrentTokenIndex = -1,
                Tokens = [.. sample.Frame.Tokens.Select(token => token with { Progress = 0, IsCurrent = false, Source = ProgressSource.Unavailable, Time = null, ActiveSegment = null, Bridge = null })],
                RubySegments = [.. sample.Frame.RubySegments.Select(segment => segment with
                    { Progress = 0, IsCurrent = false, Source = ProgressSource.Unavailable, Time = null })] } };
        })];
    }

    private static string BindingId(LyricDisplayProgram program, LyricDisplaySegment segment, string parentId, string lineId) =>
        Uri.EscapeDataString(program.Id) + "/binding/" + Uri.EscapeDataString(segment.Identity) + "/"
        + Uri.EscapeDataString(parentId) + "/" + Uri.EscapeDataString(lineId);

    private static SceneLineSample CreateSlotSample(ProjectSnapshot snapshot, LyricBranch branch, LyricDisplaySegment segment,
        LyricBranchPresentation presentation, SlotSequenceAnimationProfile profile, SlotSequenceSample entry, long timeUs)
    {
        var line = segment.Lines[entry.LineIndex];
        int sourceIndex = LyricDisplaySegmentResolver.IndexOf(branch, line.Id);
        string containerId = segment.ContainerId(snapshot.LyricPresentation.FindProgram(branch.Id)!);
        string slotNodeId = snapshot.LyricPresentation.FindNode(containerId)!.Layout!.SlotIds[entry.SlotIndex];
        return CreateSample(snapshot, branch, LyricSampler.SampleLine(line, timeUs, sourceIndex)) with
        {
            SlotId = profile.Slots[entry.SlotIndex].Id, Placement = SceneDefinitionBuilder.SlotTextPlacement(profile.Slots[entry.SlotIndex].Placement),
            ParentNodeId = slotNodeId, DisplayContainerId = containerId, Presentation = presentation, DisplayClipId = segment.Clip?.Id,
            BindingId = BindingId(snapshot.LyricPresentation.FindProgram(branch.Id)!, segment, slotNodeId, line.Id),
        };
    }
}
