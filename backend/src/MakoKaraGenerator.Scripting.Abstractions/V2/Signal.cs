namespace MakoKaraGenerator.Scripting.V2;

/// <summary>固定主音轨的预烘信号。支持 float、Vector2 和 ColorRgba，滤波按分量进行，颜色始终钳至 [0,1]。</summary>
/// <remarks>在 Declare 中构造并保存至准备记录。Sample 按歌曲微秒时钟直接寻址，不推进任何滤波状态。</remarks>
public sealed class Signal<T> where T : struct
{
    private readonly Func<float[][], int, T> _read;
    internal AudioMix Owner { get; }
    internal float[][] Channels { get; }

    internal Signal(AudioMix owner, float[][] channels, Func<float[][], int, T> read)
    {
        Owner = owner; Channels = channels; _read = read;
    }

    /// <summary>主音轨分析可用性。</summary>
    public AudioAvailability Availability => Owner.Availability;

    /// <summary>指定时间的可用性，区分静音、缺失和越界。</summary>
    public AudioAvailability AvailabilityAt(long timeUs) => Owner.AvailabilityAt(timeUs);

    /// <summary>以 20 ms 左端保持采样，越界和不可用返回 null。</summary>
    public T? Sample(long timeUs) => AvailabilityAt(timeUs) == AudioAvailability.Available
        ? _read(Channels, (int)(timeUs / AudioAnalysisGrid.HopUs)) : null;

    /// <summary>将各分量从一个非零宽区间线性映射至另一区间，区间外继续线性延伸。</summary>
    public Signal<T> Remap(double inMin, double inMax, double outMin, double outMax)
    {
        Point2.Finite(inMin); Point2.Finite(inMax); Point2.Finite(outMin); Point2.Finite(outMax);
        ArgumentOutOfRangeException.ThrowIfEqual(inMax, inMin);
        return Transform(new(nameof(Remap), this, A: inMin, B: inMax, C: outMin, D: outMax),
            (values, _, i) => outMin + (values[i] - inMin) / (inMax - inMin) * (outMax - outMin));
    }

    /// <summary>将每个分量限制在闭区间。</summary>
    public Signal<T> Clamp(double min = 0, double max = 1)
    {
        Point2.Finite(min); Point2.Finite(max);
        ArgumentOutOfRangeException.ThrowIfLessThan(max, min);
        return Transform(new(nameof(Clamp), this, A: min, B: max), (values, _, i) => Math.Clamp(values[i], min, max));
    }

    /// <summary>以 [0,1] 范围内的固定权重混合两条同类型信号。</summary>
    public Signal<T> Mix(Signal<T> other, double amount)
    {
        Owner.RequireOwner(other);
        ColorRgba.Unit(amount);
        return Transform(new(nameof(Mix), this, other, A: amount),
            (values, channel, i) => (1 - amount) * values[i] + amount * other.Channels[channel][i]);
    }

    /// <summary>延迟若干毫秒，向上取整到整跳，缺失的前导区间补零。</summary>
    public Signal<T> Delay(double delayMs)
    {
        int delay = Steps(delayMs);
        return Transform(new(nameof(Delay), this, A: delay), (values, _, i) => i < delay ? 0 : values[i - delay]);
    }

    /// <summary>包含当前跳的因果移动平均。窗口向上取整为整跳，开头按有效样本数归一化。</summary>
    public Signal<T> Smooth(double windowMs)
    {
        int count = Math.Max(1, Steps(windowMs));
        double sum = 0;
        return Transform(new(nameof(Smooth), this, A: count), (values, _, i) =>
        {
            if (i == 0) sum = 0;
            if (i >= count) sum -= values[i - count];
            sum += values[i];
            return sum / Math.Min(i + 1, count);
        });
    }

    /// <summary>按上升和下降时间常数做指数平滑，从零起算，0 ms 表示即时跟随。</summary>
    public Signal<T> AttackRelease(double attackMs, double releaseMs)
    {
        double attack = Coefficient(attackMs), release = Coefficient(releaseMs);
        double last = 0;
        return Transform(new(nameof(AttackRelease), this, A: attackMs, B: releaseMs), (values, _, i) =>
        {
            if (i == 0) last = 0;
            last += (values[i] - last) * (values[i] > last ? attack : release);
            return last;
        });

        static double Coefficient(double ms)
        {
            Point2.Finite(ms);
            ArgumentOutOfRangeException.ThrowIfNegative(ms);
            return ms == 0 ? 1 : 1 - Math.Exp(-20 / ms);
        }
    }

    /// <summary>积分至每跳起点，单位为输入值乘秒，歌曲起点为零。</summary>
    public Signal<T> Integral()
    {
        double sum = 0;
        return Transform(new(nameof(Integral), this), (values, _, i) =>
        {
            if (i == 0) sum = 0;
            else sum += values[i - 1] * .02;
            return sum;
        });
    }

    private static int Steps(double ms)
    {
        Point2.Finite(ms);
        ArgumentOutOfRangeException.ThrowIfNegative(ms);
        return (int)Math.Min(int.MaxValue, Math.Ceiling(ms / 20));
    }

    private Signal<T> Transform(AudioSignalRequest key, Func<float[], int, int, double> transform)
        => Owner.Bake(key, Channels.Length, () =>
        {
            var result = new float[Channels.Length][];
            for (int c = 0; c < Channels.Length; c++)
            {
                var input = Channels[c];
                var output = result[c] = new float[input.Length];
                for (int i = 0; i < input.Length; i++)
                {
                    double value = transform(input, c, i);
                    if (!double.IsFinite(value) || Math.Abs(value) > float.MaxValue)
                        throw new EffectOutputException("AudioSignalNonFinite", "预烘信号的分量必须在有限浮点范围内。");
                    output[i] = (float)(typeof(T) == typeof(ColorRgba) ? Math.Clamp(value, 0, 1) : value);
                }
            }
            return result;
        }, _read);
}
