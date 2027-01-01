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
    [Description("上传指定用途的素材，不接受路径。每块独立 base64 编码，解码后最多 384 KiB，总计 64 MiB（audioModel 为 128 MiB），受宿主配额限制。首块省略 uploadId，非末块 final=false；后续保持 kind 和文件名不变，传返回的 uploadId 和字节 offset。每块新 operationId，重试用原值。新上传替换未完成传输。末块返回 assetId、sha256。")]
    public Task<CallToolResult> AssetImport(string bindingId, string roundId, string expectedRevision, string operationId,
        string fileName, string base64, CancellationToken cancellationToken, string? uploadId = null, int offset = 0, bool final = true,
        [Description("lyrics、audio、image、video；mkfx（默认）、templateArchive (.mktpl)、authorResource、audioModel (.onnx) 还需库权限。")]
        string kind = "mkfx")
    {
        bool library = kind is "mkfx" or "templateArchive" or "authorResource" or "audioModel";
        if (!library && kind is not ("lyrics" or "audio" or "image" or "video"))
            return Task.FromResult(Invalid("请核对上传用途 kind。"));
        if (string.IsNullOrWhiteSpace(fileName) || fileName.Length > 255 || fileName is "." or ".."
            || kind == "mkfx" && !(fileName.Length > 5 && fileName.EndsWith(".mkfx", StringComparison.OrdinalIgnoreCase))
            || kind == "templateArchive" && !(fileName.Length > 6 && fileName.EndsWith(".mktpl", StringComparison.OrdinalIgnoreCase))
            || kind == "audioModel" && !(fileName.Length > 5 && fileName.EndsWith(".onnx", StringComparison.OrdinalIgnoreCase))
            || fileName.IndexOfAny(['/', '\\', ':']) >= 0 || fileName.Any(char.IsControl))
            return Task.FromResult(Invalid("需要符合素材用途且不含路径的文件名。"));
        if (string.IsNullOrWhiteSpace(base64) || base64.Length > MaxChunkBytes / 3 * 4)
            return Task.FromResult(Invalid("每块需要 1 至 384 KiB 的 base64 数据。"));
        byte[] chunk;
        try { chunk = Convert.FromBase64String(base64); }
        catch (FormatException) { return Task.FromResult(Invalid("base64 无效。")); }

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
                try
                {
                    if (kind == "mkfx")
                    {
                        data.Position = 0;
                        using ZipArchive archive = new(data, ZipArchiveMode.Read, leaveOpen: true);
                        if (archive.GetEntry("manifest.json") is null) throw new InvalidDataException();
                    }
                    data.Position = 0;
                    var asset = await StoreAssetAsync(grant, expectedRevision, canWrite, kind, fileName, data).ConfigureAwait(false);
                    if (asset.Error is { } failure) return BackendOperationResult<UploadReceipt>.Rejected(failure);
                    return BackendOperationResult<UploadReceipt>.Success(new(asset.Response, transfer.Id, offset + chunk.Length));
                }
                catch (InvalidDataException)
                { return BackendOperationResult<UploadReceipt>.Rejected(new(BackendErrorCode.InvalidRequest, "需要含根 manifest.json 的 .mkfx 归档。")); }
            }, cancellationToken, r => (object?)r.Asset ?? new { r.UploadId, r.Offset }, requireLibrary: library);
    }

    private Task<BackendOperationResult<AssetResponse>> UploadPackageAsync(McpGrant grant, string expectedRevision,
        Func<bool> canWrite, string name, Stream data, CancellationToken token = default) =>
        StoreAssetAsync(grant, expectedRevision, canWrite, "mkfx", name, data, token);

    // Receive only a bounded caller upload or an archive emitted by EffectPackageTransfer.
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
