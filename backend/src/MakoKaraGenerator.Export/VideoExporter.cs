using System.Buffers;
using System.Collections.Immutable;
using System.Diagnostics;
using System.Globalization;
using System.Threading.Channels;
using MakoKaraGenerator.Core.Diagnostics;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Time;
using MakoKaraGenerator.Core.Validation;
using MakoKaraGenerator.Media;
using MakoKaraGenerator.Rendering;

namespace MakoKaraGenerator.Export;

/// <summary>
/// 把工程导出成一段带音轨的成片（docs/development.md §12.4 的流程）。
/// </summary>
/// <remarks>
/// <para>
/// 流程刻意与文档里的顺序一致：校验 → 快照 → 探测 → 建编码器 → 按帧渲染写入 → 合并音频 →
/// 完成暂存封装 → 校验产物及报告 → 释放运行资源 → 最后取消检查 → 发布最终文件。
/// 发布前能取消，暂存产物的所有权由编码会话转交导出事务；发布成功即如实返回成功。
/// </para>
/// <para>
/// <b>画面来自与预览完全相同的渲染管线</b>（docs/development.md §3.2 的底线）：
/// 同一个 <see cref="IRenderPipeline"/>、同一个 <see cref="ProjectSnapshot"/>、
/// 同一套时间采样，因此"预览什么样、成片就什么样"不是靠两边对着改出来的，而是结构上就只能一致。
/// </para>
/// <para>
/// 关闭快门时普通单帧后端错误沿用占位并报告。快门采样、效果执行、工作进程或准备帧协议失败必须中断导出，
/// 不能用无效果原画／背景占位伪装成成功作品。
/// </para>
/// </remarks>
public sealed class VideoExporter
{
    private readonly IRenderPipeline _pipeline;
    private readonly IMediaProbe _probe;
    private readonly IMediaEncoder _encoder;
    private readonly IRenderFrameSessionFactory? _sessionFactory;

    /// <summary>创建一个导出器。</summary>
    /// <param name="pipeline">渲染管线（与预览共用的那一个后端）。</param>
    /// <param name="probe">媒体探测器，用于读音频信息与校验产物。</param>
    /// <param name="encoder">编码器。</param>
    /// <exception cref="ArgumentNullException">任一参数为 <see langword="null"/> 时抛出。</exception>
    /// <param name="sessionFactory">可选的固定资源／准备／绘制工厂；每次导出建立独立会话。</param>
    public VideoExporter(IRenderPipeline pipeline, IMediaProbe probe, IMediaEncoder encoder, IRenderFrameSessionFactory? sessionFactory = null)
    {
        ArgumentNullException.ThrowIfNull(pipeline);
        ArgumentNullException.ThrowIfNull(probe);
        ArgumentNullException.ThrowIfNull(encoder);

        _pipeline = pipeline;
        _probe = probe;
        _encoder = encoder;
        _sessionFactory = sessionFactory;
    }

