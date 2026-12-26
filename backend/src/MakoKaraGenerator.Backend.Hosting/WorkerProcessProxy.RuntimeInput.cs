using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Backend.Rendering;

namespace MakoKaraGenerator.Backend.Hosting;

public sealed partial class WorkerProcessProxy
{
    internal async Task<StaticWorkerSessionHandle> OpenPreviewDeltaAsync(StaticWorkerSessionHandle previous,
        BackendPreparedProjectRuntimeInput next, long generation, TimeSpan timeout, CancellationToken token)
    {
        var capabilities = await GetRuntimeInputCapabilitiesAsync(timeout, token).ConfigureAwait(false);
        WorkerPackageProfileAdmission.RequireInput(capabilities, [.. next.Snapshot.Effects.Packages.Select(p => p.Profile).Distinct()]);
        if (ProjectSnapshotSourceProfile.IsPackage(next.SourceProfile) &&
            capabilities.SourceProfiles?.Contains(next.SourceProfile, StringComparer.Ordinal) != true)
            throw new WorkerProtocolException("Unsupported preview profile.", "WorkerPackageProfileMismatch");
        Guid id = Guid.NewGuid();
        byte[] delta = PreviewColorDelta.Encode(previous.SessionId, previous.SourceSha256, generation, next.Snapshot.Composition.BackgroundColor);
        byte[] payload = PackageRenderWorkerContract.EncodeOpen(id, delta);
        string hash = WorkerProtocol.ComputeSha256(next.SourceBytes.Span);
        WorkerMessage request = new(ProjectRuntimeInputWorkerContract.OpenKind, Guid.NewGuid().ToString("N"),
            WorkerProtocol.ComputeSha256(payload), payload, sessionId: id.ToString("N"), sourceSha256: hash, frameSequence: 0);
        await InvokeTimedMessageAsync(request, PackageRenderWorkerContract.SessionResultKind, timeout,
            ValidateEmptyPackageSessionResult, token, requirePackageRuntimeGuards: true).ConfigureAwait(false);
        return new(id, hash) { PreparedInput = previous.PreparedInput };
    }

    public Task<PackageRenderWorkerCapabilities> GetRuntimeInputCapabilitiesAsync(TimeSpan timeout,
        CancellationToken cancellationToken = default) =>
        GetPackageCapabilitiesCoreAsync(timeout, false, cancellationToken, runtimeInput: true);

    /// <summary>打开固定运行输入的正式会话，图与材质不做逐像素检查。</summary>
    public Task<StaticWorkerSessionHandle> OpenRuntimeInputSessionAsync(ReadOnlyMemory<byte> sourceBytes,
        TimeSpan timeout, CancellationToken cancellationToken = default)
        => OpenRuntimeInputSessionAsync(sourceBytes, timeout, false, cancellationToken);

    /// <summary>打开固定运行输入会话；<paramref name="graphPixelChecks"/> 为 true 时会话内图与材质执行逐像素检查（作者草稿）。</summary>
    public async Task<StaticWorkerSessionHandle> OpenRuntimeInputSessionAsync(ReadOnlyMemory<byte> sourceBytes,
        TimeSpan timeout, bool graphPixelChecks, CancellationToken cancellationToken = default)
    {
        Guid id = Guid.NewGuid();
        _ = PackageRenderWorkerContract.EncodeOpen(id, sourceBytes.Span);
        var capabilities = await GetRuntimeInputCapabilitiesAsync(timeout, cancellationToken).ConfigureAwait(false);
        return await OpenPreparedScriptSessionAsync(ProjectRuntimeInputWorkerContract.OpenKind, id, sourceBytes, timeout, capabilities, cancellationToken,
            graphPixelChecks: graphPixelChecks).ConfigureAwait(false);
    }
}
