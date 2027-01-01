using System.Globalization;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Backend.Rendering;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Scripting.Compilation;

namespace MakoKaraGenerator.Backend.Hosting;

public sealed partial class WorkerProcessProxy
{
    /// <summary>在同一固定 Runtime 进程中初始化真实 GPU 池。</summary>
    public async Task<GpuStreamWorkerOpened> OpenGpuStreamAsync(StaticWorkerSessionHandle session,
        GpuStreamWorkerOpen input, TimeSpan timeout, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(session);
        ArgumentNullException.ThrowIfNull(input);
        byte[] payload = GpuStreamWorkerContract.Encode(input);
        WorkerMessage request = new(GpuStreamWorkerContract.OpenKind, Guid.NewGuid().ToString("N"),
            WorkerProtocol.ComputeSha256(payload), payload, sessionId: session.SessionId.ToString("N"),
            sourceSha256: session.SourceSha256, frameSequence: 1);
        GpuStreamWorkerOpened? result = null;
        await InvokeTimedMessageAsync(request, GpuStreamWorkerContract.OpenResultKind, timeout, response =>
        {
            if (response.Error is not null || response.ErrorCode is not null)
            {
                if (!string.IsNullOrWhiteSpace(response.ErrorCode))
                    throw new WorkerProtocolException(response.Error ?? "连续预览流 Worker 初始化失败。", response.ErrorCode);
                throw InvalidGpuStream();
            }
            if (response.OutputSha256 is null || response.Cancelled)
                throw InvalidGpuStream();
            result = GpuStreamWorkerContract.Decode<GpuStreamWorkerOpened>(response.Payload);
            bool isShm = string.Equals(result.Transport, "shm", StringComparison.Ordinal);
            bool validUuid = result.DeviceUuid is { Length: 32 } &&
                result.DeviceUuid.All(c => c is >= '0' and <= '9' or >= 'a' and <= 'f');
            bool validTransport = result.Transport is null or "dma-buf" or "shm";
            bool validApi = result.BackendApi is null or "vulkan" or "cpu" or "metal";
            bool matchesInputTransport = input.Transport is null || string.Equals(result.Transport, input.Transport, StringComparison.Ordinal);
            bool matchesInputApi = input.BackendApi is null || string.Equals(result.BackendApi, input.BackendApi, StringComparison.Ordinal);
            bool validShmPayload = !isShm || (
                result.PixelFormat is "bgra8888" or "rgba8888" &&
                result.StrideBytes >= (uint)(result.Width * 4) &&
                result.StrideBytes % 4 == 0 &&
                !string.IsNullOrWhiteSpace(result.ShmResourceName));
            if (result.StreamId != input.StreamId || result.WorkerPid != ProcessId || result.Width != input.Width ||
                result.Height != input.Height || result.SlotCount != 3 || result.AllocationBytes == 0 ||
                result.AllocationBytes > input.MaximumAllocationBytes || !CanonicalUInt64(result.ProducerEpoch) ||
                !CanonicalUInt64(result.PoolGeneration) || !validTransport || !validApi ||
                !matchesInputTransport || !matchesInputApi || !validShmPayload ||
                (!isShm && !validUuid) || (isShm && result.DeviceUuid.Length != 0 && !validUuid))
                throw InvalidGpuStream();
        }, cancellationToken, requirePackageRuntimeGuards: true).ConfigureAwait(false);
        if (GpuWarmup is { } prepared && (result!.WarmupBinding is not { OriginalDeviceBound: true,
            DeviceInitializations: 1, ContextInitializations: 1 } binding ||
            binding.PreparationId != prepared.PreparationId || binding.InitializationId != prepared.InitializationId))
            throw InvalidGpuStream();
        return result!;
    }

