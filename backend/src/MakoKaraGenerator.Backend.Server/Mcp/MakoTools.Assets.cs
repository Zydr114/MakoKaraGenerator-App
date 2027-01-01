using System.Collections.Concurrent;
using System.ComponentModel;
using System.IO.Compression;
using System.Security.Cryptography;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Backend.Hosting;
using ModelContextProtocol.Protocol;
using ModelContextProtocol.Server;

namespace MakoKaraGenerator.Backend.Server;

internal sealed partial class McpGrant
{
    // The writer alone owns the partial upload. Never infer delegation from GUI client ownership.
    internal sealed record Upload(string Id, string RoundId, string Revision, string Name, string Kind, MemoryStream Bytes);
    internal Upload? PendingUpload { get; set; }
    internal ConcurrentDictionary<string, string> AssetKinds { get; } = new(StringComparer.Ordinal);
    internal bool OwnsAsset(string? assetId, string kind) =>
        !string.IsNullOrWhiteSpace(assetId) && AssetKinds.TryGetValue(assetId, out var actual) && actual == kind;
}

internal sealed partial class MakoTools
{
    private const int MaxChunkBytes = 384 * 1024;
    private const int MaxUploadBytes = 64 * 1024 * 1024;
    private static int UploadBudget(string kind) =>
        kind == "audioModel" ? AudioModelStore.MaxDelegatedModelBytes : MaxUploadBytes;
    private sealed record UploadReceipt(AssetResponse? Asset, string UploadId, int Offset);

