using System.Collections.Immutable;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Time;

namespace MakoKaraGenerator.Rendering;

/// <summary>在独立于歌词演唱的活动时钟上采样前奏。</summary>
public static class LeadInAnimationEvaluator
{
    /// <summary>按动画模式分配闪烁和推进时长，尽量为每个单元保留至少一微秒。</summary>
    public static (long FlashUs, long FillUs) ResolveFlashAndFillDurations(long activeDurationUs, int unitCount, LeadInAnimationSpec animation)
    {
        bool flashes = animation.Mode is LeadInAnimationMode.BlinkThenStepFill or LeadInAnimationMode.BlinkThenWipeFill
            or LeadInAnimationMode.BlinkThenErase;
        if (!flashes || animation.FlashCount <= 0 || animation.FlashDurationRatio <= 0) return (0, activeDurationUs);

        double rounded = Math.Round(activeDurationUs / (animation.FlashCount * animation.FlashDurationRatio + 1d));
        long fillUs = rounded >= activeDurationUs ? activeDurationUs : Math.Max((long)rounded, Math.Min(unitCount, activeDurationUs));
        return (activeDurationUs - fillUs, fillUs);
    }

    /// <summary>返回闪烁阶段的组不透明度倍率，阶段之外为一。</summary>
    public static double EvaluateFlashOpacity(long elapsedUs, long flashDurationUs, LeadInAnimationSpec animation)
    {
        if (flashDurationUs <= 0 || animation.FlashCount <= 0 || elapsedUs < 0 || elapsedUs >= flashDurationUs) return 1d;
        double perFlash = flashDurationUs / (double)animation.FlashCount;
        double phase = (elapsedUs / perFlash % 1d) * 2d;
        if (phase > 1d) phase = 2d - phase;
        double transition = Math.Clamp(animation.FlashTransitionRatio, 0d, 1d);
        double fade = transition <= 1e-6 ? (phase * 2d - 1d > 0d ? 1d : 0d)
            : Math.Clamp(((phase * 3d - 1d) * 0.67d) / transition, 0d, 1d);
        return 1d - fade * (1d - Math.Clamp(animation.FlashMinOpacity, 0d, 1d));
    }

    /// <summary>返回活动区间的归一化进度，区间两端取零和一。</summary>
    public static double NormalizedProgress(TimeRange range, long timeUs) => range.ProgressAt(timeUs);