    /// <summary>在保留活跃池与原生通道的前提下热替换输入快照，返回新的会话句柄和确认代次。</summary>
    internal async Task<(StaticWorkerSessionHandle NextSession, GpuStreamWorkerUpdated Updated)> UpdateGpuStreamInputAsync(
        StaticWorkerSessionHandle currentSession,
        BackendPreparedProjectRuntimeInput next,
        string streamId,
        string hostInstanceId,
        string producerEpoch,
        string previousInputGeneration,
        string nextInputGeneration,
        bool transparentBackground,
        long sequence,
        TimeSpan timeout,
        PreviewStageTrace? trace,
        CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(currentSession);
        ArgumentNullException.ThrowIfNull(next);
        if (timeout <= TimeSpan.Zero || timeout > TimeSpan.FromMinutes(1))
            throw new ArgumentOutOfRangeException(nameof(timeout));

        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        deadline.CancelAfter(timeout);

        var capabilities = await GetRuntimeInputCapabilitiesAsync(timeout, deadline.Token).ConfigureAwait(false);
        trace?.Mark("capabilities");
        Guid nextSessionId = Guid.NewGuid();
        bool delta = !transparentBackground && !next.GraphPixelChecks && next.PreviewBaseHash == currentSession.SourceSha256;

        var retained = delta ? null : MatchPreviewScripts(currentSession, next);
        byte[] snapshotEnvelope;
        string nextSourceHash;
        ScriptPreparedInputLease? preparedLease = null;
        EffectPackageProfile[] requiredProfiles = [];
        if (delta)
        {
            WorkerPackageProfileAdmission.RequireInput(capabilities, [.. next.Snapshot.Effects.Packages.Select(p => p.Profile).Distinct()]);
            if (ProjectSnapshotSourceProfile.IsPackage(next.SourceProfile) &&
                capabilities.SourceProfiles?.Contains(next.SourceProfile, StringComparer.Ordinal) != true)
                throw new WorkerProtocolException("Unsupported preview profile.", "WorkerPackageProfileMismatch");
            long nextGenNum = long.Parse(nextInputGeneration, CultureInfo.InvariantCulture);
            snapshotEnvelope = PreviewColorDelta.Encode(currentSession.SessionId, currentSession.SourceSha256, nextGenNum,
                next.Snapshot.Composition.BackgroundColor);
            nextSourceHash = WorkerProtocol.ComputeSha256(next.SourceBytes.Span);
        }
        else if (retained is not null)
        {
            WorkerPackageProfileAdmission.RequireInput(capabilities, retained.RequiredPackageProfiles);
            snapshotEnvelope = retained.Input.Envelope;
            nextSourceHash = retained.Input.SourceSha256;
        }
        else
        {
            preparedLease = await PrepareScriptInputAsync(next.SourceBytes, deadline.Token, fixedSnapshot: next.Snapshot,
                captureProfiles: profiles =>
                {
                    WorkerPackageProfileAdmission.RequireInput(capabilities, profiles);
                    requiredProfiles = profiles;
                }).ConfigureAwait(false);
            snapshotEnvelope = preparedLease.Envelope;
            nextSourceHash = preparedLease.SourceSha256;
        }

        bool rejectedByWorker = false;
        try
        {
            trace?.Mark(delta ? "prepareDelta" : retained is not null ? "retainedScripts" : "prepareScripts", ProcessId);
            var header = new GpuStreamWorkerUpdateInput(
                streamId,
                hostInstanceId,
                producerEpoch,
                previousInputGeneration,
                nextInputGeneration,
                nextSessionId,
                nextSourceHash,
                transparentBackground,
                next.GraphPixelChecks);
            byte[] payload = GpuStreamWorkerContract.EncodeUpdateInput(header, snapshotEnvelope);
            WorkerMessage request = new(GpuStreamWorkerContract.UpdateInputKind, Guid.NewGuid().ToString("N"),
                WorkerProtocol.ComputeSha256(payload), payload, sessionId: currentSession.SessionId.ToString("N"),
                sourceSha256: currentSession.SourceSha256, frameSequence: sequence);
            GpuStreamWorkerUpdated? updated = null;
            var reply = await InvokeTimedMessageAsync(request, GpuStreamWorkerContract.UpdateInputResultKind, timeout, response =>
            {
                if (response.OutputSha256 is null || response.Cancelled)
                    throw InvalidGpuStream();
                updated = GpuStreamWorkerContract.Decode<GpuStreamWorkerUpdated>(response.Payload);
                if (updated.StreamId != streamId || updated.ProducerEpoch != producerEpoch
                    || updated.InputGeneration != nextInputGeneration || updated.WorkerPid != ProcessId
                    || !CanonicalUInt64(updated.PoolGeneration))
                    throw InvalidGpuStream();
            }, deadline.Token, requirePackageRuntimeGuards: true, updateTrace: trace).ConfigureAwait(false);

            if (reply.Kind == "error")
            {
                rejectedByWorker = true;
                throw new WorkerProtocolException(reply.Error!, reply.ErrorCode!, reply.Diagnostics, reply.PackageDiagnostics);
            }

            RetainedPreparedScriptInput? nextRetained;
            if (preparedLease is not null)
            {
                RetainPreparedScriptInput(preparedLease);
                nextRetained = new RetainedPreparedScriptInput(this, ProjectRuntimeInputWorkerContract.OpenKind,
                    preparedLease, requiredProfiles, next.GraphPixelChecks);
                if (currentSession.PreparedInput?.Input is { } superseded && !ReferenceEquals(superseded, preparedLease))
                    RetirePreparedScriptInput(superseded);
                else
                    RetirePreparedScriptInput(null);
            }
            else
            {
                // 增量颜色或相同输入更新继续依赖基础目录。
                nextRetained = currentSession.PreparedInput;
                RetirePreparedScriptInput(null);
            }
            return (new StaticWorkerSessionHandle(nextSessionId, nextSourceHash) { PreparedInput = nextRetained }, updated!);
        }
        catch (Exception primary)
        {
            if (preparedLease is not null)
            {
                if (_process is null || rejectedByWorker)
                {
                    try { RetirePreparedScriptInput(preparedLease); }
                    catch (Exception cleanup) { RetainPreparedScriptInput(preparedLease); primary.Data["PreparedInputCleanupFailure"] = cleanup; }
                }
                else RetainPreparedScriptInput(preparedLease);
            }
            throw;
        }
    }

