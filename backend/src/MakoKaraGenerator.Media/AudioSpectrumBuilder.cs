using System.Numerics;

namespace MakoKaraGenerator.Media;

/// <summary>48 kHz 单声道的流式单侧幅度谱，每个 20 ms 步长产生一份独立的频带数组。</summary>
internal sealed class AudioSpectrumBuilder(Action<float[]> emit)
{
    public const int WindowSize = 2048;
    public const int BinCount = WindowSize / 2 + 1;
    public const int HopSamples = AudioFeatureAnalyzer.HopSamples;

    private static readonly double[] Window = Enumerable.Range(0, WindowSize)
        .Select(i => .5 - .5 * Math.Cos(Math.Tau * i / WindowSize)).ToArray();
    private static readonly Complex[] Roots = Enumerable.Range(0, WindowSize / 2)
        .Select(i => Complex.FromPolarCoordinates(1, -Math.Tau * i / WindowSize)).ToArray();
    private static readonly int[] Order = BitReversedOrder();

    private readonly Action<float[]> _emit = emit ?? throw new ArgumentNullException(nameof(emit));
    private readonly float[] _samples = new float[WindowSize];
    private readonly Complex[] _fft = new Complex[WindowSize];
    // 窗中心对齐 hop 起点。首窗左半补零，后续只保留相邻窗重叠的样本。
    private int _fill = WindowSize / 2;
    private bool _completed;

    public void Append(ReadOnlySpan<float> samples, CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        if (_completed) throw new InvalidOperationException("频谱分析已经完成。");
        foreach (float value in samples)
        {
            if (!float.IsFinite(value))
                throw new AudioAnalysisException("NonFiniteAudioSample", "音频 PCM 含非有限采样。");
            _samples[_fill++] = value;
            if (_fill == WindowSize) EmitWindow(token);
        }
    }

    public void Complete(CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        if (_completed) throw new InvalidOperationException("频谱分析已经完成。");
        if (_fill == WindowSize / 2)
            throw new AudioAnalysisException("AudioEmptyDecodedStream", "音轨没有实际解码采样。");
        _completed = true;
        // 只有窗中心仍在真实 PCM 内才补齐右侧，保证短尾计一次、整步末端不多计。
        while (_fill > WindowSize / 2)
        {
            _samples.AsSpan(_fill).Clear();
            EmitWindow(token);
        }
    }

    private void EmitWindow(CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        for (int i = 0; i < WindowSize; i++) _fft[Order[i]] = new(_samples[i] * Window[i], 0);
        // 基 2 时间抽取 FFT，旋转因子和位反转表由所有实例共享。
        for (int width = 2; width <= WindowSize; width *= 2)
        {
            int half = width / 2, stride = WindowSize / width;
            for (int start = 0; start < WindowSize; start += width)
            for (int k = 0; k < half; k++)
            {
                int index = start + k;
                Complex even = _fft[index], odd = _fft[index + half] * Roots[k * stride];
                _fft[index] = even + odd;
                _fft[index + half] = even - odd;
            }
        }

        // 周期 Hann 窗的权重和为 N/2。仅存在负频率镜像的频带需要合并双侧幅值。
        var bins = new float[BinCount + 3];
        for (int i = 0; i < BinCount; i++)
        {
            double scale = i == 0 || i == WindowSize / 2 ? 2d / WindowSize : 4d / WindowSize;
            bins[i] = (float)(_fft[i].Magnitude * scale);
            if (!float.IsFinite(bins[i]))
                throw new AudioAnalysisException("NonFiniteAudioSpectrum", "频谱幅值超过有限浮点范围。");
        }
        // PCM 统计只覆盖本跳真实采样。末跳补零只参与 FFT，绝不稀释 RMS。
        var hop = _samples.AsSpan(WindowSize / 2, Math.Min(HopSamples, _fill - WindowSize / 2));
        double squares = 0;
        float peak = 0;
        foreach (float value in hop)
        {
            squares += (double)value * value;
            peak = Math.Max(peak, Math.Abs(value));
        }
        bins[BinCount] = (float)Math.Sqrt(squares / hop.Length);
        bins[BinCount + 1] = peak;
        bins[BinCount + 2] = hop[0];
        _fill -= HopSamples;
        _samples.AsSpan(HopSamples, _fill).CopyTo(_samples);
        token.ThrowIfCancellationRequested();
        _emit(bins);
        token.ThrowIfCancellationRequested();
    }

    private static int[] BitReversedOrder()
    {
        var order = new int[WindowSize];
        for (int i = 1; i < WindowSize; i++)
            order[i] = (order[i >> 1] >> 1) | ((i & 1) * (WindowSize / 2));
        return order;
    }
}
