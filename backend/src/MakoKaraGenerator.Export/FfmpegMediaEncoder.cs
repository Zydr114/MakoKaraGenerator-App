using System.Buffers;
using System.Collections.Immutable;
using System.ComponentModel;
using System.Diagnostics;
using System.Globalization;
using System.Text;
using System.Threading.Channels;
using CliWrap;
using MakoKaraGenerator.Processes;
using MakoKaraGenerator.Rendering;

namespace MakoKaraGenerator.Export;

/// <summary>
/// 用 FFmpeg 把裸像素帧写成视频文件（docs/roadmap.md §10 的 <c>EXPORT-02</c>）。
/// </summary>
/// <remarks>
/// <para>
/// 与 <see cref="MakoKaraGenerator.Media.FfmpegMediaProbe"/> 同样的做法：命令行参数由强类型请求
/// 生成，可执行文件名只在这里出现，界面永远看不到（docs/development.md §12.2）。
/// </para>
/// <para>
/// 取消走 CliWrap 的取消语义：取消标记一响，进程被杀掉，<c>finally</c> 负责收尾。
/// 超时是<b>另一件事</b>——它不该被报成"用户取消了导出"，所以两者分开记账。
/// </para>
/// </remarks>
public sealed class FfmpegMediaEncoder : IMediaEncoder, IGpuZeroCopyEncoderBridge
{
    /// <summary>默认可执行文件名。</summary>
    public const string DefaultExecutableName = "ffmpeg";

    private readonly string _executablePath;

