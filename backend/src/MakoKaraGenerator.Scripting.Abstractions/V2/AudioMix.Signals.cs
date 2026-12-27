namespace MakoKaraGenerator.Scripting.V2;

internal readonly record struct AudioSignalRequest(string Method, object? First = null, object? Second = null,
    object? Third = null, object? Fourth = null, double A = 0, double B = 0, double C = 0, double D = 0);

public sealed partial class AudioMix
{
    private Dictionary<AudioSignalRequest, object>? _declarations = [];
    private int _declaredBands;
    private long _declaredBytes;

    /// <summary>在 Declare 中预烘频带峰值，取 [lowHz, highHz) 内最大单侧线性幅度，24 kHz 端点包含 Nyquist。</summary>
    /// <remarks>窄于原始频点且没有中心落入的区间取最接近区间中心的频点。</remarks>
    public Signal<float> Band(double lowHz, double highHz)
    {
        Point2.Finite(lowHz); Point2.Finite(highHz);
        if (lowHz is < 0 or >= 24_000) throw new ArgumentOutOfRangeException(nameof(lowHz));
        if (highHz <= lowHz || highHz > 24_000) throw new ArgumentOutOfRangeException(nameof(highHz));
        int first = (int)Math.Ceiling(lowHz / AudioAnalysisGrid.BinHz);
        int end = highHz == 24_000 ? AudioAnalysisGrid.BinCount : (int)Math.Ceiling(highHz / AudioAnalysisGrid.BinHz);
        if (first == end)
        {
            first = (int)Math.Round((lowHz + highHz) / (2 * AudioAnalysisGrid.BinHz));
            end = first + 1;
        }
        return Scalar(new(nameof(Band), A: first, B: end), () => _grid.Band(first, end, _declarationToken));
    }

    /// <summary>在 Declare 中选择每跳的真实 PCM 均方根。</summary>
    public Signal<float> Rms() => Scalar(new(nameof(Rms)), () => _grid.Pcm(_declarationToken).Rms);
    /// <summary>在 Declare 中选择每跳的绝对峰值。</summary>
    public Signal<float> Peak() => Scalar(new(nameof(Peak)), () => _grid.Pcm(_declarationToken).Peak);
    /// <summary>在 Declare 中选择每跳起点的带符号样本。</summary>
    public Signal<float> Waveform() => Scalar(new(nameof(Waveform)), () => _grid.Pcm(_declarationToken).Waveform);
    /// <summary>在 Declare 中选择每跳的正向谱通量。</summary>
    public Signal<float> SpectralFlux() => Scalar(new(nameof(SpectralFlux)), () => _grid.Spectral(_declarationToken).Flux);
    /// <summary>在 Declare 中选择每跳的频谱重心，单位 Hz。</summary>
    public Signal<float> SpectralCentroid() => Scalar(new(nameof(SpectralCentroid)), () => _grid.Spectral(_declarationToken).Centroid);

    /// <summary>在 Declare 中按分量合成一个向量信号。</summary>
    public Signal<Vector2> Vector(Signal<float> x, Signal<float> y)
    {
        RequireOwner(x); RequireOwner(y);
        return Bake<Vector2>(new(nameof(Vector), x, y), 2, () => [x.Channels[0], y.Channels[0]],
            static (values, i) => new(values[0][i], values[1][i]));
    }

    /// <summary>在 Declare 中合成直乘 sRGB 信号，各通道钳至 [0,1]，默认完全不透明。</summary>
    public Signal<ColorRgba> Color(Signal<float> red, Signal<float> green, Signal<float> blue, Signal<float>? alpha = null)
    {
        RequireOwner(red); RequireOwner(green); RequireOwner(blue);
        if (alpha is not null) RequireOwner(alpha);
        return Bake<ColorRgba>(new(nameof(Color), red, green, blue, alpha), 4, () =>
        {
            float[][] values = [new float[_grid.Count], new float[_grid.Count], new float[_grid.Count], new float[_grid.Count]];
            for (int i = 0; i < _grid.Count; i++)
            {
                values[0][i] = Math.Clamp(red.Channels[0][i], 0, 1);
                values[1][i] = Math.Clamp(green.Channels[0][i], 0, 1);
                values[2][i] = Math.Clamp(blue.Channels[0][i], 0, 1);
                values[3][i] = alpha is null ? 1 : Math.Clamp(alpha.Channels[0][i], 0, 1);
            }
            return values;
        }, static (values, i) => new(values[0][i], values[1][i], values[2][i], values[3][i]));
    }

    private Signal<float> Scalar(AudioSignalRequest key, Func<float[]> source)
        => Bake(key, 1, () => [source()], static (values, i) => values[0][i]);

    internal void RequireOwner<T>(Signal<T> value) where T : struct
    {
        ArgumentNullException.ThrowIfNull(value);
        if (!ReferenceEquals(this, value.Owner))
            throw new EffectOutputException("AudioSignalOwnerMismatch", "合成信号须由同一次 Declare 创建。");
    }

    internal Signal<T> Bake<T>(AudioSignalRequest key, int channels, Func<float[][]> build,
        Func<float[][], int, T> read) where T : struct
    {
        if (_declarations is null)
            throw new EffectOutputException("InvalidOutputStage", "音频信号只能在 Declare 中创建。");
        _declarationToken.ThrowIfCancellationRequested();
        if (_declarations.TryGetValue(key, out var saved)) return (Signal<T>)saved;
        long bytes = (long)channels * _grid.Count * sizeof(float);
        bool band = key.Method == nameof(Band);
        if (_declarations.Count >= 64 || _declaredBytes + bytes > 8 * 1024 * 1024 || band && _declaredBands >= 8)
            throw new EffectOutputException("AudioSignalBudgetExceeded", "单个实例最多预烘 8 个频带、64 个信号节点、8 MiB 数据。");
        var result = new Signal<T>(this, build(), read);
        _declarationToken.ThrowIfCancellationRequested();
        _declarations.Add(key, result);
        if (band) _declaredBands++;
        _declaredBytes += bytes;
        return result;
    }
}