    [McpServerTool(Name = "mako_asset_import", Destructive = false, Idempotent = true, OpenWorld = false)]
    [Description("本机文件优先用 relativePath，先把文件复制到 mako_attach 返回的 localFiles.inboxPath，或用 directory=workspace 从用户选定目录导入。可传 expectedSha256 校验。不要转录本地二进制。兼容上传用 fileName 和独立 base64 块，每块≤384 KiB。非末块 final=false，后续传 uploadId 和字节 offset，每块新 operationId。总计≤64 MiB（audioModel 128 MiB），最终返回 assetId 与 sha256。")]
    public Task<CallToolResult> AssetImport(string bindingId, string roundId, string expectedRevision, string operationId,
        CancellationToken cancellationToken,
        [Description("相对文件路径，例如 dist/demo.mkfx。不能含链接、上级路径或绝对路径。与 fileName、base64 和分块参数互斥。")]
        string? relativePath = null,
        [Description("inbox（默认，临时投递目录）或 workspace（用户明确选中的素材目录）。")]
        string? directory = null, string? expectedSha256 = null,
        string? fileName = null, string? base64 = null, string? uploadId = null, int offset = 0, bool final = true,
        [Description("lyrics、audio、image、video；mkfx（默认）、templateArchive (.mktpl)、authorResource、audioModel (.onnx) 还需库权限。")]
        string kind = "mkfx")
    {
        bool library = kind is "mkfx" or "templateArchive" or "authorResource" or "audioModel";
        if (!library && kind is not ("lyrics" or "audio" or "image" or "video"))
            return Task.FromResult(Invalid("请核对上传用途 kind。"));
        if (relativePath is not null)
        {
            if (relativePath.Length is 0 or > 4096 || fileName is not null || base64 is not null || uploadId is not null ||
                offset != 0 || !final || directory is not (null or "inbox" or "workspace") ||
                expectedSha256 is not null && (expectedSha256.Length != 64 || !expectedSha256.All(char.IsAsciiHexDigit)))
                return Task.FromResult(Invalid("本地导入只需 relativePath、可选 directory 和 64 位 expectedSha256，不能混用上传参数。"));
            fileName = relativePath[(relativePath.LastIndexOfAny(['/', '\\']) + 1)..];
        }
        else if (directory is not null || expectedSha256 is not null)
            return Task.FromResult(Invalid("本地导入需要 relativePath。"));
        if (string.IsNullOrWhiteSpace(fileName) || fileName.Length > 255 || fileName is "." or ".."
            || kind == "mkfx" && !(fileName.Length > 5 && fileName.EndsWith(".mkfx", StringComparison.OrdinalIgnoreCase))
            || kind == "templateArchive" && !(fileName.Length > 6 && fileName.EndsWith(".mktpl", StringComparison.OrdinalIgnoreCase))
            || kind == "audioModel" && !(fileName.Length > 5 && fileName.EndsWith(".onnx", StringComparison.OrdinalIgnoreCase))
            || fileName.IndexOfAny(['/', '\\', ':']) >= 0 || fileName.Any(char.IsControl))
            return Task.FromResult(Invalid("需要符合素材用途且不含路径的文件名。"));
        if (relativePath is not null)
            return ImportLocal(bindingId, roundId, expectedRevision, operationId, fileName, kind, relativePath,
                directory ?? "inbox", expectedSha256, library, cancellationToken);
        if (string.IsNullOrWhiteSpace(base64) || base64.Length > MaxChunkBytes / 3 * 4)
            return Task.FromResult(Invalid("每块需要 1 至 384 KiB 的 base64 数据。"));
        byte[] chunk;
        try { chunk = Convert.FromBase64String(base64); }
        catch (FormatException) { return Task.FromResult(Invalid("base64 无效。本机文件请直接使用 relativePath，不要手动复制编码。")); }

        return RoundWrite<UploadReceipt>(bindingId, roundId, expectedRevision, operationId, "mako_asset_import",
            new { fileName, kind, uploadId, offset, final, hash = SHA256.HashData(chunk) }, async (grant, canWrite) =>
            {
                var transfer = uploadId is null
                    ? new McpGrant.Upload(Guid.NewGuid().ToString("N"), roundId, expectedRevision, fileName, kind, new())
                    : grant.PendingUpload;
                if (transfer is null || (uploadId is not null && transfer.Id != uploadId) || transfer.RoundId != roundId
                    || transfer.Revision != expectedRevision || transfer.Kind != kind || transfer.Name != fileName || transfer.Bytes.Length != offset)
                    return BackendOperationResult<UploadReceipt>.Rejected(new(BackendErrorCode.SessionConflict, "上传身份、轮次、修订、用途、文件名或偏移不匹配。"));
                if (offset > UploadBudget(kind) - chunk.Length)
                    return BackendOperationResult<UploadReceipt>.Rejected(new(BackendErrorCode.ResourceTooLarge, "超过该类素材的上传上限。"));
                transfer.Bytes.Write(chunk);
                grant.PendingUpload = final ? null : transfer;
                if (!final) return BackendOperationResult<UploadReceipt>.Success(new(null, transfer.Id, offset + chunk.Length));
                using var data = transfer.Bytes;
                return await FinishImportAsync(grant, expectedRevision, canWrite, kind, fileName, data, cancellationToken).ConfigureAwait(false);
            }, cancellationToken, r => (object?)r.Asset ?? new { r.UploadId, r.Offset }, requireLibrary: library);
    }