    /// <summary>导出一次。</summary>
    /// <param name="project">工程。</param>
    /// <param name="options">导出选项。</param>
    /// <param name="progress">进度回调；可为 <see langword="null"/>。</param>
    /// <param name="cancellationToken">取消标记。</param>
    /// <returns>导出报告。</returns>
    /// <exception cref="ArgumentNullException">工程或选项为 <see langword="null"/> 时抛出。</exception>
    /// <exception cref="InvalidOperationException">工程未通过导出校验时抛出（消息里列出原因）。</exception>
    /// <exception cref="IOException">编码或探测失败时抛出。</exception>
    /// <exception cref="OperationCanceledException">被取消时抛出。</exception>
    public async Task<ExportReport> ExportAsync(
        Project project,
        VideoExportOptions options,
        IProgress<ExportProgress>? progress = null,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(project);
        ArgumentNullException.ThrowIfNull(options);

        Stopwatch stopwatch = Stopwatch.StartNew();
        ImmutableArray<string>.Builder warnings = ImmutableArray.CreateBuilder<string>();
        ImmutableArray<string>.Builder missing = ImmutableArray.CreateBuilder<string>();

        cancellationToken.ThrowIfCancellationRequested();
        await using var hardware = progress is null ? null : new ExportHardwareMonitor();
        progress?.Report(new ExportProgress(ExportStage.Validating, 0, 0, stopwatch.Elapsed));

        EnsureExportable(project);

        Composition composition = project.Composition;
        ProjectSnapshot snapshot = ProjectSnapshot.FromProject(project);

        progress?.Report(new ExportProgress(ExportStage.Probing, 0, 0, stopwatch.Elapsed));

        (string? audioPath, AudioStreamInfo? audioInfo) = await ResolveAudioAsync(
            project,
            options,
            missing,
            warnings,
            cancellationToken).ConfigureAwait(false);

        (long durationUs, FrameRate frameRate) = ResolveTiming(composition, audioInfo);
        RenderTarget target = RenderTarget.FromComposition(composition);
        int totalFrames = ResolveTotalFrames(durationUs, frameRate);
        int desiredParallelism = options.MaxRenderParallelism;
        if (desiredParallelism == 0)
        {
            // 放开 CPU 多核上限（最多 16 核），Vulkan 在会话工厂内改为单 VkDevice + 多核并行 Prepare 窗口。
            int autoMax = Math.Clamp(Environment.ProcessorCount - 2, 2, 16);
            desiredParallelism = Math.Min(autoMax, Math.Max(2, totalFrames / 24));
        }
        var renderSession = totalFrames >= 4 && desiredParallelism != 1 && _sessionFactory is IParallelRenderFrameSessionFactory parallelFactory
            ? await parallelFactory.CreateParallelAsync(snapshot, desiredParallelism, cancellationToken).ConfigureAwait(false)
            : _sessionFactory is null ? null : await _sessionFactory.CreateAsync(snapshot, cancellationToken).ConfigureAwait(false);
        await using var renderLifetime = new RenderFrameSessionScope(renderSession);
        bool useFfmpegFastFormats = _encoder.SupportsFastPixelFormats;
        IFastPixelFormatSupport? fastFormatSupport = renderSession is not null
            ? renderSession as IFastPixelFormatSupport
            : _pipeline as IFastPixelFormatSupport;
        ExportProfile profile = options.Format.Profile();
        PixelFormat exportOutputFormat = !profile.HasAlpha
            ? (useFfmpegFastFormats
                && fastFormatSupport?.SupportsNv12Output == true
                && target.PixelWidth % 4 == 0
                && target.PixelHeight % 2 == 0
                && Environment.GetEnvironmentVariable("MAKO_EXPORT_DISABLE_NV12") != "1"
                ? PixelFormat.Nv12
                : PixelFormat.Bgra8888Premultiplied)
            : (useFfmpegFastFormats
                && fastFormatSupport?.SupportsStraightBgraOutput == true
                ? PixelFormat.Bgra8888Straight
                : PixelFormat.Bgra8888Premultiplied);
        AudioEncodingPlan? audioPlan;
        VideoEncodingRequest request;
        IVideoEncodingSession? session = null;
        GpuZeroCopyEncoderPlan? zeroCopyPlan = null;
        IGpuZeroCopyExportChannel? zeroCopyChannel = null;
        try
        {
            if (!options.Overwrite && File.Exists(options.OutputPath))
                throw new IOException($"输出文件已存在：{options.OutputPath}");
            audioPlan = audioPath is null ? null
                : options.AudioEncodingPlanOverride ?? AudioEncodingPlan.Decide(profile, audioInfo?.CodecName,
                    options.NormalizeAudioDuration, options.EncodingOptions?.AudioBitrateKbps);
            request = new()
            {
                OutputPath = options.OutputPath, Width = target.PixelWidth, Height = target.PixelHeight,
                FrameRate = frameRate, TotalFrames = totalFrames,
                Quality = ExportQualityPreset.For(options.Quality), Format = options.Format, EncodingOptions = options.EncodingOptions,
                InputPixelFormat = exportOutputFormat == PixelFormat.Nv12 ? PixelFormat.Nv12 : PixelFormat.Bgra8888Premultiplied,
                VideoEncoder = profile.SupportsHardware ? options.VideoEncoder : ExportVideoEncoder.Software,
                AudioPath = audioPath, AudioPlan = audioPlan, NormalizeAudioDuration = options.NormalizeAudioDuration, Overwrite = options.Overwrite, Timeout = options.Timeout,
            };

            if (profile.SupportsZeroCopy && options.EncodingOptions?.HasVideoOverrides != true
                && renderSession is IGpuZeroCopyExportRenderSession { SupportsGpuZeroCopyExport: true } zeroCopyRender
                && _encoder is IGpuZeroCopyEncoderBridge zeroCopyBridge)
            {
                zeroCopyPlan = await zeroCopyBridge.TryPlanGpuZeroCopyAsync(request, cancellationToken).ConfigureAwait(false);
                if (zeroCopyPlan is not null)
                {
                    var nativeConfig = new GpuZeroCopyExportConfig(
                        zeroCopyPlan.VideoTemporaryPath,
                        target.PixelWidth,
                        target.PixelHeight,
                        frameRate.Numerator,
                        frameRate.Denominator,
                        zeroCopyPlan.Qp,
                        zeroCopyPlan.VaapiDevicePath,
                        zeroCopyPlan.MaximumOutputBytes);
                    zeroCopyChannel = await zeroCopyRender.TryOpenGpuZeroCopyExportAsync(nativeConfig, cancellationToken).ConfigureAwait(false);
                    if (zeroCopyChannel is null)
                        zeroCopyPlan = null;
                }
            }

            if (zeroCopyChannel is null)
                session = await _encoder.StartAsync(request, cancellationToken).ConfigureAwait(false);
        }
        catch (Exception failure)
        {
            renderLifetime.PrimaryFailure = failure;
            throw;
        }

        int failedFrames = 0;
        VideoEncodingArtifact? artifact = null;
        bool encodingDisposed = false;
        Exception? primaryFailure = null;
        HashSet<RenderImageEffectDiagnostic> imageWarnings = [];
        HashSet<RenderMaterialDiagnostic> materialWarnings = [];
        HashSet<(Scripting.EffectInstanceId Instance, string Artifact, string Code, string Message)> sceneWarnings = [];
        RuntimeDiagnosticCursor sceneCursor = new();
        List<RuntimeDiagnosticOccurrence> sceneOccurrences = [];

        var concurrent = renderSession as IConcurrentRenderFrameSession;
        using var renderCancellation = zeroCopyChannel is not null
            ? CancellationTokenSource.CreateLinkedTokenSource(cancellationToken)
            : (totalFrames >= 4 && desiredParallelism != 1 && concurrent is { MaxConcurrency: > 1 }
                ? CancellationTokenSource.CreateLinkedTokenSource(cancellationToken) : null);
        Queue<(int Index, long TimeUs, Task<RenderFrame> Task)> window = new();
        Queue<(int Index, long TimeUs, Task<GpuZeroCopyFrameResult> Task)> zeroCopyWindow = new();
        RenderRequest FrameRequest(long timeUs, CancellationToken token) => new()
        {
            Project = snapshot, TimeUs = timeUs, Target = target, Quality = options.RenderQuality,
            TransparentBackground = profile.HasAlpha, OutputFormat = exportOutputFormat,
            CancellationToken = token,
        };

        PreviewSampler? preview = null;
        try
        {
            if (options.OnPreviewSample is { } callback) preview = new PreviewSampler(callback);
            var diagnostics = renderSession as IRenderSessionDiagnostics;
            var rates = progress is null ? null : new RenderFrameRates(stopwatch.Elapsed);
            ExportProgress? lastReport = null;
            TimeSpan lastReportAt = TimeSpan.Zero;
            int reportEvery = Math.Max(1, totalFrames / 200);
            int nextFrame = 0;
            int failedAdmission = -1;

            void CollectFrameDiagnostics(
                ImmutableArray<RenderImageEffectDiagnostic> images,
                ImmutableArray<RenderMaterialDiagnostic> materials,
                RuntimeDiagnosticSnapshot diagnosticSnapshot)
            {
                if (options.FallbackWarnings)
                {
                    foreach (var diagnostic in images)
                        if (imageWarnings.Add(diagnostic)) warnings.Add($"效果 {diagnostic.InstanceId.Value} 的图 {diagnostic.Graph.Identity.ExportId} 已跳过背景依赖输入 {diagnostic.InputId}（{diagnostic.Code}），使用原输入。");
                    foreach (var diagnostic in materials)
                        if (materialWarnings.Add(diagnostic)) warnings.Add($"{diagnostic.OwnerDescription} 的材质 {diagnostic.Material.Identity.ExportId} 已跳过背景依赖输入 {diagnostic.InputId}（{diagnostic.Code}），使用包内基础外观。");
                }
                foreach (var occurrence in sceneCursor.ReadNew(diagnosticSnapshot))
                {
                    sceneOccurrences.Add(occurrence); var diagnostic = occurrence.Diagnostic;
                    if (sceneWarnings.Add((diagnostic.InstanceId, diagnostic.ArtifactHash, diagnostic.Diagnostic.Code, diagnostic.Diagnostic.Message)))
                        warnings.Add($"效果 {diagnostic.InstanceId.Value}（{diagnostic.Diagnostic.Code}）：{diagnostic.Diagnostic.Message}");
                }
            }

            void ReportFrameProgress(int index, long currentBytes, string? actualEncoder)
            {
                if (rates is null) return;
                int framesWritten = index + 1;
                TimeSpan elapsed = stopwatch.Elapsed;
                rates.Record(elapsed, framesWritten);
                if (index % reportEvery == 0 || elapsed - lastReportAt >= TimeSpan.FromMilliseconds(250) || index == totalFrames - 1)
                {
                    var delivered = preview?.LastDelivered;
                    lastReport = new ExportProgress(ExportStage.Rendering, framesWritten, totalFrames, elapsed)
                    {
                        InstantFps = rates.Instant,
                        AverageFps = rates.Average,
                        MinFps = rates.Minimum,
                        PeakFps = rates.Peak,
                        EtaSeconds = rates.Average is > 0 ? (totalFrames - framesWritten) / rates.Average : null,
                        CurrentOutputBytes = currentBytes,
                        EstimatedOutputBytes = framesWritten >= 10 && currentBytes > 0
                            ? (long)Math.Min(long.MaxValue, (decimal)currentBytes * totalFrames / framesWritten) : null,
                        CpuUtilizationPercent = hardware?.CpuUtilizationPercent,
                        GpuUtilizationPercent = hardware?.GpuUtilizationPercent,
                        RenderDeviceName = diagnostics?.RenderDeviceName,
                        RenderLanes = diagnostics?.RenderLaneCount,
                        ActualVideoEncoder = actualEncoder,
                        PreviewSequence = delivered?.Sequence,
                        PreviewFrameIndex = delivered?.FrameIndex,
                        PreviewTimeUs = delivered?.TimeUs,
                    };
                    progress!.Report(lastReport);
                    lastReportAt = elapsed;
                }
            }

            VideoEncodingResult encoding;
            if (zeroCopyChannel is not null && zeroCopyPlan is not null)
            {
                int windowCap = Math.Max(1, zeroCopyChannel.MaxConcurrency);
                for (int written = 0; written < totalFrames; written++)
                {
                    cancellationToken.ThrowIfCancellationRequested();
                    while (nextFrame < totalFrames && zeroCopyWindow.Count < windowCap && failedAdmission < written)
                    {
                        var token = renderCancellation!.Token;
                        token.ThrowIfCancellationRequested();
                        long nextTime = FrameTimeUs(nextFrame, frameRate);
                        bool capturePreview = preview is not null && preview.ShouldSample(stopwatch.Elapsed);
                        Task<GpuZeroCopyFrameResult> task;
                        try
                        {
                            task = await zeroCopyChannel.BeginRenderAndSubmitAsync(
                                FrameRequest(nextTime, token), nextFrame, capturePreview, token).ConfigureAwait(false);
                        }
                        catch (Exception error)
                        {
                            task = Task.FromException<GpuZeroCopyFrameResult>(error);
                            failedAdmission = nextFrame;
                        }
                        zeroCopyWindow.Enqueue((nextFrame++, nextTime, task));
                    }

                    var (index, _, draw) = zeroCopyWindow.Dequeue();
                    using GpuZeroCopyFrameResult result = await draw.ConfigureAwait(false);
                    if (result.PreviewFrame is { } previewFrame)
                        preview?.Sample(previewFrame, index, stopwatch.Elapsed);
                    CollectFrameDiagnostics(result.ImageEffectDiagnostics, result.MaterialDiagnostics, result.DiagnosticSnapshot);
                    ReportFrameProgress(index, zeroCopyChannel.CurrentOutputBytes, zeroCopyChannel.ActualVideoEncoder);
                }

                void ReportZeroCopyStage(ExportStage stage, long? finalBytes = null)
                {
                    if (lastReport is null) return;
                    var delivered = preview?.LastDelivered;
                    lastReport = lastReport with
                    {
                        Stage = stage, Elapsed = stopwatch.Elapsed,
                        CpuUtilizationPercent = hardware?.CpuUtilizationPercent,
                        GpuUtilizationPercent = hardware?.GpuUtilizationPercent,
                        CurrentOutputBytes = finalBytes ?? lastReport.CurrentOutputBytes,
                        EstimatedOutputBytes = lastReport.FramesWritten >= 10 && finalBytes is > 0
                            ? finalBytes : lastReport.EstimatedOutputBytes,
                        PreviewSequence = delivered?.Sequence,
                        PreviewFrameIndex = delivered?.FrameIndex,
                        PreviewTimeUs = delivered?.TimeUs,
                    };
                    progress!.Report(lastReport);
                }

                ReportZeroCopyStage(ExportStage.Muxing);
                GpuZeroCopyExportStats stats = await zeroCopyChannel.FinishAsync(cancellationToken).ConfigureAwait(false);
                encoding = await ((IGpuZeroCopyEncoderBridge)_encoder).FinalizeGpuZeroCopyAsync(
                    zeroCopyPlan, stats, zeroCopyChannel.HardwareEncoderSettings, cancellationToken).ConfigureAwait(false);
                artifact = encoding.Artifact;
            }
            else
            {
                for (int written = 0; written < totalFrames; written++)
                {
                    cancellationToken.ThrowIfCancellationRequested();
                    int index = written;
                    long timeUs;
                    Task<RenderFrame>? draw = null;
                    if (renderCancellation is not null && concurrent is not null)
                    {
                        while (nextFrame < totalFrames && window.Count < concurrent.MaxConcurrency && failedAdmission < index)
                        {
                            var token = renderCancellation.Token;
                            token.ThrowIfCancellationRequested();
                            long nextTime = FrameTimeUs(nextFrame, frameRate);
                            Task<RenderFrame> task;
                            try { task = await concurrent.BeginRenderAsync(FrameRequest(nextTime, token), token).ConfigureAwait(false); }
                            catch (Exception error)
                            {
                                // A preparation failure belongs to its own frame, after earlier pending writes.
                                task = Task.FromException<RenderFrame>(error);
                                failedAdmission = nextFrame;
                            }
                            window.Enqueue((nextFrame++, nextTime, task));
                        }
                        (index, timeUs, draw) = window.Dequeue();
                    }
                    else timeUs = FrameTimeUs(index, frameRate);

                    RenderFrame frame;
                    try
                    {
                        if (draw is not null) frame = await draw.ConfigureAwait(false);
                        else
                        {
                            var frameRequest = FrameRequest(timeUs, cancellationToken);
                            frame = renderSession is null ? _pipeline.Render(frameRequest)
                                : await renderSession.RenderAsync(frameRequest, cancellationToken).ConfigureAwait(false);
                        }
                    }
                    // 快门输出是完整曝光，任意子样本失败都必须中止发布，并保留原始异常。
                    catch (Exception exception) when (!composition.MotionBlur.Enabled && snapshot.EffectInputsFingerprint is null
                        && exception is not OperationCanceledException
                        and not EffectFailureException and not PreparedFrameException and not SourceMaterialFailureException
                        and not RenderSessionFailureException)
                    {
                        // 未使用快门且没有动态效果的普通绘制错误沿用原有背景占位策略。
                        failedFrames++;
                        frame = CreateFallbackFrame(target, composition.BackgroundColor, timeUs, exportOutputFormat);

                        if (failedFrames <= MaxFrameWarnings)
                        {
                            warnings.Add(string.Create(
                                CultureInfo.InvariantCulture,
                                $"第 {index} 帧渲染失败（{timeUs} μs）：{exception.Message}"));
                        }
                    }

                    try
                    {
                        preview?.Sample(frame, index, stopwatch.Elapsed);
                        CollectFrameDiagnostics(frame.ImageEffectDiagnostics, frame.MaterialDiagnostics, frame.DiagnosticSnapshot);
                    }
                    catch { frame.Dispose(); throw; }

                    // 预乘 → 直乘的换算在编码器写管道那一步做（见 AlphaFrameConverter）：
                    // 那里本来就要拷一遍像素，顺手换算不额外花钱。
                    await session!.WriteFrameAsync(frame, cancellationToken).ConfigureAwait(false);
                    ReportFrameProgress(index, session.CurrentOutputBytes, session.ActualVideoEncoder);
                }

                if (lastReport is not null)
                {
                    var delivered = preview?.LastDelivered;
                    lastReport = lastReport with
                    {
                        Stage = ExportStage.Muxing, Elapsed = stopwatch.Elapsed,
                        CpuUtilizationPercent = hardware?.CpuUtilizationPercent,
                        GpuUtilizationPercent = hardware?.GpuUtilizationPercent,
                        PreviewSequence = delivered?.Sequence,
                        PreviewFrameIndex = delivered?.FrameIndex,
                        PreviewTimeUs = delivered?.TimeUs,
                    };
                    progress!.Report(lastReport);
                }

                encoding = await session!
                    .CompleteAsync(cancellationToken)
                    .ConfigureAwait(false);
                artifact = encoding.Artifact;
            }

            void ReportStage(ExportStage stage, long? finalBytes = null)
            {
                if (lastReport is null) return;
                var delivered = preview?.LastDelivered;
                lastReport = lastReport with
                {
                    Stage = stage, Elapsed = stopwatch.Elapsed,
                    CpuUtilizationPercent = hardware?.CpuUtilizationPercent,
                    GpuUtilizationPercent = hardware?.GpuUtilizationPercent,
                    CurrentOutputBytes = finalBytes ?? lastReport.CurrentOutputBytes,
                    EstimatedOutputBytes = lastReport.FramesWritten >= 10 && finalBytes is > 0
                        ? finalBytes : lastReport.EstimatedOutputBytes,
                    PreviewSequence = delivered?.Sequence,
                    PreviewFrameIndex = delivered?.FrameIndex,
                    PreviewTimeUs = delivered?.TimeUs,
                };
                progress!.Report(lastReport);
            }

            if (audioPlan is not null)
            {
                audioPlan = AudioEncodingPlan.Resolve(profile, audioPlan, options.EncodingOptions?.AudioBitrateKbps);
                warnings.Add(audioPlan.Reason);
            }

            ReportStage(ExportStage.Verifying, encoding.OutputByteSize);

            ExportReport report = await BuildReportAsync(
                options,
                request,
                encoding,
                composition,
                snapshot,
                audioPath,
                audioInfo,
                audioPlan,
                frameRate,
                totalFrames,
                durationUs,
                failedFrames,
                warnings,
                missing,
                stopwatch,
                cancellationToken).ConfigureAwait(false);
            report = report with { DiagnosticOccurrences = [.. sceneOccurrences] };

            // 任何可能失败的运行资源释放也属于提交前事务。
            if (preview is not null) await preview.FinishAsync().ConfigureAwait(false);
            if (zeroCopyChannel is not null)
            {
                await zeroCopyChannel.DisposeAsync().ConfigureAwait(false);
                zeroCopyChannel = null;
            }
            await renderLifetime.DisposeAsync().ConfigureAwait(false);
            encodingDisposed = true;
            if (session is not null) await session.DisposeAsync().ConfigureAwait(false);
            cancellationToken.ThrowIfCancellationRequested();

            ReportStage(ExportStage.Committing);
            artifact.Publish(options.OutputPath, options.Overwrite);

            // 发布后仅通知；通知异常或迟到取消不能把已发生的提交改报为失败。
            try { ReportStage(ExportStage.Completed); }
            catch (Exception notificationError) { Console.Error.WriteLine("[VideoExporter] 成片已发布，完成通知失败：" + notificationError); }

            return report;
        }
        catch (Exception error)
        {
            primaryFailure = error;
            renderLifetime.PrimaryFailure = error;
            try { renderCancellation?.Cancel(); }
            catch (AggregateException cleanup) { error.Data["RenderCancellationFailure"] = cleanup; }
            throw;
        }
        finally
        {
            if (preview is not null) await preview.FinishAsync().ConfigureAwait(false);
            while (window.TryDequeue(out var pending))
            {
                try { (await pending.Task.ConfigureAwait(false)).Dispose(); }
                catch (Exception) when (primaryFailure is not null) { /* Preserve the ordered export failure. */ }
            }
            while (zeroCopyWindow.TryDequeue(out var pendingZeroCopy))
            {
                try { (await pendingZeroCopy.Task.ConfigureAwait(false)).Dispose(); }
                catch (Exception) when (primaryFailure is not null) { /* Preserve the ordered export failure. */ }
            }
            try
            {
                if (zeroCopyChannel is not null) await zeroCopyChannel.DisposeAsync().ConfigureAwait(false);
                if (!encodingDisposed && session is not null) await session.DisposeAsync().ConfigureAwait(false);
            }
            catch (Exception cleanupError) when (primaryFailure is not null)
            {
                primaryFailure.Data["EncodingSessionCleanupFailure"] = cleanupError;
            }
            finally
            {
                try { artifact?.Dispose(); }
                catch (Exception cleanupError) when (primaryFailure is not null)
                {
                    primaryFailure.Data["EncodingArtifactCleanupFailure"] = cleanupError;
                }
            }
        }
    }

