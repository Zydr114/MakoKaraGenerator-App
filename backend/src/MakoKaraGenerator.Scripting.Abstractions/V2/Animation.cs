using System.Collections.Immutable;

namespace MakoKaraGenerator.Scripting.V2;

/// <summary>在绝对歌曲时钟上求值，毫秒参数各自舍入到最近的整数微秒，中点取偶。</summary>
public static class Animation
{
    /// <summary>从装载加延迟开始，返回从零到一的钳制进度。</summary>
    public static double Enter(long timeUs, long revealTimeUs, double durationMs, double delayMs = 0)
        => new Window(checked(revealTimeUs + Microseconds(delayMs)), Microseconds(durationMs)).Normalize(timeUs);

    /// <summary>从隐藏加延迟开始，返回从一降到零的可见度。</summary>
    public static double Exit(long timeUs, long hideTimeUs, double durationMs, double delayMs = 0)
        => 1 - Enter(timeUs, hideTimeUs, durationMs, delayMs);

    /// <summary>距起点的非负微秒数，等待时为零。</summary>
    public static long Since(long timeUs, long startUs)
    {
        ArgumentOutOfRangeException.ThrowIfNegative(startUs);
        return timeUs <= startUs ? 0 : timeUs - startUs;
    }

    /// <summary>给定起止微秒，返回钳制进度；同一时刻起止时为阶跃。</summary>
    public static double Progress(long timeUs, long startUs, long endUs)
    {
        ArgumentOutOfRangeException.ThrowIfNegative(startUs);
        ArgumentOutOfRangeException.ThrowIfLessThan(endUs, startUs);
        return new Window(startUs, endUs - startUs).Normalize(timeUs);
    }

    private static long Microseconds(double milliseconds)
    {
        Point2.Finite(milliseconds);
        ArgumentOutOfRangeException.ThrowIfNegative(milliseconds);
        return checked((long)Math.Round(milliseconds * 1000));
    }
}

/// <summary>动画窗口的互斥状态。</summary>
public enum WindowPhase
{
    /// <summary>尚未开始。</summary>
    Waiting,
    /// <summary>已开始，未到终点。</summary>
    Active,
    /// <summary>已经到达终点。</summary>
    Completed,
}

/// <summary>窗口状态与钳制到 [0,1] 的进度。</summary>
public readonly record struct WindowSample(WindowPhase Phase, double Progress);

/// <summary>微秒半开窗口；零时长在起点从等待直接跳到完成。</summary>
public readonly record struct Window
{
    /// <summary>用非负起点和时长构造窗口。</summary>
    public Window(long startUs, long durationUs)
    {
        ArgumentOutOfRangeException.ThrowIfNegative(startUs);
        ArgumentOutOfRangeException.ThrowIfNegative(durationUs);
        StartUs = startUs;
        EndUs = checked(startUs + durationUs);
    }

    /// <summary>绝对起点。</summary>
    public long StartUs { get; }
    /// <summary>绝对终点。</summary>
    public long EndUs { get; }
    /// <summary>可为零的时长。</summary>
    public long DurationUs => EndUs - StartUs;

    /// <summary>按绝对时刻采样，不依赖上次调用。</summary>
    public WindowSample Sample(long timeUs) => timeUs < StartUs ? new(WindowPhase.Waiting, 0)
        : timeUs >= EndUs ? new(WindowPhase.Completed, 1)
        : new(WindowPhase.Active, (double)(timeUs - StartUs) / DurationUs);

    /// <summary>只取采样进度。</summary>
    public double Normalize(long timeUs) => Sample(timeUs).Progress;

    /// <summary>按各单元的错峰序号分配子窗口，只在超过可用时长时等比压缩。每个边界从总起点独立向下取整。</summary>
    public ImmutableArray<Window> Fit(ImmutableArray<int> ranks, long durationUs, long intervalUs)
    {
        if (ranks.IsDefault) throw new ArgumentException("错峰序列未初始化。", nameof(ranks));
        Stagger.ValidateCount(ranks.Length);
        ArgumentOutOfRangeException.ThrowIfNegative(durationUs);
        ArgumentOutOfRangeException.ThrowIfNegative(intervalUs);
        if (ranks.IsEmpty) return [];
        long total = checked(durationUs + (ranks.Length - 1) * intervalUs);
        long available = DurationUs;
        long Offset(long value) => total <= available ? value : (long)((Int128)value * available / total);

        var windows = ImmutableArray.CreateBuilder<Window>(ranks.Length);
        foreach (int rank in ranks)
        {
            if ((uint)rank >= (uint)ranks.Length) throw new ArgumentOutOfRangeException(nameof(ranks));
            long at = rank * intervalUs;
            long begin = Offset(at);
            windows.Add(new Window(StartUs + begin, Offset(at + durationUs) - begin));
        }
        return windows.MoveToImmutable();
    }
}

/// <summary>按单元下标返回从零开始的错峰序号；同距时原序靠前者先行。</summary>
public static class Stagger
{
    /// <summary>一次最多安排十万个单元。</summary>
    public const int MaximumCount = 100_000;

    internal static void ValidateCount(int count)
    {
        ArgumentOutOfRangeException.ThrowIfNegative(count);
        ArgumentOutOfRangeException.ThrowIfGreaterThan(count, MaximumCount);
    }

    /// <summary>从首到尾。</summary>
    public static ImmutableArray<int> Forward(int count) => Generate(count, static i => i);
    /// <summary>从尾到首。</summary>
    public static ImmutableArray<int> Reverse(int count) => Generate(count, i => count - 1 - i);
    /// <summary>从中心向两侧。</summary>
    public static ImmutableArray<int> CenterOut(int count)
        => Generate(count, i => i < count / 2 ? count - 2 - 2 * i : 2 * i - count + 1);
    /// <summary>从两侧向中心。</summary>
    public static ImmutableArray<int> EdgesIn(int count)
        => Generate(count, i => i < (count + 1) / 2 ? 2 * i : 2 * (count - i) - 1);

    /// <summary>用固定实例的索引随机数做 Fisher–Yates 置换。</summary>
    public static ImmutableArray<int> Random(int count, DeterministicRandom random, string streamKey)
    {
        ArgumentNullException.ThrowIfNull(random);
        ArgumentException.ThrowIfNullOrWhiteSpace(streamKey);
        ValidateCount(count);
        var ranks = ImmutableArray.CreateBuilder<int>(count);
        for (int i = 0; i < count; i++)
        {
            int j = (int)(random.GetUnitDouble(streamKey, (ulong)i) * (i + 1));
            ranks.Add(j == i ? i : ranks[j]);
            ranks[j] = i;
        }
        return ranks.MoveToImmutable();
    }

    /// <summary>按有限坐标从小到大排序，作者可按需要投影坐标轴。</summary>
    public static ImmutableArray<int> ByPosition(ImmutableArray<double> positions)
    {
        if (positions.IsDefault) throw new ArgumentException("坐标未初始化。", nameof(positions));
        ValidateCount(positions.Length);
        foreach (double value in positions) Point2.Finite(value);
        var ranks = new int[positions.Length];
        int rank = 0;
        foreach (int index in Enumerable.Range(0, positions.Length).OrderBy(i => positions[i]))
            ranks[index] = rank++;
        return [.. ranks];
    }

    private static ImmutableArray<int> Generate(int count, Func<int, int> rank)
    {
        ValidateCount(count);
        var result = ImmutableArray.CreateBuilder<int>(count);
        for (int i = 0; i < count; i++) result.Add(rank(i));
        return result.MoveToImmutable();
    }
}
