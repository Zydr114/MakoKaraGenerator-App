using System.Collections.Concurrent;
using System.ComponentModel;
using System.Text.Json;
using MakoKaraGenerator.Backend.Contracts;
using ModelContextProtocol.Protocol;
using ModelContextProtocol.Server;

namespace MakoKaraGenerator.Backend.Server;

internal sealed partial class McpGrant
{
    // The project registry checks the GUI owner and pinned revision. A separate grant must not
    // consume the GUI's plan, or retrieve a different grant's output from the same GUI client.
    internal HashSet<string> LyricsReceipts { get; } = new(StringComparer.Ordinal);
    internal ConcurrentDictionary<string, byte> LyricsPlans { get; } = new(StringComparer.Ordinal);
    internal ConcurrentDictionary<string, byte> LyricsExports { get; } = new(StringComparer.Ordinal);
}

internal sealed partial class MakoTools
{
    [McpServerTool(Name = "mako_lyrics_import_plan", ReadOnly = true, OpenWorld = false)]
    [Description("预读本授权以 kind=lyrics 上传的素材，返回格式、编码、分支、预览及解析诊断。只读检测不发放票据。应用时使用同一 assetId 和 options，单独提交 lyrics.importAsset。")]
    public Task<CallToolResult> LyricsImportPlan(string bindingId, string assetId,
        [Description("可选 importerId、encodingName、sourceBranchId、splitRule、estimateSplitTimes，和 lyrics.importAsset 共用。")]
        JsonElement? options = null)
    {
        var grant = Grant;
        if (!grants.Bound(grant, bindingId)) return Task.FromResult(Unbound());
        if (!grant.OwnsAsset(assetId, "lyrics"))
            return Task.FromResult(Failure(new(BackendErrorCode.ResourceUnauthorized, "只能读取本授权的歌词素材。", "assetId")));
        LyricsImportPlanRequest request;
        try
        {
            request = options is null ? new(assetId)
                : JsonSerializer.SerializeToElement(new { assetId, options }, Wire).Deserialize<LyricsImportPlanRequest>(Wire)!;
        }
        catch (JsonException) { return Task.FromResult(Invalid("请核对歌词导入选项。")); }
        return accepted.RunAsync(() => Read(projects.ReadLyricsImportPlanAsync(grant.Owner, request)));
    }

    [McpServerTool(Name = "mako_lyrics_export", Destructive = false, Idempotent = true, OpenWorld = false)]
    [Description("制作中需 roundId，批准后可省略并使用批准的修订。action=plan 指定 format 和 branchId，或 scope=document、format=ttml.project 导出全部分支。核对损失后以新 operationId 调用 action=export，指定 planId 和 acceptLosses。产物用 mako_lyrics_export_read 取回。")]
    public Task<CallToolResult> LyricsExport(string bindingId, string expectedRevision, string operationId, string action,
        CancellationToken cancellationToken, string? roundId = null, string? branchId = null,
        [Description("lrc.plain / lrc.enhanced / lrc.enhanced.bracket / kasuga / nicokara3 / ttml.project / ttml.amll")]
        string? format = null, string? scope = null, LyricsExportOptionsDto? options = null, string? planId = null,
        bool? acceptLosses = null)
    {
        if (action is not ("plan" or "export") || string.IsNullOrWhiteSpace(expectedRevision))
            return Task.FromResult(Invalid("请指定 action=plan 或 export 及确切工程修订。"));
        bool plan = action == "plan";
        if (plan
            ? string.IsNullOrWhiteSpace(format) || planId is not null || acceptLosses is not null
            : string.IsNullOrWhiteSpace(planId) || acceptLosses is null || branchId is not null ||
                format is not null || scope is not null || options is not null)
            return Task.FromResult(Invalid("规划和导出参数不可混用，导出需 planId 和明确的 acceptLosses。"));

        return Write(bindingId, operationId, "lyrics:" + action, roundId, async (grant, metadata, retry, canWrite) =>
        {
            ReviewJournal? approved = null;
            if (!retry || !grant.LyricsReceipts.Contains(operationId))
            {
                if (roundId is null)
                {
                    approved = await ApprovedJournalAsync(grant, expectedRevision).ConfigureAwait(false);
                    if (approved is null)
                        return Failure(new(BackendErrorCode.SessionConflict, "请先核对制作轮或最新批准的工程修订。"));
                }
                else if (grant.Round is not { } round || round.RoundId != roundId)
                    return Failure(new(BackendErrorCode.SessionConflict, "请核对当前制作轮。"));
                else if (expectedRevision != round.HeadRevision)
                    return Failure(new(BackendErrorCode.RevisionConflict, "工程已偏离当前制作轮。", "expectedRevision"));
            }
            bool CanPublish() => canWrite() && (approved is null || Approved(approved, expectedRevision));
            if (!CanPublish()) return Failure(new(BackendErrorCode.ReadOnlySession, "用户已暂停或撤销写入。"));

            if (plan)
            {
                var result = await projects.PlanLyricsExportAsync(grant.Owner, grant.Project,
                    new(expectedRevision, branchId, format!, options ?? new(), metadata, scope ?? "branch"), CanPublish).ConfigureAwait(false);
                if (result.Error is { } error) return Failure(error);
                grant.LyricsReceipts.Add(operationId);
                grant.LyricsPlans.TryAdd(result.Response!.PlanId, 0);
                return Output(result.Response);
            }
            if (!grant.LyricsPlans.ContainsKey(planId!))
                return Failure(new(BackendErrorCode.ResourceUnauthorized, "只能使用本授权制定的歌词导出计划。", "planId"));
            var exported = await projects.ExportLyricsAsync(grant.Owner, grant.Project,
                new(expectedRevision, planId!, acceptLosses!.Value, metadata), CanPublish).ConfigureAwait(false);
            if (exported.Error is { } failure) return Failure(failure);
            var file = exported.Response!;
            grant.LyricsReceipts.Add(operationId);
            grant.LyricsExports.TryAdd(file.ExportId, 0);
            return Output(new
            {
                file.ExportId, file.PlanId, file.ProjectRevision, file.Scope, file.BranchId, file.Format, file.Encoding,
                file.SizeBytes, file.Sha256, file.ExpiresAtUtc, file.Report, file.AdditionalLosses,
            });
        }, cancellationToken);
    }

    [McpServerTool(Name = "mako_lyrics_export_read", ReadOnly = true, OpenWorld = false)]
    [Description("读取本授权的歌词导出文件。从 offset=0 开始按 nextOffset 续读，逐块解码 base64，final=true 时核对完整 sha256。")]
    public async Task<CallToolResult> LyricsExportRead(string bindingId, string exportId, CancellationToken cancellationToken,
        long offset = 0)
    {
        var grant = Grant;
        if (!grants.Bound(grant, bindingId)) return Unbound();
        if (string.IsNullOrWhiteSpace(exportId) || !grant.LyricsExports.ContainsKey(exportId))
            return Failure(new(BackendErrorCode.ResourceUnauthorized, "只能读取本授权导出的歌词。", "exportId"));
        var acquired = projects.AcquireLyricsExport(grant.Owner, exportId);
        if (acquired.Error is { } error) return Failure(error);
        using var lease = acquired.Response!;
        var file = lease.Response;
        string contentType = file.Format.StartsWith("ttml.", StringComparison.Ordinal)
            ? "application/ttml+xml; charset=utf-8" : "text/plain; charset=utf-8";
        return await ReadChunkAsync(lease.Stream, file.SizeBytes, contentType, file.Sha256, offset, cancellationToken).ConfigureAwait(false);
    }
}
