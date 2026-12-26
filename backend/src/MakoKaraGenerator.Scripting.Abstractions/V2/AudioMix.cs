using System.Collections.Immutable;
using System.Runtime.InteropServices;

namespace MakoKaraGenerator.Scripting.V2;

/// <summary>单侧频谱的频带中心分布，始终覆盖 0 至 24 kHz。</summary>
public enum FrequencyScale
{
    /// <summary>等间隔 Hz，1025 点时直接取原始 STFT 幅值。</summary>
    Linear,
    /// <summary>对数间隔，原点按一个原生频点平移以保留直流。</summary>
    Logarithmic,
    /// <summary>等间隔 Mel 三角滤波器组。</summary>
    Mel,
}

/// <summary>指定歌曲时刻的单侧线性幅值谱；不可用时 Bins 为空。</summary>
public sealed record AudioSpectrumSample(long TimeUs, AudioAvailability Availability, FrequencyScale Scale,
    ImmutableArray<float> Bins)
{
    /// <summary>指定频带的中心频率，单位为 Hz。</summary>
    public double FrequencyHz(int bin)
    {
        if ((uint)bin >= (uint)Bins.Length) throw new ArgumentOutOfRangeException(nameof(bin));
        return AudioMix.Frequency(bin, Bins.Length, Scale);
    }
}

/// <summary>工程主音轨，不受导出静音、混音矩阵、分段或预览时间顺序影响。</summary>
public sealed partial class AudioMix
{
    private readonly AudioAnalysisGrid _grid;
    private CancellationToken _declarationToken;
    internal AudioMix(AudioAnalysisGrid grid, CancellationToken token)
    {
        _grid = grid;
        _declarationToken = token;
    }
    internal void CloseDeclarations()
    {
        _declarationToken = default;
        // 仅由准备记录持有最终信号。允许回收全部中间结果，关闭后不再构建新链。
        _declarations = null;
    }

    /// <summary>主音轨分析状态。静音的状态仍为 Available。</summary>
    public AudioAvailability Availability => _grid.Availability;
    /// <summary>已分析时为实际音轨的半开时长，单位为微秒。</summary>
    public long? DurationUs => Availability == AudioAvailability.Available ? _grid.DurationUs : null;
    /// <summary>区分不可用和已分析音轨范围之外的查询。</summary>
    public AudioAvailability AvailabilityAt(long timeUs) => _grid.At(timeUs);

    /// <summary>查询包含指定歌曲时刻的分析跳。非原生网格以相邻中心为边界，按三角权重平均线性幅值。</summary>
    public AudioSpectrumSample Spectrum(long timeUs, FrequencyScale scale = FrequencyScale.Linear, int binCount = 1025)
    {
        if (!Enum.IsDefined(scale)) throw new ArgumentOutOfRangeException(nameof(scale));
        if (binCount is < 2 or > AudioAnalysisGrid.BinCount) throw new ArgumentOutOfRangeException(nameof(binCount));
        var state = AvailabilityAt(timeUs);
        if (state != AudioAvailability.Available) return new(timeUs, state, scale, []);
        var bins = _grid.Spectrum(Hop(timeUs));
        if (scale == FrequencyScale.Linear && binCount == bins.Length) return new(timeUs, state, scale, bins);

        var output = new float[binCount];
        for (int i = 0; i < binCount; i++)
        {
            double left = Frequency(Math.Max(i - 1, 0), binCount, scale) / AudioAnalysisGrid.BinHz;
            double center = Frequency(i, binCount, scale) / AudioAnalysisGrid.BinHz;
            double right = Frequency(Math.Min(i + 1, binCount - 1), binCount, scale) / AudioAnalysisGrid.BinHz;
            double sum = 0, weight = 0;
            for (int j = (int)Math.Ceiling(left); j <= right; j++)
            {
                double w = j == center ? 1 : j < center ? (j - left) / (center - left) : (right - j) / (right - center);
                sum += w * bins[j]; weight += w;
            }
            // 比原生分辨率更窄的低频带可能没有落在内部的频点。
            int a = (int)center, b = Math.Min(a + 1, bins.Length - 1);
            output[i] = (float)(weight > 0 ? sum / weight : bins[a] + (bins[b] - bins[a]) * (center - a));
        }
        return new(timeUs, state, scale, ImmutableCollectionsMarshal.AsImmutableArray(output));
    }

    internal static double Frequency(int bin, int count, FrequencyScale scale)
    {
        const double nyquist = 24_000;
        if (bin == count - 1) return nyquist;
        double t = bin / (double)(count - 1);
        return scale switch
        {
            FrequencyScale.Linear => nyquist * t,
            FrequencyScale.Logarithmic => AudioAnalysisGrid.BinHz * (Math.Pow(1 + nyquist / AudioAnalysisGrid.BinHz, t) - 1),
            FrequencyScale.Mel => 700 * (Math.Pow(1 + nyquist / 700, t) - 1),
            _ => throw new ArgumentOutOfRangeException(nameof(scale)),
        };
    }

    private static int Hop(long timeUs) => (int)(timeUs / AudioAnalysisGrid.HopUs);

    /// <summary>当前 20 ms 步内 PCM 的均方根，尾部按实际样本数计算。</summary>
    public float? Rms(long timeUs) => AvailabilityAt(timeUs) == AudioAvailability.Available
        ? _grid.Pcm(_declarationToken).Rms[Hop(timeUs)] : null;

    /// <summary>当前分析步内 PCM 的绝对峰值。</summary>
    public float? Peak(long timeUs) => AvailabilityAt(timeUs) == AudioAvailability.Available
        ? _grid.Pcm(_declarationToken).Peak[Hop(timeUs)] : null;

    /// <summary>当前分析步起点的带符号 PCM 样值。</summary>
    public float? Waveform(long timeUs) => AvailabilityAt(timeUs) == AudioAvailability.Available
        ? _grid.Pcm(_declarationToken).Waveform[Hop(timeUs)] : null;

    /// <summary>相对上一跳各频点正向幅值变化的均值，首跳以零谱为基准。</summary>
    public float? SpectralFlux(long timeUs) => AvailabilityAt(timeUs) == AudioAvailability.Available
        ? _grid.Spectral(_declarationToken).Flux[Hop(timeUs)] : null;

    /// <summary>以频点幅值加权的频谱重心，单位 Hz；有效静音返回 0。</summary>
    public float? SpectralCentroid(long timeUs) => AvailabilityAt(timeUs) == AudioAvailability.Available
        ? _grid.Spectral(_declarationToken).Centroid[Hop(timeUs)] : null;
}
