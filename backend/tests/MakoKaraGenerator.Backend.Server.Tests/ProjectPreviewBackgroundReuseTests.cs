using System.Globalization;
using System.Net;
using System.Net.Http.Json;
using System.Reflection;
using MakoKaraGenerator.Application;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Backend.Hosting;
using MakoKaraGenerator.Backend.Rendering;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Rendering;
using SkiaSharp;

namespace MakoKaraGenerator.Backend.Server.Tests;

// Tests toggle process-wide MAKO_PREVIEW_FULL_INPUT; share the ProcessEnvironment collection.
[Collection("ProcessEnvironment")]
public sealed class ProjectPreviewBackgroundReuseTests : PreviewTransportTestBase
{
    [Fact]
    public async Task 静态预览同会话连续编辑复用暂存背景并在旧代释放后保持完好直到会话关闭()
    {
        RecordingImageRouteFactory image = new();
        await using Fixture f = await Fixture.Create(injectedFactory:
            new ProjectPreviewFrameSessionFactory(new PreviewRouteFactory(), image), imageProfile: true);
        byte[] bytes = CreatePngBytes(new SKColor(20, 120, 210, 255));
        ProjectSession project = await ImageProject(f, bytes, "reuse-static", package: true);
        string sourceBackgroundPath = (await project.CapturePreviewInputAsync(f.Client.ClientId, "0", f.Factory)).Input!.Snapshot.Background.Path!;

        PreviewSessionResponse preview = await CreateImagePreview(f, project);
        string firstPath = Assert.Single(image.FixedPaths);
        Assert.True(File.Exists(firstPath));
        Assert.Equal(BackgroundFit.Cover, image.Grants[^1].Fit);

        // 编辑 1：添加歌词行。
        string rev1 = await ExecuteProjectCommandAsync(f, project, "0", new AddLineCommandDto("primary", null));
        preview = await UpdatePreviewAsync(f, preview, project.ProjectSessionId, rev1, "0");
        Assert.Equal(2, image.FixedPaths.Count);
        Assert.Equal(firstPath, image.FixedPaths[^1]);

        // 编辑 2：修改 Fit 为 Contain。
        string rev2 = await ExecuteProjectCommandAsync(f, project, rev1, new SetBackgroundFitCommandDto("contain"));
        preview = await UpdatePreviewAsync(f, preview, project.ProjectSessionId, rev2, rev1);
        Assert.Equal(firstPath, image.FixedPaths[^1]);
        Assert.Equal(BackgroundFit.Contain, image.Grants[^1].Fit);

        // 编辑 3：删除原始源文件后继续歌词编辑与预览刷新（同会话复用已校验暂存副本，不破坏活跃预览）。
        File.Delete(sourceBackgroundPath);
        string rev3 = await ExecuteProjectCommandAsync(f, project, rev2, new AddLineCommandDto("primary", null));
        preview = await UpdatePreviewAsync(f, preview, project.ProjectSessionId, rev3, rev2);
        Assert.Equal(firstPath, image.FixedPaths[^1]);
        Assert.True(File.Exists(firstPath));

        await RequestRouteFrame(f, preview, 1);
        Assert.Equal(bytes, File.ReadAllBytes(firstPath));

        // 关闭预览会话后才删除暂存目录。
        using HttpResponseMessage closed = await f.Http.PostAsJsonAsync($"/api/v1/preview-sessions/{preview.PreviewId}/close",
            new ClosePreviewSessionRequest(preview.PreviewGeneration, rev3, f.Metadata()), Json);
        Assert.Equal(HttpStatusCode.OK, closed.StatusCode);
        Assert.False(File.Exists(firstPath));
        Assert.False(Directory.Exists(Path.GetDirectoryName(firstPath)!));
    }

    [Fact]
    public async Task 设置MAKO_PREVIEW_FULL_INPUT绕过开关时强制重新暂存背景()
    {
        RecordingImageRouteFactory image = new();
        await using Fixture f = await Fixture.Create(injectedFactory:
            new ProjectPreviewFrameSessionFactory(new PreviewRouteFactory(), image), imageProfile: true);
        ProjectSession project = await ImageProject(f, CreatePngBytes(), "reuse-bypass", package: false);
        PreviewSessionResponse preview = await CreateImagePreview(f, project);
        string firstPath = Assert.Single(image.FixedPaths);

        string? previous = Environment.GetEnvironmentVariable("MAKO_PREVIEW_FULL_INPUT");
        Environment.SetEnvironmentVariable("MAKO_PREVIEW_FULL_INPUT", "1");
        try
        {
            string rev1 = await ExecuteProjectCommandAsync(f, project, "0", new AddLineCommandDto("primary", null));
            preview = await UpdatePreviewAsync(f, preview, project.ProjectSessionId, rev1, "0");
            Assert.Equal(2, image.FixedPaths.Count);
            Assert.NotEqual(firstPath, image.FixedPaths[^1]);
            Assert.False(File.Exists(firstPath));
            Assert.True(File.Exists(image.FixedPaths[^1]));
        }
        finally
        {
            Environment.SetEnvironmentVariable("MAKO_PREVIEW_FULL_INPUT", previous);
        }
    }