    /// <summary>创建一个编码器。</summary>
    /// <param name="executablePath">FFmpeg 可执行文件路径；省略时使用 PATH 中的 <c>ffmpeg</c>。</param>
    /// <exception cref="ArgumentException"><paramref name="executablePath"/> 为空白时抛出。</exception>
    public FfmpegMediaEncoder(string executablePath = DefaultExecutableName)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(executablePath);
        _executablePath = executablePath;
    }

    internal string ExecutablePath => _executablePath;

    /// <inheritdoc/>
    public bool SupportsFastPixelFormats => true;

    /// <inheritdoc/>
    public async Task<GpuZeroCopyEncoderPlan?> TryPlanGpuZeroCopyAsync(
        VideoEncodingRequest request,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(request);
        Validate(request);

        if (!OperatingSystem.IsLinux() || !request.Format.Profile().SupportsZeroCopy
            || request.EncodingOptions?.HasVideoOverrides == true)
            return null;
        if (Environment.GetEnvironmentVariable("MAKO_EXPORT_DISABLE_GPU_ZEROCOPY") == "1")
            return null;
        if (request.Width < 256 || request.Height < 144 || request.Width % 4 != 0 || request.Height % 2 != 0)
            return null;

        ExportVideoEncoder resolved = request.VideoEncoder;
        if (resolved == ExportVideoEncoder.Auto)
        {
            resolved = await HardwareEncoderProbe.ResolveBestAsync(_executablePath, request.Format, resolved, cancellationToken)
                .ConfigureAwait(false);
        }
        if (resolved != ExportVideoEncoder.Vaapi)
            return null;

        string? vaapiDevice = request.VaapiDevicePath ?? HardwareEncoderProbe.TryFindLinuxVaapiDevice();
        if (string.IsNullOrWhiteSpace(vaapiDevice))
            return null;

        VideoEncodingRequest effective = request with
        {
            VideoEncoder = ExportVideoEncoder.Vaapi,
            VaapiDevicePath = vaapiDevice,
            InputPixelFormat = PixelFormat.Nv12,
        };
        string fullOutput = Path.GetFullPath(effective.OutputPath);
        string dir = Path.GetDirectoryName(fullOutput)!;
        string stem = Path.GetFileNameWithoutExtension(fullOutput);
        string ext = Path.GetExtension(fullOutput);
        string videoTempPath = Path.Combine(dir, "." + stem + "." + Guid.NewGuid().ToString("N") + ".gpuenc" + ext);
        int qp = FfmpegCommandLine.HardwareQp(effective.Quality.Quality);
        return new GpuZeroCopyEncoderPlan(effective, vaapiDevice, videoTempPath, qp, effective.MaximumOutputBytes);
    }

    /// <inheritdoc/>
    public async Task<VideoEncodingResult> FinalizeGpuZeroCopyAsync(
        GpuZeroCopyEncoderPlan plan,
        GpuZeroCopyExportStats stats,
        string hardwareEncoderSettings,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(plan);
        ArgumentNullException.ThrowIfNull(stats);

        VideoEncodingRequest request = plan.EffectiveRequest;
        if (string.IsNullOrWhiteSpace(request.AudioPath))
        {
            long size = ReadFileLengthSafe(plan.VideoTemporaryPath);
            if (request.MaximumOutputBytes is { } limit && size > limit)
            {
                TryDeleteQuietly(plan.VideoTemporaryPath);
                throw new OutputSizeLimitExceededException(
                    limit,
                    size,
                    string.Create(CultureInfo.InvariantCulture,
                        $"编码输出体积（{size} 字节）超过允许上限（{limit} 字节），已终止编码并清理临时文件。"));
            }
            if (size <= 0)
            {
                TryDeleteQuietly(plan.VideoTemporaryPath);
                throw new IOException("零拷贝编码产物为空，原输出保持。");
            }
            return new VideoEncodingResult(
                ExitCode: 0,
                FramesWritten: stats.FramesWritten,
                DroppedFrames: 0,
                OutputByteSize: size,
                Log: [$"mako_gpu_export: {hardwareEncoderSettings}, frames={stats.FramesWritten}, gpuCopies={stats.GpuCopies}, repeated={stats.FramesRepeated}, cpuReadbacks={stats.CpuReadbacks}"],
                Artifact: new VideoEncodingArtifact(plan.VideoTemporaryPath))
            {
                HardwareEncoderSettings = hardwareEncoderSettings,
            };
        }

        // Finish 已把纯视频临时文件交给这里。构造路径和封装参数失败时也必须清理它。
        string? muxTempPath = null;
        try
        {
            cancellationToken.ThrowIfCancellationRequested();
            string fullOutput = Path.GetFullPath(request.OutputPath);
            muxTempPath = Path.Combine(
                Path.GetDirectoryName(fullOutput)!,
                "." + Path.GetFileNameWithoutExtension(fullOutput) + "." + Guid.NewGuid().ToString("N") + ".encoding" + Path.GetExtension(fullOutput));
            IReadOnlyList<string> args = FfmpegCommandLine.BuildAudioRemux(
                request with { OutputPath = muxTempPath, Overwrite = false },
                plan.VideoTemporaryPath);
            List<string> log = [FfmpegCommandLine.Describe(_executablePath, args)];
            StringBuilder stderr = new();
            using var timeout = new CancellationTokenSource(request.Timeout ?? VideoExportOptions.DefaultTimeout);
            using var linked = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken, timeout.Token);
            CommandResult result = await Cli.Wrap(_executablePath)
                .WithArguments(args)
                .WithValidation(CommandResultValidation.None)
                .WithStandardErrorPipe(PipeTarget.ToStringBuilder(stderr))
                .ExecuteAsync(linked.Token)
                .ConfigureAwait(false);

            long size = ReadFileLengthSafe(muxTempPath);
            if (request.MaximumOutputBytes is { } limit && (size > limit || (OperatingSystem.IsLinux() && result.ExitCode == 128 + 25 && size >= limit)))
            {
                TryDeleteQuietly(muxTempPath);
                throw new OutputSizeLimitExceededException(
                    limit,
                    size,
                    string.Create(CultureInfo.InvariantCulture,
                        $"编码输出体积（{size} 字节）超过允许上限（{limit} 字节），已终止编码并清理临时文件。"));
            }
            if (result.ExitCode != 0)
            {
                TryDeleteQuietly(muxTempPath);
                throw new IOException(string.Create(CultureInfo.InvariantCulture,
                    $"零拷贝成片音轨封装失败（退出码 {result.ExitCode}）：{stderr.ToString().Trim()}"));
            }
            if (size <= 0)
            {
                TryDeleteQuietly(muxTempPath);
                throw new IOException("零拷贝封装产物为空，原输出保持。");
            }
            if (stderr.Length > 0) log.Add(stderr.ToString().Trim());
            return new VideoEncodingResult(
                ExitCode: 0,
                FramesWritten: stats.FramesWritten,
                DroppedFrames: 0,
                OutputByteSize: size,
                Log: [.. log],
                Artifact: new VideoEncodingArtifact(muxTempPath))
            {
                HardwareEncoderSettings = hardwareEncoderSettings,
            };
        }
        catch
        {
            if (muxTempPath is not null) TryDeleteQuietly(muxTempPath);
            throw;
        }
        finally
        {
            TryDeleteQuietly(plan.VideoTemporaryPath);
        }
    }

    private static long ReadFileLengthSafe(string path)
    {
        try
        {
            using FileStream stream = new(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
            return stream.Length;
        }
        catch (Exception error) when (error is FileNotFoundException or DirectoryNotFoundException or IOException or UnauthorizedAccessException)
        {
            return 0L;
        }
    }

    private static void TryDeleteQuietly(string path)
    {
        try
        {
            if (File.Exists(path)) File.Delete(path);
        }
        catch { }
    }

    /// <inheritdoc/>
    /// <exception cref="ArgumentException">
    /// 画面尺寸不为正、或不符合预设对齐约束、总帧数为零、输出路径为空时抛出。
    /// </exception>
    /// <exception cref="FileNotFoundException">请求里的音频文件不存在时抛出。</exception>
    /// <exception cref="DirectoryNotFoundException">输出目录不存在时抛出。</exception>
    public async Task<IVideoEncodingSession> StartAsync(
        VideoEncodingRequest request,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(request);
        Validate(request);

        if (request.Format.Profile().SupportsHardware)
        {
            if (request.VideoEncoder == ExportVideoEncoder.Auto)
            {
                // 硬件编码器普遍存在最小分辨率门槛（如 AMD VCN/NVENC 要求 ≥128–145px），极小画布直接走软编更稳更快。
                var encoder = request.Width >= 256 && request.Height >= 144 && request.EncodingOptions?.SpeedPreset is null
                    ? await HardwareEncoderProbe.ResolveBestAsync(_executablePath, request.Format, request.VideoEncoder,
                        cancellationToken, request.WindowsRenderVendorId)
                        .ConfigureAwait(false)
                    : ExportVideoEncoder.Software;
                request = request with { VideoEncoder = encoder };
            }
            if (request.VideoEncoder == ExportVideoEncoder.Vaapi && request.VaapiDevicePath is null)
                request = request with { VaapiDevicePath = HardwareEncoderProbe.TryFindLinuxVaapiDevice() };
        }
        else
        {
            request = request with { VideoEncoder = ExportVideoEncoder.Software };
        }

        FfmpegEncodingSession session = new(_executablePath, request);
        try
        {
            await session.StartAsync(cancellationToken).ConfigureAwait(false);
            return session;
        }
        catch
        {
            if (request.VideoEncoder is not ExportVideoEncoder.Software and not ExportVideoEncoder.Auto)
                HardwareEncoderProbe.InvalidateCache(_executablePath, request.Format);
            await session.DisposeAsync().ConfigureAwait(false);
            throw;
        }
    }

    /// <summary>开始前的校验：宁可在起进程之前把不合法的地方说清楚。</summary>
    private static void Validate(VideoEncodingRequest request)
    {
        if (request.Width <= 0 || request.Height <= 0)
        {
            throw new ArgumentException("画面尺寸必须为正。", nameof(request));
        }

        var profile = request.Format.Profile();
        if (request.EncodingOptions is { } options
            && !profile.IsValidEncoding(request.VideoEncoder.ToString().ToLowerInvariant(),
                !string.IsNullOrWhiteSpace(request.AudioPath), options.QualityValue, options.SpeedPreset,
                options.VideoBitrateKbps, options.AudioBitrateKbps))
            throw new ArgumentException("编码参数不适用于本次导出的格式、编码器或音轨。", nameof(request));
        if (!profile.SupportsDimensions(request.Width, request.Height))
        {
            throw new ArgumentException(
                string.Create(
                    CultureInfo.InvariantCulture,
                    $"{profile.VideoCodec} 要求偶数尺寸，至少为 {profile.MinWidth}×{profile.MinHeight}，当前为 {request.Width}×{request.Height}。"),
                nameof(request));
        }

        if (profile.HasAlpha && request.InputPixelFormat == PixelFormat.Nv12)
            throw new ArgumentException("透明输出需要 BGRA 帧。", nameof(request));
        if (request.TotalFrames <= 0)
        {
            throw new ArgumentException("总帧数必须为正。", nameof(request));
        }

        if (request.AudioInputFormat is not (null or "wav" or "mp3" or "flac" or "aac" or "mov" or "ogg"))
            throw new ArgumentException("Restricted audio input format must be wav, mp3, flac, aac, mov or ogg.", nameof(request));
        if (request.NormalizeAudioDuration && AudioEncodingPlan.Resolve(profile, request.AudioPlan, request.EncodingOptions?.AudioBitrateKbps).Copy)
            throw new ArgumentException("Audio duration normalization requires re-encoding.", nameof(request));
        if (request.MaximumOutputBytes is <= 0)
            throw new ArgumentException("Output byte limit must be positive.", nameof(request));

        ArgumentException.ThrowIfNullOrWhiteSpace(request.OutputPath);

        if (!string.IsNullOrWhiteSpace(request.AudioPath) && !File.Exists(request.AudioPath))
        {
            throw new FileNotFoundException($"找不到音频文件：{request.AudioPath}", request.AudioPath);
        }

        string fullPath = Path.GetFullPath(request.OutputPath);
        string? directory = Path.GetDirectoryName(fullPath);
        if (string.IsNullOrEmpty(directory))
        {
            throw new ArgumentException($"输出路径必须包含有效的父目录，不能为根路径：{fullPath}", nameof(request));
        }
        if (!request.Overwrite && File.Exists(fullPath)) throw new IOException($"输出文件已存在：{fullPath}");

        if (!Directory.Exists(directory))
        {
            throw new DirectoryNotFoundException($"输出目录不存在：{directory}");
        }
    }
}

