using System.Text.Json.Serialization;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Backend.Hosting;

namespace MakoKaraGenerator.Backend.Server;

internal static partial class ServerEndpoints
{
    private const string DesktopProjectGrantsPath = "/internal/desktop/project-grants";

    private sealed record DesktopProjectGrantRequest(
        [property: JsonRequired] string ClientId,
        [property: JsonRequired] string ConsumerId,
        [property: JsonRequired] string Path,
        [property: JsonRequired] string Access);

    private static void ConfigurePersistenceEndpoints(WebApplication app)
    {
        app.MapGet("/api/v1/file-roots", () => Results.Json(new { rootGrantIds = ResolveRoots().Keys.Order(StringComparer.Ordinal).ToArray(), protocolVersion = BackendProtocol.Version }));
        app.MapPost("/api/v1/file-handles", FileHandleAsync);
        app.MapPost(DesktopProjectGrantsPath, DesktopProjectGrantAsync);
        app.MapGet("/api/v1/recent-projects", (HttpRequest request, ProjectSessionRegistry registry) =>
            Results.Json(registry.ReadRecentProjects(Client(request))));
        app.MapPost("/api/v1/recent-projects/{entryId}/open-grant", RecentProjectOpenGrantAsync);
        app.MapDelete("/api/v1/recent-projects/{entryId}", (string entryId, HttpRequest request, ProjectSessionRegistry registry) =>
            Results.Json(registry.RemoveRecentProject(Client(request), entryId)));
        app.MapDelete("/api/v1/recent-projects", (HttpRequest request, ProjectSessionRegistry registry) =>
            Results.Json(registry.ClearRecentProjects(Client(request))));
        app.MapPost("/api/v1/project-sessions/open-jobs", OpenAsync);
        app.MapPost("/api/v1/project-sessions/recover-jobs", RecoverAsync);
        app.MapPost("/api/v1/project-sessions/{id}/save-jobs", SaveAsync);
        app.MapPost("/api/v1/project-sessions/{id}/close", CloseAsync);
        app.MapGet("/api/v1/jobs/{id}", ReadJob);
        app.MapPost("/api/v1/jobs/{id}/cancel", CancelAsync);
        app.MapGet("/api/v1/recovery-candidates", (HttpRequest request, ProjectSessionRegistry registry) =>
            Results.Json(new { candidates = registry.ReadRecoveryCandidates(Client(request)), protocolVersion = BackendProtocol.Version }));
    }

    private static async Task<IResult> DesktopProjectGrantAsync(HttpRequest request, ProjectSessionRegistry registry,
        AcceptedOperationTracker tracker)
    {
        var identity = request.HttpContext.RequestServices.GetService<DesktopConsumerIdentity>();
        var secretHeader = request.Headers["X-Mako-Desktop-Secret"];
        if (identity is null || secretHeader.Count != 1)
            return Error(new(BackendErrorCode.UnauthorizedClient, "桌面端身份验证失败。"));
        if (!request.HasJsonContentType())
            return Error(new(BackendErrorCode.InvalidRequest, "请提供 JSON 格式的工程路径授权请求。"));
        (DesktopProjectGrantRequest? input, IResult? error) = await ReadStrictJsonAsync<DesktopProjectGrantRequest>(request);
        if (error is not null) return error;
        if (!identity.Authenticate(input!.ConsumerId, secretHeader[0]))
            return Error(new(BackendErrorCode.UnauthorizedClient, "桌面端身份验证失败。"));
        if (string.IsNullOrWhiteSpace(input.ClientId))
            return Error(new(BackendErrorCode.InvalidRequest, "请提供客户端标识。", "clientId"));

        if (input.Access == "mcpImport")
        {
            var selected = request.HttpContext.RequestServices.GetRequiredService<McpGrants>()
                .SelectImportDirectory(input.ClientId, input.Path);
            return selected.Error is { } denied
                ? Error(denied, denied.Code == BackendErrorCode.UnauthorizedClient ? 403 : 400)
                : Result(selected, 201);
        }
        BackendOperationResult<ProjectPathGrantResponse> result = await tracker.RunAsync(() =>
            Task.FromResult(registry.CreateDesktopProjectGrant(input.ClientId, input.Path, input.Access)));
        return result.Error is { } failure
            ? Error(failure, failure.Code == BackendErrorCode.UnauthorizedClient ? 403 : 400)
            : Result(result, 201);
    }

