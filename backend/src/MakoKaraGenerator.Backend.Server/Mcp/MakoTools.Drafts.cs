using System.Collections.Concurrent;
using System.ComponentModel;
using MakoKaraGenerator.Application;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Backend.Hosting;
using MakoKaraGenerator.Core.Effects;
using ModelContextProtocol.Protocol;
using ModelContextProtocol.Server;

namespace MakoKaraGenerator.Backend.Server;

internal sealed partial class McpGrant
{
    // The GUI can share an existing draft. Only the creating grant may remove it.
    internal ConcurrentDictionary<string, byte> Drafts { get; } = new(StringComparer.Ordinal);
    internal HashSet<string> CreatedDrafts { get; } = new(StringComparer.Ordinal);
}

internal sealed partial class MakoTools
{
    private static BackendErrorResponse NoDraft() =>
        new(BackendErrorCode.ResourceUnauthorized, "只能访问当前授权新建或用户共享的作者草稿。", "draftId");

    private sealed record DraftHead(string DraftId, string DraftRevision, string SourceRevision, string PackageId,
        string ExportId, string Name, bool CanCompile, string? AdoptedSourceRevision, AuthorCompilationSummaryDto? LastCompilation);

    private static DraftHead ToHead(AuthorDraftResponse draft) => new(draft.DraftId, draft.DraftRevision,
        draft.CurrentSourceRevision, draft.PackageId, draft.ExportId, draft.Name, draft.CanCompile,
        draft.AdoptedSourceRevision, draft.LastCompilation);

    [McpServerTool(Name = "mako_draft_read", ReadOnly = true, OpenWorld = false)]
    [Description("仅限本授权创建或用户共享的草稿。list 枚举草稿；status 读修订、配置和试样选项，compilation 读最近编译。history 需 expectedDraftRevision；files 读清单及文件、inspect 查声明、replacement 按 path 和 assetId 检查替换、package 分块读包，均须同时给 expectedDraftRevision 和 sourceRevision。")]
    public async Task<CallToolResult> DraftRead(string bindingId, CancellationToken cancellationToken, string? draftId = null,
        string view = "status", string? expectedDraftRevision = null, string? sourceRevision = null,
        string? afterSourceRevision = null, int offset = 0, string? path = null, string? assetId = null)
    {
        var grant = Grant;
        if (!grants.Bound(grant, bindingId)) return Unbound();
        if (!grant.AllowLibrary) return Failure(NoLibrary());
        if (view == "list")
        {
            List<DraftHead> drafts = [];
            foreach (var id in grant.Drafts.Keys.Order(StringComparer.Ordinal))
            {
                var result = await projects.ReadAuthorDraftAsync(grant.Owner, id, cancellationToken).ConfigureAwait(false);
                if (result.Error is { Code: BackendErrorCode.ResourceNotFound }) continue;
                if (result.Error is { } failure) return Failure(failure);
                drafts.Add(ToHead(result.Response!));
            }
            return Output(new { drafts });
        }
        if (string.IsNullOrWhiteSpace(draftId) || !grant.Drafts.ContainsKey(draftId)) return Failure(NoDraft());
        if (view == "status")
        {
            var head = await projects.ReadAuthorDraftAsync(grant.Owner, draftId, cancellationToken).ConfigureAwait(false);
            if (head.Error is { } error) return Failure(error);
            var draft = head.Response!;
            return Output(new
            {
                draft.DraftId, draft.DraftRevision, sourceRevision = draft.CurrentSourceRevision, draft.PackageId,
                draft.ExportId, draft.Name, draft.CanCompile, draft.CanAdopt, draft.AdoptedSourceRevision, draft.LastCompilation,
                draft.Configuration, draft.SampleOptions, draft.PackageVersion, draft.SdkVersion,
            });
        }
        if (view == "compilation")
        {
            var result = projects.ReadAuthorCompilation(grant.Owner, draftId);
            return result.Error is { } error ? Failure(error) : Output(result.Response!);
        }
        if (string.IsNullOrWhiteSpace(expectedDraftRevision)) return Invalid("需要 expectedDraftRevision。");
        if (view == "history")
            return await Read(projects.ReadAuthorSourceRevisionsAsync(grant.Owner, draftId, expectedDraftRevision,
                afterSourceRevision, cancellationToken: cancellationToken)).ConfigureAwait(false);
        if (string.IsNullOrWhiteSpace(sourceRevision)) return Invalid("需要 sourceRevision。");
        if (view == "replacement")
        {
            if (!grant.OwnsAsset(assetId, "authorResource")) return Failure(NoAuthorResource());
            if (string.IsNullOrWhiteSpace(path)) return Invalid("需要草稿内图片或字体的 path。");
            return await Read(projects.InspectAuthorPackageFileReplacementAsync(grant.Owner, draftId,
                new(expectedDraftRevision, sourceRevision, path, assetId!), cancellationToken)).ConfigureAwait(false);
        }
        return view switch
        {
            "files" => await Read(projects.ReadAuthorPackageFilesAsync(grant.Owner, draftId, expectedDraftRevision,
                sourceRevision, cancellationToken)).ConfigureAwait(false),
            "inspect" => await Read(projects.InspectAuthorSourceAsync(grant.Owner, draftId, expectedDraftRevision,
                sourceRevision, cancellationToken)).ConfigureAwait(false),
            "package" => await ReadDraftPackageAsync(grant, draftId, expectedDraftRevision, sourceRevision,
                offset, cancellationToken).ConfigureAwait(false),
            _ => Invalid("请核对 view。"),
        };
    }