    private sealed class RenderFrameRates(TimeSpan started)
    {
        private readonly Queue<(TimeSpan Time, int Frames)> _window = new();
        private int _framesBeforeWindow;
        internal double? Instant { get; private set; }
        internal double? Average { get; private set; }
        internal double? Minimum { get; private set; }
        internal double? Peak { get; private set; }

        internal void Record(TimeSpan now, int framesWritten)
        {
            double seconds = (now - started).TotalSeconds;
            if (seconds <= 0) return;
            TimeSpan cutoff = now - TimeSpan.FromSeconds(1);
            while (_window.TryPeek(out var oldest) && oldest.Time <= cutoff)
                _framesBeforeWindow = _window.Dequeue().Frames;
            _window.Enqueue((now, framesWritten));

            double instant = (framesWritten - _framesBeforeWindow) / Math.Min(seconds, 1d);
            Instant = instant;
            Average = framesWritten / seconds;
            if (seconds >= 0.35 && framesWritten >= 8)
            {
                Minimum = Math.Min(Minimum ?? instant, instant);
                Peak = Math.Max(Peak ?? instant, instant);
            }
        }
    }

    private sealed record PreviewPosition(long Sequence, int FrameIndex, long TimeUs);

    private sealed class PreviewSampler
    {
        private readonly Channel<(ExportPreviewSample Sample, byte[] Buffer)> _queue =
            Channel.CreateBounded<(ExportPreviewSample Sample, byte[] Buffer)>(
                new BoundedChannelOptions(1) { SingleReader = true, SingleWriter = true, FullMode = BoundedChannelFullMode.DropOldest },
                static dropped => ArrayPool<byte>.Shared.Return(dropped.Buffer));
        private readonly Task _worker;
        private long _sequence;
        private TimeSpan _lastSampleAt;
        private PreviewPosition? _lastDelivered;
        private bool _disabled;

