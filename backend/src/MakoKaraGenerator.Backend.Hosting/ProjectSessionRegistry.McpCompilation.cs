using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Core.Effects;

namespace MakoKaraGenerator.Backend.Hosting;

public sealed partial class ProjectSessionRegistry
{
    /// <summary>编译受控资源中的固定包，复用作者任务的编译与诊断，不向 GUI 写入临时草稿。</summary>
    public async Task<BackendOperationResult<AuthorCompilationResponse>> CompileMcpPackageAsync(
        string clientId, string assetId, string exportId)
    {
        if (string.IsNullOrWhiteSpace(exportId))
            return Reject<AuthorCompilationResponse>(BackendErrorCode.InvalidRequest, "必须指定导出身份。");
        var resolved = await ReadEffectPackageAssetAsync(clientId, assetId, CancellationToken.None).ConfigureAwait(false);
        if (resolved.Error is { } error) return BackendOperationResult<AuthorCompilationResponse>.Rejected(error);
        return await AuthorWorkflows.CompileMcpPackageAsync(resolved.Response!, exportId).ConfigureAwait(false);
    }
}

internal sealed partial class AuthorWorkflowCoordinator
{
    internal async Task<BackendOperationResult<AuthorCompilationResponse>> CompileMcpPackageAsync(
        EffectPackageContents package, string exportId)
    {
        using var lease = TryEnterOperation();
        if (lease is null) return Closing<AuthorCompilationResponse>();
        if (!AuthorReady(out var error)) return BackendOperationResult<AuthorCompilationResponse>.Rejected(error!);
        if (_authorCompiler is null)
            return AuthorReject<AuthorCompilationResponse>(BackendErrorCode.TaskUnavailable, "脚本编译参考集未部署。", "compiler");
        try
        {
            _ = EffectPackageDefinition.Read(package, _authorStop.Token).GetExport(exportId);
            // The transient input exists for the duration of this call. No draft ID is exposed to the client.
            var result = await CompileFixedAuthorSourceAsync(new("transient", "0", package.Revision), package,
                _authorStop.Token).ConfigureAwait(false);
            return BackendOperationResult<AuthorCompilationResponse>.Success(result);
        }
        catch (EffectPackageException failure)
        { return AuthorReject<AuthorCompilationResponse>(BackendErrorCode.CommandRejected, failure.Message, failure.Path, failure.Code); }
        catch (AuthorCompilationBudgetException)
        { return AuthorReject<AuthorCompilationResponse>(BackendErrorCode.ResourceTooLarge, "编译响应超过作者回执预算。", "diagnostics"); }
        catch (OperationCanceledException) when (_authorStop.IsCancellationRequested)
        { return Closing<AuthorCompilationResponse>(); }
    }
}
