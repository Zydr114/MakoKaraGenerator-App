using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Backend.Hosting;
using MakoKaraGenerator.Backend.Rendering;
using MakoKaraGenerator.Backend.Rendering.Skia;
using MakoKaraGenerator.Rendering;

namespace MakoKaraGenerator.Backend.Server;

internal sealed partial class PreviewBackendService
{
    private readonly SemaphoreSlim _reviewSlots = new(2, 2);
    private readonly SkiaBackendPreviewPngEncoder _reviewEncoder = new(maxWidth: 1280, maxHeight: 720);

    // 由授权工程的日志解析制品。只采一帧，不注册新工程、公共预览会话或桌面连续流。
    internal async Task<BackendOperationResult<byte[]>> RenderReviewFrameAsync(string owner, string projectId,
        ReviewPreviewDto preview, int frameIndex, CancellationToken cancellationToken)
    {
        if (frameIndex < 0 || frameIndex >= preview.FrameCount)
            return Reject<byte[]>(BackendErrorCode.InvalidRequest, "帧号须从零开始且小于审片总帧数。");
        if (_factory is null) return Reject<byte[]>(BackendErrorCode.PreviewUnavailable, "预览 Worker 未配置。");
        if (!_projects.TryGet(owner, projectId, out var project))
            return BackendOperationResult<byte[]>.Rejected(ProjectSessionRegistry.MissingSessionError(projectId));
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(_shutdown.Token, cancellationToken);
        deadline.CancelAfter(TimeSpan.FromSeconds(60));
        var token = deadline.Token;
        if (!await _reviewSlots.WaitAsync(0, token).ConfigureAwait(false))
            return Reject<byte[]>(BackendErrorCode.RequestQuotaExceeded, "审片帧采样繁忙，请稍后重试。");
        try
        {
            var opened = await _projects.OpenMcpReviewInputAsync(preview, token).ConfigureAwait(false);
            if (opened.Error is { } missing) return BackendOperationResult<byte[]>.Rejected(missing);
            var input = opened.Response!;
            using var lease = input.Lease;
            var backend = await PrepareRenderBackendAsync(input.RenderBackend).ConfigureAwait(false);
            if (backend.Error is { } unavailable) return BackendOperationResult<byte[]>.Rejected(unavailable);
            var factory = SelectFactory(_factory, input.RenderBackend);
            BackendPreviewPinnedInput pinned = new(new("review", projectId, preview.ArtifactId), input.Snapshot, factory)
                { RenderBackend = input.RenderBackend };
            var captured = await CompleteCaptureAsync(new(pinned, null, lease), null, cancellationToken: token).ConfigureAwait(false);
            if (captured.Error is { } failure) return BackendOperationResult<byte[]>.Rejected(failure);
            using var retention = captured.Input!.RetentionLease;
            double scale = Math.Min(1, Math.Min((double)Math.Min(1280, RuntimeInfo.MaxPixelWidth) / preview.Width,
                (double)Math.Min(720, RuntimeInfo.MaxPixelHeight) / preview.Height));
            PreviewSizeDto size = new(Math.Max(1, (int)Math.Round(preview.Width * scale)), Math.Max(1, (int)Math.Round(preview.Height * scale)));
            if (ValidateSize(size) is { } invalid) return BackendOperationResult<byte[]>.Rejected(invalid);
            long timeUs = ReviewJournal.FrameTimeUs(frameIndex, preview.FpsNumerator, preview.FpsDenominator);
            TaskCompletionSource<BackendPreviewUpdate> result = new(TaskCreationOptions.RunContinuationsAsynchronously);
            await using BackendPreviewCoordinator coordinator = new();
            coordinator.Updated += update =>
            {
                if (update.State != BackendPreviewUpdateState.Preparing) result.TrySetResult(update);
            };
            coordinator.Submit(new()
            {
                SessionFactory = captured.Input.Factory,
                PreviewGeneration = 1,
                SourceRevision = preview.ArtifactId,
                RenderRequest = RenderRequest.At(input.Snapshot, timeUs) with
                {
                    Target = new() { PixelWidth = size.Width, PixelHeight = size.Height },
                },
            });
            var update = await result.Task.WaitAsync(token).ConfigureAwait(false);
            if (update.Frame is not { } frame || frame.ActualTimeUs != timeUs || frame.DiagnosticSnapshot.HasError)
                return BackendOperationResult<byte[]>.Rejected(new(BackendErrorCode.TaskExecutionFailed,
                    "审片帧渲染失败，请检查效果和预览后端。", FailureCode: update.FailureCode));
            var png = _reviewEncoder.Encode(frame);
            token.ThrowIfCancellationRequested();
            if (!_projects.TryGet(owner, projectId, out var current) || !ReferenceEquals(project, current))
                return BackendOperationResult<byte[]>.Rejected(ProjectSessionRegistry.MissingSessionError(projectId));
            return BackendOperationResult<byte[]>.Success(png);
        }
        catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
        { return Reject<byte[]>(BackendErrorCode.PreviewUnavailable, "审片采样超时或服务已停止。"); }
        catch (Exception error) when (error is IOException or InvalidOperationException or ArgumentException or SnapshotContractException)
        { return Reject<byte[]>(BackendErrorCode.TaskExecutionFailed, "审片输入准备或帧编码失败。"); }
        finally { _reviewSlots.Release(); }
    }
}
