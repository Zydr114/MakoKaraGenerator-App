using System.Globalization;
using System.Threading.Channels;
using MakoKaraGenerator.Rendering.Abstractions;

namespace MakoKaraGenerator.Media;

public sealed partial class FfmpegVideoFrameProvider
{
    // 单个解码器共用一份预算。输出超过 32 MiB 时仍须容纳借出的当前帧和下一帧。
    internal readonly record struct FrameBufferPlan(int Recent, int Prefetch)
    {
        internal const int ByteBudget = 64 * 1024 * 1024;

        internal static FrameBufferPlan ForFrame(int frameBytes)
        {
            int slots = Math.Clamp(ByteBudget / frameBytes, 2, 10);
            int recent = Math.Min(4, slots / 2);
            return new(recent, slots - recent);
        }
    }

    private sealed class FfmpegVideoFrameSource : IVideoFrameSource
    {
        private readonly string _ffmpegPath, _path;
        private static readonly Lazy<string?> LinuxVaapiDevice = new(FindLinuxVaapiDevice);
        private readonly Stack<byte[]> _buffers = new();
        private readonly Queue<(long Index, VideoFrame Frame)> _recent = new();
        private readonly Lock _sourceGate = new();
        private FrameBufferPlan _plan;
        private int _outputWidth, _outputHeight, _frameBytes;
        private Channel<PrefetchedFrame>? _frames;
        private CancellationTokenSource? _prefetchCancellation;
        private Task<ReaderEnd>? _reader;

        private OwnedMediaProcess? _process;
        private bool _disposed;
        private long _nextFrameIndex;
        private bool _scaledOutputUnavailable;
        private bool _hwDecodeUnavailable;
        private bool _usingHwDecode;
        private readonly VideoMetadata _metadata;
        private bool _allowDeferredDownload;
        private bool _usingDeferredDownload;
        private bool _socketUnavailable;
        private readonly TimeSpan _operationTimeout;
        private readonly string? _demuxer;

        private readonly record struct PrefetchedFrame(long FrameIndex, byte[] Buffer);
        private readonly record struct ReaderEnd(int PartialBytes, IOException? Error);