        internal PreviewSampler(Action<ExportPreviewSample> callback) => _worker = Task.Run(() => DeliverAsync(callback));

        internal PreviewPosition? LastDelivered => Volatile.Read(ref _lastDelivered);

        internal bool ShouldSample(TimeSpan elapsed)
            => !Volatile.Read(ref _disabled) && (_sequence == 0 || elapsed - _lastSampleAt >= TimeSpan.FromMilliseconds(350));

        internal void Sample(RenderFrame frame, int index, TimeSpan elapsed)
        {
            if (Volatile.Read(ref _disabled) || (_sequence > 0 && elapsed - _lastSampleAt < TimeSpan.FromMilliseconds(350))) return;
            _lastSampleAt = elapsed;
            var pixels = frame.PixelMemory;
            int bgraLength = checked(frame.Width * frame.Height * 4);
            byte[] buffer = ArrayPool<byte>.Shared.Rent(bgraLength);
            if (frame.Format == PixelFormat.Nv12)
            {
                ConvertNv12Bt601ToBgra(pixels.Span, buffer.AsSpan(0, bgraLength), frame.Width, frame.Height);
            }
            else if (frame.Format == PixelFormat.Bgra8888Straight)
            {
                PremultiplyStraightToBgra(pixels.Span, buffer.AsSpan(0, bgraLength));
            }
            else
            {
                pixels.CopyTo(buffer);
            }
            var sample = new ExportPreviewSample(++_sequence, index, frame.TimeUs, frame.Width, frame.Height,
                buffer.AsMemory(0, bgraLength));
            if (!_queue.Writer.TryWrite((sample, buffer))) ArrayPool<byte>.Shared.Return(buffer);
        }