    [Fact]
    public async Task 连续预览流同会话更新复用暂存背景并在关闭后清理()
    {
        RecordingImageRouteFactory image = new();
        await using Fixture f = await Fixture.Create(injectedFactory:
            new ProjectPreviewFrameSessionFactory(new PreviewRouteFactory(), image), imageProfile: true);
        const string consumer = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", secret = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
        string workerDll = WorkerBinaryLocator.LocateBackendWorkerDll();
        Assert.True(File.Exists(workerDll));
        f.Service.ConfigureGpuStreams(
            DesktopConsumerIdentity.Create(consumer, secret, Environment.ProcessId.ToString(CultureInfo.InvariantCulture)),
            new WorkerProcessOptions("dotnet", [workerDll], TimeSpan.FromSeconds(20)) { RenderBackend = "cpu", EnableGpuPreview = true });

        ProjectSession project = await ImageProject(f, CreatePngBytes(new SKColor(60, 180, 90, 255)), "reuse-gpu-stream", package: false);
        string client = f.Client.ClientId;

        var created = await f.Service.CreateGpuStreamAsync(client,
            new(new(64, 64), PreviewAlphaMode.Opaque, "cpu", consumer,
                Source: new("project", project.ProjectSessionId, "0"), Metadata: f.Metadata()));
        Assert.True(created.Accepted, created.Error?.Message);
        GpuPreviewStreamState stream = created.Response!;

        GpuPreviewStreamRegistry registry = (GpuPreviewStreamRegistry)typeof(PreviewBackendService)
            .GetField("_gpuStreams", BindingFlags.Instance | BindingFlags.NonPublic)!.GetValue(f.Service)!;
        BackendPreviewPinnedInput? basis1 = registry.ReadPreviewBasis(client, stream.StreamId, stream.StreamRevision);
        Assert.NotNull(basis1?.PreparedInput?.Grant);
        string firstStagedPath = basis1!.PreparedInput!.Grant!.FilePath;
        Assert.True(File.Exists(firstStagedPath));

        // 同会话歌词与 Fit 编辑，通过 ReplaceGpuStreamAsync -> ChangeGpuStreamAsync 更新连续流。
        string rev1 = await ExecuteProjectCommandAsync(f, project, "0", new AddLineCommandDto("primary", null));
        string rev2 = await ExecuteProjectCommandAsync(f, project, rev1, new SetBackgroundFitCommandDto("contain"));
        var replaced = await f.Service.ReplaceGpuStreamAsync(client, stream.StreamId,
            new(stream.StreamRevision, new("project", project.ProjectSessionId, rev2), f.Metadata()));
        Assert.True(replaced.Accepted, replaced.Error?.Message);
        GpuPreviewStreamState updated = replaced.Response!;

        BackendPreviewPinnedInput? basis2 = registry.ReadPreviewBasis(client, updated.StreamId, updated.StreamRevision);
        Assert.NotNull(basis2?.PreparedInput?.Grant);
        Assert.Equal(firstStagedPath, basis2!.PreparedInput!.Grant!.FilePath);
        Assert.Equal(BackgroundFit.Contain, basis2.PreparedInput.Grant.Fit);
        Assert.True(File.Exists(firstStagedPath));

        // 同会话 ResizeGpuStreamAsync 同样复用暂存背景。
        var resized = await f.Service.ResizeGpuStreamAsync(client, updated.StreamId,
            new(updated.StreamRevision, new(128, 72), f.Metadata()));
        Assert.True(resized.Accepted, resized.Error?.Message);
        GpuPreviewStreamState afterResize = resized.Response!;
        BackendPreviewPinnedInput? basis3 = registry.ReadPreviewBasis(client, afterResize.StreamId, afterResize.StreamRevision);
        Assert.NotNull(basis3?.PreparedInput?.Grant);
        Assert.Equal(firstStagedPath, basis3!.PreparedInput!.Grant!.FilePath);
        Assert.True(File.Exists(firstStagedPath));

        // 关闭连续流后清理共享暂存目录。
        var closed = await f.Service.CloseGpuStreamAsync(client, afterResize.StreamId, new(afterResize.StreamRevision, f.Metadata()));
        Assert.True(closed.Accepted, closed.Error?.Message);
        Assert.False(File.Exists(firstStagedPath));
        Assert.False(Directory.Exists(Path.GetDirectoryName(firstStagedPath)!));
    }

