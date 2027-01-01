using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Serialization;
using MakoKaraGenerator.Application;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Backend.Hosting;
using MakoKaraGenerator.Backend.Rendering.Skia;
using MakoKaraGenerator.Core.Persistence;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.TestSupport;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Hosting.Server.Features;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;

namespace MakoKaraGenerator.Backend.Server.Tests;

public sealed class RecentProjectsTransportTests
{
    private const string RecentProjectsPath = "/api/v1/recent-projects";
    private const string DesktopGrantsPath = "/internal/desktop/project-grants";
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web)
    { Converters = { new JsonStringEnumConverter(JsonNamingPolicy.CamelCase) } };

    [Fact]
    public async Task 桌面路径授权与最近工程管理可通过真实HTTP完成()
    {
        using TemporaryDirectory directory = new();
        string firstPath = directory.FilePath("first.mkgproj");
        string secondPath = directory.FilePath("second.mkgproj");
        ProjectStore.SaveArchive(ProjectWorkspace.CreateNew("First project").Project, firstPath);
        ProjectStore.SaveArchive(ProjectWorkspace.CreateNew("Second project").Project, secondPath);

        ResourceStore resources = new(new() { ResourceRoot = directory.FilePath("resources") });
        using LoopbackSecurity security = new(directory.FilePath("resources"));
        ClientRegistry clients = new("recent-projects-http", security.BootstrapToken);
        ClientRegistrationResponse client = clients.Register(security.BootstrapToken, new()).Response!;
        await using ProjectSessionRegistry projects = new(clients.HostInstanceId, resources, NewProjectPreparationService.CreateDefault(), clients: clients);
        projects.ConfigurePersistence(new() { StateRoot = directory.FilePath("state") });
        PreviewFrameHandleStore frames = new();
        PreviewDiagnosticsStore diagnostics = new();
        BackendPreviewSessionRegistry sessions = new(frames, diagnostics, new SkiaBackendPreviewPngEncoder());
        PreviewRuntimeInfoResponse runtime = new(false, "disabled", "static-lyrics-scene-v1", "worker-process", 1280, 720,
            8 * 1024 * 1024, new(BackendErrorCode.PreviewUnavailable, "测试未配置预览Worker。"));
        await using PreviewBackendService previews = new(projects, sessions, resources, clients, null, runtime);
        string consumerId = Guid.NewGuid().ToString("N");
        string secret = new('a', 64);

        WebApplicationBuilder builder = WebApplication.CreateBuilder();
        builder.Logging.ClearProviders();
        builder.WebHost.UseUrls("http://127.0.0.1:0");
        builder.Services.ConfigureHttpJsonOptions(options =>
            options.SerializerOptions.Converters.Add(new JsonStringEnumConverter(JsonNamingPolicy.CamelCase)));
        builder.Services.AddSingleton(resources);
        builder.Services.AddSingleton(clients);
        builder.Services.AddSingleton(projects);
        builder.Services.AddSingleton(security);
        builder.Services.AddSingleton(previews);
        builder.Services.AddSingleton(new AcceptedOperationTracker());
        builder.Services.AddSingleton<UploadPreparationLimits>();
        builder.Services.AddSingleton(frames);
        builder.Services.AddSingleton(diagnostics);
        builder.Services.AddSingleton(DesktopConsumerIdentity.Create(consumerId, secret, "123")!);
        ServerEndpoints.AddMakoMcp(builder.Services);
        await using WebApplication app = builder.Build();
        ServerEndpoints.Configure(app);
        await app.StartAsync();
        security.Started(app.Services, clients.HostInstanceId);
        string address = app.Services.GetRequiredService<IServer>().Features.Get<IServerAddressesFeature>()!.Addresses.Single();
        using HttpClient http = new() { BaseAddress = new(address), Timeout = TimeSpan.FromSeconds(10) };

        using HttpResponseMessage missing = await PostDesktopGrantAsync(http, client.ClientId, consumerId, firstPath, null);
        Assert.Equal(HttpStatusCode.Unauthorized, missing.StatusCode);
        using HttpResponseMessage wrong = await PostDesktopGrantAsync(http, client.ClientId, consumerId, firstPath, new string('b', 64));
        Assert.Equal(HttpStatusCode.Unauthorized, wrong.StatusCode);
        using HttpResponseMessage unknownClient = await PostDesktopGrantAsync(http, "unknown-client", consumerId, firstPath, secret);
        Assert.Equal(HttpStatusCode.Forbidden, unknownClient.StatusCode);
        ProjectPathGrantResponse firstGrant = await GrantDesktopPathAsync(firstPath);
        Assert.False(string.IsNullOrWhiteSpace(firstGrant.HandleId));
        Assert.Equal(firstPath, firstGrant.DisplayPath);
        Assert.True(firstGrant.Peek.Exists);
        Assert.Equal("archive", firstGrant.Peek.StorageKind);
        Assert.Equal(Project.CurrentSchemaVersion, firstGrant.Peek.ProjectSchemaVersion);
        Assert.Equal("compatible", firstGrant.Peek.Compatibility);

        http.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", client.AccessToken);
        http.DefaultRequestHeaders.Add("X-Mako-Client-Id", client.ClientId);
        Assert.Empty((await http.GetFromJsonAsync<RecentProjectsResponse>(RecentProjectsPath, Json))!.Entries);
        await OpenAsync(http, firstGrant.HandleId, client.HostInstanceId);
        ProjectPathGrantResponse secondGrant = await GrantDesktopPathAsync(secondPath);
        await OpenAsync(http, secondGrant.HandleId, client.HostInstanceId);

        RecentProjectsResponse recent = (await http.GetFromJsonAsync<RecentProjectsResponse>(RecentProjectsPath, Json))!;
        Assert.Equal(2, recent.Entries.Length);
        RecentProjectEntryDto first = Assert.Single(recent.Entries, entry => entry.DisplayPath == firstPath);
        RecentProjectEntryDto second = Assert.Single(recent.Entries, entry => entry.DisplayPath == secondPath);
        Assert.Equal("First project", first.Name);
        Assert.Equal(firstGrant.Peek, first.Peek);
        string entryPath = $"{RecentProjectsPath}/{first.EntryId}";
        RecentProjectOpenGrantRequest request = new("read", Metadata(client.HostInstanceId));
        using HttpResponseMessage grantResponse = await http.PostAsJsonAsync(entryPath + "/open-grant", request, Json);
        Assert.Equal(HttpStatusCode.Created, grantResponse.StatusCode);
        ProjectPathGrantResponse recentGrant = (await grantResponse.Content.ReadFromJsonAsync<ProjectPathGrantResponse>(Json))!;
        Assert.False(recentGrant.CanWrite);
        Assert.Equal(firstPath, recentGrant.DisplayPath);
        Assert.Equal(first.Peek, recentGrant.Peek);
        await OpenAsync(http, recentGrant.HandleId, client.HostInstanceId);

        using HttpResponseMessage removed = await http.DeleteAsync(entryPath);
        Assert.Equal(HttpStatusCode.OK, removed.StatusCode);
        Assert.Equal(second.EntryId, Assert.Single((await removed.Content.ReadFromJsonAsync<RecentProjectsResponse>(Json))!.Entries).EntryId);
        using HttpResponseMessage removedGrant = await http.PostAsJsonAsync(entryPath + "/open-grant",
            request with { Metadata = Metadata(client.HostInstanceId) }, Json);
        Assert.Equal(HttpStatusCode.NotFound, removedGrant.StatusCode);
        using HttpResponseMessage cleared = await http.DeleteAsync(RecentProjectsPath);
        Assert.Equal(HttpStatusCode.OK, cleared.StatusCode);
        Assert.Empty((await cleared.Content.ReadFromJsonAsync<RecentProjectsResponse>(Json))!.Entries);
        Assert.Empty((await http.GetFromJsonAsync<RecentProjectsResponse>(RecentProjectsPath, Json))!.Entries);
        await app.StopAsync();

        async Task<ProjectPathGrantResponse> GrantDesktopPathAsync(string path)
        {
            using HttpResponseMessage response = await PostDesktopGrantAsync(http, client.ClientId, consumerId, path, secret);
            Assert.Equal(HttpStatusCode.Created, response.StatusCode);
            return (await response.Content.ReadFromJsonAsync<ProjectPathGrantResponse>(Json))!;
        }
    }

    private static async Task<HttpResponseMessage> PostDesktopGrantAsync(HttpClient http, string clientId,
        string consumerId, string path, string? secret)
    {
        using HttpRequestMessage request = new(HttpMethod.Post, DesktopGrantsPath)
        {
            Content = JsonContent.Create(new { clientId, consumerId, path, access = "read" }),
        };
        if (secret is not null) request.Headers.Add("X-Mako-Desktop-Secret", secret);
        return await http.SendAsync(request);
    }

    private static async Task OpenAsync(HttpClient http, string handleId, string hostInstanceId)
    {
        OpenProjectSessionRequest request = new(handleId, "read", Metadata(hostInstanceId));
        using HttpResponseMessage response = await http.PostAsJsonAsync("/api/v1/project-sessions/open-jobs", request, Json);
        Assert.Equal(HttpStatusCode.Accepted, response.StatusCode);
        string jobId = (await response.Content.ReadFromJsonAsync<JobResponse>(Json))!.JobId;
        using CancellationTokenSource timeout = new(TimeSpan.FromSeconds(8));
        while (true)
        {
            JobResponse job = (await http.GetFromJsonAsync<JobResponse>($"/api/v1/jobs/{jobId}", Json, timeout.Token))!;
            if (job.State is "succeeded" or "failed" or "cancelled")
            {
                Assert.Equal("succeeded", job.State);
                return;
            }
            await Task.Delay(10, timeout.Token);
        }
    }

    private static RequestMetadataDto Metadata(string hostInstanceId) =>
        new(Guid.NewGuid().ToString("N"), hostInstanceId, DateTimeOffset.UtcNow.AddMinutes(1));
}
