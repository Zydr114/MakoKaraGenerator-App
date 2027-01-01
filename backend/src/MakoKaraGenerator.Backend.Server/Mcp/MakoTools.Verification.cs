using System.Collections.Concurrent;
using System.ComponentModel;
using System.Globalization;
using MakoKaraGenerator.Backend.Contracts;
using ModelContextProtocol.Protocol;
using ModelContextProtocol.Server;

namespace MakoKaraGenerator.Backend.Server;

internal sealed partial class McpGrant
{
    public ConcurrentDictionary<string, byte> ValidationJobs { get; } = new(StringComparer.Ordinal);
}

internal sealed partial class MakoTools
{
    [McpServerTool(Name = "mako_frame", ReadOnly = true, OpenWorld = false)]
    [Description("从当前工程的指定修订读取一帧图像、几何和诊断。timeUs 为十进制微秒字符串。相同时点可在多次修改间比较。")]
    public async Task<CallToolResult> Frame(string bindingId, string expectedRevision, string timeUs,
        CancellationToken cancellationToken, int width = 640, int height = 360, string? renderBackend = null, bool transparent = false)
    {
        var grant = Grant;
        if (!grants.Bound(grant, bindingId)) return Unbound();
        if (!long.TryParse(timeUs, NumberStyles.None, CultureInfo.InvariantCulture, out long time) ||
            time.ToString(CultureInfo.InvariantCulture) != timeUs || width is < 1 or > 1920 || height is < 1 or > 1920)
            return Invalid("请指定非负微秒时间和 1 至 1920 像素的预览宽高。");
        var preview = accessor.HttpContext!.RequestServices.GetRequiredService<PreviewBackendService>();
        var opened = await preview.CreateAsync(grant.Owner, new(new("project", grant.Project, expectedRevision), new(width, height),
            transparent ? PreviewAlphaMode.Straight : PreviewAlphaMode.Opaque,
            Metadata: NewFrameMetadata(), RenderBackend: renderBackend)).ConfigureAwait(false);
        if (opened.Error is { } error) return Failure(error);
        return await ReadMcpFrameAsync(grant.Owner, opened.Response!, timeUs, cancellationToken).ConfigureAwait(false);
    }

    [McpServerTool(Name = "mako_validate", Destructive = false, Idempotent = true, OpenWorld = false)]
    [Description("在当前制作轮对工程执行普通与透明输出验证，返回 jobId，随后调用 mako_validation_read。renderBackend 可指定 gpu 或 cpu。")]
    public Task<CallToolResult> Validate(string bindingId, string roundId, string operationId, string expectedRevision,
        CancellationToken cancellationToken, int framesPerOutput = 3, string? renderBackend = null) =>
        Write(bindingId, operationId, "validate", roundId, async (grant, metadata, retry, canWrite) =>
        {
            if (grant.Round is not { } round || round.RoundId != roundId || !canWrite())
                return Failure(new(BackendErrorCode.SessionConflict, "请核对当前制作轮。"));
            if (!retry && expectedRevision != round.HeadRevision)
                return Failure(new(BackendErrorCode.RevisionConflict, "请核对当前修订。"));
            var job = await projects.StartValidationAsync(grant.Owner, grant.Project,
                new(expectedRevision, framesPerOutput, metadata, renderBackend)).ConfigureAwait(false);
            if (job.Error is { } error) return Failure(error);
            grant.ValidationJobs.TryAdd(job.Response!.JobId, 0);
            return Output(job.Response);
        }, cancellationToken);

    [McpServerTool(Name = "mako_validation_read", ReadOnly = true, OpenWorld = false)]
    [Description("查询本连接创建的验证任务，返回验证结果、进度和诊断。可按 nextCursor 读取后续诊断。")]
    public CallToolResult ValidationRead(string bindingId, string jobId, string? cursor = null, int limit = 20)
    {
        var grant = Grant;
        if (!grants.Bound(grant, bindingId)) return Unbound();
        if (string.IsNullOrEmpty(jobId) || !grant.ValidationJobs.ContainsKey(jobId))
            return Failure(new(BackendErrorCode.JobNotFound, "当前绑定没有此验证任务。"));
        var result = projects.ReadJob(grant.Owner, jobId);
        if (result.Error is { } error) return Failure(error);
        var job = result.Response!;
        if (job.ValidationResult is null) return Output(new { job });
        var page = projects.ReadValidationDiagnostics(grant.Owner, jobId, cursor, limit);
        return page.Error is { } problem ? Failure(problem) : Output(new { job, page = page.Response });
    }
}
