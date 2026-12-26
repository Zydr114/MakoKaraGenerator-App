using System.Collections.Immutable;
using System.Runtime.InteropServices;

namespace MakoKaraGenerator.Scripting.V2;

// 脚本只取得分析结果，读取器由宿主保管。每个固定轨共享标量、节奏和有限的最近频谱跳。
internal sealed class AudioAnalysisGrid
{
    internal const long HopUs = 20_000;
    internal const int BinCount = 1025;
    internal const double BinHz = 48_000d / 2048;
    private readonly Lock _gate = new();
    private readonly Action<int, float[]>? _readHop;
    private readonly Func<int, (float Rms, float Peak, float Waveform)>? _readPcm;
    private readonly string? _revision;
    private readonly Dictionary<(int First, int End), float[]> _bands = [];
    private readonly (int Hop, ImmutableArray<float> Bins)[] _recent = new (int, ImmutableArray<float>)[8];
    private AudioRhythm? _rhythm;
    private SpectralValues? _spectral;
    private PcmValues? _pcm;

    internal AudioAnalysisGrid(AudioAvailability unavailable) => Availability = unavailable;

    internal AudioAnalysisGrid(long durationUs, int hopCount, Action<int, float[]> readHop,
        Func<int, (float Rms, float Peak, float Waveform)>? readPcm, string revision)
    {
        ArgumentNullException.ThrowIfNull(readHop);
        ArgumentException.ThrowIfNullOrWhiteSpace(revision);
        if (hopCount is <= 0 or > 45_000 || durationUs <= (hopCount - 1) * HopUs || durationUs > hopCount * HopUs)
            throw new ArgumentOutOfRangeException(nameof(hopCount), "频谱跳数必须完整覆盖音轨的半开时长。");
        Availability = AudioAvailability.Available;
        DurationUs = durationUs; Count = hopCount; _readHop = readHop; _readPcm = readPcm; _revision = revision;
    }

    internal AudioAvailability Availability { get; }
    internal long DurationUs { get; }
    internal int Count { get; }

    internal AudioAvailability At(long timeUs) => Availability == AudioAvailability.Available
        && (timeUs < 0 || timeUs >= DurationUs) ? AudioAvailability.OutsideRange : Availability;

    internal ImmutableArray<float> Spectrum(int hop)
    {
        lock (_gate)
        {
            ref var entry = ref _recent[hop % _recent.Length];
            if (entry.Hop == hop && !entry.Bins.IsDefault) return entry.Bins;
            var bins = new float[BinCount];
            _readHop!(hop, bins);
            entry = (hop, ImmutableCollectionsMarshal.AsImmutableArray(bins));
            return entry.Bins;
        }
    }

    internal sealed record PcmValues(float[] Rms, float[] Peak, float[] Waveform);
    internal sealed record SpectralValues(float[] Flux, float[] Centroid);

    internal PcmValues Pcm(CancellationToken token)
    {
        lock (_gate)
        {
            if (_pcm is not null) return _pcm;
            if (Count != 0 && _readPcm is null)
                throw new EffectOutputException("AudioPcmStatisticsMissing", "当前频谱轨缺少时域统计。");
            var result = new PcmValues(new float[Count], new float[Count], new float[Count]);
            for (int hop = 0; hop < Count; hop++)
            {
                token.ThrowIfCancellationRequested();
                var (rms, peak, waveform) = _readPcm!(hop);
                if (!float.IsFinite(rms) || !float.IsFinite(peak) || !float.IsFinite(waveform) || rms < 0 || peak < 0)
                    throw new EffectOutputException("InvalidAudioPcmStatistics", "时域统计必须有限且幅值非负。");
                result.Rms[hop] = rms; result.Peak[hop] = peak; result.Waveform[hop] = waveform;
            }
            return _pcm = result;
        }
    }

    internal SpectralValues Spectral(CancellationToken token)
    {
        lock (_gate)
        {
            if (_spectral is not null) return _spectral;
            var result = new SpectralValues(new float[Count], new float[Count]);
            float[] current = new float[BinCount], previous = new float[BinCount];
            for (int hop = 0; hop < Count; hop++)
            {
                token.ThrowIfCancellationRequested();
                _readHop!(hop, current);
                double total = 0, weighted = 0, flux = 0;
                for (int bin = 0; bin < current.Length; bin++)
                {
                    double value = current[bin];
                    total += value;
                    weighted += value * bin;
                    flux += Math.Max(0, value - previous[bin]);
                }
                result.Centroid[hop] = total == 0 ? 0 : (float)(weighted / total * BinHz);
                result.Flux[hop] = (float)(flux / BinCount);
                (current, previous) = (previous, current);
            }
            return _spectral = result;
        }
    }

    internal AudioRhythm Rhythm(CancellationToken token)
    {
        lock (_gate)
            return _rhythm ??= new(this, Spectral(token).Flux, _revision, token);
    }

    // 不同实例声明相同频带时共用结果。共享缓存满后仍允许符合实例预算的声明独立计算。
    internal float[] Band(int first, int end, CancellationToken token)
    {
        lock (_gate)
        {
            if (_bands.TryGetValue((first, end), out var saved)) return saved;
            var result = new float[Count];
            var bins = new float[BinCount];
            for (int hop = 0; hop < Count; hop++)
            {
                token.ThrowIfCancellationRequested();
                _readHop!(hop, bins);
                for (int i = first; i < end; i++)
                    result[hop] = Math.Max(result[hop], bins[i]);
            }
            token.ThrowIfCancellationRequested();
            if (_bands.Count < 32) _bands.Add((first, end), result);
            return result;
        }
    }
}
