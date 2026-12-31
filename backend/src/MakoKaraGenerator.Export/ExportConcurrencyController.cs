using System.Numerics;
using MakoKaraGenerator.Rendering;

namespace MakoKaraGenerator.Export;

/// <summary>
/// 控制已经发出但尚未交给编码器的帧数。绘制设备和编码参数在会话内不变。
/// </summary>
internal sealed class ExportConcurrencyController
{
    private const long MiB = 1024 * 1024;
    private readonly int _maximum;
    private readonly bool _automatic;
    private int _sampleFrames;
    private TimeSpan _sampleStart = TimeSpan.MinValue;
    private TimeSpan _writeWait;
    private int _cooldown;
    private bool _wasSaturated;
    private bool _probingContention;
    private int _quietSamples;
    private TimeSpan _nextProbe;
    private double _referenceFps;
    private int _previousLimit;

    internal ExportConcurrencyController(int maximum, bool automatic)
    {
        _maximum = Limit = Math.Max(1, maximum);
        _automatic = automatic && maximum > 2;
    }

    internal int Limit { get; private set; }

    internal static int AutoParallelism(int width, int height, int frames, int processorCount, long availableMemory)
    {
        // 每通道至少包含线性 F16、sRGB、输出缓冲及中间表面。为效果、解码器和编码器留出余量。
        long pixels = (long)width * height;
        if (pixels > int.MaxValue / 4) return 1;
        long perLane = 32 * MiB + pixels * 24;
        long budget = availableMemory > 0 ? availableMemory / 4 : 1024 * MiB;
        int memoryLimit = (int)Math.Clamp(budget / perLane, 1, 16);
        int workLimit = Math.Max(2, frames / 24);
        return Math.Clamp(processorCount, 1, Math.Min(memoryLimit, workLimit));
    }

    internal static int EncoderQueueCapacity(int width, int height, PixelFormat format, long availableMemory)
    {
        // ArrayPool 会按二次幂向上取整。对超大画面至少保留一次异步交接。
        long pixels = (long)width * height;
        if (pixels > 96 * MiB) return 1;
        long bytes = format == PixelFormat.Nv12 ? pixels * 3 / 2 : pixels * 4;
        var bucket = (long)BitOperations.RoundUpToPowerOf2((ulong)Math.Max(1, bytes));
        long budget = availableMemory > 0 ? Math.Clamp(availableMemory / 64, 48 * MiB, 96 * MiB) : 96 * MiB;
        return (int)Math.Clamp(budget / bucket, 1, FfmpegEncodingSession.FrameQueueCapacity);
    }

    internal void Observe(TimeSpan elapsed, TimeSpan encoderWait, double? cpuPercent, double? gpuPercent)
    {
        if (!_automatic) return;
        // 首帧通常含 JIT、管线编译和视频 seek，不把这段时间算到任何采样窗口。
        if (_sampleStart == TimeSpan.MinValue)
        {
            _sampleStart = elapsed;
            return;
        }
        _writeWait += encoderWait;
        _sampleFrames++;
        var duration = elapsed - _sampleStart;
        if (_sampleFrames < Math.Max(12, Limit * 2) || duration < TimeSpan.FromMilliseconds(750)) return;

        double fps = _sampleFrames / duration.TotalSeconds;
        bool encodingBound = _writeWait > duration * 0.25;
        _writeWait = TimeSpan.Zero;
        _sampleFrames = 0;
        _sampleStart = elapsed;

        bool saturated = cpuPercent is >= 95 || gpuPercent is >= 95;
        bool sustained = saturated && _wasSaturated;
        _wasSaturated = saturated;
        if (_previousLimit > 0)
        {
            // 调整后至少再观察一整个窗口。若吞吐明显下降，撤销此次调整并延长冷却。
            bool rollback = fps < _referenceFps * (_probingContention ? 1.03 : 0.95);
            if (rollback) Limit = _previousLimit;
            _previousLimit = 0;
            _cooldown = _probingContention && !rollback ? 12 : rollback ? 5 : 1;
            _probingContention = false;
            return;
        }
        if (_cooldown > 0)
        {
            _cooldown--;
            return;
        }

        // 整机利用率只作为试调信号，编码器写入阻塞时间更能反映本任务的压力。
        int step = Math.Max(1, Limit / 4);
        int target;
        if (encodingBound) target = Math.Max(2, Limit - step);
        else if (sustained && Limit > Math.Max(2, _maximum / 2))
            target = Math.Max(Math.Max(2, _maximum / 2), Limit - step);
        else if (saturated) return;
        else if (Limit < _maximum) target = Math.Min(_maximum, Limit + step);
        else
        {
            // 带宽争用和队列同步未必表现为 GPU 满载。偶尔试用较小窗口，只有实测加速才保留。
            if (elapsed < _nextProbe || ++_quietSamples < 4) return;
            target = Limit - step;
            _nextProbe = elapsed + TimeSpan.FromSeconds(30);
            _probingContention = true;
        }
        _quietSamples = 0;
        if (target == Limit) return;
        _previousLimit = Limit;
        _referenceFps = fps;
        Limit = target;
    }
}
