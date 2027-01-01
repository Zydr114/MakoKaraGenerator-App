using System.ComponentModel;
using System.Text.Json;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Backend.Hosting;
using ModelContextProtocol.Protocol;
using ModelContextProtocol.Server;

namespace MakoKaraGenerator.Backend.Server;

internal sealed partial class MakoTools
{
    private Task<CallToolResult> Write(string bindingId, string operationId, string kind, string? roundId,
        Func<McpGrant, RequestMetadataDto, bool, Func<bool>, Task<CallToolResult>> execute, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        var grant = Grant;
        return accepted.RunAsync(async () =>
        {
            if (!grants.Bound(grant, bindingId)) return Unbound();
            if (!grant.AllowEdit) return Failure(new(BackendErrorCode.ReadOnlySession, "此授权只允许读取。"));
            if (grants.WriteEpoch(grant, bindingId) is not long epoch)
                return Failure(new(BackendErrorCode.ReadOnlySession, "用户已暂停或撤销写入，请等用户恢复。"));
            if (!grant.TryEnter()) return Failure(new(BackendErrorCode.SessionConflict, "正在处理另一项写入，请稍后用相同 operationId 重试。"));
            try
            {
                var deadline = grants.Now.AddSeconds(projects.MaxCommandRetryWindowSeconds);
                var error = grant.Reserve(operationId, kind, roundId, projects.HostInstanceId, deadline, out var metadata, out bool retry);
                if (error is not null) return Failure(error);
                return await execute(grant, metadata!, retry, () => grants.WriteEpoch(grant, bindingId) == epoch).ConfigureAwait(false);
            }
            finally { grant.Exit(); }
        });
    }

    [McpServerTool(Name = "mako_round_begin", Destructive = false, Idempotent = true, OpenWorld = false)]
    [Description("按当前修订保存可独立恢复的轮前副本，成功后才可编辑。每个新操作提供唯一 operationId，重试时原样复用。")]
    public Task<CallToolResult> BeginRound(string bindingId, string expectedRevision, string operationId, CancellationToken cancellationToken,
        string? parentRoundId = null, string? submittedReviewRevision = null) =>
        Write(bindingId, operationId, "begin", null, async (grant, metadata, _, canWrite) =>
        {
            var result = await projects.Receipts.ExecuteAsync(grant.Owner, metadata, "mako_round_begin",
                new { grant.Id, expectedRevision, parentRoundId, submittedReviewRevision }, async () =>
                {
                    if (grant.Round is not null)
                        return BackendOperationResult<McpRound>.Rejected(new(BackendErrorCode.SessionConflict, "请先结束当前轮次。"));
                    var session = await reviews.OpenAsync(grant.Owner, grant.Project).ConfigureAwait(false);
                    if (session is null) return BackendOperationResult<McpRound>.Rejected(ProjectSessionRegistry.MissingSessionError(grant.Project));
                    if (session.Journal.CheckBegin(parentRoundId, submittedReviewRevision, expectedRevision) is { } gate)
                        return BackendOperationResult<McpRound>.Rejected(gate);
                    if (grant.CheckpointCount >= 8)
                        return BackendOperationResult<McpRound>.Rejected(new(BackendErrorCode.ResourceQuotaExceeded, "本授权已创建 8 个恢复点，请重新授权。"));
                    var checkpoint = await projects.CreateMcpCheckpointAsync(grant.Owner, grant.Project, expectedRevision,
                        canPublish: () => canWrite() &&
                            session.Journal.CheckBegin(parentRoundId, submittedReviewRevision, expectedRevision) is null).ConfigureAwait(false);
                    if (checkpoint.Error is { } error) return BackendOperationResult<McpRound>.Rejected(error);
                    McpRound round = new(Guid.NewGuid().ToString("N"), checkpoint.Response!, expectedRevision, expectedRevision,
                        parentRoundId, submittedReviewRevision);
                    grant.Begin(round);
                    return BackendOperationResult<McpRound>.Success(round);
                }).ConfigureAwait(false);
            return result.Error is { } error ? Failure(error) : Output(result.Response!);
        }, cancellationToken);

