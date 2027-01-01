using System.ComponentModel;
using System.Globalization;
using System.Text.Json;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Backend.Hosting;
using ModelContextProtocol.Protocol;
using ModelContextProtocol.Server;

namespace MakoKaraGenerator.Backend.Server;

internal sealed partial class MakoTools
{
    [McpServerTool(Name = "mako_template_read", ReadOnly = true, OpenWorld = false)]
    [Description("读取 builtin 或 personal 模板库。view=libraries 枚举库，list 返回摘要和库 revision，detail 用 libraryRevision、templateId 取完整定义与 summary.templateRevision。archive 按 exportId、字节 offset 下载本授权导出的 .mktpl。")]
    public Task<CallToolResult> TemplateRead(string bindingId, string view, CancellationToken cancellationToken,
        string? libraryId = null, string? libraryRevision = null, string? templateId = null, int offset = 0, int limit = 30,
        string? exportId = null)
    {
        var grant = Grant;
        if (!grants.Bound(grant, bindingId)) return Task.FromResult(Unbound());
        if (!grant.AllowLibrary) return Task.FromResult(Failure(NoLibrary()));
        if (view == "libraries") return Task.FromResult(Output(projects.ReadTemplateLibraries()));
        if (view == "archive") return ReadTemplateArchiveAsync(grant, exportId, offset, cancellationToken);
        if (libraryId is not ("builtin" or "personal")) return Task.FromResult(Invalid("libraryId 必须是 builtin 或 personal。"));
        return view switch
        {
            "list" when offset == 0 || !string.IsNullOrWhiteSpace(libraryRevision) =>
                Read(projects.ReadTemplatesAsync(libraryId, libraryRevision, offset, limit, cancellationToken)),
            "detail" when !string.IsNullOrWhiteSpace(libraryRevision) && !string.IsNullOrWhiteSpace(templateId) =>
                Read(projects.ReadTemplateAsync(libraryId, libraryRevision, templateId, "full", cancellationToken)),
            _ => Task.FromResult(Invalid("请核对 view，翻页和详情需提供 libraryRevision，详情还需要 templateId。")),
        };
    }

    private static bool IsAuthorizedPackage(McpGrant grant, string expectedRevision, EffectPackageReferenceDto? package) =>
        package switch
        {
            { Kind: "asset", PackageAssetId: { } id } => grant.OwnsAsset(id, "mkfx"),
            { Kind: "library", LibraryId: "builtin" or "personal" } => true,
            { Kind: "configuration", ConfigurationId: { Length: > 0 }, ConfigurationRevision: { Length: > 0 } } => true,
            { Kind: "project" } => package.ProjectSessionId == grant.Project && package.ProjectRevision == expectedRevision,
            _ => false,
        };

    [McpServerTool(Name = "mako_template_write", Destructive = true, Idempotent = true, OpenWorld = false)]
    [Description("对 personal 库执行 create、replace、copy、rename 或 delete，需精确 libraryRevision（空库 missing）。替换、改名和删除前备份 .mktpl，返回 backupId。工程撤销不影响模板库。应用与更新用 mako_edit，命令的 templateRevision 填本调用返回的库 revision。")]
    public Task<CallToolResult> TemplateWrite(string bindingId, string roundId, string expectedRevision, string operationId,
        string libraryRevision,
        [Description("type=create/replace 需 definitionFormat=full 和完整 definition。除 create 均需 templateId。rename、copy 需 name。copy 另需 sourceLibraryId 和 sourceRevision。")]
        JsonElement command, CancellationToken cancellationToken)
    {
        TemplateLibraryCommandDto? intent;
        try { intent = command.Deserialize<TemplateLibraryCommandDto>(Wire); }
        catch (JsonException) { return Task.FromResult(Invalid("模板命令格式无效，请按 full 定义提交。")); }
        var definition = intent switch
        {
            CreateTemplateCommandDto { DefinitionFormat: "full", Definition: FullTemplateDefinitionDto full } => full,
            ReplaceTemplateCommandDto { DefinitionFormat: "full", Definition: FullTemplateDefinitionDto full } => full,
            _ => null,
        };
        if (string.IsNullOrWhiteSpace(libraryRevision) || (definition is null &&
            intent is not (CopyTemplateCommandDto { SourceLibraryId: "builtin" or "personal" } or RenameTemplateCommandDto or DeleteTemplateCommandDto)))
            return Task.FromResult(Invalid("请检查库修订和命令。创建或替换需要 definitionFormat=full，复制来源仅限 builtin 或 personal。"));

        return LibraryWrite<McpTemplateReceipt>(bindingId, roundId, expectedRevision, operationId, "mako_template_write",
            new { libraryRevision, command }, (grant, canWrite) =>
            {
                if (definition?.Packages.Any(package => !IsAuthorizedPackage(grant, expectedRevision, package)) == true)
                    return Task.FromResult(BackendOperationResult<McpTemplateReceipt>.Rejected(
                        new(BackendErrorCode.ResourceUnauthorized, "包引用不属于当前上传、授权工程或模板库。", "command.definition.packages")));
                return projects.WriteMcpTemplateAsync(grant.Owner, grant.Project, expectedRevision,
                    new(libraryRevision, NewFrameMetadata(), intent!), canWrite);
            }, cancellationToken, r => new
            {
                r.Command.LibraryId, r.Command.PreviousRevision, r.Command.Revision, r.Command.TemplateId,
                r.Command.Changed, r.Command.ProtocolVersion, r.BackupId,
            });
    }

