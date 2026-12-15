using System.Text.Json;
using MakoKaraGenerator.Application;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Persistence;

namespace MakoKaraGenerator.Backend.Hosting;

public sealed partial class ProjectSessionRegistry
{
    /// <summary>固定已授权归档或精确库/模板修订的完整闭包；不编译、执行脚本。</summary>
    public async Task<BackendOperationResult<EffectPackageContents>> ResolveEffectPackageReferenceAsync(string clientId,
        EffectPackageReferenceDto reference, CancellationToken cancellationToken = default)
    {
        if (reference is null || string.IsNullOrWhiteSpace(reference.PackageId) || string.IsNullOrWhiteSpace(reference.PackageRevision))
            return PackageReject<EffectPackageContents>(BackendErrorCode.InvalidRequest, "包引用必须提供身份和精确修订。", "reference");
        if (reference.Kind == "project" || reference.ProjectSessionId is not null || reference.ProjectRevision is not null)
        {
            if (reference.Kind != "project" || string.IsNullOrWhiteSpace(reference.ProjectSessionId)
                || string.IsNullOrWhiteSpace(reference.ProjectRevision) || reference.PackageAssetId is not null
                || reference.LibraryId is not null || reference.LibraryRevision is not null || reference.TemplateId is not null
                || reference.TemplateRevision is not null || reference.ConfigurationId is not null || reference.ConfigurationRevision is not null)
                return PackageReject<EffectPackageContents>(BackendErrorCode.InvalidRequest, "工程包引用必须独占来源并指定会话及修订。", "reference");
            if (!TryGet(clientId, reference.ProjectSessionId, out ProjectSession session))
                return BackendOperationResult<EffectPackageContents>.Rejected(MissingSessionError(reference.ProjectSessionId));
            return await session.ReadRegisteredPackageAsync(reference, cancellationToken).ConfigureAwait(false);
        }
        if (reference.Kind == "configuration" && !string.IsNullOrWhiteSpace(reference.ConfigurationId)
            && !string.IsNullOrWhiteSpace(reference.ConfigurationRevision)
            && reference.PackageAssetId is null && reference.LibraryId is null && reference.LibraryRevision is null
            && reference.TemplateId is null && reference.TemplateRevision is null)
        {
            return AuthorWorkflows.ResolveConfigurationPackage(reference);
        }
        if (reference.Kind == "asset" && !string.IsNullOrWhiteSpace(reference.PackageAssetId)
            && reference.LibraryId is null && reference.LibraryRevision is null && reference.TemplateId is null && reference.TemplateRevision is null
            && reference.ConfigurationId is null && reference.ConfigurationRevision is null)
        {
            var result = await ReadEffectPackageAssetAsync(clientId, reference.PackageAssetId, cancellationToken).ConfigureAwait(false);
            if (!result.Accepted) return result;
            return CheckPackageIdentity(result.Response!, reference);
        }
        return await TemplateLibrary.ResolveLibraryPackageAsync(reference, cancellationToken).ConfigureAwait(false);
    }

    public static EffectPackageReferenceDto CreateLibraryEffectPackageReference(string libraryId, string libraryRevision,
        string templateId, string templateRevision, EffectPackageContents package) =>
        EffectPackageProjection.CreateLibraryEffectPackageReference(libraryId, libraryRevision, templateId, templateRevision, package);

    /// <summary>完整结构检查，语义错误保留原清单并返回结构诊断；不调用编译器。</summary>
    public async Task<BackendOperationResult<EffectPackageInspectResponse>> InspectEffectPackageAsync(string clientId,
        EffectPackageInspectRequest request, CancellationToken cancellationToken = default)
    {
        if (request is null || (request.Reference is null) == (request.PackageAssetId is null)
            || request.Reference is not null && request.ExpectedPackageRevision is not null
            || request.PackageAssetId is not null && string.IsNullOrWhiteSpace(request.PackageAssetId))
            return PackageReject<EffectPackageInspectResponse>(BackendErrorCode.InvalidRequest, "必须选择一个包资源或完整引用。", "reference");
        var resolved = request.Reference is not null
            ? await ResolveEffectPackageReferenceAsync(clientId, request.Reference, cancellationToken).ConfigureAwait(false)
            : await ReadEffectPackageAssetAsync(clientId, request.PackageAssetId!, cancellationToken).ConfigureAwait(false);
        if (!resolved.Accepted) return BackendOperationResult<EffectPackageInspectResponse>.Rejected(resolved.Error!);
        var package = resolved.Response!;
        if (request.ExpectedPackageRevision is not null && request.ExpectedPackageRevision != package.Revision)
            return PackageReject<EffectPackageInspectResponse>(BackendErrorCode.RevisionConflict, "效果包内容修订不匹配。", "expectedPackageRevision");
        var reference = request.Reference ?? new EffectPackageReferenceDto("asset", package.PackageId, package.Revision, request.PackageAssetId);
        return BackendOperationResult<EffectPackageInspectResponse>.Success(CreateEffectPackageInspection(package, reference, cancellationToken));
    }

    /// <summary>同一不可变包的只读投影，供完整模板详情与独立inspect复用。</summary>
    public static EffectPackageInspectResponse CreateEffectPackageInspection(EffectPackageContents package,
        EffectPackageReferenceDto reference, CancellationToken cancellationToken = default) =>
        EffectPackageProjection.CreateEffectPackageInspection(package, reference, cancellationToken);

    private async Task<BackendOperationResult<EffectPackageContents>> ReadEffectPackageAssetAsync(string clientId, string assetId, CancellationToken token)
    {
        if (!TemplateLibrary.BeginTemplateOperation()) return TemplateLibraryCoordinator.TemplateClosing<EffectPackageContents>();
        try
        {
            // Acquire first: expiry/collection cannot remove the storage file until its full immutable copy is parsed.
            using var lease = _resources.AcquireReference(clientId, assetId);
            var asset = _resources.GetAuthorized(clientId, assetId);
            var package = await EffectPackageTransfer.ReadSupportedArchiveAsync(asset.StoragePath,
                cancellationToken: token).ConfigureAwait(false);
            return BackendOperationResult<EffectPackageContents>.Success(package);
        }
        catch (ResourceStoreException error) { return PackageReject<EffectPackageContents>(error.Code, error.Message, error.Field); }
        catch (EffectPackageException error) { return PackageReject<EffectPackageContents>(BackendErrorCode.CommandRejected, error.Message, error.Path, error.Code); }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        { return PackageReject<EffectPackageContents>(BackendErrorCode.CommandRejected, "无法读取受控效果包资源。", "packageAssetId", "PackageReadFailed"); }
        finally { TemplateLibrary.EndTemplateOperation(); }
    }

    internal static BackendOperationResult<EffectPackageContents> CheckPackageIdentity(EffectPackageContents package, EffectPackageReferenceDto reference) =>
        package.PackageId != reference.PackageId || package.Revision != reference.PackageRevision
            ? PackageReject<EffectPackageContents>(BackendErrorCode.RevisionConflict, "包身份或内容修订不匹配。", "reference.packageRevision")
            : BackendOperationResult<EffectPackageContents>.Success(package);
    private static BackendOperationResult<T> PackageReject<T>(BackendErrorCode code, string message, string? field, string? failureCode = null) =>
        BackendOperationResult<T>.Rejected(new(code, message, field, FailureCode: failureCode));
}
