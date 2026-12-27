using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Rendering;

namespace MakoKaraGenerator.Backend.Hosting;

public sealed partial class WorkerProcessProxy
{
    /// <summary>在 Worker 中按候选布局批量量取行宽占比，固定包及字体沿用正式渲染的授权方式。</summary>
    public async Task<IReadOnlyDictionary<string, double>> MeasureSlotLineWidthRatiosAsync(Project project,
        string branchId, IReadOnlyList<string> lineIds, CancellationToken cancellationToken = default)
    {
        cancellationToken.ThrowIfCancellationRequested();
        string[] ids = [.. lineIds];
        try
        {
            // 效果输入指纹包含音频身份，移除音频后从工程源重新生成快照，保留固定预设与字体。
            var basis = ProjectSnapshot.FromProject(project with
            {
                Background = BackgroundSource.Color, AudioPath = null, AudioMedia = null, AudioAnalysis = null,
            });
            using var lease = BackendProjectRuntimeInputLease.CreateDetached(basis);
            var preparation = await lease.PrepareAsync(cancellationToken).ConfigureAwait(false);
            if (!preparation.Accepted)
                throw new WorkerProtocolException("行宽测量输入无法准备。", preparation.Error?.FailureCode ?? "SlotWidthInvalid");
            using var prepared = preparation.Response!;
            byte[] payload = WorkerSlotWidthContract.Encode(branchId, ids, prepared.SourceBytes);
            bool runtimeInput = prepared.SourceProfile == ProjectRuntimeInputWorkerContract.Profile;
            var timeout = TimeSpan.FromSeconds(20);
            if (runtimeInput) await GetRuntimeInputCapabilitiesAsync(timeout, cancellationToken).ConfigureAwait(false);
            IReadOnlyDictionary<string, double>? result = null;
            await InvokeTimedMessageAsync(new(WorkerSlotWidthContract.RequestKind, Guid.NewGuid().ToString("N"),
                WorkerProtocol.ComputeSha256(payload), payload), "result", timeout, response =>
                {
                    if (response.OutputSha256 is null) throw new WorkerProtocolException("行宽测量回执缺少输出摘要。");
                    result = WorkerSlotWidthContract.DecodeWidths(ids, response.Payload);
                }, cancellationToken, requirePackageRuntimeGuards: runtimeInput).ConfigureAwait(false);
            return result!;
        }
        catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
        {
            throw new WorkerProtocolException("行宽测量超时。", "SlotWidthTimeout");
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or System.ComponentModel.Win32Exception
            or InvalidOperationException or ArgumentException or NotSupportedException)
        {
            throw new WorkerProtocolException("行宽测量失败。", "SlotWidthUnavailable");
        }
    }
}
