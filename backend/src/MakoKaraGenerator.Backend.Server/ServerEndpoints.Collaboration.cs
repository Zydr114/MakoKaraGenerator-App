using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Backend.Hosting;

namespace MakoKaraGenerator.Backend.Server;

internal static partial class ServerEndpoints
{
    private static void ConfigureCollaboration(WebApplication app)
    {
        app.MapGet("/api/v1/project-sessions/{id}/collaboration", GetCollaborationAsync);
        app.MapPost("/api/v1/project-sessions/{id}/collaboration", ChangeReviewAsync);
        app.MapGet("/api/v1/project-sessions/{id}/collaboration/media/{artifactId}", ReviewContentAsync);
        app.MapGet("/api/v1/project-sessions/{id}/collaboration/previews/{artifactId}/frames/{frameIndex}", ReviewPreviewFrameAsync);
    }

    private static async Task<IResult> GetCollaborationAsync(string id, HttpRequest request, McpReviews reviews)
    {
        if (request.Query.Count != 0) return InvalidMcpQuery();
        return await reviews.OpenAsync(Client(request), id).ConfigureAwait(false) is { } session
            ? Results.Json(session.Snapshot()) : Error(ProjectSessionRegistry.MissingSessionError(id));
    }

    private static async Task<IResult> ChangeReviewAsync(string id, HttpRequest request, McpReviews reviews,
        ProjectSessionRegistry projects, McpGrants grants, AcceptedOperationTracker tracker)
    {
        if (request.Query.Count != 0) return InvalidMcpQuery();
        var (input, problem) = await ReadStrictJsonAsync<ReviewChangeRequest>(request);
        if (problem is not null) return problem;
        if (input?.Metadata is null) return Error(new(BackendErrorCode.InvalidRequest, "需要完整请求回执。"));
        string owner = Client(request);
        // Store only the revision in the receipt. The full history may exceed the 64 KiB receipt budget.
        var receipt = await tracker.RunAsync(() => projects.Receipts.ExecuteAsync(owner, input.Metadata,
            "POST /api/v1/project-sessions/" + id + "/collaboration", input, async () =>
            {
                var session = await reviews.OpenAsync(owner, id).ConfigureAwait(false);
                if (session is null) return BackendOperationResult<string>.Rejected(ProjectSessionRegistry.MissingSessionError(id));
                if (input.Action == "start")
                    return await session.Journal.StartByUserAsync(owner, id, session.Revision, input, projects, grants).ConfigureAwait(false);
                return session.Journal.Decide(input, session.Revision);
            }));
        if (receipt.Error is { } error) return Error(error);
        return await GetCollaborationAsync(id, request, reviews);
    }

    private static async Task ReviewContentAsync(string id, string artifactId, HttpContext context, McpReviews reviews,
        ProjectSessionRegistry projects)
    {
        if (context.Request.Query.Count != 0)
        {
            await WriteError(context, new(BackendErrorCode.InvalidRequest, "审片媒体不接受查询参数。"), 400);
            return;
        }
        var session = await reviews.OpenAsync(Client(context.Request), id);
        if (session?.Journal.Artifact(artifactId) is not { } artifact)
        {
            await WriteError(context, new(BackendErrorCode.ResourceNotFound, "找不到此工程的成片。"), 404);
            return;
        }
        await ReadReviewMediaAsync(context, projects, artifact);
    }

    private static async Task<IResult> ReviewPreviewFrameAsync(string id, string artifactId, int frameIndex,
        HttpContext context, McpReviews reviews, PreviewBackendService previews)
    {
        if (context.Request.Query.Count != 0) return InvalidMcpQuery();
        string owner = Client(context.Request);
        var session = await reviews.OpenAsync(owner, id).ConfigureAwait(false);
        if (session?.Journal.Preview(artifactId) is not { } preview)
            return Error(new(BackendErrorCode.ResourceNotFound, "找不到此工程的审片副本。"));
        var result = await previews.RenderReviewFrameAsync(owner, id, preview, frameIndex, context.RequestAborted).ConfigureAwait(false);
        if (result.Error is { } error) return Error(error);
        context.Response.Headers.CacheControl = "private, no-store";
        return Results.Bytes(result.Response!, "image/png");
    }
}
