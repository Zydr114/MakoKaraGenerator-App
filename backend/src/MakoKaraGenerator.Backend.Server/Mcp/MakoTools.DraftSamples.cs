using System.ComponentModel;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Backend.Hosting;
using ModelContextProtocol.Protocol;
using ModelContextProtocol.Server;

namespace MakoKaraGenerator.Backend.Server;

internal sealed partial class MakoTools
{
    [McpServerTool(Name = "mako_draft_sample", ReadOnly = true, OpenWorld = false)]
    [Description("按作者草稿的在用配置取一帧工坊试样。先读 mako_draft_read status，使用 configuration.sourceRevision 和 sampleOptions 中的样本与目标。检查刚编辑的源码前须显式 adopt。")]
    public async Task<CallToolResult> DraftSample(string bindingId, string draftId, string expectedDraftRevision,
        string sourceRevision, string sampleId, string targetKey, CancellationToken cancellationToken,
        string? materialSlot = null, int width = 640, int height = 360, string timeUs = "0",
        string renderBackend = "gpu", bool transparent = false)
    {
        var grant = Grant;
        if (!grants.Bound(grant, bindingId)) return Unbound();
        if (!grant.AllowLibrary) return Failure(NoLibrary());
        if (string.IsNullOrWhiteSpace(draftId) || !grant.Drafts.ContainsKey(draftId)) return Failure(NoDraft());
        if (!ValidSampleSizeAndTime(width, height, timeUs) || string.IsNullOrWhiteSpace(sourceRevision)
            || string.IsNullOrWhiteSpace(expectedDraftRevision) || string.IsNullOrWhiteSpace(targetKey))
            return Invalid("请核对试样配置修订、目标、非负微秒时间与 1 至 1920 像素的宽高。");
        var preview = accessor.HttpContext!.RequestServices.GetRequiredService<PreviewBackendService>();
        PreviewSourceDto source = new("authorDraft", draftId, expectedDraftRevision, new(sampleId, targetKey, materialSlot), sourceRevision);
        var opened = await preview.CreateAsync(grant.Owner, new(source, new(width, height),
            transparent ? PreviewAlphaMode.Straight : PreviewAlphaMode.Opaque, Metadata: NewFrameMetadata(),
            PreviewKind: "authorDraft", Committable: false, RenderBackend: renderBackend)).ConfigureAwait(false);
        if (opened.Error is { } error) return Failure(error);
        return await ReadMcpFrameAsync(grant.Owner, opened.Response!, timeUs, cancellationToken).ConfigureAwait(false);
    }

    [McpServerTool(Name = "mako_draft_validate", Destructive = false, Idempotent = true, OpenWorld = false)]
    [Description("在制作轮验证本授权草稿的固定配置与试样。使用 status 中的 configuration.sourceRevision 和 sampleOptions，返回 jobId，后续用 mako_validation_read 查询。")]
    public Task<CallToolResult> DraftValidate(string bindingId, string roundId, string expectedRevision, string operationId,
        string draftId, string expectedDraftRevision, string sourceRevision, string sampleId, string targetKey,
        CancellationToken cancellationToken, string? materialSlot = null, string renderBackend = "gpu") =>
        LibraryWrite<JobResponse>(bindingId, roundId, expectedRevision, operationId, "mako_draft_validate",
            new { draftId, expectedDraftRevision, sourceRevision, sampleId, targetKey, materialSlot, renderBackend },
            async (grant, canWrite) =>
            {
                if (string.IsNullOrWhiteSpace(draftId) || !grant.Drafts.ContainsKey(draftId))
                    return BackendOperationResult<JobResponse>.Rejected(NoDraft());
                var current = await projects.ReadAuthorDraftAsync(grant.Owner, draftId).ConfigureAwait(false);
                if (current.Error is { } failure) return BackendOperationResult<JobResponse>.Rejected(failure);
                if (current.Response!.DraftRevision != expectedDraftRevision || string.IsNullOrWhiteSpace(sourceRevision)
                    || current.Response.Configuration?.SourceRevision != sourceRevision)
                    return BackendOperationResult<JobResponse>.Rejected(new(BackendErrorCode.RevisionConflict,
                        "草稿或配置源码已变化，先读 status 并核对 configuration.sourceRevision。"));
                if (await LibraryHeadAsync(grant, expectedRevision, canWrite).ConfigureAwait(false) is { } conflict)
                    return BackendOperationResult<JobResponse>.Rejected(conflict);
                var result = await projects.StartAuthorValidationAsync(grant.Owner, draftId,
                    new(expectedDraftRevision, sampleId, targetKey, materialSlot, NewFrameMetadata(), renderBackend)).ConfigureAwait(false);
                if (result.Accepted) grant.TrackJob(result.Response!.JobId, "validation");
                return result;
            }, cancellationToken, JobForAgent);
}