        private static void ConvertNv12Bt601ToBgra(ReadOnlySpan<byte> nv12, Span<byte> bgra, int width, int height)
        {
            int yPlaneSize = width * height;
            ReadOnlySpan<byte> yPlane = nv12[..yPlaneSize];
            ReadOnlySpan<byte> uvPlane = nv12[yPlaneSize..];
            int stride = width * 4;
            for (int y = 0; y < height; y++)
            {
                int yRow = y * width;
                int uvRow = (y >> 1) * width;
                int outRow = y * stride;
                for (int x = 0; x < width; x++)
                {
                    int c = yPlane[yRow + x] - 16;
                    int uvIdx = uvRow + (x & ~1);
                    int d = uvPlane[uvIdx] - 128;
                    int e = uvPlane[uvIdx + 1] - 128;
                    int r = (298 * c + 409 * e + 128) >> 8;
                    int g = (298 * c - 100 * d - 208 * e + 128) >> 8;
                    int b = (298 * c + 516 * d + 128) >> 8;
                    int dst = outRow + (x << 2);
                    bgra[dst] = (byte)Math.Clamp(b, 0, 255);
                    bgra[dst + 1] = (byte)Math.Clamp(g, 0, 255);
                    bgra[dst + 2] = (byte)Math.Clamp(r, 0, 255);
                    bgra[dst + 3] = 255;
                }
            }
        }

