using System.ComponentModel;
using System.Globalization;
using System.Text.Json;
using MakoKaraGenerator.Backend.Contracts;
using ModelContextProtocol.Protocol;
using ModelContextProtocol.Server;

namespace MakoKaraGenerator.Backend.Server;

internal sealed partial class MakoTools
{
    [McpServerTool(Name = "mako_job_read", ReadOnly = true, OpenWorld = false)]
    [Description("只读本授权的任务。status 查询状态；result 取结果摘要与输出清单；diagnostics 分页读验证或导出诊断；preview 读导出预览 JPEG（可能暂缺）。content 按 offset 分块读取分析 JSON 或导出视频，多文件须传清单中的 fileName；report 分块读取完整验证或导出报告。")]
    public async Task<CallToolResult> JobRead(string bindingId, string jobId, CancellationToken cancellationToken,
        string view = "status", string? cursor = null, int limit = 20, long offset = 0, string? fileName = null)
    {
        var grant = Grant;
        if (!grants.Bound(grant, bindingId)) return Unbound();
        if (grant.JobKind(jobId) is not { } kind) return UnknownJob();
        if ((fileName is not null && (view != "content" || kind != "export")) ||
            (cursor is not null && view != "diagnostics") || (offset != 0 && view is not ("content" or "report")))
            return Invalid("请检查 fileName、cursor 或 offset 是否适用于当前视图。");
        string owner = grant.Owner;
        var current = projects.ReadJob(owner, jobId);
        if (current.Error is { } error) return Failure(error);
        var job = current.Response!;
        switch (view)
        {
            case "status":
                var status = JobForAgent(job);
                if (job.FailureReportRef is { } reference &&
                    projects.ReadExportResult(owner, jobId, redactAudioHandle: true).Response is { } bytes)
                {
                    status = status with { FailureReportRef = reference with
                        { SizeBytes = bytes.LongLength, Sha256 = WorkerProtocol.ComputeSha256(bytes) } };
                }
                return Output(new { job = status });
            case "diagnostics" when kind == "export":
                var export = projects.ReadExportDiagnostics(owner, jobId, cursor, limit, redactAudioHandle: true);
                return export.Error is { } e ? Failure(e) : Output(new { page = export.Response });
            case "diagnostics" when kind == "validation":
                var validation = projects.ReadValidationDiagnostics(owner, jobId, cursor, limit);
                return validation.Error is { } v ? Failure(v) : Output(new { page = validation.Response });
            case "preview" when kind == "export":
                return ExportPreview(owner, jobId);
            case "content" when kind == "export":
                var result = projects.AcquireExportRead(owner, jobId, fileName: fileName);
                if (result.Error is { } unavailable) return Failure(unavailable);
                using (var lease = result.Response!)
                    return await ReadChunkAsync(lease.Stream, lease.Artifact.SizeBytes, lease.Artifact.ContentType,
                        lease.Artifact.Sha256, offset, cancellationToken).ConfigureAwait(false);
            case "content" when kind == "analysis":
                var analysis = projects.AcquireAnalysisRead(owner, jobId);
                if (analysis.Error is { } missing) return Failure(missing);
                using (var lease = analysis.Response!)
                    return await ReadChunkAsync(lease.Stream, lease.Reference.SizeBytes, "application/json",
                        lease.Reference.Sha256, offset, cancellationToken).ConfigureAwait(false);
            case "result" when kind == "analysis" && job.AnalysisResult is not null:
                return Output(new { report = job.AnalysisResult });
            case "result" when kind == "save" && job.State == "succeeded":
                return Output(new { report = new { job.SavedProjectRevision, job.CurrentProjectRevision, job.IsDirty } });
            case "result" or "report" when kind is "validation" or "export":
                return await JobReportAsync(owner, job, view, offset, cancellationToken).ConfigureAwait(false);
            default:
                return Invalid("请核对任务类型和视图，并先用 status 检查任务是否已有结果。");
        }
    }

    private CallToolResult ExportPreview(string owner, string jobId)
    {
        var response = projects.ReadExportPreview(owner, jobId);
        if (response.Error is { } error) return Failure(error);
        if (response.Response is not { } frame) return Output(new { available = false });
        var result = Output(new
        {
            available = true, frame.Sequence, frame.FrameIndex, frame.Width, frame.Height,
            timeUs = frame.TimeUs.ToString(CultureInfo.InvariantCulture),
        });
        result.Content.Add(ImageContentBlock.FromBytes(frame.JpegBytes, "image/jpeg"));
        return result;
    }

    private async Task<CallToolResult> JobReportAsync(string owner, JobResponse job, string view,
        long offset, CancellationToken token)
    {
        if (job.ValidationResult is null && job.ExportResult is null && job.FailureReportRef is null)
            return Invalid("当前任务尚无报告，请先用 status 核对终态。");
        var result = job.Kind == "validation"
            ? projects.ReadValidationResult(owner, job.JobId)
            : projects.ReadExportResult(owner, job.JobId, redactAudioHandle: true);
        if (result.Error is { } error) return Failure(error);
        byte[] bytes = result.Response!;
        if (view == "report")
        {
            using var stream = new MemoryStream(bytes, writable: false);
            return await ReadChunkAsync(stream, bytes.Length, "application/json", WorkerProtocol.ComputeSha256(bytes),
                offset, token).ConfigureAwait(false);
        }

        // Reports can contain thousands of diagnostics. Keep the file inventory accessible
        // without expanding the full report in the model's context.
        using var document = JsonDocument.Parse(bytes);
        var report = document.RootElement.EnumerateObject()
            .Where(p => p.Name is not ("diagnostics" or "issues" or "fallbackDiagnostics"))
            .ToDictionary(p => p.Name, p => p.Value, StringComparer.Ordinal);
        int Count(string key) => document.RootElement.TryGetProperty(key, out var values) && values.ValueKind == JsonValueKind.Array
            ? values.GetArrayLength() : 0;
        return Output(new { report, diagnosticCount = Count("diagnostics"), issueCount = Count("issues"),
            fallbackDiagnosticCount = Count("fallbackDiagnostics") });
    }
}