    private Task<CallToolResult> ImportLocal(string bindingId, string roundId, string revision, string operationId,
        string fileName, string kind, string relativePath, string directory, string? expectedSha256, bool library, CancellationToken token) =>
        RoundWrite<UploadReceipt>(bindingId, roundId, revision, operationId, "mako_asset_import",
            new { kind, relativePath, directory, expectedSha256 }, async (grant, canWrite) =>
            {
                // Open only after the round, grant and receipt checks. A replay must also work after
                // the Agent has deleted its staging copy or rebuilt a package with the same name.
                var root = directory == "workspace" ? grant.WorkspaceDirectory : grant.Inbox;
                if (root is null) return BackendOperationResult<UploadReceipt>.Rejected(new(BackendErrorCode.ResourceUnauthorized,
                    "导入目录未授权或不可用，请用 mako_status 查看 localFiles。", "directory"));
                // The legacy byte upload accepts octet-stream for lyrics and author resources.
                // On disk never use that fallback to read arbitrary files as lyrics or fonts.
                string extension = Path.GetExtension(fileName).ToLowerInvariant();
                if (kind == "lyrics" && extension is not (".lrc" or ".elrc" or ".krl" or ".kra" or ".txt" or ".srt"
                        or ".vtt" or ".ass" or ".ssa" or ".ttml" or ".xml")
                    || kind == "authorResource" && extension is not (".png" or ".jpg" or ".jpeg" or ".bmp" or ".gif"
                        or ".webp" or ".avif" or ".svg" or ".ttf" or ".otf" or ".ttc" or ".otc"))
                    return BackendOperationResult<UploadReceipt>.Rejected(new(BackendErrorCode.UnsupportedMediaType,
                        "本地歌词、图片和字体请使用与素材用途匹配的文件扩展名。", "kind"));
                try
                {
                    using var source = root.OpenRead(relativePath);
                    long length = source.Length;
                    if (length > UploadBudget(kind) || length > accessor.HttpContext!.RequestServices.GetRequiredService<ResourceStore>().MaxAssetBytes)
                        return BackendOperationResult<UploadReceipt>.Rejected(new(BackendErrorCode.ResourceTooLarge, "超过该类素材的上传上限。"));
                    if (length == 0) return BackendOperationResult<UploadReceipt>.Rejected(new(BackendErrorCode.InvalidRequest, "文件为空。"));
                    // Take one bounded snapshot; never reopen the path between digest, ZIP and storage checks.
                    byte[] bytes = GC.AllocateUninitializedArray<byte>((int)length);
                    await source.ReadExactlyAsync(bytes, token).ConfigureAwait(false);
                    if (source.Length != length || expectedSha256 is not null &&
                        !Convert.ToHexString(SHA256.HashData(bytes)).Equals(expectedSha256, StringComparison.OrdinalIgnoreCase))
                        return BackendOperationResult<UploadReceipt>.Rejected(new(BackendErrorCode.InvalidRequest,
                            "文件在读取期间变化或 SHA-256 不匹配，请重新核对文件。", "expectedSha256"));
                    using var data = new MemoryStream(bytes, writable: false);
                    return await FinishImportAsync(grant, revision, canWrite, kind, fileName, data, token).ConfigureAwait(false);
                }
                catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or ArgumentException or NotSupportedException)
                {
                    return BackendOperationResult<UploadReceipt>.Rejected(new(BackendErrorCode.PathNotAllowed,
                        "请核对目录、相对路径和文件权限。仅允许目录内的普通文件，不能使用链接。", "relativePath"));
                }
            }, token, r => r.Asset!, requireLibrary: library);

    private async Task<BackendOperationResult<UploadReceipt>> FinishImportAsync(McpGrant grant, string revision,
        Func<bool> canWrite, string kind, string name, Stream data, CancellationToken token)
    {
        try
        {
            if (kind == "mkfx")
            {
                data.Position = 0;
                using ZipArchive archive = new(data, ZipArchiveMode.Read, leaveOpen: true);
                if (archive.GetEntry("manifest.json") is null) throw new InvalidDataException();
            }
            data.Position = 0;
            var asset = await StoreAssetAsync(grant, revision, canWrite, kind, name, data, token).ConfigureAwait(false);
            if (asset.Error is { } failure) return BackendOperationResult<UploadReceipt>.Rejected(failure);
            return BackendOperationResult<UploadReceipt>.Success(new(asset.Response, "", checked((int)data.Length)));
        }
        catch (InvalidDataException)
        { return BackendOperationResult<UploadReceipt>.Rejected(new(BackendErrorCode.InvalidRequest, "需要含根 manifest.json 的 .mkfx 归档。")); }
    }

    private Task<BackendOperationResult<AssetResponse>> UploadPackageAsync(McpGrant grant, string expectedRevision,
        Func<bool> canWrite, string name, Stream data, CancellationToken token = default) =>
        StoreAssetAsync(grant, expectedRevision, canWrite, "mkfx", name, data, token);

    // All sources share the same decoded size, per-client quota, type and final authorization checks.
    private async Task<BackendOperationResult<AssetResponse>> StoreAssetAsync(McpGrant grant, string expectedRevision,
        Func<bool> canWrite, string kind, string name, Stream data, CancellationToken token = default)
    {
        if (data.Length > UploadBudget(kind))
            return BackendOperationResult<AssetResponse>.Rejected(new(BackendErrorCode.ResourceTooLarge, "超过该类素材的上传上限。"));
        var services = accessor.HttpContext!.RequestServices;
        using var preparation = services.GetRequiredService<UploadPreparationLimits>().TryAcquire(grant.Owner);
        if (preparation is null)
            return BackendOperationResult<AssetResponse>.Rejected(new(BackendErrorCode.RequestQuotaExceeded, "正在准备其他上传。"));
        try
        {
            string? mime = kind == "audio" && name.EndsWith(".aac", StringComparison.OrdinalIgnoreCase) ? "audio/aac" : null;
            using var upload = await services.GetRequiredService<ResourceStore>()
                .PrepareUploadAsync(grant.Owner, name, mime, data, false, token).ConfigureAwait(false);
            if (!AcceptsAssetType(kind, upload.ContentType))
                return BackendOperationResult<AssetResponse>.Rejected(new(BackendErrorCode.UnsupportedMediaType, "文件类型与用途不匹配。", "kind"));
            if (await LibraryHeadAsync(grant, expectedRevision, canWrite).ConfigureAwait(false) is { } error)
                return BackendOperationResult<AssetResponse>.Rejected(error);
            var asset = await projects.UploadAssetAsync(grant.Owner, NewFrameMetadata(), upload, CancellationToken.None).ConfigureAwait(false);
            if (asset.Accepted) grant.AssetKinds.TryAdd(asset.Response!.AssetId, kind);
            return asset;
        }
        catch (ResourceStoreException error)
        { return BackendOperationResult<AssetResponse>.Rejected(new(error.Code, error.Message, error.Field)); }
    }

    private static bool AcceptsAssetType(string kind, string mime) => kind switch
    {
        "image" or "video" => mime.StartsWith(kind + "/", StringComparison.Ordinal),
        "audio" => mime.StartsWith("audio/", StringComparison.Ordinal) || mime.StartsWith("video/", StringComparison.Ordinal),
        "lyrics" => mime.StartsWith("text/", StringComparison.Ordinal) || mime is "application/ttml+xml" or "application/octet-stream",
        "mkfx" or "templateArchive" or "authorResource" or "audioModel" => true,
        _ => false,
    };

    [McpServerTool(Name = "mako_asset_read", ReadOnly = true, OpenWorld = false)]
    [Description("仅取回本授权上传或由草稿导出的素材。metadataOnly=true 读摘要，否则从 offset 分块读取 base64，按 nextOffset 续读直到 final。")]
    public async Task<CallToolResult> AssetRead(string bindingId, string assetId, CancellationToken cancellationToken,
        long offset = 0, bool metadataOnly = false)
    {
        var grant = Grant;
        if (!grants.Bound(grant, bindingId)) return Unbound();
        if (string.IsNullOrWhiteSpace(assetId) || !grant.AssetKinds.TryGetValue(assetId, out var kind))
            return Failure(new(BackendErrorCode.ResourceUnauthorized, "素材不属于本授权。", "assetId"));
        try
        {
            using var lease = accessor.HttpContext!.RequestServices.GetRequiredService<ResourceStore>().AcquireRead(grant.Owner, assetId);
            var asset = lease.Asset;
            if (metadataOnly)
                return Output(new { assetId, kind, asset.FileName, asset.Size, asset.ContentType, asset.Sha256, asset.ExpiresAtUtc });
            return await ReadChunkAsync(lease.Stream, asset.Size, asset.ContentType, asset.Sha256, offset, cancellationToken).ConfigureAwait(false);
        }
        catch (ResourceStoreException error) { return Failure(new(error.Code, error.Message, error.Field)); }
    }

    private async Task<CallToolResult> ReadChunkAsync(Stream stream, long sizeBytes, string contentType,
        string? sha256, long offset, CancellationToken token)
    {
        if (offset < 0 || (offset != 0 && offset >= sizeBytes)) return Invalid("offset 必须在文件字节范围内。");
        byte[] bytes = new byte[Math.Min(MaxChunkBytes, sizeBytes - offset)];
        stream.Position = offset;
        await stream.ReadExactlyAsync(bytes, token).ConfigureAwait(false);
        return Output(new
        {
            size = sizeBytes, contentType, sha256, offset, nextOffset = offset + bytes.Length,
            final = offset + bytes.Length == sizeBytes, base64 = Convert.ToBase64String(bytes),
        });
    }
}