        internal FfmpegVideoFrameSource(string ffmpegPath, string path, VideoMetadata metadata, TimeSpan operationTimeout, string? demuxer)
        {
            _ffmpegPath = ffmpegPath; _path = path; _operationTimeout = operationTimeout;
            _demuxer = demuxer;
            Width = metadata.Width; Height = metadata.Height;
            FrameRate = metadata.FrameRate > 0 ? metadata.FrameRate : 25;
            DurationUs = metadata.DurationUs;
            _scaledOutputUnavailable = metadata.HasDisplayTransform;
            _metadata = metadata;
            _allowDeferredDownload = OperatingSystem.IsLinux() && ffmpegPath == DefaultExecutableName;
            SetFrameSize(Width, Height);
        }
        public bool HasStableFrameIdentity => true;
        public long DurationUs { get; }
        public double FrameRate { get; }
        public int Width { get; }
        public int Height { get; }
        public string? LastError { get; private set; }
        public bool TryGetFrame(long sourceTimeUs, out VideoFrame? frame) => TryGetFrame(sourceTimeUs, out frame, CancellationToken.None);
        public bool TryGetFrame(long sourceTimeUs, out VideoFrame? frame, CancellationToken cancellationToken)
            => TryGetFrame(sourceTimeUs, Width, Height, out frame, cancellationToken);
        public bool TryGetFrame(long sourceTimeUs, int width, int height, out VideoFrame? frame, CancellationToken cancellationToken)
        {
            ArgumentOutOfRangeException.ThrowIfNegativeOrZero(width);
            ArgumentOutOfRangeException.ThrowIfNegativeOrZero(height);
            // 前一请求可能正在做阻塞 IO。排队的定位过期时不等它超时，也不接管它的进程。
            bool queued = !_sourceGate.TryEnter();
            if (queued)
            {
                do { cancellationToken.ThrowIfCancellationRequested(); }
                while (!_sourceGate.TryEnter(cancellationToken.CanBeCanceled ? 25 : Timeout.Infinite));
            }
            try
            {
                if (queued) cancellationToken.ThrowIfCancellationRequested();
                frame = GetFrameAsync(sourceTimeUs, width, height, cancellationToken).GetAwaiter().GetResult();
                return frame is not null;
            }
            finally { _sourceGate.Exit(); }
        }
        private async Task<VideoFrame?> GetFrameAsync(long sourceTimeUs, int width, int height, CancellationToken caller)
        {
            using var deadline = new MediaOperationDeadline(_operationTimeout, caller);
            using var cancellation = deadline.Token.Register(() => Volatile.Read(ref _process)?.Terminate());
            try
            {
                deadline.ThrowIfExpired();
                if (_disposed) { LastError = "视频来源已经释放。"; return null; }
                if (_scaledOutputUnavailable) { width = Width; height = Height; }
                if (_outputWidth != width || _outputHeight != height)
                {
                    await DisposeProcessAsync().ConfigureAwait(false);
                    deadline.ThrowIfExpired();
                    SetFrameSize(width, height);
                }
                long target = sourceTimeUs <= 0 ? 0 : (long)Math.Floor(sourceTimeUs / 1_000_000d * FrameRate);
                // 在当前解码器的连续输出中回看，绝不移动预取游标。重启和尺寸切换会清空这批借用帧。
                foreach (var cached in _recent)
                {
                    if (cached.Index != target) continue;
                    deadline.ThrowIfExpired();
                    LastError = null;
                    return cached.Frame;
                }
                if (_process is null || target < _nextFrameIndex || target > _nextFrameIndex + MaxSequentialSkipFrames)
                    await RestartAsync(target, deadline.Token).ConfigureAwait(false);
                while (true)
                {
                    deadline.ThrowIfExpired();
                    // 先归还再出队。出队瞬间后台即可补取一帧，反过来会多占一个大数组。
                    if (_recent.Count == _plan.Recent) ReturnBuffer(_recent.Dequeue().Frame.Pixels);
                    var frames = _frames!.Reader;
                    if (!frames.TryRead(out var next))
                    {
                        if (await frames.WaitToReadAsync(deadline.Token).ConfigureAwait(false))
                            continue;

                        ReaderEnd end = await _reader!.ConfigureAwait(false);
                        var errors = _process!.Errors;
                        bool wasHwDecode = _usingHwDecode;
                        bool deferredDownload = _usingDeferredDownload;
                        await DisposeProcessAsync().ConfigureAwait(false);
                        deadline.ThrowIfExpired();
                        if (wasHwDecode && !_hwDecodeUnavailable)
                        {
                            // 部分驱动不支持显式下载。先按原有 VAAPI 路径重试，硬解仍失败再退至软解。
                            if (deferredDownload) _allowDeferredDownload = false;
                            else _hwDecodeUnavailable = true;
                            await RestartAsync(target, deadline.Token).ConfigureAwait(false);
                            continue;
                        }
                        if (end.Error is not null)
                        {
                            LastError = end.Error.Message;
                            return null;
                        }
                        if (!_scaledOutputUnavailable && (_outputWidth != Width || _outputHeight != Height)
                            && end.PartialBytes == 0 && _nextFrameIndex == target)
                        {
                            _scaledOutputUnavailable = true;
                            SetFrameSize(Width, Height);
                            await RestartAsync(target, deadline.Token).ConfigureAwait(false);
                            continue;
                        }
                        string stderr = await errors.ConfigureAwait(false);
                        LastError = $"背景视频「{Path.GetFileName(_path)}」在这一帧提前结束。{stderr.Trim()}";
                        return null;
                    }

                    _nextFrameIndex = next.FrameIndex + 1;
                    var decoded = new VideoFrame(_outputWidth, _outputHeight, _outputWidth * 4, next.Buffer);
                    _recent.Enqueue((next.FrameIndex, decoded));
                    if (next.FrameIndex != target) continue;
                    deadline.ThrowIfExpired();
                    LastError = null;
                    return decoded;
                }
            }
            catch (OperationCanceledException)
            {
                await DisposeProcessAsync().ConfigureAwait(false);
                caller.ThrowIfCancellationRequested();
                LastError = "背景视频取帧超时。";
                return null;
            }
            catch (IOException error)
            {
                await DisposeProcessAsync().ConfigureAwait(false);
                caller.ThrowIfCancellationRequested();
                LastError = error.Message;
                return null;
            }
        }
        private void SetFrameSize(int width, int height)
        {
            _frameBytes = checked(width * 4 * height);
            _plan = FrameBufferPlan.ForFrame(_frameBytes);
            _outputWidth = width;
            _outputHeight = height;
            _buffers.Clear(); // The old reader has stopped. Its buffers have the old dimensions.
        }

