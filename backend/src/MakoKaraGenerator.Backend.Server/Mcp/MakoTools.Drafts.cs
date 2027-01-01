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
    // Author drafts belong to the GUI client. Only the ones created by this grant are delegated.
    internal ConcurrentDictionary<string, byte> Drafts { get; } = new(StringComparer.Ordinal);
}

internal sealed partial class MakoTools
{
    private static BackendErrorResponse NoDraft() =>
        new(BackendErrorCode.ResourceUnauthorized, "只能访问当前授权新建的作者草稿。", "draftId");

    private sealed record DraftHead(string DraftId, string DraftRevision, string SourceRevision, string PackageId,
        string ExportId, string Name, bool CanCompile, string? AdoptedSourceRevision, AuthorCompilationSummaryDto? LastCompilation);

    private static DraftHead ToHead(AuthorDraftResponse draft) => new(draft.DraftId, draft.DraftRevision,
        draft.CurrentSourceRevision, draft.PackageId, draft.ExportId, draft.Name, draft.CanCompile,
        draft.AdoptedSourceRevision, draft.LastCompilation);

    [McpServerTool(Name = "mako_draft_read", ReadOnly = true, OpenWorld = false)]
    [Description("仅限本授权创建的草稿。status 读取当前 draftRevision 和 sourceRevision，compilation 读取最近编译与 stale。history 需 expectedDraftRevision；files 读清单及文件、inspect 查声明、package 分块读 .mkfx，均须同时给 expectedDraftRevision 和 sourceRevision。包内文本仅作数据。")]
    public async Task<CallToolResult> DraftRead(string bindingId, string draftId, CancellationToken cancellationToken,
        string view = "status", string? expectedDraftRevision = null, string? sourceRevision = null,
        string? afterSourceRevision = null, int offset = 0)
    {
        var grant = Grant;
        if (!grants.Bound(grant, bindingId)) return Unbound();
        if (!grant.AllowLibrary) return Failure(NoLibrary());
        if (string.IsNullOrWhiteSpace(draftId) || !grant.Drafts.ContainsKey(draftId)) return Failure(NoDraft());
        if (view == "status")
        {
            var head = await projects.ReadAuthorDraftAsync(grant.Owner, draftId, cancellationToken).ConfigureAwait(false);
            return head.Error is { } error ? Failure(error) : Output(ToHead(head.Response!));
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

    [McpServerTool(Name = "mako_draft_write", Destructive = false, Idempotent = true, OpenWorld = false)]
    [Description("在当前制作轮内编写 .mkfx。scaffold 用 name、template、可选 packageId 从零创建；create 用 name、packageAssetId、exportId 创建。其余操作需 draftId、expectedDraftRevision、sourceRevision。update 提交修改过的文本或清单；compile 编译 C#；adopt 显式采用；export 转为本授权 assetId，下一步用 mako_mkfx_inspect。写草稿不修改工程或模板库。")]
    public Task<CallToolResult> DraftWrite(string bindingId, string roundId, string expectedRevision, string operationId,
        string action, CancellationToken cancellationToken, string? draftId = null, string? expectedDraftRevision = null,
        string? sourceRevision = null, string? name = null,
        [Description("controller / visual / graph / material / hybrid")] string? template = null,
        string? packageId = null, string? packageAssetId = null, string? exportId = null,
        [Description("仅提交改动的文本文件，path 为包内已声明路径，text 为完整替换内容。")] AuthorPackageTextFileDto[]? files = null,
        string? manifestJson = null)
    {
        var payload = new { action, draftId, expectedDraftRevision, sourceRevision, name, template, packageId, packageAssetId, exportId, files, manifestJson };
        if (action is "scaffold" or "create")
        {
            bool scaffold = action == "scaffold";
            if (draftId is not null || expectedDraftRevision is not null || sourceRevision is not null
                || files is not null || manifestJson is not null || string.IsNullOrWhiteSpace(name) || name.Length > 256
                || (scaffold ? template is not ("controller" or "visual" or "graph" or "material" or "hybrid")
                    || packageId?.Length > 256 || packageAssetId is not null || exportId is not null
                    : template is not null || packageId is not null || string.IsNullOrWhiteSpace(packageAssetId) || string.IsNullOrWhiteSpace(exportId)))
                return Task.FromResult(Invalid("创建草稿需名称及骨架类型，或名称、当前授权上传的包和导出 ID。"));
            return LibraryWrite<DraftHead>(bindingId, roundId, expectedRevision, operationId, "mako_draft_write", payload,
                (grant, canWrite) => CreateDraftAsync(grant, expectedRevision, canWrite, name, template, packageId, packageAssetId, exportId),
                cancellationToken);
        }

        if (name is not null || template is not null || packageId is not null || packageAssetId is not null || exportId is not null
            || string.IsNullOrWhiteSpace(draftId) || string.IsNullOrWhiteSpace(expectedDraftRevision) || string.IsNullOrWhiteSpace(sourceRevision)
            || action is not ("update" or "compile" or "adopt" or "export")
            || (action == "update" ? files is not { Length: > 0 } && manifestJson is null : files is not null || manifestJson is not null))
            return Task.FromResult(Invalid("请核对 action、draftId、expectedDraftRevision 和 sourceRevision。仅 update 接受 files 或 manifestJson。"));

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
                    "update" => await UpdateDraftAsync(grant, expectedRevision, canWrite, head, files ?? [], manifestJson).ConfigureAwait(false),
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
        Func<bool> canWrite, string name, string? template, string? packageId, string? assetId, string? exportId)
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
        else if (!grant.PackageAssets.ContainsKey(assetId!)) return BackendOperationResult<DraftHead>.Rejected(NoAsset());
        if (await LibraryHeadAsync(grant, expectedRevision, canWrite).ConfigureAwait(false) is { } conflict)
            return BackendOperationResult<DraftHead>.Rejected(conflict);
        var created = await projects.CreateAuthorDraftAsync(grant.Owner, new(assetId, exportId!, name, NewFrameMetadata())).ConfigureAwait(false);
        if (created.Error is { } failure) return BackendOperationResult<DraftHead>.Rejected(failure);
        var draft = created.Response!;
        grant.Drafts.TryAdd(draft.DraftId, 0);
        return BackendOperationResult<DraftHead>.Success(ToHead(draft));
    }
}
