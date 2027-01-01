using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Backend.Hosting;
using ModelContextProtocol.AspNetCore;

namespace MakoKaraGenerator.Backend.Server;

internal static partial class ServerEndpoints
{
    internal static void AddMakoMcp(IServiceCollection services, TimeProvider? clock = null)
    {
        services.AddHttpContextAccessor();
        services.AddSingleton<McpReviews>();
        services.AddSingleton(static _ => new McpMarket());
        services.AddSingleton<McpListener>();
        services.AddSingleton(provider => new McpGrants(provider.GetRequiredService<ProjectSessionRegistry>(),
            provider.GetRequiredService<ClientRegistry>(), clock ?? TimeProvider.System, provider.GetRequiredService<McpListener>()));
        services.AddHostedService(provider => provider.GetRequiredService<McpGrants>());
        MakoMcpSkills.Register(services.AddMcpServer()
            .WithHttpTransport(options => options.SessionMode = HttpServerSessionMode.Stateless)
            .WithTools<MakoTools>());
    }

    private static void ConfigureMcpEndpoints(WebApplication app)
    {
        ConfigureCollaboration(app);
        app.MapGet("/api/v1/mcp/status", GetMcpStatus);
        app.MapPost("/api/v1/mcp/grants", CreateMcpGrantAsync);
        app.MapPost("/api/v1/mcp/grants/{id}/pause", PauseMcpGrantAsync);
        app.MapPost("/api/v1/mcp/grants/{id}/respond", RespondMcpGrantAsync);
        app.MapDelete("/api/v1/mcp/grants/{id}", RevokeMcpGrant);
    }

    // This pipeline is exclusive to the secondary listener. No GUI routes, bootstrap or CORS.
    internal static async Task ServeMcpAsync(HttpContext context, RequestDelegate next)
    {
        HttpRequest request = context.Request;
        context.Response.Headers.CacheControl = "no-store";
        context.Response.Headers.XContentTypeOptions = "nosniff";
        if (!context.RequestServices.GetRequiredService<LoopbackSecurity>().IsAllowed(context, out _, mcp: true))
        {
            context.Response.StatusCode = StatusCodes.Status403Forbidden;
            return;
        }
        if (request.Path.Value != "/mcp")
        {
            context.Response.StatusCode = StatusCodes.Status404NotFound;
            return;
        }
        if (request.QueryString.HasValue || request.Headers.ContainsKey("X-Mako-Client-Id"))
        {
            context.Response.StatusCode = StatusCodes.Status400BadRequest;
            return;
        }
        if (context.RequestServices.GetRequiredService<IHostApplicationLifetime>().ApplicationStopping.IsCancellationRequested)
        {
            context.Response.StatusCode = StatusCodes.Status503ServiceUnavailable;
            return;
        }
        var grants = context.RequestServices.GetRequiredService<McpGrants>();
        // Never fall back to another project's local grant when a credential was supplied.
        bool local = !request.Headers.ContainsKey("Authorization");
        if (local && (request.Headers.ContainsKey("Origin") || request.Headers.ContainsKey("Sec-Fetch-Site")))
        {
            context.Response.StatusCode = StatusCodes.Status403Forbidden;
            return;
        }
        using IDisposable? pin = grants.Authenticate(LoopbackSecurity.Bearer(request), local, out var grant);
        if (pin is null)
        {
            context.Response.Headers.WWWAuthenticate = "Bearer";
            context.Response.StatusCode = StatusCodes.Status401Unauthorized;
            return;
        }
        context.Features.Set(grant);
        await next(context).ConfigureAwait(false);
    }

    private static IResult GetMcpStatus(HttpRequest request, McpGrants grants) =>
        request.Query.Count == 0 ? Results.Json(grants.Status(Client(request))) : InvalidMcpQuery();

    private static async Task<IResult> RevokeMcpGrant(string id, HttpRequest request, McpGrants grants)
    {
        if (request.Query.Count != 0) return InvalidMcpQuery();
        string owner = Client(request);
        grants.Revoke(owner, id);
        await grants.CloseIfIdleAsync().ConfigureAwait(false);
        return Results.Json(grants.Status(owner));
    }

    private static IResult InvalidMcpQuery() => Error(new(BackendErrorCode.InvalidRequest, "授权接口不接受查询参数。", "query"));

    private static async Task<IResult> PauseMcpGrantAsync(string id, HttpRequest request, McpGrants grants, AcceptedOperationTracker accepted)
    {
        if (request.Query.Count != 0) return InvalidMcpQuery();
        var (input, error) = await ReadStrictJsonAsync<McpPauseRequest>(request);
        if (error is not null) return error;
        if (input!.Metadata is null) return Error(new(BackendErrorCode.InvalidRequest, "需要完整请求回执。"));
        string owner = Client(request);
        return Result(await accepted.RunAsync(() => grants.SetPausedAsync(owner, id, input)));
    }

    private static async Task<IResult> RespondMcpGrantAsync(string id, HttpRequest request, McpGrants grants, AcceptedOperationTracker accepted)
    {
        if (request.Query.Count != 0) return InvalidMcpQuery();
        var (input, error) = await ReadStrictJsonAsync<McpUserResponseRequest>(request);
        if (error is not null) return error;
        if (string.IsNullOrWhiteSpace(input!.PendingRequestId) || input.Metadata is null)
            return Error(new(BackendErrorCode.InvalidRequest, "需要待处理请求 ID 和完整回执。"));
        string owner = Client(request);
        return Result(await accepted.RunAsync(() => grants.RespondAsync(owner, id, input)));
    }

    private static async Task<IResult> CreateMcpGrantAsync(HttpRequest request, McpGrants grants, AcceptedOperationTracker accepted)
    {
        if (request.Query.Count != 0) return InvalidMcpQuery();
        var (input, error) = await ReadStrictJsonAsync<McpCreateGrantRequest>(request);
        if (error is not null) return error;
        if (string.IsNullOrWhiteSpace(input!.ProjectSessionId) || input.Metadata is null)
            return Error(new(BackendErrorCode.InvalidRequest, "需要当前工程和完整请求回执。"));
        string owner = Client(request);
        return Result(await accepted.RunAsync(() => grants.CreateAsync(owner, input)), 201);
    }
}