        private byte[] RentBuffer(int length)
        {
            lock (_buffers) return _buffers.TryPop(out var buffer) ? buffer : new byte[length];
        }

        private void ReturnBuffer(byte[] buffer)
        {
            lock (_buffers) _buffers.Push(buffer);
        }

        private async Task<ReaderEnd> PrefetchAsync(Stream pipe, Stream? connection, ChannelWriter<PrefetchedFrame> writer,
            long index, int length, CancellationToken token)
        {
            using var socketStream = connection;
            var output = socketStream ?? pipe;
            await Task.CompletedTask.ConfigureAwait(ConfigureAwaitOptions.ForceYielding);
            byte[]? buffer = null;
            try
            {
                while (await writer.WaitToWriteAsync(token).ConfigureAwait(false))
                {
                    buffer = RentBuffer(length);
                    int total = 0;
                    while (total < length)
                    {
                        int read = await output.ReadAsync(buffer.AsMemory(total), token).ConfigureAwait(false);
                        if (read == 0) return new(total, null);
                        total += read;
                    }
                    await writer.WriteAsync(new(index++, buffer), token).ConfigureAwait(false);
                    buffer = null; // Ownership passed to the consumer.
                }
                return default;
            }
            catch (IOException error) { return new(0, error); }
            catch (OperationCanceledException) when (token.IsCancellationRequested) { return default; }
            catch (ObjectDisposedException) when (token.IsCancellationRequested) { return default; }
            finally
            {
                if (buffer is not null) ReturnBuffer(buffer);
                writer.TryComplete();
            }
        }