/// <summary>一次正在运行的 FFmpeg 编码会话。</summary>
internal sealed class FfmpegEncodingSession : IVideoEncodingSession
{
    /// <summary>保留的日志行上限：够定位问题，又不会被长片刷爆内存。</summary>
    private const int MaxLogLines = 200;

    /// <summary>编码队列最大容量，高分辨率时按池化后的帧大小和可用内存收缩。</summary>
    internal const int FrameQueueCapacity = 12;

    private readonly string _executablePath;
    private readonly VideoEncodingRequest _request;
    private readonly string _temporaryOutputPath;
    private readonly Channel<RenderFrame> _frames;
    private readonly CancellationTokenSource _lifetime = new();
    private readonly CancellationTokenSource _sizeLimitSource = new();
    private readonly CancellationTokenSource _monitorStop = new();
    private readonly TaskCompletionSource _pipesReady =
        new(TaskCreationOptions.RunContinuationsAsynchronously);
    private readonly TaskCompletionSource _writeFramesCompleted =
        new(TaskCreationOptions.RunContinuationsAsynchronously);
    private readonly List<string> _log = [];
    private readonly object _logGate = new();

    private Task<CommandResult>? _execution;
    private Task? _sizeMonitor;
    private CancellationTokenSource? _timeoutSource;
    private CancellationTokenSource? _linked;
    private CancellationTokenSource? _monitorLinked;
    private int _framesWritten;
    private long _exceededActualBytes;
    private long _nextOutputSizeRead;
    private long _cachedOutputBytes;
    private readonly string _telemetrySession = Guid.NewGuid().ToString("N");
    private long _telemetrySequence;
    private int _droppedFrames;
    private bool _disposed;
    private bool _completed;

