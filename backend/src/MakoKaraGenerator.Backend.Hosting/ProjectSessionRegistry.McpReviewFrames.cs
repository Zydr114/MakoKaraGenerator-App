using System.Buffers.Binary;
using System.Globalization;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Media;

namespace MakoKaraGenerator.Backend.Hosting;

public sealed partial class ProjectSessionRegistry
{
    private readonly SemaphoreSlim _reviewFrameGate = new(1, 1);
    private const int ReviewFrameMaxBytes = 16 * 1024 * 1024;

    /// <summary>在有读取租约的成片上按解码帧号取 PNG。FFmpeg 路径只由可信宿主提供。</summary>
    public async Task<BackendOperationResult<byte[]>> ReadMcpReviewFrameAsync(McpReviewArtifact artifact, int frameIndex,
        string ffmpegPath, CancellationToken cancellationToken = default)
    {
        if (frameIndex < 0 || frameIndex >= artifact.FrameCount)
            return Reject<byte[]>(BackendErrorCode.InvalidRequest, "帧号须从零开始且小于成片总帧数。");
        if (!Path.IsPathFullyQualified(ffmpegPath) || !File.Exists(ffmpegPath))
            return Reject<byte[]>(BackendErrorCode.TaskUnavailable, "未配置审片帧解码器。");
        if (!await _reviewFrameGate.WaitAsync(0, cancellationToken).ConfigureAwait(false))
            return Reject<byte[]>(BackendErrorCode.RequestQuotaExceeded, "另一个审片帧正在解码，请稍后重试。");
        string? target = null;
        try
        {
            var acquired = await AcquireMcpReviewReadAsync(artifact, cancellationToken).ConfigureAwait(false);
            if (acquired.Error is { } error) return BackendOperationResult<byte[]>.Rejected(error);
            using var lease = acquired.Response!;
            string root = Path.Combine(McpCollaborationRoot, "frames");
            ProjectDirectoryHandles.EnsurePathHasNoLinks(root);
            Directory.CreateDirectory(root);
            foreach (string path in Directory.EnumerateFiles(root, "*.png"))
                if (Guid.TryParseExact(Path.GetFileNameWithoutExtension(path), "N", out _)) ClearReviewFrame(path);
            target = Path.Combine(root, Guid.NewGuid().ToString("N") + ".png");
            using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
            deadline.CancelAfter(TimeSpan.FromSeconds(45));
            // WebM 时间戳只能精确到毫秒。按解码序号筛选，不用浮点时间 seek 猜测相邻帧。
            await AudioExportTools.RunAsync(ffmpegPath, [
                "-v", "error", "-nostdin", "-n", "-xerror", "-threads", "2", "-protocol_whitelist", "file",
                "-f", ExportProfile.Get(artifact.Format).Demuxer, "-i", ((FileStream)lease.Stream).Name,
                "-map", "0:v:0", "-an", "-sn", "-dn", "-vf", "select=eq(n\\," + frameIndex.ToString(CultureInfo.InvariantCulture) + ")",
                "-frames:v", "1", "-fps_mode", "passthrough", "-pix_fmt", "rgb24", "-c:v", "png", "-threads", "1",
                "-fs", ReviewFrameMaxBytes.ToString(CultureInfo.InvariantCulture), "-f", "image2", "-update", "1", target,
            ], deadline.Token).ConfigureAwait(false);
            ProjectDirectoryHandles.EnsurePathHasNoLinks(target);
            await using FileStream image = File.OpenRead(target);
            if (image.Length is < 45 or > ReviewFrameMaxBytes)
                return Reject<byte[]>(BackendErrorCode.ResourceTooLarge, "审片帧超过 PNG 字节预算。");
            byte[] png = new byte[image.Length];
            await image.ReadExactlyAsync(png, deadline.Token).ConfigureAwait(false);
            if (!png.AsSpan(0, 8).SequenceEqual(new byte[] { 137, 80, 78, 71, 13, 10, 26, 10 })
                || BinaryPrimitives.ReadInt32BigEndian(png.AsSpan(16)) != artifact.Width
                || BinaryPrimitives.ReadInt32BigEndian(png.AsSpan(20)) != artifact.Height
                || !png.AsSpan(png.Length - 8, 4).SequenceEqual("IEND"u8))
                return Reject<byte[]>(BackendErrorCode.TaskExecutionFailed, "审片帧与固定成片尺寸或格式不符。");
            return BackendOperationResult<byte[]>.Success(png);
        }
        catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
        { return Reject<byte[]>(BackendErrorCode.TaskExecutionFailed, "审片帧解码超时。"); }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            cancellationToken.ThrowIfCancellationRequested();
            return Reject<byte[]>(BackendErrorCode.TaskExecutionFailed, "审片帧无法解码。");
        }
        finally
        {
            if (target is not null) ClearReviewFrame(target);
            _reviewFrameGate.Release();
        }
    }

    private static void ClearReviewFrame(string path)
    {
        try { File.Delete(path); }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        { System.Diagnostics.Trace.TraceWarning("未能清理审片帧，下次提取时将重试。"); }
    }
}
