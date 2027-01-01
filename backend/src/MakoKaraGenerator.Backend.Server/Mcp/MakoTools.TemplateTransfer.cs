using System.Collections.Concurrent;
using System.ComponentModel;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Backend.Hosting;
using ModelContextProtocol.Protocol;
using ModelContextProtocol.Server;

namespace MakoKaraGenerator.Backend.Server;

internal sealed partial class McpGrant
{
    internal ConcurrentDictionary<string, byte> TemplateArchives { get; } = new(StringComparer.Ordinal);
    internal HashSet<string> TemplatePreflights { get; } = new(StringComparer.Ordinal);
}

internal sealed partial class MakoTools
{
    [McpServerTool(Name = "mako_template_transfer", Destructive = false, Idempotent = true, OpenWorld = false)]
    [Description("export 按 libraryId、libraryRevision、templateIds 导出 .mktpl，交给 mako_template_read view=archive 下载。preflight 预检本授权上传的 templateArchive assetId。import 用 preflightId 和当前 personal 库 libraryRevision 生成新模板，不覆盖已有模板。")]
    public Task<CallToolResult> TemplateTransfer(string bindingId, string roundId, string expectedRevision, string operationId,
        string action, CancellationToken cancellationToken, string libraryId = "personal", string? libraryRevision = null,
        string[]? templateIds = null, string? assetId = null, string? preflightId = null)
    {
        const string tool = "mako_template_transfer";
        var payload = new { action, libraryId, libraryRevision, templateIds, assetId, preflightId };
        if (action == "export" && libraryId is "personal" or "builtin" && !string.IsNullOrWhiteSpace(libraryRevision)
            && templateIds is { Length: > 0 } && assetId is null && preflightId is null)
            return LibraryWrite<TemplateArchiveExportResponse>(bindingId, roundId, expectedRevision, operationId, tool,
                payload, async (grant, _) =>
                {
                    var result = await projects.ExportTemplatesAsync(grant.Owner, libraryId,
                        new(libraryRevision, templateIds, NewFrameMetadata())).ConfigureAwait(false);
                    if (result.Accepted) grant.TemplateArchives.TryAdd(result.Response!.ExportId, 0);
                    return result;
                }, cancellationToken, r => new
                {
                    r.ExportId, r.LibraryId, r.Revision, r.TemplateIds, r.SizeBytes, r.Sha256, r.ExpiresAtUtc,
                });

        if (action == "preflight" && libraryId == "personal" && libraryRevision is null && templateIds is null
            && !string.IsNullOrWhiteSpace(assetId) && preflightId is null)
            return LibraryWrite<TemplateImportPreflightResponse>(bindingId, roundId, expectedRevision, operationId, tool,
                payload, async (grant, _) =>
                {
                    if (!grant.OwnsAsset(assetId, "templateArchive"))
                        return BackendOperationResult<TemplateImportPreflightResponse>.Rejected(
                            new(BackendErrorCode.ResourceUnauthorized, "只能预检本授权上传的模板归档。", "assetId"));
                    var result = await projects.PreflightTemplateImportAsync(grant.Owner, libraryId,
                        new(assetId, NewFrameMetadata())).ConfigureAwait(false);
                    if (result.Accepted) grant.TemplatePreflights.Add(result.Response!.PreflightId);
                    return result;
                }, cancellationToken);

        if (action == "import" && libraryId == "personal" && !string.IsNullOrWhiteSpace(libraryRevision)
            && templateIds is null && assetId is null && !string.IsNullOrWhiteSpace(preflightId))
            return LibraryWrite<TemplateImportResponse>(bindingId, roundId, expectedRevision, operationId, tool,
                payload, async (grant, canWrite) =>
                {
                    if (!grant.TemplatePreflights.Contains(preflightId))
                        return BackendOperationResult<TemplateImportResponse>.Rejected(
                            new(BackendErrorCode.ResourceUnauthorized, "仅能导入本授权未消费的预检。", "preflightId"));
                    var result = await projects.ImportMcpTemplatesAsync(grant.Owner, grant.Project, expectedRevision,
                        new(libraryRevision, preflightId, NewFrameMetadata()), canWrite).ConfigureAwait(false);
                    if (result.Accepted) grant.TemplatePreflights.Remove(preflightId);
                    return result;
                }, cancellationToken);
        return Task.FromResult(Invalid("请检查 action 与归档参数。仅 personal 库接受导入。"));
    }

    private async Task<CallToolResult> ReadTemplateArchiveAsync(McpGrant grant, string? exportId, int offset, CancellationToken token)
    {
        if (string.IsNullOrWhiteSpace(exportId) || !grant.TemplateArchives.ContainsKey(exportId))
            return Failure(new(BackendErrorCode.ResourceUnauthorized, "只能读取本授权导出的模板归档。", "exportId"));
        var opened = projects.AcquireTemplateArchive(grant.Owner, exportId);
        if (opened.Error is { } error) return Failure(error);
        using var archive = opened.Response!;
        return await ReadChunkAsync(archive.Stream, archive.Response.SizeBytes, "application/octet-stream",
            archive.Response.Sha256, offset, token).ConfigureAwait(false);
    }
}