    internal FfmpegEncodingSession(string executablePath, VideoEncodingRequest request)
    {
        _executablePath = executablePath;
        _request = request;
        string fullOutput = Path.GetFullPath(request.OutputPath);
        _temporaryOutputPath = Path.Combine(Path.GetDirectoryName(fullOutput)!,
            "." + Path.GetFileNameWithoutExtension(fullOutput) + "." + Guid.NewGuid().ToString("N") + ".encoding" + Path.GetExtension(fullOutput));

        // 吸收并行绘制的短时突发，编码较慢时仍对导出施加背压。
        _frames = Channel.CreateBounded<RenderFrame>(
            new BoundedChannelOptions(ExportConcurrencyController.EncoderQueueCapacity(
                request.Width, request.Height, request.InputPixelFormat, GC.GetGCMemoryInfo().TotalAvailableMemoryBytes))
            {
                FullMode = BoundedChannelFullMode.Wait,
                SingleReader = true,
                SingleWriter = true,
            });
    }

    /// <inheritdoc/>
    public int FramesWritten => Volatile.Read(ref _framesWritten);

    /// <inheritdoc/>
    public string ActualVideoEncoder => _request.VideoEncoder == ExportVideoEncoder.Software
        ? _request.Format.Profile().SoftwareEncoder
        : FfmpegCommandLine.HardwareCodecName(_request.Format.Profile(), _request.VideoEncoder);

    /// <inheritdoc/>
    public long CurrentOutputBytes
    {
        get
        {
            long now = Stopwatch.GetTimestamp();
            long next = Volatile.Read(ref _nextOutputSizeRead);
            if (now >= next && Interlocked.CompareExchange(ref _nextOutputSizeRead, now + Stopwatch.Frequency / 5, next) == next)
                Volatile.Write(ref _cachedOutputBytes, TryReadActualFileLength(_temporaryOutputPath));
            return Volatile.Read(ref _cachedOutputBytes);
        }
    }

    /// <summary>编码器报告的丢帧数。</summary>
    internal int DroppedFrames => Volatile.Read(ref _droppedFrames);

    /// <summary>给日志用的命令行安全摘要。</summary>
    internal string CommandSummary { get; private set; } = string.Empty;