        private async Task RestartAsync(long target, CancellationToken token)
        {
            var args = new List<string> { "-v", "error", "-nostdin" };
            AddSelfContainedArguments(args, _demuxer);
            bool useHwDecode = TryAddHardwareDecodeArguments(args);
            bool scaled = _outputWidth != Width || _outputHeight != Height;
            bool deferDownload = useHwDecode && _allowDeferredDownload && target > 0
                && _metadata.CanDeferVaapiDownload(scaled);
            if (deferDownload)
            {
                args.AddRange(["-hwaccel_output_format", "vaapi"]);
                if (_metadata.Codec == "vp9")
                {
                    // 缩放 VP9 时限制输入帧排队和逐滤镜工作线程，避免短定位创建多组全核线程。
                    int threads = Math.Min(Environment.ProcessorCount, 4);
                    args.AddRange(["-threads:v", "1", "-filter_threads", threads.ToString(CultureInfo.InvariantCulture)]);
                }
            }
            if (target > 0)
            { args.Add("-ss"); args.Add((target / FrameRate).ToString("0.######", CultureInfo.InvariantCulture)); }
            args.AddRange(["-i", _path, "-an", "-sn"]);
            // 精确定位的 trim 位于滤镜链前。保留关键帧至目标间的硬件表面，只回传实际输出的帧。
            string? filter = null;
            if (scaled)
            {
                if (Width % _outputWidth == 0 && Height % _outputHeight == 0
                    && Width / _outputWidth == Height / _outputHeight)
                {
                    int factor = Width / _outputWidth;
                    string shift = factor % 2 == 0 ? $",pad={Width + 1}:{Height + 1}:1:1,crop={Width}:{Height}:0:0" : string.Empty;
                    filter = $"format=bgra,format=gbrap{shift},zscale={_outputWidth}:{_outputHeight}:filter=point,format=bgra";
                }
                else if (2L * Width == 3L * _outputWidth && 2L * Height == 3L * _outputHeight)
                {
                    // 3:2 的源采样点交替落在 .75 和 .25，均不压在像素边界。先固定 BGRA 转色，
                    // 再按平面取样，避免 swscale 直接缩放 packed BGRA 时改动半透明像素的 alpha。
                    filter = $"format=bgra,format=gbrap,scale={_outputWidth}:{_outputHeight}:flags=neighbor,format=bgra";
                }
                else filter = $"format=bgra,scale={_outputWidth}:{_outputHeight}:flags=neighbor";
            }
            if (deferDownload)
                filter = filter is null ? "hwdownload,format=nv12" : "hwdownload,format=nv12," + filter;
            if (filter is not null) args.AddRange(["-vf", filter]);
            // rawvideo 只封装 BGRA。关闭输出端帧线程的排队。
            args.AddRange(["-threads:v", "1", "-f", "rawvideo", "-pix_fmt", "bgra"]);
            using var socket = !_socketUnavailable && _frameBytes >= 512 * 1024 && _ffmpegPath == DefaultExecutableName
                ? UnixVideoOutput.TryCreate() : null;
            args.Add(socket is null ? "-" : "unix:" + socket.Path);
            token.ThrowIfCancellationRequested();
            // 远跳时让新进程先打开输入和定位。旧进程及其管道完全回收后再接管，
            // 从而保持单一缓冲池和唯一预取任务。新进程在这段时间只可写入有限的系统管道。
            var next = OwnedMediaProcess.Start(_ffmpegPath, args);
            Stream? connection;
            try
            {
                await DisposeProcessAsync().ConfigureAwait(false);
                token.ThrowIfCancellationRequested();
                connection = socket is null ? null
                    : await socket.AcceptAsync(next.ProcessId, next.Errors, token).ConfigureAwait(false);
            }
            catch
            {
                await next.CloseAsync().ConfigureAwait(false);
                throw;
            }
            if (socket is not null && connection is null)
            {
                // 协议不受支持或对端身份不符。保留同一解码、定位和缩放参数，只切换本来源输出。
                _socketUnavailable = true;
                await next.CloseAsync().ConfigureAwait(false);
                token.ThrowIfCancellationRequested();
                args[^1] = "-";
                next = OwnedMediaProcess.Start(_ffmpegPath, args);
            }
            _usingHwDecode = useHwDecode;
            _usingDeferredDownload = deferDownload;
            _process = next;
            _prefetchCancellation = new CancellationTokenSource();
            _frames = Channel.CreateBounded<PrefetchedFrame>(new BoundedChannelOptions(_plan.Prefetch)
            {
                SingleReader = true,
                SingleWriter = true,
                FullMode = BoundedChannelFullMode.Wait
            });
            _reader = PrefetchAsync(_process.Output, connection, _frames.Writer, target, _frameBytes, _prefetchCancellation.Token);
            _nextFrameIndex = target;
            LastError = null;
        }
        private bool TryAddHardwareDecodeArguments(List<string> args)
        {
            if (_hwDecodeUnavailable || Width < 256 || Height < 144) return false;
            if (string.Equals(Environment.GetEnvironmentVariable("MAKO_VIDEO_HWDECODE"), "0", StringComparison.Ordinal))
                return false;
            if (OperatingSystem.IsLinux())
            {
                if (LinuxVaapiDevice.Value is not { } device) return false;
                args.AddRange(["-hwaccel", "vaapi", "-hwaccel_device", device]);
                return true;
            }
            if (OperatingSystem.IsWindows())
            {
                args.AddRange(["-hwaccel", "d3d11va"]);
                return true;
            }
            return false;
        }

        private static string? FindLinuxVaapiDevice()
        {
            if (!OperatingSystem.IsLinux() || !Directory.Exists("/dev/dri")) return null;
            try
            {
                foreach (string path in Directory.EnumerateFiles("/dev/dri", "renderD*").OrderBy(static p => p, StringComparer.Ordinal))
                {
                    if (File.Exists(path)) return path;
                }
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
            return null;
        }

        private async Task DisposeProcessAsync()
        {
            while (_recent.TryDequeue(out var cached)) ReturnBuffer(cached.Frame.Pixels);
            _usingHwDecode = false;
            _usingDeferredDownload = false;
            var process = Interlocked.Exchange(ref _process, null);
            if (process is null) return;
            _prefetchCancellation!.Cancel();
            try { await process.CloseAsync().ConfigureAwait(false); }
            finally
            {
                try { await _reader!.ConfigureAwait(false); }
                finally
                {
                    while (_frames!.Reader.TryRead(out var queued)) ReturnBuffer(queued.Buffer);
                    _prefetchCancellation.Dispose();
                    _prefetchCancellation = null;
                    _reader = null;
                    _frames = null;
                }
            }
        }
        public void Dispose()
        {
            lock (_sourceGate)
            {
                if (_disposed) return;
                _disposed = true;
                try { DisposeProcessAsync().GetAwaiter().GetResult(); }
                finally
                {
                    _buffers.Clear();
                }
            }
        }
    }
}