    [McpServerTool(Name = "mako_round_end", Destructive = false, Idempotent = true, OpenWorld = false)]
    [Description("结束当前制作轮，保留已写入的修改与恢复点。下一轮需重新读取工程并创建恢复点。此操作不导出成片。")]
    public Task<CallToolResult> EndRound(string bindingId, string roundId, string operationId, CancellationToken cancellationToken) =>
        Write(bindingId, operationId, "end", roundId, async (grant, metadata, _, canWrite) =>
        {
            var result = await projects.Receipts.ExecuteAsync(grant.Owner, metadata, "mako_round_end",
                new { grant.Id, roundId }, () =>
                {
                    if (grant.Round is not { } round || round.RoundId != roundId || !canWrite())
                        return Task.FromResult(BackendOperationResult<McpRound>.Rejected(new(BackendErrorCode.SessionConflict, "当前轮次或授权已失效。")));
                    grant.Round = null;
                    return Task.FromResult(BackendOperationResult<McpRound>.Success(round));
                }).ConfigureAwait(false);
            return result.Error is { } error ? Failure(error) : Output(new { ended = true, round = result.Response });
        }, cancellationToken);

    [McpServerTool(Name = "mako_edit", Destructive = true, Idempotent = true, OpenWorld = false)]
    [Description("向当前工程原子提交一组编辑，可一次撤销。应用或更新模板后检查 styleDiagnostics，shadowed 表示模板值未生效。用 mako_describe 查询具名命令。重试须原样复用 operationId，用户修改后停止并重新核对。")]
    public Task<CallToolResult> Edit(string bindingId, string roundId, string expectedRevision, string operationId,
        [Description("1 至 128 个具名命令对象，每项必须有 type。")] JsonElement[] edits, CancellationToken cancellationToken)
    {
        if (edits is not { Length: >= 1 and <= 128 } || string.IsNullOrWhiteSpace(expectedRevision))
            return Task.FromResult(Invalid("需要修订号和 1 至 128 项编辑。"));
        ProjectCommandDto[] commands;
        try
        {
            commands = new ProjectCommandDto[edits.Length];
            for (int i = 0; i < edits.Length; ++i)
            {
                var command = edits[i].Deserialize<ProjectCommandDto>(Wire);
                if (command is null || !SupportsEdit(command.Type, Grant.AllowLibrary))
                    return Task.FromResult(Failure(new(BackendErrorCode.CommandNotSupported, "此命令不在工程内编辑范围。", $"edits[{i}]")));
                commands[i] = command;
            }
        }
        catch (JsonException)
        {
            return Task.FromResult(Invalid("命令格式无效，请使用 mako_describe 核对字段。"));
        }

        return CommitProjectCommand(bindingId, roundId, expectedRevision, operationId, "edit",
            new ApplyProjectEditsCommandDto(commands), cancellationToken);
    }

    private Task<CallToolResult> CommitProjectCommand(string bindingId, string roundId, string expectedRevision,
        string operationId, string kind, ProjectCommandDto command, CancellationToken cancellationToken) =>
        Write(bindingId, operationId, kind, roundId, async (grant, metadata, _, canWrite) =>
        {
            if (grant.Round is not { } round || round.RoundId != roundId)
                return Failure(new(BackendErrorCode.SessionConflict, "请先创建或核对当前轮次。", "roundId"));

            ProjectCommandRequest request = new(expectedRevision, command, metadata.RequestId, metadata.HostInstanceId, metadata.ValidUntilUtc);
            var result = await projects.ExecuteDelegatedEditsAsync(grant.Owner, grant.Project, request,
                canWrite, () => CheckCommandAccess(grant, round, expectedRevision, command)).ConfigureAwait(false);
            if (result.Error is { } error) return Failure(error);
            var receipt = result.Response!;
            // An older successful receipt may be replayed after later edits. Never rewind the round.
            if (receipt.Changed && round.HeadRevision == receipt.PreviousRevision)
            {
                grant.LastEditRevision = receipt.ProjectRevision;
                grant.Round = round.Advance(command.Type, receipt.ProjectRevision);
            }
            string[] applications = [.. (receipt.EditResults ?? [])
                .Where(edit => edit.Type is "presetApplications.apply" or "presetApplications.update")
                .SelectMany(edit => edit.PresetApplicationResult?.ApplicationIds ?? []).Distinct(StringComparer.Ordinal)];
            if (applications.Length == 0) return Output(receipt);

            // Only enrich a successful native receipt, after its semantic fingerprint has been checked.
            var diagnostics = await grant.StyleReceipt(metadata, grants.Now,
                () => StyleDiagnostics(grant, receipt.ProjectRevision, applications, canWrite)).ConfigureAwait(false);
            if (!canWrite()) return Output(receipt);
            var output = JsonSerializer.SerializeToNode(receipt, Wire)!.AsObject();
            output["styleDiagnostics"] = System.Text.Json.Nodes.JsonNode.Parse(diagnostics);
            return Output(output);
        }, cancellationToken);
}
