using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Backend.Hosting;
using ModelContextProtocol.Protocol;

namespace MakoKaraGenerator.Backend.Server;

internal sealed partial class MakoTools
{
    private async Task<BackendOperationResult<DraftReceipt>> UpdateDraftAsync(McpGrant grant, string projectRevision,
        Func<bool> canWrite, AuthorDraftResponse head, AuthorPackageTextFileDto[] files, string? manifestJson,
        AuthorPackageFileReplacementDto[]? replacements)
    {
        if (replacements?.Any(item => item is null || !grant.OwnsAsset(item.AssetId, "authorResource")) == true)
            return BackendOperationResult<DraftReceipt>.Rejected(NoAuthorResource());
        // The host accepts complete sets only. Merge replacements by exact package path, never by a host file path.
        var stored = await projects.ReadAuthorPackageFilesAsync(grant.Owner, head.DraftId, head.DraftRevision,
            head.CurrentSourceRevision).ConfigureAwait(false);
        if (stored.Error is { } error) return BackendOperationResult<DraftReceipt>.Rejected(error);
        var original = stored.Response!;
        var editable = original.Files.Where(f => f.Editable).ToDictionary(f => f.Path, StringComparer.Ordinal);
        var changes = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var file in files)
        {
            if (file is null || string.IsNullOrWhiteSpace(file.Path) || file.Text is null ||
                !editable.ContainsKey(file.Path) || !changes.TryAdd(file.Path, file.Text))
                return BackendOperationResult<DraftReceipt>.Rejected(new(BackendErrorCode.InvalidRequest,
                    "每项需要当前修订的可编辑文件 path 和完整 text，路径不得重复。", "files"));
        }
        if (await LibraryHeadAsync(grant, projectRevision, canWrite).ConfigureAwait(false) is { } conflict)
            return BackendOperationResult<DraftReceipt>.Rejected(conflict);
        string Content(AuthorPackageFileDto file) => changes.GetValueOrDefault(file.Path, file.Text!);
        if (manifestJson is null && replacements is not { Length: > 0 } && changes.Keys.All(path => editable[path].Role == "csharp"))
        {
            var sources = editable.Values.Where(f => f.Role == "csharp").Select(f => new AuthorSourceFileDto(f.Path, Content(f)));
            var saved = await projects.SaveAuthorSourceRevisionAsync(grant.Owner, head.DraftId,
                new(head.DraftRevision, [.. sources], NewFrameMetadata())).ConfigureAwait(false);
            return Receipt(saved, value => new(Head: ToHead(head) with
            {
                DraftRevision = value.DraftRevision, SourceRevision = value.SourceRevision,
                LastCompilation = head.LastCompilation is { } previous
                    ? previous with { Stale = previous.SourceRevision != value.SourceRevision } : null,
            }));
        }
        var all = editable.Values.Select(f => new AuthorPackageTextFileDto(f.Path, Content(f)));
        var updated = await projects.SaveAuthorPackageFilesAsync(grant.Owner, head.DraftId, new(head.DraftRevision,
            manifestJson ?? original.ManifestJson, [.. all], Metadata: NewFrameMetadata(),
            ReplacedFiles: replacements, BaseSourceRevision: head.CurrentSourceRevision)).ConfigureAwait(false);
        return Receipt(updated, value => new(Head: ToHead(value)));
    }

    private async Task<BackendOperationResult<DraftReceipt>> ExportDraftAsync(McpGrant grant, string projectRevision,
        Func<bool> canWrite, AuthorDraftResponse head)
    {
        var check = await projects.InspectAuthorSourceAsync(grant.Owner, head.DraftId, head.DraftRevision,
            head.CurrentSourceRevision).ConfigureAwait(false);
        if (check.Error is { } error) return BackendOperationResult<DraftReceipt>.Rejected(error);
        var structure = check.Response!;
        if (!structure.StructureValid || !structure.Exports.Any(e => e.Id == head.ExportId))
            return BackendOperationResult<DraftReceipt>.Rejected(new(BackendErrorCode.CommandRejected,
                "请先用 view=inspect 核对包结构和草稿的导出 ID。", "exportId"));
        // A graph/material with no C# needs structural validation, not a fictitious successful Roslyn compile.
        if (structure.Files.Any(f => f.Role == "csharp") &&
            (head.LastCompilation is not { Succeeded: true, Stale: false } compilation ||
             compilation.SourceRevision != head.CurrentSourceRevision))
            return BackendOperationResult<DraftReceipt>.Rejected(new(BackendErrorCode.CommandRejected,
                "请先对当前 C# 源码执行 compile 并确认 succeeded=true、stale=false。", "sourceRevision",
                FailureCode: "AuthorSourceCompilationRequired"));

        var acquired = await projects.OpenAuthorPackageAsync(grant.Owner, head.DraftId, head.DraftRevision,
            head.CurrentSourceRevision).ConfigureAwait(false);
        if (acquired.Error is { } failure) return BackendOperationResult<DraftReceipt>.Rejected(failure);
        using var package = acquired.Response!;
        try
        {
            var asset = await UploadPackageAsync(grant, projectRevision, canWrite, "draft.mkfx",
                package.Stream, package.Stopping).ConfigureAwait(false);
            return Receipt(asset, value => new(Asset: value));
        }
        catch (OperationCanceledException) when (package.Stopping.IsCancellationRequested)
        { return BackendOperationResult<DraftReceipt>.Rejected(new(BackendErrorCode.SessionClosing, "作者工作流正在停止。")); }
    }

    private async Task<CallToolResult> ReadDraftPackageAsync(McpGrant grant, string draftId, string revision,
        string sourceRevision, int offset, CancellationToken token)
    {
        var acquired = await projects.OpenAuthorPackageAsync(grant.Owner, draftId, revision, sourceRevision, token).ConfigureAwait(false);
        if (acquired.Error is { } failure) return Failure(failure);
        using var package = acquired.Response!;
        long size = package.Stream.Length;
        if (offset < 0 || offset >= size) return Invalid("offset 必须在归档字节范围内。");
        var bytes = new byte[Math.Min(MaxChunkBytes, size - offset)];
        using var lifetime = CancellationTokenSource.CreateLinkedTokenSource(token, package.Stopping);
        package.Stream.Position = offset;
        await package.Stream.ReadExactlyAsync(bytes, lifetime.Token).ConfigureAwait(false);
        return Output(new
        {
            draftId, draftRevision = revision, sourceRevision, package.PackageId, package.Sha256, size,
            offset, nextOffset = offset + bytes.Length, final = offset + bytes.Length == size, base64 = Convert.ToBase64String(bytes),
        });
    }
}