    /// <summary>启动进程。</summary>
    /// <exception cref="IOException">进程无法启动，或它在写入任何帧之前就结束了。</exception>
    internal async Task StartAsync(CancellationToken cancellationToken)
    {
        IReadOnlyList<string> arguments = FfmpegCommandLine.BuildVideoEncoding(_request with { OutputPath = _temporaryOutputPath, Overwrite = false });
        CommandSummary = FfmpegCommandLine.Describe(_executablePath, arguments);
        AddLog(CommandSummary);

        _timeoutSource = new CancellationTokenSource(_request.Timeout ?? VideoExportOptions.DefaultTimeout);
        _linked = CancellationTokenSource.CreateLinkedTokenSource(
            _lifetime.Token,
            cancellationToken,
            _timeoutSource.Token,
            _sizeLimitSource.Token);

        Command command = Cli.Wrap(_executablePath)
            .WithArguments(arguments)
            .WithValidation(CommandResultValidation.None)
            .WithStandardInputPipe(PipeSource.Create(WriteFramesAsync))
            .WithStandardOutputPipe(PipeTarget.Create(ReadProgressAsync))
            .WithStandardErrorPipe(PipeTarget.Create(ReadLogAsync));

        _execution = ExecuteAsync(command);
        if (_request.MaximumOutputBytes is { } maximumOutputBytes)
        {
            _monitorLinked = CancellationTokenSource.CreateLinkedTokenSource(_linked.Token, _monitorStop.Token);
            _sizeMonitor = MonitorOutputSizeAsync(maximumOutputBytes, _monitorLinked.Token);
        }

        // "进程起不来"必须在这里就报出来，而不是等到第一帧写完才发现。
        // 管道回调在进程起来之后才会被调用，于是这两件事谁先完成就说明了问题。
        Task first = await Task.WhenAny(_pipesReady.Task, _execution).ConfigureAwait(false);

        if (first != _pipesReady.Task)
        {
            await _execution.ConfigureAwait(false);

            throw new IOException($"编码进程在写入任何帧之前就结束了：{Tail()}");
        }
    }

    /// <inheritdoc/>
    public async Task WriteFrameAsync(RenderFrame frame, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(frame);
        if (_disposed)
        {
            frame.Dispose();
            throw new ObjectDisposedException(nameof(FfmpegEncodingSession));
        }

        if (frame.Width != _request.Width || frame.Height != _request.Height)
        {
            frame.Dispose();

            throw new InvalidOperationException(
                string.Create(
                    CultureInfo.InvariantCulture,
                    $"帧尺寸 {frame.Width}×{frame.Height} 与请求的 {_request.Width}×{_request.Height} 不一致。"));
        }

        if (_sizeLimitSource.IsCancellationRequested)
        {
            frame.Dispose();
            throw CreateSizeLimitExceededException();
        }

        try
        {
            // 编码层只记录入队耗时；它既不是编码耗时，也不属于已经结束的渲染帧作用域。
            using var queueWait = PerformanceTelemetry.MeasureExportQueueWait(_telemetrySession,
                Interlocked.Increment(ref _telemetrySequence));
            await _frames.Writer.WriteAsync(frame, cancellationToken).ConfigureAwait(false);
        }
        catch (OperationCanceledException)
        {
            // 取消要把整条管线停下：光丢一帧没有意义，进程还在等下一帧。
            frame.Dispose();
            if (_sizeLimitSource.IsCancellationRequested)
            {
                throw CreateSizeLimitExceededException();
            }
            await _lifetime.CancelAsync().ConfigureAwait(false);

            throw;
        }
        catch (ChannelClosedException)
        {
            frame.Dispose();
            if (_sizeLimitSource.IsCancellationRequested)
            {
                throw CreateSizeLimitExceededException();
            }

            // RLIMIT_FSIZE can close the pipe before CompleteAsync gets the exit status.
            // Only wait on this Linux boundary case; ordinary failures keep their existing path.
            if (OperatingSystem.IsLinux() && _request.MaximumOutputBytes is { } maximum)
            {
                long size = TryReadActualFileLength(_temporaryOutputPath);
                if (size > maximum) throw CreateSizeLimitExceededException(size);
                if (size == maximum)
                {
                    try
                    {
                        // Closing stdin does not guarantee the child has exited. Bound this
                        // wait so ordinary failures still reach Dispose and terminate it.
                        CommandResult result = await Execution.WaitAsync(TimeSpan.FromSeconds(1), cancellationToken).ConfigureAwait(false);
                        if (HitLinuxFileSizeLimit(result, size)) throw CreateSizeLimitExceededException(size);
                    }
                    catch (TimeoutException) { }
                    catch (OperationCanceledException) when (_sizeLimitSource.IsCancellationRequested)
                    {
                        throw CreateSizeLimitExceededException();
                    }
                }
            }

            InvalidateHardwareEncoderCacheIfApplicable();
            throw new IOException($"编码进程已经结束，无法再写入帧：{Tail()}");
        }
    }

