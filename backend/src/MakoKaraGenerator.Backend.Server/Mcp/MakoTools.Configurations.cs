using System.ComponentModel;
using System.Text.Json;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Backend.Hosting;
using ModelContextProtocol.Protocol;
using ModelContextProtocol.Server;

namespace MakoKaraGenerator.Backend.Server;

internal sealed partial class MakoTools
{
    [McpServerTool(Name = "mako_configuration_read", ReadOnly = true, OpenWorld = false)]
    [Description("个人脚本配置。list 读配置库修订和列表，detail/package 需 configurationId 和 libraryRevision。package 按 offset 分块回读原效果包。draft 需已授权的 draftId，返回可调配置与试样选项。")]
    public async Task<CallToolResult> ConfigurationRead(string bindingId, CancellationToken cancellationToken,
        string view = "list", string? libraryRevision = null, string? configurationId = null,
        string? draftId = null, int offset = 0, int limit = 30)
    {
        var grant = Grant;
        if (!grants.Bound(grant, bindingId)) return Unbound();
        if (!grant.AllowLibrary) return Failure(NoLibrary());
        if (view == "draft" && !string.IsNullOrWhiteSpace(draftId))
        {
            if (!grant.Drafts.ContainsKey(draftId)) return Failure(NoDraft());
            var draft = await projects.ReadAuthorDraftAsync(grant.Owner, draftId, cancellationToken).ConfigureAwait(false);
            return draft.Error is { } error ? Failure(error) : Output(draft.Response!);
        }
        if (view == "list")
        {
            if (offset < 0 || limit is < 1 or > 100 || (offset != 0 && string.IsNullOrEmpty(libraryRevision)))
                return Invalid("翻页需 libraryRevision、非负 offset 和 1 至 100 的 limit。");
            var result = projects.ReadScriptConfigurations(libraryRevision);
            if (result.Error is { } failure) return Failure(failure);
            var page = result.Response!;
            return Output(new { page.Revision, offset, total = page.Configurations.Length,
                configurations = page.Configurations.Skip(offset).Take(limit) });
        }
        if (string.IsNullOrWhiteSpace(libraryRevision) || string.IsNullOrWhiteSpace(configurationId))
            return Invalid("请指定配置标识和库修订。");
        if (view == "detail")
        {
            var detail = projects.ReadScriptConfiguration(configurationId, libraryRevision);
            return detail.Error is { } error ? Failure(error) : Output(detail.Response!);
        }
        if (view != "package") return Invalid("请核对 view。");
        var opened = await projects.OpenScriptConfigurationPackageAsync(configurationId, libraryRevision,
            cancellationToken).ConfigureAwait(false);
        if (opened.Error is { } missing) return Failure(missing);
        using var package = opened.Response!;
        using var lifetime = CancellationTokenSource.CreateLinkedTokenSource(package.Stopping, cancellationToken);
        return await ReadChunkAsync(package.Stream, package.Stream.Length, "application/octet-stream",
            package.Sha256, offset, lifetime.Token).ConfigureAwait(false);
    }

    [McpServerTool(Name = "mako_configuration_write", Destructive = true, Idempotent = true, OpenWorld = false)]
    [Description("个人脚本配置。传 libraryRevision 以及 command（create/replace/copy/rename/delete），或仅传 libraryRevision 和 restoreBackupId 将备份恢复为新配置。只改草稿时传 draftId、expectedDraftRevision、draftConfiguration。")]
    public Task<CallToolResult> ConfigurationWrite(string bindingId, string roundId, string expectedRevision,
        string operationId, CancellationToken cancellationToken, string? libraryRevision = null,
        JsonElement? command = null, string? restoreBackupId = null, string? draftId = null,
        string? expectedDraftRevision = null, AuthorDraftConfigurationInputDto? draftConfiguration = null)
    {
        if (draftConfiguration is not null || draftId is not null || expectedDraftRevision is not null)
        {
            if (draftConfiguration is null || string.IsNullOrWhiteSpace(draftId) ||
                string.IsNullOrWhiteSpace(expectedDraftRevision) || libraryRevision is not null ||
                command is not null || restoreBackupId is not null)
                return Task.FromResult(Invalid("更新草稿需 draftId、expectedDraftRevision 和完整的 draftConfiguration。"));
            return LibraryWrite<AuthorDraftResponse>(bindingId, roundId, expectedRevision, operationId, "configuration:draft",
                new { draftId, expectedDraftRevision, draftConfiguration }, (grant, canWrite) =>
                    grant.Drafts.ContainsKey(draftId)
                        ? projects.SaveMcpDraftConfigurationAsync(grant.Owner, grant.Project, expectedRevision,
                            draftId, new(expectedDraftRevision, draftConfiguration, NewFrameMetadata()), canWrite)
                        : Task.FromResult(BackendOperationResult<AuthorDraftResponse>.Rejected(NoDraft())), cancellationToken);
        }
        if (string.IsNullOrWhiteSpace(libraryRevision) || (command is null) == (restoreBackupId is null))
            return Task.FromResult(Invalid("传配置库修订和一个命令或备份编号。"));
        ScriptConfigurationCommandDto? parsed;
        try { parsed = command?.Deserialize<ScriptConfigurationCommandDto>(Wire); }
        catch (JsonException) { return Task.FromResult(Invalid("请核对配置命令字段。")); }
        return LibraryWrite<McpConfigurationReceipt>(bindingId, roundId, expectedRevision, operationId, "configuration:write",
            new { libraryRevision, command, restoreBackupId }, (grant, canWrite) =>
            {
                var source = parsed switch
                {
                    ScriptConfigurationCreateCommandDto create => create.Configuration?.Source,
                    ScriptConfigurationReplaceCommandDto replace => replace.Configuration?.Source,
                    _ => null,
                };
                if (source?.DraftId is { } from && !grant.Drafts.ContainsKey(from))
                    return Task.FromResult(BackendOperationResult<McpConfigurationReceipt>.Rejected(NoDraft()));
                if (source?.Package is { } package && !IsAuthorizedPackage(grant, expectedRevision, package))
                    return Task.FromResult(BackendOperationResult<McpConfigurationReceipt>.Rejected(NoAsset()));
                return projects.WriteMcpConfigurationAsync(grant.Owner, grant.Project, expectedRevision,
                    libraryRevision, NewFrameMetadata(), parsed, restoreBackupId, canWrite);
            }, cancellationToken, result => new { result.Command.ConfigurationId, result.Command.PreviousRevision,
                result.Command.Revision, result.Command.Changed, result.BackupId });
    }
}