    [McpServerTool(Name = "mako_template_preview", Destructive = false, Idempotent = true, OpenWorld = false)]
    [Description("对制作轮当前工程只读试看模板候选，返回一帧 PNG、同帧检查和诊断。libraryRevision 是库修订，templateRevision 是摘要中的单模板修订。timeUs 是十进制微秒字符串。不会提交应用或移动用户播放头。")]
    public Task<CallToolResult> TemplatePreview(string bindingId, string roundId, string expectedRevision, string operationId,
        string libraryId, string libraryRevision, string templateId, string templateRevision,
        [Description("与 presetApplications.apply 相同的目标数组，例如 [{kind:'project'}]。")] PresetApplicationTargetDto[] targets,
        CancellationToken cancellationToken, Dictionary<string, string>? branchInputs = null,
        int width = 640, int height = 360, string timeUs = "0", string? renderBackend = null, bool transparent = false)
    {
        if (libraryId is not ("builtin" or "personal") || string.IsNullOrWhiteSpace(libraryRevision)
            || string.IsNullOrWhiteSpace(templateRevision) || string.IsNullOrWhiteSpace(templateId)
            || targets is not { Length: > 0 } || Array.Exists(targets, t => t is null))
            return Task.FromResult(Invalid("需要模板库、模板、两项精确修订和目标。"));
        if (!ValidSampleSizeAndTime(width, height, timeUs))
            return Task.FromResult(Invalid("请指定非负微秒时间和 1 至 1920 像素的预览宽高。"));
        PresetApplicationPreviewRequest request = new(expectedRevision, libraryId, libraryRevision, templateId,
            templateRevision, targets, branchInputs, new(width, height),
            transparent ? PreviewAlphaMode.Straight : PreviewAlphaMode.Opaque, RenderBackend: renderBackend);
        return TemplateFrame(bindingId, roundId, expectedRevision, operationId, "mako_template_preview",
            request, timeUs, (preview, grant) => preview.CreatePresetApplicationPreviewAsync(grant.Owner, grant.Project,
                request with { Metadata = NewFrameMetadata() }), cancellationToken);
    }