        private static void PremultiplyStraightToBgra(ReadOnlySpan<byte> src, Span<byte> dst)
        {
            for (int i = 0; i < src.Length; i += 4)
            {
                byte a = src[i + 3];
                if (a == 255)
                {
                    dst[i] = src[i];
                    dst[i + 1] = src[i + 1];
                    dst[i + 2] = src[i + 2];
                    dst[i + 3] = 255;
                }
                else if (a == 0)
                {
                    dst[i] = dst[i + 1] = dst[i + 2] = dst[i + 3] = 0;
                }
                else
                {
                    dst[i] = (byte)((src[i] * a + 127) / 255);
                    dst[i + 1] = (byte)((src[i + 1] * a + 127) / 255);
                    dst[i + 2] = (byte)((src[i + 2] * a + 127) / 255);
                    dst[i + 3] = a;
                }
            }
        }

        private async Task DeliverAsync(Action<ExportPreviewSample> callback)
        {
            await foreach (var (sample, buffer) in _queue.Reader.ReadAllAsync().ConfigureAwait(false))
            {
                try
                {
                    if (_disabled) continue;
                    callback(sample);
                    Volatile.Write(ref _lastDelivered, new PreviewPosition(sample.Sequence, sample.FrameIndex, sample.TimeUs));
                }
                catch (Exception error)
                {
                    Volatile.Write(ref _disabled, true);
                    Console.Error.WriteLine("[VideoExporter] 预览回调失败，已停止预览采样：" + error);
                }
                finally { ArrayPool<byte>.Shared.Return(buffer); }
            }
        }

        internal Task FinishAsync()
        {
            _queue.Writer.TryComplete();
            return _worker;
        }
    }

    /// <summary>导出前的校验：不通过就不要开始写文件。</summary>
    /// <exception cref="InvalidOperationException">存在阻断性错误时抛出。</exception>
    private static void EnsureExportable(Project project)
    {
        ValidationReport report = ProjectValidator.Validate(project, ValidationContext.Export);

        if (!report.HasErrors)
        {
            return;
        }

        IEnumerable<string> reasons = report.Issues
            .Where(static issue => issue.Severity == IssueSeverity.Error)
            .Take(5)
            .Select(static issue => $"- {issue.Message}");

        throw new InvalidOperationException(
            "工程还有阻断性错误，无法导出：" + Environment.NewLine + string.Join(Environment.NewLine, reasons));
    }