    /// <inheritdoc/>
    public async Task<VideoEncodingResult> CompleteAsync(CancellationToken cancellationToken = default)
    {
        ObjectDisposedException.ThrowIf(_disposed, this);

        if (_completed) throw new InvalidOperationException("编码会话已经完成。");

        _frames.Writer.TryComplete();

        CommandResult? result = null;
        bool canceledBySizeLimit = false;

        using (cancellationToken.Register(static state =>
        {
            try { ((CancellationTokenSource)state!).Cancel(); }
            catch (ObjectDisposedException) { }
        }, _lifetime))
        {
            try
            {
                result = await Execution.ConfigureAwait(false);
            }
            catch (OperationCanceledException) when (_sizeLimitSource.IsCancellationRequested)
            {
                canceledBySizeLimit = true;
            }
            catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
            {
                throw new OperationCanceledException(cancellationToken);
            }
            catch (OperationCanceledException) when (_timeoutSource?.IsCancellationRequested == true)
            {
                await DisposeAsync().ConfigureAwait(false);

                throw new IOException(string.Create(
                    CultureInfo.InvariantCulture,
                    $"编码超时（超过 {_request.Timeout ?? VideoExportOptions.DefaultTimeout}）：已终止编码进程。"));
            }
        }

        if (_sizeMonitor is not null)
        {
            await _monitorStop.CancelAsync().ConfigureAwait(false);
            try { await _sizeMonitor.ConfigureAwait(false); }
            catch (OperationCanceledException) { }
        }

        long size = ReadFinalActualFileLength(_temporaryOutputPath);
        if (_request.MaximumOutputBytes is { } maximumOutputBytes
            && (canceledBySizeLimit || _sizeLimitSource.IsCancellationRequested || size > maximumOutputBytes
                || (result is not null && HitLinuxFileSizeLimit(result, size))))
        {
            long observed = Math.Max(size, Volatile.Read(ref _exceededActualBytes));
            await DisposeAsync().ConfigureAwait(false);
            await DeleteTemporaryOutputQuietlyAsync().ConfigureAwait(false);
            throw CreateSizeLimitExceededException(observed);
        }

        if (result!.ExitCode != 0)
        {
            InvalidateHardwareEncoderCacheIfApplicable();
            throw new IOException(string.Create(
                CultureInfo.InvariantCulture,
                $"编码失败（退出码 {result.ExitCode}）：{Tail()}"));
        }

        cancellationToken.ThrowIfCancellationRequested();
        _linked!.Token.ThrowIfCancellationRequested();
        if (size == 0) throw new IOException("编码产物为空，原输出保持。");
        // 暂存产物转交导出事务；验证及会话释放成功之前不能发布最终输出。
        VideoEncodingArtifact artifact = new(_temporaryOutputPath);
        _completed = true;

        return new VideoEncodingResult(
            result.ExitCode,
            FramesWritten,
            DroppedFrames,
            size,
            LogSnapshot(),
            artifact)
        {
            HardwareEncoderSettings = _request.VideoEncoder != ExportVideoEncoder.Software
                ? string.Join(' ', FfmpegCommandLine.HardwareEncodingArguments(_request.Format.Profile(), _request.VideoEncoder, _request.Quality.Quality,
                    _request.InputPixelFormat == PixelFormat.Nv12, _request.EncodingOptions))
                : null,
        };
    }

    /// <inheritdoc/>
    public async ValueTask DisposeAsync()
    {
        if (_disposed)
        {
            return;
        }

        _disposed = true;

        // 还在跑就杀掉：取消 _lifetime 会让 CliWrap 终止进程。
        await _monitorStop.CancelAsync().ConfigureAwait(false);
        await _lifetime.CancelAsync().ConfigureAwait(false);
        _frames.Writer.TryComplete();

        if (_execution is not null)
        {
            try { await _execution.ConfigureAwait(false); }
            catch { /* 执行失败由 Start／Complete 或调用方原始错误报告；此处确保管道和进程已经结束。 */ }
        }

        if (_pipesReady.Task.IsCompleted)
        {
            await _writeFramesCompleted.Task.ConfigureAwait(false);
        }

        if (_sizeMonitor is not null)
        {
            try { await _sizeMonitor.ConfigureAwait(false); }
            catch { }
        }

        while (_frames.Reader.TryRead(out RenderFrame? leftover))
        {
            leftover.Dispose();
        }

        _timeoutSource?.Dispose();
        _monitorLinked?.Dispose();
        _linked?.Dispose();
        _monitorStop.Dispose();
        _sizeLimitSource.Dispose();
        _lifetime.Dispose();
        if (!_completed) await DeleteTemporaryOutputQuietlyAsync().ConfigureAwait(false);
    }

    private void InvalidateHardwareEncoderCacheIfApplicable()
    {
        if (_request.VideoEncoder is not ExportVideoEncoder.Software and not ExportVideoEncoder.Auto)
        {
            HardwareEncoderProbe.InvalidateCache(_executablePath, _request.Format);
        }
    }