    /// <summary>要求 Worker 停止生产并确认所有槽位已排空。</summary>
    public async Task CloseGpuStreamAsync(StaticWorkerSessionHandle session, GpuStreamWorkerClose input,
        long sequence, TimeSpan timeout, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(session);
        ArgumentNullException.ThrowIfNull(input);
        byte[] payload = GpuStreamWorkerContract.Encode(input);
        WorkerMessage request = new(GpuStreamWorkerContract.CloseKind, Guid.NewGuid().ToString("N"),
            WorkerProtocol.ComputeSha256(payload), payload, sessionId: session.SessionId.ToString("N"),
            sourceSha256: session.SourceSha256, frameSequence: sequence);
        await InvokeTimedMessageAsync(request, GpuStreamWorkerContract.CloseResultKind, timeout, response =>
        {
            if (response.OutputSha256 is null || response.Error is not null || response.ErrorCode is not null || response.Cancelled)
                throw InvalidGpuStream();
            var closed = GpuStreamWorkerContract.Decode<GpuStreamWorkerClosed>(response.Payload);
            if (!closed.Drained || closed.StreamId != input.StreamId || closed.ProducerEpoch != input.ProducerEpoch)
                throw InvalidGpuStream();
        }, cancellationToken, requirePackageRuntimeGuards: true).ConfigureAwait(false);
    }

    /// <summary>读取同一 Worker 的运行状态。</summary>
    public async Task<GpuStreamWorkerState> ReadGpuStreamAsync(StaticWorkerSessionHandle session,
        GpuStreamWorkerRead input, long sequence, TimeSpan timeout, CancellationToken cancellationToken = default)
    {
        byte[] payload = GpuStreamWorkerContract.Encode(input);
        WorkerMessage request = new(GpuStreamWorkerContract.ReadKind, Guid.NewGuid().ToString("N"),
            WorkerProtocol.ComputeSha256(payload), payload, sessionId: session.SessionId.ToString("N"),
            sourceSha256: session.SourceSha256, frameSequence: sequence);
        GpuStreamWorkerState? result = null;
        await InvokeTimedMessageAsync(request, GpuStreamWorkerContract.ReadResultKind, timeout, response =>
        {
            if (response.OutputSha256 is null || response.Error is not null || response.ErrorCode is not null || response.Cancelled)
                throw InvalidGpuStream();
            result = GpuStreamWorkerContract.Decode<GpuStreamWorkerState>(response.Payload);
            if (result.State is not ("opening" or "ready" or "playing" or "paused" or "draining" or "stopped" or "failed") ||
                result.Mode is not ("playing" or "paused") || !CanonicalNonnegativeUInt64(result.TimelineEpoch) ||
                result.LastAppliedControlSeq is < 0 or > 9007199254740991 ||
                result.EffectiveMediaTimeUs is < 0 or > 9007199254740991 || result.TimelineResetId is null)
                throw InvalidGpuStream();
        }, cancellationToken, requirePackageRuntimeGuards: true).ConfigureAwait(false);
        return result!;
    }

    private static bool CanonicalUInt64(string value) => ulong.TryParse(value, NumberStyles.None,
        CultureInfo.InvariantCulture, out ulong parsed) && parsed != 0 && parsed.ToString(CultureInfo.InvariantCulture) == value;

    private static bool CanonicalNonnegativeUInt64(string value) => ulong.TryParse(value, NumberStyles.None,
        CultureInfo.InvariantCulture, out ulong parsed) && parsed.ToString(CultureInfo.InvariantCulture) == value;

    private static WorkerProtocolException InvalidGpuStream() =>
        new("GPU 流 Worker 回执无效。", "WorkerGpuStreamProtocolInvalid");
}
