using System.Collections.Immutable;

namespace MakoKaraGenerator.Scripting.V2;

/// <summary>固定频谱轨上的音频事件。强度与置信度在 [0,1] 内，跳转和分段不改变身份。</summary>
public sealed record AudioRhythmEvent(EventId EventId, long TimeUs, float Strength, float Confidence);

/// <summary>只读的起音和节拍索引；节拍由连续起音间隔估计，没有足够证据时不推算速度。</summary>
public sealed class AudioRhythm
{
    private readonly AudioAnalysisGrid _grid;
    private readonly ImmutableArray<AudioRhythmEvent> _onsets;
    private readonly ImmutableArray<AudioRhythmEvent> _beats;
    private readonly long[] _periods;

    internal AudioRhythm(AudioAnalysisGrid grid, float[] flux, string? revision, CancellationToken token)
    {
        _grid = grid;
        if (flux.Length == 0 || flux.Max() == 0)
        {
            _onsets = []; _beats = []; _periods = [];
            return;
        }

        // 相对全曲强度和前 160 ms 均值双重筛选局部峰值。80 ms 内的相邻峰仅保留最强者。
        double maximum = flux.Max();
        List<AudioRhythmEvent> onsets = [];
        for (int i = 0; i < flux.Length; i++)
        {
            token.ThrowIfCancellationRequested();
            double peak = flux[i];
            if (peak < maximum * .025 || i > 0 && peak <= flux[i - 1] || i + 1 < flux.Length && peak < flux[i + 1]) continue;
            double baseline = 0;
            for (int j = Math.Max(0, i - 8); j < i; j++) baseline += flux[j] / 8d;
            if (peak <= baseline * 1.5) continue;
            long timeUs = i * AudioAnalysisGrid.HopUs;
            if (onsets.Count > 0 && timeUs - onsets[^1].TimeUs < 80_000)
            {
                if (peak <= flux[onsets[^1].TimeUs / AudioAnalysisGrid.HopUs]) continue;
                onsets.RemoveAt(onsets.Count - 1);
            }
            onsets.Add(new(Id("onset", timeUs), timeUs, (float)(peak / maximum), (float)(1 - baseline / peak)));
        }
        _onsets = [.. onsets];

        // 四个真实起音至少提供三个间隔。用滑动三间隔的中位数检验规律性，允许一跳的量化误差。
        var periods = new long[onsets.Count];
        var confidence = new float[onsets.Count];
        for (int i = 3; i < onsets.Count; i++)
        {
            token.ThrowIfCancellationRequested();
            long a = onsets[i - 2].TimeUs - onsets[i - 3].TimeUs;
            long b = onsets[i - 1].TimeUs - onsets[i - 2].TimeUs;
            long c = onsets[i].TimeUs - onsets[i - 1].TimeUs;
            long low = Math.Min(a, Math.Min(b, c)), high = Math.Max(a, Math.Max(b, c));
            long period = a + b + c - low - high;
            if (period is < 250_000 or > 2_000_000) continue;
            double error = Math.Max(period - low, high - period) / (double)period;
            if (error >= .2) continue;
            for (int j = i - 3; j <= i; j++)
            {
                float score = (float)(1 - error / .2) * onsets[j].Confidence;
                if (score <= confidence[j]) continue;
                periods[j] = period;
                confidence[j] = score;
            }
        }

        List<AudioRhythmEvent> beats = [];
        List<long> acceptedPeriods = [];
        for (int i = 0; i < onsets.Count; i++)
        {
            if (periods[i] == 0) continue;
            var onset = onsets[i];
            beats.Add(new(Id("beat", onset.TimeUs), onset.TimeUs, onset.Strength, confidence[i]));
            acceptedPeriods.Add(periods[i]);
        }
        _beats = [.. beats]; _periods = [.. acceptedPeriods];

        EventId Id(string kind, long timeUs) => new(FormattableString.Invariant($"audio-v1:{revision}:{kind}:{timeUs}"));
    }

    /// <summary>没有可靠拍点与音轨不可用可通过此状态区分。</summary>
    public AudioAvailability Availability => _grid.Availability;
    /// <summary>检查歌曲时刻是否落在真实音轨内。</summary>
    public AudioAvailability AvailabilityAt(long timeUs) => _grid.At(timeUs);
    /// <summary>全部节拍，按歌曲时间递增。</summary>
    public ImmutableArray<AudioRhythmEvent> Beats() => _beats;
    /// <summary>歌内 [startUs, endUs) 的节拍。</summary>
    public ImmutableArray<AudioRhythmEvent> Beats(long startUs, long endUs) => Range(_beats, startUs, endUs);
    /// <summary>全部起音，含尚无法形成节拍的孤立脉冲。</summary>
    public ImmutableArray<AudioRhythmEvent> Onsets() => _onsets;
    /// <summary>歌内 [startUs, endUs) 的起音。</summary>
    public ImmutableArray<AudioRhythmEvent> Onsets(long startUs, long endUs) => Range(_onsets, startUs, endUs);

    /// <summary>最近可靠节拍的每分钟拍数。没有稳定估计或已超出音轨时为空。</summary>
    public float? Bpm(long timeUs)
    {
        int i = Recent(timeUs);
        return i < 0 ? null : 60_000_000f / _periods[i];
    }

    /// <summary>最近可靠节拍以来的周期相位 [0,1)，两拍未更新即失效。</summary>
    public double? Phase(long timeUs)
    {
        int i = Recent(timeUs);
        return i < 0 ? null : (timeUs - _beats[i].TimeUs) % _periods[i] / (double)_periods[i];
    }

    /// <summary>最近可靠节拍的局部置信度，缺失或越界为零。</summary>
    public float Confidence(long timeUs)
    {
        int i = Recent(timeUs);
        return i < 0 ? 0 : _beats[i].Confidence;
    }

    private int Recent(long timeUs)
    {
        if (_grid.At(timeUs) != AudioAvailability.Available) return -1;
        int i = Bound(_beats, timeUs + 1) - 1;
        return i >= 0 && timeUs - _beats[i].TimeUs < 2 * _periods[i] ? i : -1;
    }

    private static ImmutableArray<AudioRhythmEvent> Range(ImmutableArray<AudioRhythmEvent> items, long start, long end)
    {
        ArgumentOutOfRangeException.ThrowIfLessThan(end, start);
        return items[Bound(items, start)..Bound(items, end)];
    }

    private static int Bound(ImmutableArray<AudioRhythmEvent> items, long timeUs)
    {
        int lo = 0, hi = items.Length;
        while (lo < hi)
        {
            int mid = lo + (hi - lo) / 2;
            if (items[mid].TimeUs < timeUs) lo = mid + 1;
            else hi = mid;
        }
        return lo;
    }
}