    private async Task MonitorOutputSizeAsync(long maximumOutputBytes, CancellationToken monitorToken)
    {
        using PeriodicTimer timer = new(TimeSpan.FromMilliseconds(25));
        try
        {
            while (await timer.WaitForNextTickAsync(monitorToken).ConfigureAwait(false))
            {
                long actual = TryReadActualFileLength(_temporaryOutputPath);
                if (actual > maximumOutputBytes)
                {
                    Interlocked.CompareExchange(ref _exceededActualBytes, actual, 0L);
                    await _sizeLimitSource.CancelAsync().ConfigureAwait(false);
                    return;
                }
            }
        }
        catch (OperationCanceledException) when (monitorToken.IsCancellationRequested)
        {
        }
    }

    private static long TryReadActualFileLength(string path)
    {
        try
        {
            // 以 FileShare.ReadWrite | FileShare.Delete 打开读取 FileStream.Length（底层 GetFileSizeEx 直读 FCB 真实长度，
            // 绕过 NTFS 目录项元数据缓存不刷新陷阱）。
            using FileStream stream = new(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
            return stream.Length;
        }
        catch (Exception error) when (error is FileNotFoundException or DirectoryNotFoundException or IOException)
        {
            return 0L;
        }
    }

    private static long ReadFinalActualFileLength(string path)
    {
        try
        {
            using FileStream stream = new(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
            return stream.Length;
        }
        catch (Exception error) when (error is FileNotFoundException or DirectoryNotFoundException)
        {
            return 0L;
        }
    }

    private async Task DeleteTemporaryOutputQuietlyAsync()
    {
        // On Windows, a just-terminated child process (or real-time AV scanner) may hold a brief
        // sharing lock on the temporary output right after exit; retry briefly before giving up.
        int maxAttempts = OperatingSystem.IsWindows() ? 15 : 1;
        for (int attempt = 0; attempt < maxAttempts; attempt++)
        {
            try
            {
                if (!File.Exists(_temporaryOutputPath)) return;
                File.Delete(_temporaryOutputPath);
                return;
            }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException)
            {
                if (attempt + 1 >= maxAttempts) return;
                await Task.Delay(25 * (attempt + 1)).ConfigureAwait(false);
            }
        }
    }

    // .NET uses exit code 128 + 25 for a Linux SIGXFSZ termination. At RLIMIT_FSIZE the
    // file stops exactly at the limit, so a strict byte-overrun check cannot detect it.
    private bool HitLinuxFileSizeLimit(CommandResult result, long actualBytes)
        => OperatingSystem.IsLinux() && result.ExitCode == 128 + 25
            && _request.MaximumOutputBytes is { } maximum && actualBytes >= maximum;

    private OutputSizeLimitExceededException CreateSizeLimitExceededException(long? observedBytes = null)
    {
        long maximum = _request.MaximumOutputBytes ?? 0L;
        long actual = observedBytes ?? Math.Max(Volatile.Read(ref _exceededActualBytes), TryReadActualFileLength(_temporaryOutputPath));
        return new OutputSizeLimitExceededException(
            maximum,
            actual,
            string.Create(
                CultureInfo.InvariantCulture,
                $"编码输出体积（{actual} 字节）超过允许上限（{maximum} 字节），已终止编码并清理临时文件。"));
    }

    private Task<CommandResult> Execution => _execution
        ?? throw new InvalidOperationException("编码会话尚未启动。");

    private async Task<CommandResult> ExecuteAsync(Command command)
    {
        try
        {
            using var childCancellation = new CancellationTokenSource();
            var task = command.ExecuteAsync(childCancellation.Token);
            using var registration = _linked!.Token.Register(() =>
            {
                // On Windows, shims (such as Chocolatey ffmpeg.exe or .cmd wrappers) spawn descendant
                // processes; kill the entire process tree before CliWrap terminates the parent alone.
                if (OperatingSystem.IsWindows())
                {
                    try
                    {
                        using Process process = Process.GetProcessById(task.ProcessId);
                        process.Kill(entireProcessTree: true);
                    }
                    catch { }
                }
                try { childCancellation.Cancel(); }
                catch (ObjectDisposedException) { }
            });
            try
            {
                CommandResult result = await task.ConfigureAwait(false);
                _linked.Token.ThrowIfCancellationRequested();
                return result;
            }
            catch (OperationCanceledException) when (_linked.Token.IsCancellationRequested)
            {
                throw new OperationCanceledException(_linked.Token);
            }
        }
        catch (Win32Exception exception)
        {
            throw new IOException(
                $"无法启动 {_executablePath}：{exception.Message}。请确认 FFmpeg 已安装并位于 PATH 中。",
                exception);
        }
    }

    /// <summary>把渲染帧写进编码器的标准输入。</summary>
    private async Task WriteFramesAsync(Stream stdin, CancellationToken cancellationToken)
    {
        _pipesReady.TrySetResult();
        try { await WriteFramesToPipeAsync(stdin, cancellationToken).ConfigureAwait(false); }
        finally
        {
            // 消费管道提前退出也必须唤醒正在等待容量的生产者，否则编码失败会永远卡在写帧。
            _frames.Writer.TryComplete();
            _writeFramesCompleted.TrySetResult();
        }
    }

    private async Task WriteFramesToPipeAsync(Stream stdin, CancellationToken cancellationToken)
    {
        await foreach (RenderFrame frame in _frames.Reader.ReadAllAsync(cancellationToken).ConfigureAwait(false))
        {
            try
            {
                if (_request.InputPixelFormat == PixelFormat.Nv12 && frame.Format != PixelFormat.Nv12)
                    throw new InvalidOperationException($"编码会话期望 NV12 帧，但收到 {frame.Format}。");

                ReadOnlyMemory<byte> pixels = frame.PixelMemory;

                if (_request.Format.SupportsAlpha() && frame.Format != PixelFormat.Bgra8888Straight)
                {
                    // 预乘 → 直乘：透明输出必须换算，否则半透明歌词会被二次压暗。
                    // GPU 直出 Bgra8888Straight 或空白透明帧时直接跳过 CPU 反预乘与临时拷贝。
                    byte[] straight = ArrayPool<byte>.Shared.Rent(pixels.Length);

                    try
                    {
                        AlphaFrameConverter.ToStraight(pixels.Span, straight);
                        await stdin
                            .WriteAsync(straight.AsMemory(0, pixels.Length), cancellationToken)
                            .ConfigureAwait(false);
                    }
                    finally
                    {
                        ArrayPool<byte>.Shared.Return(straight);
                    }
                }
                else
                {
                    await stdin.WriteAsync(pixels, cancellationToken).ConfigureAwait(false);
                }

                Interlocked.Increment(ref _framesWritten);
            }
            catch (IOException)
            {
                // 编码器提前关掉了输入（例如 -shortest 让它在音频结束时收工）：
                // 这不是错误，剩下的交给 CompleteAsync 的退出码判断。
                return;
            }
            finally
            {
                frame.Dispose();
            }
        }

        try
        {
            await stdin.FlushAsync(cancellationToken).ConfigureAwait(false);
        }
        catch (IOException)
        {
            // 编码器在写完帧后提前关掉了输入（例如 -shortest 或已收尾）：
            // 这不是错误，剩下的交给 CompleteAsync 的退出码判断。
        }
    }

    /// <summary>读编码器的机器可读进度。</summary>
    private async Task ReadProgressAsync(Stream stdout, CancellationToken cancellationToken)
    {
        using StreamReader reader = new(stdout, Encoding.UTF8);

        await foreach (string line in BoundedTextReader.ReadLinesAsync(reader, 4096, true, cancellationToken).ConfigureAwait(false))
        {
            int separator = line.IndexOf('=', StringComparison.Ordinal);

            if (separator <= 0)
            {
                continue;
            }

            string key = line[..separator];
            string value = line[(separator + 1)..];

            if (key == "drop_frames"
                && int.TryParse(value, NumberStyles.Integer, CultureInfo.InvariantCulture, out int dropped))
            {
                Interlocked.Exchange(ref _droppedFrames, dropped);
            }
        }
    }

    /// <summary>收集编码器的诊断输出。</summary>
    private async Task ReadLogAsync(Stream stderr, CancellationToken cancellationToken)
    {
        using StreamReader reader = new(stderr, Encoding.UTF8);

        await foreach (string line in BoundedTextReader.ReadLinesAsync(reader, 2048, false, cancellationToken).ConfigureAwait(false))
        {
            if (!string.IsNullOrWhiteSpace(line))
            {
                AddLog(line.Trim());
            }
        }
    }

    private void AddLog(string line)
    {
        lock (_logGate)
        {
            _log.Add(line);

            if (_log.Count > MaxLogLines)
            {
                _log.RemoveAt(0);
            }
        }
    }

    private string Tail()
    {
        ImmutableArray<string> lines = LogSnapshot();

        return lines.IsEmpty
            ? "（编码器没有输出任何诊断信息）"
            : string.Join(" | ", lines[^Math.Min(3, lines.Length)..]);
    }

    private ImmutableArray<string> LogSnapshot()
    {
        lock (_logGate)
        {
            return [.. _log];
        }
    }
}
