using System.ComponentModel;
using System.Text.Json;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Backend.Hosting;
using ModelContextProtocol.Protocol;
using ModelContextProtocol.Server;

namespace MakoKaraGenerator.Backend.Server;

internal sealed partial class MakoTools
{
    [McpServerTool(Name = "mako_command", Destructive = true, Idempotent = true, OpenWorld = false)]
    [Description("独立执行 mako_describe 的 standaloneCommandTypes 中一条命令。仅可撤销或重做当前轮连续的 Agent 修改。歌词、音轨、背景素材和音频分析任务必须属于当前授权。其他编辑使用 mako_edit。")]
    public Task<CallToolResult> Command(string bindingId, string roundId, string expectedRevision, string operationId,
        [Description("单个命令对象，必填 type。用 mako_describe 查询结构。")] JsonElement command, CancellationToken cancellationToken)
    {
        if (string.IsNullOrWhiteSpace(expectedRevision) || command.ValueKind != JsonValueKind.Object ||
            !command.TryGetProperty("type", out var type) || type.ValueKind != JsonValueKind.String ||
            command.EnumerateObject().GroupBy(field => field.Name, StringComparer.OrdinalIgnoreCase).Any(group => group.Count() > 1))
            return Task.FromResult(Invalid("独立命令需要修订号、type 和无重复字段的命令对象。"));
        if (!ProjectSessionRegistry.SupportsDelegatedStandaloneCommand(type.GetString()))
            return Task.FromResult(Failure(new(BackendErrorCode.CommandNotSupported, "请用 mako_describe 查询独立命令。", "command.type")));
        try
        {
            var dto = command.Deserialize<ProjectCommandDto>(Wire);
            if (dto is null || dto.Type != type.GetString()) return Task.FromResult(Invalid("命令类型不匹配。"));
            return CommitProjectCommand(bindingId, roundId, expectedRevision, operationId, "command", dto, cancellationToken);
        }
        catch (JsonException)
        {
            return Task.FromResult(Invalid("命令格式无效，请使用 mako_describe 核对字段。"));
        }
    }

    // Checked inside the native receipt, before acquiring any GUI-owned job or resource.
    private static BackendErrorResponse? CheckCommandAccess(McpGrant grant, McpRound round, string revision, ProjectCommandDto command)
    {
        if (round.HeadRevision != revision)
            return new(BackendErrorCode.RevisionConflict, "修订已偏离本轮。请核对用户修改并开始新一轮。", "expectedRevision");
        if (command.Type == "history.undo" && round.UndoSteps == 0 || command.Type == "history.redo" && round.RedoSteps == 0)
            return new(BackendErrorCode.CommandRejected, "只能撤销或重做本轮 Agent 连续提交的修改。", "command.type");
        if (command.Type == "audio.analysis.apply" && !grant.OwnsJob(command.AnalysisJobId, "analysis"))
            return new(BackendErrorCode.ResourceUnauthorized, "只能采用当前授权启动的音频分析任务。", "command.analysisJobId");
        bool ownsAsset = command switch
        {
            ImportAssetCommandDto lyrics => grant.OwnsAsset(lyrics.AssetId, "lyrics"),
            ReplaceProjectAudioAssetCommandDto audio => grant.OwnsAsset(audio.AssetId, "audio"),
            SetBackgroundAssetCommandDto bg => bg.Kind is "image" or "video" && grant.OwnsAsset(bg.AssetId, bg.Kind),
            _ => true,
        };
        return ownsAsset ? null : new(BackendErrorCode.ResourceUnauthorized, "只能使用由当前授权按对应用途上传的素材。", "command.assetId");
    }
}