    private static BackendErrorResponse NoAuthorResource() => new(BackendErrorCode.ResourceUnauthorized,
        "只能使用本授权按 authorResource 上传的图片或字体。", "assetId");

    [McpServerTool(Name = "mako_draft_write", Destructive = false, Idempotent = true, OpenWorld = false)]
    [Description("scaffold 用 name、template、可选 packageId 从零创建；create 用 name 和 packageAssetId、exportId，或配置库 configurationId、expectedConfigurationRevision。其余需 draftId、expectedDraftRevision、sourceRevision。update 替换已有文本、图片、字体或清单；compile 编译 C#；adopt 显式采用；export 转为本授权 assetId。")]
    public Task<CallToolResult> DraftWrite(string bindingId, string roundId, string expectedRevision, string operationId,
        string action, CancellationToken cancellationToken, string? draftId = null, string? expectedDraftRevision = null,
        string? sourceRevision = null, string? name = null,
        [Description("controller / visual / graph / material / hybrid")] string? template = null,
        string? packageId = null, string? packageAssetId = null, string? exportId = null,
        [Description("仅提交改动的文本文件，path 为包内已声明路径，text 为完整替换内容。")] AuthorPackageTextFileDto[]? files = null,
        string? manifestJson = null, string? configurationId = null, string? expectedConfigurationRevision = null,
        [Description("图片和字体用包内 path 和本授权上传的 authorResource assetId 替换，先用 view=replacement 检查。")]
        AuthorPackageFileReplacementDto[]? replacedFiles = null)
    {
        var payload = new { action, draftId, expectedDraftRevision, sourceRevision, name, template, packageId, packageAssetId,
            exportId, files, manifestJson, configurationId, expectedConfigurationRevision, replacedFiles };
        bool fromConfiguration = configurationId is not null || expectedConfigurationRevision is not null;
        if (action is "scaffold" or "create")
        {
            bool valid = action switch
            {
                "scaffold" => !fromConfiguration && template is "controller" or "visual" or "graph" or "material" or "hybrid"
                    && packageId is not { Length: > 256 } && packageAssetId is null && exportId is null,
                _ when fromConfiguration => !string.IsNullOrWhiteSpace(configurationId) && !string.IsNullOrWhiteSpace(expectedConfigurationRevision)
                    && packageAssetId is null && template is null && packageId is null,
                _ => template is null && packageId is null && !string.IsNullOrWhiteSpace(packageAssetId) && !string.IsNullOrWhiteSpace(exportId),
            };
            if (draftId is not null || expectedDraftRevision is not null || sourceRevision is not null
                || files is not null || manifestJson is not null || string.IsNullOrWhiteSpace(name) || name.Length > 256
                || replacedFiles is not null || !valid)
                return Task.FromResult(Invalid("创建草稿需要名称，并选择一种来源。请核对骨架、上传包或个人配置修订。"));
            return LibraryWrite<DraftHead>(bindingId, roundId, expectedRevision, operationId, "mako_draft_write", payload,
                (grant, canWrite) => CreateDraftAsync(grant, expectedRevision, canWrite, name, template, packageId,
                    packageAssetId, exportId, configurationId, expectedConfigurationRevision),
                cancellationToken);
        }

        if (name is not null || template is not null || packageId is not null || packageAssetId is not null || exportId is not null
            || string.IsNullOrWhiteSpace(draftId) || string.IsNullOrWhiteSpace(expectedDraftRevision) || string.IsNullOrWhiteSpace(sourceRevision)
            || action is not ("update" or "compile" or "adopt" or "export")
            || fromConfiguration || (action == "update"
                ? files is not { Length: > 0 } && manifestJson is null && replacedFiles is not { Length: > 0 }
                : files is not null || manifestJson is not null || replacedFiles is not null))
            return Task.FromResult(Invalid("请核对 action、draftId、expectedDraftRevision 和 sourceRevision。仅 update 接受文件或清单。"));

        return LibraryWrite<DraftReceipt>(bindingId, roundId, expectedRevision, operationId, "mako_draft_write", payload,
            async (grant, canWrite) =>
            {
                if (!grant.Drafts.ContainsKey(draftId)) return BackendOperationResult<DraftReceipt>.Rejected(NoDraft());
                var read = await projects.ReadAuthorDraftAsync(grant.Owner, draftId).ConfigureAwait(false);
                if (read.Error is { } error) return BackendOperationResult<DraftReceipt>.Rejected(error);
                var head = read.Response!;
                if (head.DraftRevision != expectedDraftRevision || head.CurrentSourceRevision != sourceRevision)
                    return BackendOperationResult<DraftReceipt>.Rejected(new(BackendErrorCode.RevisionConflict, "草稿或源码已变化，请重读状态。"));
                if (await LibraryHeadAsync(grant, expectedRevision, canWrite).ConfigureAwait(false) is { } conflict)
                    return BackendOperationResult<DraftReceipt>.Rejected(conflict);
                return action switch
                {
                    "update" => await UpdateDraftAsync(grant, expectedRevision, canWrite, head, files ?? [], manifestJson, replacedFiles).ConfigureAwait(false),
                    "compile" => Receipt(await projects.CompileAuthorDraftAsync(grant.Owner, draftId,
                        new(expectedDraftRevision, NewFrameMetadata(), SourceRevision: sourceRevision)).ConfigureAwait(false),
                        value => new(Compilation: value)),
                    "adopt" => Receipt(await projects.AdoptAuthorSourceRevisionAsync(grant.Owner, draftId,
                        new(expectedDraftRevision, sourceRevision, NewFrameMetadata())).ConfigureAwait(false),
                        value => new(Adoption: value)),
                    _ => await ExportDraftAsync(grant, expectedRevision, canWrite, head).ConfigureAwait(false),
                };
            }, cancellationToken, r => (object?)r.Head ?? (object?)r.Compilation ?? (object?)r.Adoption ?? r.Asset!);
    }

