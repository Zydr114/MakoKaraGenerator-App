using System.Collections.Immutable;

namespace MakoKaraGenerator.Scripting.V2;

/// <summary>基于固定节拍速度和零点的装饰时钟。按绝对歌曲微秒求值，不修改演唱进度。</summary>
public sealed class BeatClock
{
    /// <summary>指定每分钟拍数及第零拍所在歌曲微秒，允许原点早于歌曲。</summary>
    public BeatClock(double bpm, long originUs = 0)
    {
        if (!double.IsFinite(bpm) || bpm <= 0 || !double.IsFinite(60_000_000d / bpm))
            throw new ArgumentOutOfRangeException(nameof(bpm));
        Bpm = bpm;
        OriginUs = originUs;
        BeatDurationUs = 60_000_000d / bpm;
    }

    /// <summary>每分钟拍数。</summary>
    public double Bpm { get; }
    /// <summary>第零拍的歌曲微秒。</summary>
    public long OriginUs { get; }
    /// <summary>每拍微秒，可含小数。</summary>
    public double BeatDurationUs { get; }

    /// <summary>从第零拍起的连续拍数。零点之前为负。</summary>
    public double BeatAt(long timeUs)
    {
        double beat = (double)((Int128)timeUs - OriginUs) / BeatDurationUs;
        if (!double.IsFinite(beat)) throw new OverflowException("连续拍数超出可表示范围。");
        return beat;
    }

    /// <summary>每 beatsPerCycle 拍循环一次的相位 [0,1)，零点之前也按同一周期折返。</summary>
    public double Phase(long timeUs, int beatsPerCycle = 1)
    {
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(beatsPerCycle);
        double cycles = BeatAt(timeUs) / beatsPerCycle;
        return Math.Min(Math.BitDecrement(1), cycles - Math.Floor(cycles));
    }
}

/// <summary>按微秒起点严格递增的固定分段，可按源行开唱时间锁定同一外观。</summary>
public sealed class SectionMap<T>
{
    private readonly ImmutableArray<(long StartUs, T Value)> _sections;
    private readonly T _fallback;

    /// <summary>第一段之前与缺少源行时间时使用 fallback。起点相对于调用时指定的原点。</summary>
    public SectionMap(T fallback, ImmutableArray<(long StartUs, T Value)> sections)
    {
        if (sections.IsDefault) throw new ArgumentException("分段列表未初始化。", nameof(sections));
        for (int i = 1; i < sections.Length; i++)
            if (sections[i].StartUs <= sections[i - 1].StartUs)
                throw new ArgumentException("分段起点必须严格递增。", nameof(sections));
        _sections = sections;
        _fallback = fallback;
    }

    /// <summary>二分查找 timeUs - originUs 已经到达的最后一段。边界归新段。</summary>
    public T At(long timeUs, long originUs = 0)
    {
        Int128 relative = (Int128)timeUs - originUs;
        int low = 0, high = _sections.Length;
        while (low < high)
        {
            int mid = low + ((high - low) >> 1);
            if (_sections[mid].StartUs <= relative) low = mid + 1;
            else high = mid;
        }
        return low == 0 ? _fallback : _sections[low - 1].Value;
    }

    /// <summary>按源行的起唱时刻选段。预读、切镜与退场不影响结果。</summary>
    public T ForLine(SourceLine line, long originUs = 0)
    {
        ArgumentNullException.ThrowIfNull(line);
        return line.TimeRange is { IsValid: true } range ? At(range.StartUs, originUs) : _fallback;
    }
}
