using MakoKaraGenerator.Media;
using System.Globalization;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Backend.Hosting;

namespace MakoKaraGenerator.Backend.Server;

internal static partial class ServerEndpoints
{
    private static readonly string[] EnabledExportCapabilities = ["project-sessions.export-jobs", "jobs.export-result", "jobs.export-content", "jobs.export-diagnostics", "jobs.export-preview"];
    private static void ConfigureExportEndpoints(WebApplication app)
    {
        app.MapGet("/api/v1/export-capabilities", (ProjectSessionRegistry registry) => Results.Json(registry.ExportCapabilities));
        app.MapPost("/api/v1/project-sessions/{id}/export-jobs", ExportAsync);
        app.MapGet("/api/v1/jobs/{id}/export-result", (string id, HttpRequest request, ProjectSessionRegistry registry) =>
            ValidationReportResult(registry.ReadExportResult(Client(request), id)));
        app.MapMethods("/api/v1/jobs/{id}/export-content", ["GET", "HEAD"],
            (string id, HttpRequest request, HttpResponse response, ProjectSessionRegistry registry) => ReadExportAsync(id, request, response, registry, false));
        app.MapMethods("/api/v1/jobs/{id}/export-files/{fileName}", ["GET", "HEAD"],
            (string id, string fileName, HttpRequest request, HttpResponse response, ProjectSessionRegistry registry) =>
                ReadExportAsync(id, request, response, registry, false, fileName));
        app.MapGet("/api/v1/jobs/{id}/export-diagnostics", ExportDiagnostics);
        app.MapGet("/api/v1/jobs/{id}/export-preview", ReadExportPreviewAsync);
    }
    private static async Task<IResult> ExportAsync(string id, HttpRequest request, ProjectSessionRegistry registry, AcceptedOperationTracker tracker)
    {
        (ExportJobRequest? input, IResult? error) = await ReadJsonAsync<ExportJobRequest>(request);
        if (error is not null) return error;
        string client = Client(request);
        return Result(await tracker.RunAsync(() => registry.StartExportAsync(client, id, input!, CancellationToken.None)), 202);
    }
    private static IResult ExportDiagnostics(string id, HttpRequest request, ProjectSessionRegistry registry)
    {
        if (!TryReadDiagnosticsPage(request, out int? limit, out IResult? error)) return error!;
        return Result(registry.ReadExportDiagnostics(Client(request), id, request.Query["cursor"].FirstOrDefault(), limit));
    }
    private static Task ReadExportPreviewAsync(string id, HttpContext context, ProjectSessionRegistry registry)
    {
        var preview = registry.ReadExportPreview(Client(context.Request), id);
        if (preview.Error is { } error) return WriteError(context, error, StatusCode(error.Code));
        var headers = context.Response.Headers;
        headers.CacheControl = "no-store";
        if (preview.Response is not { } frame) return Results.NoContent().ExecuteAsync(context);
        headers["X-Mako-Preview-Seq"] = frame.Sequence.ToString(CultureInfo.InvariantCulture);
        headers["X-Mako-Frame-Index"] = frame.FrameIndex.ToString(CultureInfo.InvariantCulture);
        headers["X-Mako-Time-Us"] = frame.TimeUs.ToString(CultureInfo.InvariantCulture);
        headers.AccessControlExposeHeaders = "X-Mako-Preview-Seq, X-Mako-Frame-Index, X-Mako-Time-Us";
        return Results.Bytes(frame.JpegBytes, "image/jpeg").ExecuteAsync(context);
    }
    private static async Task ReadExportAsync(string id, HttpRequest request, HttpResponse response, ProjectSessionRegistry registry, bool recovered, string? fileName = null)
    {
        BackendOperationResult<BackendExportReadLease> acquired = registry.AcquireExportRead(Client(request), id, recovered, fileName);
        if (!acquired.Accepted) { await WriteError(request.HttpContext, acquired.Error!, StatusCode(acquired.Error!.Code)); return; }
        using BackendExportReadLease lease = acquired.Response!;
        if (lease.Stream.Length != lease.Artifact.SizeBytes)
        { await WriteError(request.HttpContext, new(BackendErrorCode.TaskExecutionFailed, "已登记成片长度校验失败。"), 500); return; }
        string extension = lease.Artifact.ContentType == "application/zip" ? ".zip" : ExportProfile.ExtensionForContentType(lease.Artifact.ContentType);
        response.Headers.ContentDisposition = "attachment; filename=\"" + (fileName ?? "MakoKara-" + id[4..] + extension) + "\"";
        await ReadImmutableContentAsync(request, response, lease.Stream, lease.Artifact.SizeBytes, lease.Artifact.ContentType, lease.Artifact.Sha256, "Content-Disposition");
    }
}