    private sealed record DraftReceipt(DraftHead? Head = null, AuthorCompilationResponse? Compilation = null,
        AuthorAdoptSourceRevisionResponse? Adoption = null, AssetResponse? Asset = null);

    private static BackendOperationResult<DraftReceipt> Receipt<T>(BackendOperationResult<T> result, Func<T, DraftReceipt> map) =>
        result.Error is { } error ? BackendOperationResult<DraftReceipt>.Rejected(error) :
            BackendOperationResult<DraftReceipt>.Success(map(result.Response!));

    private async Task<BackendOperationResult<DraftHead>> CreateDraftAsync(McpGrant grant, string expectedRevision,
        Func<bool> canWrite, string name, string? template, string? packageId, string? assetId, string? exportId,
        string? configurationId, string? expectedConfigurationRevision)
    {
        if (template is not null)
        {
            try
            {
                var scaffold = EffectPackageScaffold.CreateSource(template, name, packageId);
                using var data = new MemoryStream();
                await EffectPackageTransfer.WriteArchiveToStreamAsync(data, scaffold.Contents).ConfigureAwait(false);
                data.Position = 0;
                var asset = await UploadPackageAsync(grant, expectedRevision, canWrite, "scaffold.mkfx", data).ConfigureAwait(false);
                if (asset.Error is { } upload) return BackendOperationResult<DraftHead>.Rejected(upload);
                assetId = asset.Response!.AssetId;
                exportId = scaffold.ExportId;
            }
            catch (EffectPackageException error)
            { return BackendOperationResult<DraftHead>.Rejected(new(BackendErrorCode.CommandRejected, error.Message, error.Path, FailureCode: error.Code)); }
            catch (ArgumentException)
            { return BackendOperationResult<DraftHead>.Rejected(new(BackendErrorCode.InvalidRequest, "请核对骨架名称和包 ID。")); }
        }
        else if (configurationId is null && !grant.OwnsAsset(assetId, "mkfx"))
            return BackendOperationResult<DraftHead>.Rejected(NoAsset());
        if (await LibraryHeadAsync(grant, expectedRevision, canWrite).ConfigureAwait(false) is { } conflict)
            return BackendOperationResult<DraftHead>.Rejected(conflict);
        var created = await projects.CreateAuthorDraftAsync(grant.Owner, new(assetId, exportId ?? string.Empty, name,
            NewFrameMetadata(), configurationId, expectedConfigurationRevision)).ConfigureAwait(false);
        if (created.Error is { } failure) return BackendOperationResult<DraftHead>.Rejected(failure);
        var draft = created.Response!;
        grant.Drafts.TryAdd(draft.DraftId, 0);
        grant.CreatedDrafts.Add(draft.DraftId);
        return BackendOperationResult<DraftHead>.Success(ToHead(draft));
    }
}
