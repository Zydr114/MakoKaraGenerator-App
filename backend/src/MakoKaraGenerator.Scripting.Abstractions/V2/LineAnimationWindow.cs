namespace MakoKaraGenerator.Scripting.V2;

/// <summary>一次装载在绝对歌曲时钟上的可用窗口。窗口只供作者采样，不修改宿主调度。</summary>
public readonly record struct LineAnimationWindow
{
    private LineAnimationWindow(Window enter, Window? attack, Window? release, Window? exit)
    {
        Enter = enter;
        Attack = attack;
        Release = release;
        Exit = exit;
    }

    /// <summary>从真实揭示时刻起至开唱前的入场窗口。预读不足时在揭示时刻直接完成。</summary>
    public Window Enter { get; }
    /// <summary>从源行开唱起的重音窗口。行时间缺失时为空。</summary>
    public Window? Attack { get; }
    /// <summary>至源行结束为止的收束窗口。行时间缺失时为空。</summary>
    public Window? Release { get; }
    /// <summary>从真实隐藏时刻起的退场窗口。仍在正常展示时为空。</summary>
    public Window? Exit { get; }

    /// <summary>
    /// 将各时长（微秒）限制在可用预读、源行时长或本实例的退场寿命内。
    /// settleUs 为开唱前预留的稳定时间，剩余入场不足 minimumEnterUs 时直接可见。
    /// </summary>
    public static LineAnimationWindow Fit(TextLineLoad load, SourceLine line, long enterUs, long exitUs,
        long attackUs = 0, long releaseUs = 0, long settleUs = 0, long minimumEnterUs = 0)
    {
        ArgumentNullException.ThrowIfNull(load);
        ArgumentNullException.ThrowIfNull(line);
        if (load.Line.LineId != line.Id || load.Line.BranchId != line.BranchId || line.TimeRange is { IsValid: false })
            throw new ArgumentException("装载与源行身份不符或源行时间无效。", nameof(line));
        ArgumentOutOfRangeException.ThrowIfNegative(enterUs);
        ArgumentOutOfRangeException.ThrowIfNegative(exitUs);
        ArgumentOutOfRangeException.ThrowIfNegative(attackUs);
        ArgumentOutOfRangeException.ThrowIfNegative(releaseUs);
        ArgumentOutOfRangeException.ThrowIfNegative(settleUs);
        ArgumentOutOfRangeException.ThrowIfNegative(minimumEnterUs);

        long reveal = load.RevealTimeUs;
        long enter = 0;
        Window? attack = null, release = null;
        if (line.TimeRange is { } range)
        {
            long until = Math.Min(range.StartUs, load.HideTimeUs ?? long.MaxValue);
            long available = Animation.Since(until, reveal);
            enter = Math.Min(enterUs, Math.Max(0, available - settleUs));
            attack = new(range.StartUs, Math.Min(attackUs, range.DurationUs));
            long tail = Math.Min(releaseUs, range.DurationUs);
            release = new(range.EndUs - tail, tail);
        }
        Window? exit = load.HideTimeUs is { } hide
            ? new(hide, Math.Min(exitUs, load.ExitDurationUs)) : null;
        return new(new(reveal, enter < minimumEnterUs ? 0 : enter), attack, release, exit);
    }
}

/// <summary>按已采样的演唱进度计算逐音重音。</summary>
public static class SingingEnvelope
{
    /// <summary>
    /// 当前词元或注音片段的半正弦脉冲。短于 fullDurationUs 的音按时长线性衰减，设为零可关闭衰减。
    /// 只有整行时间、尚未开唱、已结束或进度缺失时返回零。
    /// </summary>
    public static double Pulse(PerformanceSample performance, long fullDurationUs = 160_000)
    {
        ArgumentNullException.ThrowIfNull(performance);
        ArgumentOutOfRangeException.ThrowIfNegative(fullDurationUs);
        if (!performance.IsCurrent || performance.IsSung
            || performance.ProgressSource is not (ProgressSource.Token or ProgressSource.RubySegment)
            || performance.DurationUs is not { } duration || duration <= 0
            || performance.Progress is not { } progress || !(progress > 0 && progress < 1)) return 0;
        double strength = duration >= fullDurationUs ? 1 : (double)duration / fullDurationUs;
        return Math.Sin(Math.PI * progress) * strength;
    }
}