    [McpServerTool(Name = "mako_template_sample", Destructive = false, Idempotent = true, OpenWorld = false)]
    [Description("用独立工坊场景试看模板。view=options 查样本、目标和材质槽位，view=frame 需 roundId、operationId、sampleId，可选 targetKey、materialSlot 及模拟配色。不影响工程。")]
    public async Task<CallToolResult> TemplateSample(string bindingId, string expectedRevision, string view,
        [Description("指定 {kind:'savedTemplate',libraryId,libraryRevision,templateId,templateRevision} 或 {kind:'draft',draftRevision,definitionFormat:'full',definition}。")]
        JsonElement source, CancellationToken cancellationToken, string? roundId = null, string? operationId = null,
        string? sampleId = null, string? targetKey = null, string? materialSlot = null, string? renderBackend = null,
        int width = 640, int height = 360, string timeUs = "0", bool transparent = false,
        WorkshopSimulatedPerformersDto? simulatedPerformers = null)
    {
        var grant = Grant;
        if (!grants.Bound(grant, bindingId)) return Unbound();
        if (!grant.AllowLibrary) return Failure(NoLibrary());
        TemplatePreviewSourceDto? input;
        try { input = source.Deserialize<TemplatePreviewSourceDto>(Wire); }
        catch (JsonException) { return Invalid("模板来源格式无效。"); }
        if (input is null || input is { Kind: "savedTemplate", LibraryId: not ("personal" or "builtin") })
            return Invalid("请核对模板来源。");
        if (input.Definition is FullTemplateDefinitionDto full &&
            (full.Packages is null || full.Packages.Any(p => !IsAuthorizedPackage(grant, expectedRevision, p))))
            return Failure(new(BackendErrorCode.ResourceUnauthorized, "试样包引用不属于当前授权。", "source.definition.packages"));
        if (view == "options")
        {
            var current = await projects.ReadSummaryAsync(grant.Owner, grant.Project, cancellationToken).ConfigureAwait(false);
            if (current is null) return Unbound();
            if (current.ProjectRevision != expectedRevision)
                return Failure(new(BackendErrorCode.RevisionConflict, "请核对当前工程修订。", "expectedRevision"));
            var service = accessor.HttpContext!.RequestServices.GetRequiredService<PreviewBackendService>();
            return await Read(service.ReadTemplatePreviewOptionsAsync(grant.Owner, new(input), cancellationToken)).ConfigureAwait(false);
        }
        if (view != "frame" || string.IsNullOrWhiteSpace(roundId) || string.IsNullOrWhiteSpace(operationId) ||
            string.IsNullOrWhiteSpace(sampleId) || !ValidSampleSizeAndTime(width, height, timeUs))
            return Invalid("试样帧需要 roundId、operationId、sampleId、非负微秒时间及 1 至 1920 像素的宽高。");
        TemplatePreviewSessionRequest request = new(input, sampleId, new(width, height),
            transparent ? PreviewAlphaMode.Straight : PreviewAlphaMode.Opaque, TargetKey: targetKey,
            MaterialSlot: materialSlot, RenderBackend: renderBackend, SimulatedPerformers: simulatedPerformers);
        return await TemplateFrame(bindingId, roundId, expectedRevision, operationId, "mako_template_sample",
            request, timeUs, (preview, current) => preview.CreateTemplatePreviewAsync(current.Owner,
                request with { Metadata = NewFrameMetadata() }), cancellationToken).ConfigureAwait(false);
    }

    private static bool ValidSampleSizeAndTime(int width, int height, string timeUs) =>
        width is >= 1 and <= 1920 && height is >= 1 and <= 1920 &&
        long.TryParse(timeUs, NumberStyles.None, CultureInfo.InvariantCulture, out var time) &&
        time.ToString(CultureInfo.InvariantCulture) == timeUs;

    private Task<CallToolResult> TemplateFrame(string bindingId, string roundId, string expectedRevision, string operationId,
        string tool, object request, string timeUs,
        Func<PreviewBackendService, McpGrant, Task<BackendOperationResult<PreviewSessionResponse>>> create,
        CancellationToken cancellationToken) =>
        Write(bindingId, operationId, tool, roundId, async (grant, metadata, _, canWrite) =>
        {
            if (!grant.AllowLibrary) return Failure(NoLibrary());
            if (grant.Round is not { } round || round.RoundId != roundId)
                return Failure(new(BackendErrorCode.SessionConflict, "请先创建或核对当前轮次。", "roundId"));
            if (await LibraryHeadAsync(grant, expectedRevision, canWrite).ConfigureAwait(false) is { } error) return Failure(error);
            // Only retain the intent. Every invocation samples a fresh, short-lived preview at the same fixed revisions.
            var intent = await projects.Receipts.ExecuteAsync(grant.Owner, metadata, tool,
                new { grant.Id, roundId, expectedRevision, request, timeUs }, () => Task.FromResult(BackendOperationResult<bool>.Success(true))).ConfigureAwait(false);
            if (intent.Error is { } failure) return Failure(failure);
            var preview = accessor.HttpContext!.RequestServices.GetRequiredService<PreviewBackendService>();
            var opened = await create(preview, grant).ConfigureAwait(false);
            if (opened.Error is { } problem) return Failure(problem);
            return await ReadMcpFrameAsync(grant.Owner, opened.Response!, timeUs, cancellationToken).ConfigureAwait(false);
        }, cancellationToken);
}