    /// <summary>在给定时刻采样各单元，包含活动区间之前和之后的稳定状态。</summary>
    public static SceneLineLeadIn Evaluate(LyricDisplayProgram program, LyricLeadIn cue, LyricLine line, TimeRange activeRange, long timeUs)
    {
        var style = cue.ResolveStyle(program);
        var animation = style.Animation;
        int count = style.Shape.Count;
        var (flashUs, fillUs) = ResolveFlashAndFillDurations(activeRange.DurationUs, count, animation);
        TimeRange fillRange = new(activeRange.StartUs + flashUs, activeRange.EndUs);
        long elapsedUs = timeUs < activeRange.StartUs ? -1 : timeUs - activeRange.StartUs;
        double wipeU = fillRange.ProgressAt(timeUs);
        double raw = timeUs <= fillRange.StartUs ? 0d : (timeUs - fillRange.StartUs) * (double)count / fillUs;
        int activeStep = (int)Math.Clamp(Math.Floor(raw), 0, count - 1);
        int elapsedMarks = animation.Mode == LeadInAnimationMode.DiscreteSteps && fillUs >= count
            ? LeadInTiming.ElapsedMarks(activeRange, count, timeUs) : 0;

        var units = ImmutableArray.CreateBuilder<SceneLeadInUnitSample>(count);
        for (int i = 0; i < count; i++)
        {
            int step = animation.Direction == LeadInDirection.RightToLeft ? count - 1 - i : i;
            long start = Boundary(step), end = Boundary(step + 1);
            var unit = new SceneLeadInUnitSample
            {
                Index = i, SyntheticTokenId = LeadInSyntheticTokenId.Create(cue.Id, i),
                Text = style.Shape.Kind == LeadInShapeKind.Text ? style.Shape.MarkTexts[i] : null,
                ActiveSlice = start < end ? new(start, end) : null,
            };
            units.Add(SampleUnit(unit, step, end));
        }

        return new SceneLineLeadIn
        {
            CueId = cue.Id, ProgramId = program.Id, BranchId = program.BranchId, TargetLineId = line.Id,
            Style = style, ActiveRange = activeRange, NormalizedProgress = NormalizedProgress(activeRange, timeUs),
            GroupBlinkOpacity = EvaluateFlashOpacity(elapsedUs, flashUs, animation), Units = units.MoveToImmutable(),
        };

        // 微秒不足时，舍入到同一边界的步骤没有活动切片。
        long Boundary(int index) => fillUs >= count ? LeadInTiming.StepBoundary(fillRange, count, index)
            : fillRange.StartUs + fillUs * index / count;

        SceneLeadInUnitSample SampleUnit(SceneLeadInUnitSample unit, int step, long sliceEnd)
        {
            if (timeUs < fillRange.StartUs) return unit;
            if (timeUs >= activeRange.EndUs)
            {
                bool extinguished = animation.Mode is LeadInAnimationMode.ExtinguishFade or LeadInAnimationMode.ExtinguishSlide
                    or LeadInAnimationMode.BlinkThenErase
                    || animation.Mode == LeadInAnimationMode.DiscreteSteps && style.Retention == LeadInRetentionMode.DismissAtStart;
                return unit with { IsElapsed = true, WipeProgress = 1d, UnitOpacity = extinguished ? 0d : 1d };
            }

            switch (animation.Mode)
            {
                case LeadInAnimationMode.BlinkThenStepFill:
                    return step <= activeStep ? unit with { IsElapsed = true, WipeProgress = 1d } : unit;
                case LeadInAnimationMode.BlinkThenWipeFill:
                case LeadInAnimationMode.BlinkThenErase:
                    double p = Math.Clamp(wipeU * count - step, 0d, 1d);
                    bool elapsed = p >= 0.999999d;
                    return unit with { IsElapsed = elapsed, WipeProgress = p,
                        UnitOpacity = elapsed && animation.Mode == LeadInAnimationMode.BlinkThenErase ? 0d : 1d };
                case LeadInAnimationMode.ExtinguishFade:
                case LeadInAnimationMode.ExtinguishSlide:
                    if (step < activeStep) return unit with { IsElapsed = true, WipeProgress = 1d, UnitOpacity = 0d };
                    if (step > activeStep) return unit;
                    double stepProgress = Math.Clamp(raw - activeStep, 0d, 1d);
                    double ratio = Math.Clamp(animation.ExtinguishTransitionRatio, 0d, 1d);
                    double t = ratio <= 1e-6 ? 0d : Math.Clamp((stepProgress - (1d - ratio)) / ratio, 0d, 1d);
                    unit = unit with { UnitOpacity = 1d - t, WipeProgress = t, IsElapsed = t >= 0.999999d };
                    if (animation.Mode == LeadInAnimationMode.ExtinguishFade) return unit;
                    double rad = animation.SlideAngleDeg * Math.PI / 180d;
                    double dist = animation.SlideDistancePx * t;
                    return unit with { OffsetXPx = -Math.Cos(rad) * dist, OffsetYPx = -Math.Sin(rad) * dist };
                case LeadInAnimationMode.DiscreteSteps:
                    bool passed = fillUs >= count ? step < elapsedMarks : timeUs >= sliceEnd;
                    return passed ? unit with { IsElapsed = true, WipeProgress = 1d,
                        UnitOpacity = style.Retention == LeadInRetentionMode.DismissAtStart ? 0d : 1d } : unit;
                default:
                    throw new ArgumentOutOfRangeException(nameof(program), "未知前奏动画模式。");
            }
        }
    }
}