    private static async Task<IResult> RecentProjectOpenGrantAsync(string entryId, HttpRequest request,
        ProjectSessionRegistry registry, AcceptedOperationTracker tracker)
    {
        (RecentProjectOpenGrantRequest? input, IResult? error) = await ReadStrictJsonAsync<RecentProjectOpenGrantRequest>(request);
        if (error is not null) return error;
        string client = Client(request);
        return Result(await tracker.RunAsync(() => registry.CreateRecentProjectGrantAsync(client, entryId, input!)), 201);
    }

    private static async Task<IResult> FileHandleAsync(HttpRequest request, ProjectSessionRegistry registry, AcceptedOperationTracker tracker)
    {
        (FileHandleRequest? input, IResult? error) = await ReadJsonAsync<FileHandleRequest>(request);
        if (error is not null) return error;
        string client = Client(request);
        return Result(await tracker.RunAsync(() => registry.CreateFileHandleAsync(client, input!)), 201);
    }
    private static async Task<IResult> OpenAsync(HttpRequest request, ProjectSessionRegistry registry, AcceptedOperationTracker tracker)
    {
        (OpenProjectSessionRequest? input, IResult? error) = await ReadJsonAsync<OpenProjectSessionRequest>(request);
        if (error is not null) return error;
        string client = Client(request);
        return Result(await tracker.RunAsync(() => registry.StartOpenAsync(client, input!)), 202);
    }
    private static async Task<IResult> RecoverAsync(HttpRequest request, ProjectSessionRegistry registry, AcceptedOperationTracker tracker)
    {
        (RecoverProjectSessionRequest? input, IResult? error) = await ReadJsonAsync<RecoverProjectSessionRequest>(request);
        if (error is not null) return error;
        string client = Client(request);
        return Result(await tracker.RunAsync(() => registry.StartRecoverAsync(client, input!)), 202);
    }
    private static async Task<IResult> SaveAsync(string id, HttpRequest request, ProjectSessionRegistry registry, AcceptedOperationTracker tracker)
    {
        (SaveProjectRequest? input, IResult? error) = await ReadJsonAsync<SaveProjectRequest>(request);
        if (error is not null) return error;
        string client = Client(request);
        return Result(await tracker.RunAsync(() => registry.StartSaveAsync(client, id, input!)), 202);
    }
    private static async Task<IResult> CloseAsync(string id, HttpRequest request, ProjectSessionRegistry registry, AcceptedOperationTracker tracker)
    {
        (CloseProjectRequest? input, IResult? error) = await ReadJsonAsync<CloseProjectRequest>(request);
        if (error is not null) return error;
        string client = Client(request);
        return Result(await tracker.RunAsync(() => registry.StartCloseAsync(client, id, input!)), 202);
    }
    private static IResult ReadJob(string id, HttpRequest request, ProjectSessionRegistry registry) => Result(registry.ReadJob(Client(request), id));
    private static async Task<IResult> CancelAsync(string id, HttpRequest request, ProjectSessionRegistry registry, AcceptedOperationTracker tracker)
    {
        (RequestMetadataDto? input, IResult? error) = await ReadJsonAsync<RequestMetadataDto>(request);
        if (error is not null) return error;
        string client = Client(request);
        // The Hosting registry owns the receipt. Keep the accepted cancellation alive
        // after a client disconnects just like every other mutating endpoint.
        return Result(await tracker.RunAsync(() => registry.CancelJobAsync(client, id, input, CancellationToken.None)));
    }
}