    private static async Task<string> ExecuteProjectCommandAsync(Fixture f, ProjectSession project, string expectedRevision, ProjectCommandDto command)
    {
        RequestMetadataDto metadata = f.Metadata();
        var result = await f.Projects.ExecuteCommandAsync(f.Client.ClientId, project.ProjectSessionId,
            new ProjectCommandRequest(expectedRevision, command, metadata.RequestId, metadata.HostInstanceId, metadata.ValidUntilUtc));
        Assert.True(result.Accepted, result.Error?.Message);
        return result.Response!.ProjectRevision;
    }

    private static async Task<PreviewSessionResponse> UpdatePreviewAsync(Fixture f, PreviewSessionResponse current,
        string projectSessionId, string newRevision, string expectedSourceRevision)
    {
        using HttpResponseMessage response = await f.Http.PutAsJsonAsync($"/api/v1/preview-sessions/{current.PreviewId}/input",
            new PreviewProjectInputRequest(current.PreviewGeneration, expectedSourceRevision,
                new("project", projectSessionId, newRevision), current.Size, current.AlphaMode, f.Metadata()), Json);
        Assert.True(response.StatusCode == HttpStatusCode.OK, await response.Content.ReadAsStringAsync());
        return (await response.Content.ReadFromJsonAsync<PreviewSessionResponse>(Json))!;
    }

    private static async Task<ProjectSession> ImageProject(Fixture f, byte[] bytes, string name, bool package)
    {
        string path = Path.Combine(f._directory.Path, name + ".png");
        await File.WriteAllBytesAsync(path, bytes);
        Project basis = package ? PackageProject() : ProjectWorkspace.CreateNew(name).Project;
        return await f.OpenNoAudioProject(basis with { Background = BackgroundSource.ForImage(path, BackgroundFit.Cover) }, name);
    }

    private static async Task<PreviewSessionResponse> CreateImagePreview(Fixture f, ProjectSession source)
    {
        using HttpResponseMessage response = await f.Http.PostAsJsonAsync("/api/v1/preview-sessions",
            new PreviewSessionRequest(new("project", source.ProjectSessionId, "0"), new(4, 4), Metadata: f.Metadata()), Json);
        Assert.True(response.StatusCode == HttpStatusCode.Created, await response.Content.ReadAsStringAsync());
        return (await response.Content.ReadFromJsonAsync<PreviewSessionResponse>(Json))!;
    }

    private static byte[] CreatePngBytes(SKColor? color = null)
    {
        using SKBitmap bitmap = new(8, 8);
        bitmap.Erase(color ?? new SKColor(30, 90, 180, 255));
        using SKImage image = SKImage.FromBitmap(bitmap);
        using SKData encoded = image.Encode(SKEncodedImageFormat.Png, 100);
        return encoded.ToArray();
    }

    private sealed class RecordingImageRouteFactory : IRenderFrameSessionFactory, IBackendPreviewProfileCapability,
        IBackendRuntimePreviewFactory
    {
        internal PreviewRouteFactory Render { get; } = new();
        internal List<string> FixedPaths { get; } = [];
        internal List<ProjectRuntimeBackgroundGrant> Grants { get; } = [];

        public ValueTask<BackendErrorResponse?> EnsureProfileAsync(string profile, CancellationToken cancellationToken = default)
            => ValueTask.FromResult<BackendErrorResponse?>(null);

        public IRenderFrameSessionFactory Bind(BackendPreparedProjectRuntimeInput input)
        {
            Assert.Equal(ProjectRuntimeInputWorkerContract.Profile, input.SourceProfile);
            var decoded = ProjectRuntimeInputCodec.Decode(input.SourceBytes);
            ProjectRuntimeBackgroundGrant grant = Assert.IsType<ProjectRuntimeBackgroundGrant>(input.Grant);
            Assert.Equal(grant, decoded.Grant);
            FixedPaths.Add(grant.FilePath);
            Grants.Add(grant);
            return new FixedImageFactory(this, input.Snapshot, grant.FilePath);
        }

        public ValueTask<IRenderFrameSession> CreateAsync(ProjectSnapshot snapshot, CancellationToken cancellationToken = default)
            => throw new InvalidOperationException("Image preview must bind its fixed input first.");

        private sealed class FixedImageFactory(RecordingImageRouteFactory owner, ProjectSnapshot source, string path) : IRenderFrameSessionFactory
        {
            public ValueTask<IRenderFrameSession> CreateAsync(ProjectSnapshot snapshot, CancellationToken cancellationToken = default)
            {
                Assert.Same(source, snapshot);
                Assert.True(File.Exists(path));
                return owner.Render.CreateAsync(snapshot, cancellationToken);
            }
        }
    }
}
