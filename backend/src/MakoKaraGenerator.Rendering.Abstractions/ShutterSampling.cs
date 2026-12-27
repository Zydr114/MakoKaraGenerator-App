using System.Collections.Immutable;
using MakoKaraGenerator.Core.Time;

namespace MakoKaraGenerator.Rendering;

/// <summary>快门内一个去重后的绝对歌曲时刻，权重包含量化到此微秒的所有子区间。</summary>
public readonly record struct ShutterSample(long TimeUs, double Weight);

/// <summary>只按工程时基与已排序的全局切镜求值，不接受导出分段边界或前一帧状态。</summary>
public static class ShutterSampling
{
    /// <summary>先裁剪曝光窗，再在等分区间中点采样。切点属于右侧新镜头，工程尾不包含在内。</summary>
    public static ImmutableArray<ShutterSample> Uniform(long timeUs, FrameRate rate, long? durationUs,
        ImmutableArray<long> cutTimesUs, double shutterAngle, int sampleCount)
    {
        ArgumentOutOfRangeException.ThrowIfNegative(timeUs);
        if (durationUs is <= 0) throw new ArgumentOutOfRangeException(nameof(durationUs));
        if (rate.Numerator <= 0 || rate.Denominator <= 0) throw new ArgumentOutOfRangeException(nameof(rate));
        if (!double.IsFinite(shutterAngle) || shutterAngle is < 0 or > 360) throw new ArgumentOutOfRangeException(nameof(shutterAngle));
        if (sampleCount is < 1 or > 16) throw new ArgumentOutOfRangeException(nameof(sampleCount));
        long center = durationUs is { } end ? Math.Min(timeUs, end - 1) : timeUs;
        if (sampleCount == 1 || shutterAngle == 0) return [new(center, 1)];

        long left = 0, right = durationUs - 1 ?? long.MaxValue;
        if (!cutTimesUs.IsDefaultOrEmpty)
        {
            int index = cutTimesUs.BinarySearch(center);
            int next = index < 0 ? ~index : index + 1;
            if (next > 0) left = Math.Max(0, cutTimesUs[next - 1]);
            if (next < cutTimesUs.Length) right = Math.Min(right, cutTimesUs[next] - 1);
        }

        // 以歌曲中心为基准计算有理帧长，避免使用近似 fps 或将大微秒时间戳转换为 double。
        decimal half = 1_000_000m * rate.Denominator * (decimal)shutterAngle / (720m * rate.Numerator);
        decimal start = Math.Max(left, center - half), stop = Math.Min((decimal)right + 1, center + half);
        var samples = ImmutableArray.CreateBuilder<ShutterSample>(sampleCount);
        int count = 0;
        long previous = -1;
        for (int i = 0; i < sampleCount; i++)
        {
            decimal middle = start + (stop - start) * (2 * i + 1) / (2 * sampleCount);
            long current = (long)Math.Clamp(decimal.Round(middle), left, right);
            if (current != previous)
            {
                if (count > 0) samples.Add(new(previous, (double)count / sampleCount));
                previous = current;
                count = 0;
            }
            count++;
        }
        samples.Add(new(previous, (double)count / sampleCount));
        return samples.DrainToImmutable();
    }
}