    /// <summary>找出可用的音频源。</summary>
    private async Task<(string? Path, AudioStreamInfo? Info)> ResolveAudioAsync(
        Project project,
        VideoExportOptions options,
        ImmutableArray<string>.Builder missing,
        ImmutableArray<string>.Builder warnings,
        CancellationToken cancellationToken)
    {
        if (!options.IncludeAudio)
        {
            return (null, null);
        }

        if (string.IsNullOrWhiteSpace(project.AudioPath))
        {
            warnings.Add("工程没有音频：本次导出只有画面，成片没有音轨。");

            return (null, null);
        }

        if (!File.Exists(project.AudioPath))
        {
            missing.Add(project.AudioPath);
            warnings.Add($"工程记录的音频找不到，本次导出只有画面：{project.AudioPath}");

            return (null, null);
        }

        AudioStreamInfo? info = await _probe
            .ProbeAsync(project.AudioPath, cancellationToken)
            .ConfigureAwait(false);

        if (info is null)
        {
            missing.Add(project.AudioPath);
            warnings.Add($"音频文件里没有音频流，本次导出只有画面：{project.AudioPath}");

            return (null, null);
        }

        return (project.AudioPath, info);
    }

    /// <summary>确定时长与帧率。</summary>
    /// <remarks>
    /// 时长以 <c>Composition.OutputDurationUs</c> 为准——它在导出上下文里是必填项（校验器已经把
    /// "仍为 null" 报成阻断性错误），所以这里不会再退到"猜一个"。
    /// 音频时长只用来在报告里说明差值。
    /// </remarks>
    private static (long DurationUs, FrameRate FrameRate) ResolveTiming(
        Composition composition,
        AudioStreamInfo? audioInfo)
    {
        long durationUs = composition.OutputDurationUs
            ?? audioInfo?.DurationUs
            ?? throw new InvalidOperationException(
                "输出时长尚未确定：请在合成设置里指定输出时长，或先导入音频。");

        if (durationUs <= 0)
        {
            throw new InvalidOperationException("输出时长必须为正。");
        }

        return (durationUs, composition.FrameRate);
    }

    /// <summary>由时长与帧率算总帧数。</summary>
    private static int ResolveTotalFrames(long durationUs, FrameRate frameRate)
        => CompositionFramePlan.Create(durationUs, frameRate).TotalFrames;

    /// <summary>第 n 帧对应的时刻，用整数运算避免累积误差。</summary>
    private static long FrameTimeUs(int index, FrameRate frameRate) =>
        (long)index * 1_000_000L * frameRate.Denominator / frameRate.Numerator;

    /// <summary>渲染失败时顶上的背景帧。</summary>
    /// <remarks>不是快路径——它只在渲染出错时跑一次，所以宁可写清楚的逐像素循环。</remarks>
    private static RenderFrame CreateFallbackFrame(RenderTarget target, RgbaColor background, long timeUs,
        PixelFormat format = PixelFormat.Bgra8888Premultiplied)
    {
        if (format == PixelFormat.Nv12)
        {
            int yBytes = target.PixelWidth * target.PixelHeight;
            int uvBytes = yBytes / 2;
            byte[] nv12 = new byte[yBytes + uvBytes];
            int r = background.Red, g = background.Green, b = background.Blue;
            byte yVal = (byte)Math.Clamp(((66 * r + 129 * g + 25 * b + 128) >> 8) + 16, 0, 255);
            byte uVal = (byte)Math.Clamp(((-38 * r - 74 * g + 112 * b + 128) >> 8) + 128, 0, 255);
            byte vVal = (byte)Math.Clamp(((112 * r - 94 * g - 18 * b + 128) >> 8) + 128, 0, 255);
            nv12.AsSpan(0, yBytes).Fill(yVal);
            for (int i = yBytes; i < nv12.Length; i += 2)
            {
                nv12[i] = uVal;
                nv12[i + 1] = vVal;
            }
            return new RenderFrame(nv12, target, PixelFormat.Nv12, timeUs);
        }

        byte[] buffer = new byte[target.PixelWidth * target.PixelHeight * 4];

        for (int offset = 0; offset < buffer.Length; offset += 4)
        {
            buffer[offset] = background.Blue;
            buffer[offset + 1] = background.Green;
            buffer[offset + 2] = background.Red;
            buffer[offset + 3] = background.Alpha;
        }

        return new RenderFrame(buffer, target, format, timeUs);
    }

    /// <summary>探测产物并汇总报告。</summary>
    private async Task<ExportReport> BuildReportAsync(
        VideoExportOptions options,
        VideoEncodingRequest request,
        VideoEncodingResult encoding,
        Composition composition,
        ProjectSnapshot snapshot,
        string? audioPath,
        AudioStreamInfo? audioInfo,
        AudioEncodingPlan? audioPlan,
        FrameRate frameRate,
        int totalFrames,
        long durationUs,
        int failedFrames,
        ImmutableArray<string>.Builder warnings,
        ImmutableArray<string>.Builder missing,
        Stopwatch stopwatch,
        CancellationToken cancellationToken)
    {
        MediaFileInfo? produced = null;
        var profile = request.Format.Profile();
        bool webm = profile.Muxer == "webm";

        try
        {
            // 独立调用导出库时也要通过 libvpx 验证透明平面。Worker 的受限探测器自行执行同一校验。
            produced = webm && _probe is FfmpegMediaProbe probe && _encoder is FfmpegMediaEncoder encoder
                ? await probe.ProbeExportAsync(encoding.Artifact.TemporaryPath, encoder.ExecutablePath, profile,
                    fullDecode: false, cancellationToken).ConfigureAwait(false)
                : await _probe.ProbeFileAsync(encoding.Artifact.TemporaryPath, cancellationToken).ConfigureAwait(false);
        }
        catch (IOException exception) when (!webm)
        {
            // 探测告警不改变原严重性；暂存文件仍可发布，报告解释未验证的原因。
            string message = exception.Message.Replace(encoding.Artifact.TemporaryPath, options.OutputPath, StringComparison.Ordinal);
            warnings.Add($"产物校验失败（文件可能仍可播放）：{message}");
        }

        cancellationToken.ThrowIfCancellationRequested();
        if (webm && (produced?.Video is not { } stream || stream.HasAlpha != profile.HasAlpha || stream.CodecName != profile.VideoCodec))
            throw new IOException("WebM 视频编码或 Alpha 通道校验失败。");

        if (produced is null)
        {
            warnings.Add("产物里没有解析出任何媒体流。");
        }

        if (options.Format.SupportsAlpha())
        {
            // 透明输出必须验证实际解码出的 Alpha，不能只看扩展名。
            warnings.Add(produced?.Video switch
            {
                { HasAlpha: true } video => $"透明输出已确认：产物像素格式 {video.PixelFormat}，带 Alpha 通道。",
                { } video => $"透明输出没有生效：产物像素格式是 {video.PixelFormat ?? "未知"}，不含 Alpha 通道。",
                null when produced is not null => "透明输出无法确认：产物里没有可识别的视频流。",
                _ => "透明输出无法确认：产物探测失败。",
            });
        }

        long videoDurationUs = totalFrames * 1_000_000L * frameRate.Denominator / frameRate.Numerator;
        long? audioDurationUs = audioInfo?.DurationUs;
        long? deltaUs = audioDurationUs is { } audio ? videoDurationUs - audio : null;

        if (deltaUs is { } delta && Math.Abs(delta) > SignificantDurationDeltaUs)
        {
            warnings.Add(options.NormalizeAudioDuration
                ? delta > 0
                    ? string.Create(CultureInfo.InvariantCulture, $"音轨比画面短 {delta / 1000.0:F0} ms，尾部已补静音。")
                    : string.Create(CultureInfo.InvariantCulture, $"音轨比画面长 {-delta / 1000.0:F0} ms，尾部已截断。")
                : options.AudioEncodingPlanOverride is null
                    ? string.Create(CultureInfo.InvariantCulture,
                        $"音视频时长相差 {delta / 1000.0:F0} ms，成片会以较短的一方为准（-shortest）。")
                    : string.Create(CultureInfo.InvariantCulture,
                        $"音视频时长相差 {delta / 1000.0:F0} ms，音轨按计划视频时长裁切。"));
        }

        if (encoding.DroppedFrames > 0)
        {
            warnings.Add(string.Create(
                CultureInfo.InvariantCulture,
                $"编码器报告丢了 {encoding.DroppedFrames} 帧。"));
        }

        if (failedFrames > MaxFrameWarnings)
        {
            warnings.Add(string.Create(
                CultureInfo.InvariantCulture,
                $"另有 {failedFrames - MaxFrameWarnings} 帧渲染失败（仅列出前 {MaxFrameWarnings} 条）。"));
        }

        (int total, int unconfirmed) = CountTokens(snapshot.Lyrics);

        if (unconfirmed > 0)
        {
            warnings.Add(string.Create(
                CultureInfo.InvariantCulture,
                $"{unconfirmed} / {total} 个逐字元素的时间仍是估算或未确认，成片里的高亮位置可能不准。"));
        }

        return new ExportReport
        {
            OutputPath = options.OutputPath,
            ContainerName = produced?.ContainerName,
            VideoCodecName = produced?.Video?.CodecName,
            AudioCodecName = produced?.Audio?.CodecName,
            Width = composition.CanvasWidth,
            Height = composition.CanvasHeight,
            FrameRate = frameRate.Value,
            VideoDurationUs = videoDurationUs,
            AudioDurationUs = audioDurationUs,
            OutputDurationUs = produced?.DurationUs,
            AudioVideoDeltaUs = deltaUs,
            FramesWritten = encoding.FramesWritten,
            DroppedFrames = encoding.DroppedFrames,
            FailedFrames = failedFrames,
            UnconfirmedTokenCount = unconfirmed,
            TokenCount = total,
            Quality = options.Quality,
            EncoderSettings = encoding.HardwareEncoderSettings ?? FfmpegCommandLine.SoftwareVideoEncoding(request).Description,
            AudioCopied = audioPlan?.Copy ?? false,
            AudioSourcePath = audioPath,
            MissingResources = [.. missing],
            Warnings = [.. warnings],
            Elapsed = stopwatch.Elapsed,
            OutputByteSize = encoding.OutputByteSize,
            IsVerified = produced is not null
                && produced.HasVideo
                && Math.Abs(produced.DurationUs - durationUs) <= VerificationToleranceUs,
        };
    }

    /// <summary>统计元素总数与其中"仍未确认"的数量。</summary>
    private static (int Total, int Unconfirmed) CountTokens(LyricsDocument lyrics)
    {
        int total = 0;
        int unconfirmed = 0;

        foreach (LyricLine line in lyrics.AllLines)
        {
            foreach (LyricToken token in line.Tokens)
            {
                total++;

                if (token.TimingStatus.IsUnconfirmed())
                {
                    unconfirmed++;
                }
            }
        }

        return (total, unconfirmed);
    }

    /// <summary>逐帧失败最多列出多少条。</summary>
    private const int MaxFrameWarnings = 5;

    /// <summary>音视频时长差超过这个值就值得在报告里提一句（200 ms）。</summary>
    private const long SignificantDurationDeltaUs = 200_000L;

    /// <summary>产物时长与预期相差多少以内算校验通过（约两帧）。</summary>
    private const long VerificationToleranceUs = 200_000L;
}
