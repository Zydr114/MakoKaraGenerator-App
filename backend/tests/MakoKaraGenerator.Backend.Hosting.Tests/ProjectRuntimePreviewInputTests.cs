using System.Globalization;
using MakoKaraGenerator.Application;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Backend.Rendering;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.TestSupport;
using SkiaSharp;

namespace MakoKaraGenerator.Backend.Hosting.Tests;

public sealed class ProjectRuntimePreviewInputTests
{
    [Fact]
    public async Task PreviewPackagesAreScopedToLiveProjectInputsAndImmutableClosure()
    {
        var package = PreviewPackage(1);
        using var workspace = ProjectWorkspace.Adopt(Project.Create("预览", new(), LyricsDocument.Create([])) with { Effects = new([package]) });
        ProjectSession session = new("project", "host", "client", workspace, "", 0, TimeProvider.System, new(), new("host", 100));
        try
        {
            async Task<BackendPreparedProjectRuntimeInput> Capture()
            {
                var captured = await session.CapturePreviewInputAsync("client", "0", new NeverFactory(), null, true);
                using var lease = captured.RuntimeInput!;
                var result = await lease.PrepareAsync();
                Assert.True(result.Accepted, result.Error?.Message);
                return result.Response!;
            }

            using var first = await Capture();
            string root = PackagePath(first);
            using var second = await Capture();
            Assert.Equal(root, PackagePath(second));
            Assert.True(first.SourceBytes.Span.SequenceEqual(second.SourceBytes.Span));
            first.Dispose();
            Assert.True(Directory.Exists(root));

            using var detached = BackendProjectRuntimeInputLease.CreateDetached(second.Snapshot);
            using var other = (await detached.PrepareAsync()).Response!;
            Assert.NotEqual(root, PackagePath(other));

            workspace.Replace(workspace.Project with { Effects = new([PreviewPackage(2)]) });
            using var changed = await Capture();
            Assert.NotEqual(root, PackagePath(changed));
            using (second.AcquireReference())
            {
                second.Dispose();
                Assert.True(Directory.Exists(root));
            }
            Assert.False(Directory.Exists(root));
            string current = PackagePath(changed);
            changed.Dispose();
            Assert.False(Directory.Exists(current));
            using var again = await Capture();
            Assert.NotEqual(current, PackagePath(again));
        }
        finally { session.DisposeResources(); }
    }

    [Fact]
    public async Task PreviewPackageDirectoriesStayIsolatedAcrossSessionsEvenWithTheSameProjectObject()
    {
        var source = Project.Create("isolated", new(), LyricsDocument.Create([])) with { Effects = new([PreviewPackage(1)]) };
        ProjectSession Session(string id) => new(id, "host", id, ProjectWorkspace.Adopt(source), "", 0,
            TimeProvider.System, new(), new("host", 100));
        var first = Session("first");
        var second = Session("second");
        try
        {
            var basis = await first.CapturePreviewInputAsync("first", "0", new NeverFactory(), null, true);
            using var firstLease = basis.RuntimeInput!;
            using var firstPrepared = (await firstLease.PrepareAsync()).Response!;
            var foreign = basis.Input! with { PreparedInput = firstPrepared };
            var rejected = await second.CapturePreviewInputAsync("first", "0", new NeverFactory(), null, true, foreign);
            Assert.Equal(BackendErrorCode.SessionNotFound, rejected.Error!.Code);
            Assert.Null(rejected.RuntimeInput);
            var captured = await second.CapturePreviewInputAsync("second", "0", new NeverFactory(), null, true, foreign);
            using var secondLease = captured.RuntimeInput!;
            Assert.Null(secondLease.PreviewBasis);
            using var other = (await secondLease.PrepareAsync()).Response!;
            string root = PackagePath(other);
            Assert.NotEqual(PackagePath(firstPrepared), root);
            firstPrepared.Dispose();
            Assert.True(Directory.Exists(root));
            other.Dispose();
            Assert.False(Directory.Exists(root));
        }
        finally
        {
            first.DisposeResources();
            second.DisposeResources();
        }
    }

    [Fact]
    public async Task PreviewPackageReuseRejectsModifiedFilesAndReleasesFailedBorrow()
    {
        var snapshot = ProjectSnapshot.FromProject(Project.Create("预览", new(), LyricsDocument.Create([])) with
            { Effects = new([PreviewPackage(1)]) });
        var cache = new PreviewPackageDirectoryCache();
        using var first = BackendProjectRuntimeInputLease.CreateDetached(snapshot);
        first.PreviewPackages = cache;
        using var prepared = (await first.PrepareAsync()).Response!;
        string directory = PackagePath(prepared);
        using var cancelled = new CancellationTokenSource();
        cancelled.Cancel();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() =>
            cache.TryAcquireAsync(snapshot.Effects.Packages, cancelled.Token).AsTask());
        string file = Path.Combine(directory, "preview.bin");
        if (!OperatingSystem.IsWindows()) File.SetUnixFileMode(file, UnixFileMode.UserRead | UnixFileMode.UserWrite);
        await File.WriteAllBytesAsync(file, new byte[] { 2, 2, 3 });
        using var second = BackendProjectRuntimeInputLease.CreateDetached(snapshot);
        second.PreviewPackages = cache;
        var result = await second.PrepareAsync();
        Assert.False(result.Accepted);
        Assert.True(Directory.Exists(directory));
        prepared.Dispose();
        Assert.False(Directory.Exists(directory));
    }

    private static string PackagePath(BackendPreparedProjectRuntimeInput input) =>
        Assert.Single(ProjectRuntimeInputCodec.ReadPackageGrants(input.SourceBytes)).DirectoryPath;

    private static EffectPackageContents PreviewPackage(byte revision)
    {
        var files = EffectPackageFixture.Files(revision);
        files.Add("fonts/probe.otf", PackageFontFixture.SingleFaceOpenType());
        var manifest = EffectPackageFixture.Manifest(files);
        manifest["files"]!.AsArray().Single(f => f!["path"]!.GetValue<string>() == "fonts/probe.otf")!["role"] = "font";
        return EffectPackageContents.Create(EffectPackageFixture.Bytes(manifest), EffectPackageFixture.Inputs(files), EffectPackageFixture.Profile);
    }

    [Theory]
    [InlineData(null, 12_000_000)]
    [InlineData(10_000_000L, 10_000_000)]
    public async Task 未设输出时长时仅字幕预览借用音频长度且编排测量与Worker一致(long? output, long expected)
    {
        var project = Project.Create("字幕", new() { OutputDurationUs = output }, LyricsDocument.Create([
            LyricLine.Create("line", "主歌词", new(1_000_000, 8_000_000), TimingStatus.Edited)]));
        var tree = project.LyricPresentation;
        static SceneContainerDefinition Block(string id, TextBlockTimeMode mode) => new()
        {
            Id = id, TextBlock = new()
            {
                Timing = new() { Mode = mode, EndOffsetUs = -100 },
                Rows = [new() { Id = "row", Spans = [new() { Id = "content", Text = id }] }],
            },
        };
        project = project with { LyricPresentation = tree with { Nodes = tree.Nodes
            .Add(Block("corner", TextBlockTimeMode.FullDuration)).Add(Block("credits", TextBlockTimeMode.AfterLastSung)) } };
        ProjectSession session = new("project", "host", "client", ProjectWorkspace.Adopt(project), "audio", 12_000_000,
            TimeProvider.System, new(), new("host", 100));
        var model = (await session.ReadOrchestrationAsync("0", default)).Response!;
        Assert.Equal(expected.ToString(CultureInfo.InvariantCulture), model.TextBlockTimingDefaults.FullDuration.EndUs);
        Assert.Equal(expected.ToString(CultureInfo.InvariantCulture), model.TextBlockTimingDefaults.AfterLastSung.EndUs);
        Assert.All(model.Nodes.Where(node => node.TextBlock is not null),
            node => Assert.Equal((expected - 100).ToString(CultureInfo.InvariantCulture), node.TextBlockRange!.EndUs));
        var captured = (await session.CapturePreviewInputAsync("client", "0", new NeverFactory())).Input!.Snapshot;
        var measurement = (await session.CaptureSceneMeasurementAsync("0", default)).Capture!;
        using var lease = measurement.RuntimeLease;
        Assert.Equal(captured, measurement.Snapshot);
        Assert.Equal(output, captured.Composition.OutputDurationUs);
        Assert.Equal(output, session.Workspace.Project.Composition.OutputDurationUs);
        Assert.Equal(0, session.ProjectRevision);
        var worker = ProjectSnapshotSourceProfile.Decode(ProjectSnapshotSourceProfile.Encode(captured));
        var scheduled = TextBlockSchedule.For(worker);
        Assert.Equal(new TextBlockRange(0, expected - 100, null), scheduled.Single(b => b.NodeId == "corner").Range);
        Assert.Equal(new TextBlockRange(8_000_000, expected - 100, null), scheduled.Single(b => b.NodeId == "credits").Range);
    }

    [Fact]
    public async Task 固定媒体预览会话在调用者归还输入后仍持有文件且关闭Worker后释放()
    {
        using TemporaryDirectory directory = new();
        var (project, prepared) = await Prepare(directory.Path);
        Assert.False(prepared.GraphPixelChecks); // 正式项目预览不为检查读回中间产物。
        string path = prepared.Grant!.FilePath;
        var factory = new WorkerPackageRenderFrameSessionFactory(Options());
        await using (var probe = new WorkerProcessProxy(Options()))
            Assert.Equal(ProjectRuntimeInputWorkerContract.Profile, (await probe.GetRuntimeInputCapabilitiesAsync(TimeSpan.FromSeconds(20))).RuntimeInputProfile);
        var bound = factory.Bind(prepared);
        await using var session = await bound.CreateAsync(prepared.Snapshot);
        prepared.Dispose();
        Assert.True(File.Exists(path));
        File.Delete(project.Workspace.Project.Background.Path!);
        foreach (bool transparent in new[] { false, true })
        {
            using var frame = await session.RenderAsync(RenderRequest.At(prepared.Snapshot, 0) with
            { Target = new() { PixelWidth = 64, PixelHeight = 36 }, TransparentBackground = transparent });
            Assert.Equal(64 * 36 * 4, frame.PixelMemory.Length);
            Assert.False(frame.DiagnosticSnapshot.HasError);
            if (!transparent) Assert.Contains(frame.PixelMemory.ToArray(), value => value != 0);
        }
        await session.DisposeAsync();
        Assert.False(File.Exists(path));
        await project.DrainPinnedInputReadsAsync();
    }

    [Fact]
    public async Task 候选测量在注册表闸门取得独立引用并跨预览关闭保留固定媒体()
    {
        using TemporaryDirectory directory = new();
        var (_, prepared) = await Prepare(directory.Path);
        string path = prepared.Grant!.FilePath;
        await using var registry = new BackendPreviewSessionRegistry(new(), new(), new NeverEncoder());
        BackendPreviewPinnedInput input = new(new("editCandidate", "project", "candidate-fixed"), prepared.Snapshot, new NeverFactory(), prepared)
        { PreparedInput = prepared, VerifiedProfile = prepared.SourceProfile,
            EditCandidate = new("project", "0", "candidate-fixed", new([], [], [], [], false), []) };
        var created = registry.Create("client", new(input.Source, new(64, 36), PreviewKind: "editCandidate", Committable: false), input);
        Assert.True(created.Accepted, created.Error?.Message);
        var session = created.Status!.Session;
        var read = registry.ReadEditCandidateInput("client", "project", session.PreviewId, session.PreviewGeneration, "candidate-fixed");
        Assert.True(read.Accepted);
        Assert.NotSame(input, read.Response);
        Assert.NotNull(read.Response!.RetentionLease);
        Assert.True((await registry.CloseAsync("client", session.PreviewId, session.PreviewGeneration, "candidate-fixed")).Accepted);
        Assert.True(File.Exists(path));
        Assert.False(registry.ReadEditCandidateInput("client", "project", session.PreviewId, session.PreviewGeneration, "candidate-fixed").Accepted);
        read.Response.RetentionLease!.Dispose();
        Assert.False(File.Exists(path));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task 准备后的媒体被篡改时真实Worker打开拒绝并排水(bool sameLength)
    {
        using TemporaryDirectory directory = new();
        var (_, prepared) = await Prepare(directory.Path);
        using (prepared)
        {
            string path = prepared.Grant!.FilePath;
            if (!OperatingSystem.IsWindows()) File.SetUnixFileMode(path, UnixFileMode.UserRead | UnixFileMode.UserWrite);
            byte[] changed = sameLength ? await File.ReadAllBytesAsync(path) : [1, 2, 3];
            if (sameLength) changed[^1] ^= 1;
            await File.WriteAllBytesAsync(path, changed);
            await using var worker = new WorkerProcessProxy(Options());
            var failure = await Assert.ThrowsAsync<WorkerProtocolException>(() => worker.OpenRuntimeInputSessionAsync(prepared.SourceBytes, TimeSpan.FromSeconds(20)));
            Assert.Equal("ProjectRuntimeSourceChanged", failure.Code);
            Assert.Null(worker.ProcessId);
        }
    }

    internal static async Task<(ProjectSession Session, BackendPreparedProjectRuntimeInput Input)> Prepare(string root)
    {
        using SKBitmap bitmap = new(8, 8); bitmap.Erase(new SKColor(30, 90, 180, 255));
        using SKImage image = SKImage.FromBitmap(bitmap); using SKData encoded = image.Encode(SKEncodedImageFormat.Png, 100);
        byte[] bytes = encoded.ToArray();
        MediaFileRevision media = new(WorkerProtocol.ComputeSha256(bytes), bytes.Length, "image.png");
        string path = Path.Combine(root, media.RelativePath); Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        await File.WriteAllBytesAsync(path, bytes);
        var project = ProjectWorkspace.CreateNew("runtime").Project with {
            Composition = new() { CanvasWidth = 64, CanvasHeight = 36 },
            Background = new() { Kind = BackgroundKind.Image, Path = path, Media = media } };
        ProjectSession session = new("project", "host", "client", ProjectWorkspace.Adopt(project), "", 0,
            TimeProvider.System, new(), new("host", 100)) { PinnedInputDirectory = root };
        var capture = await session.CapturePreviewInputAsync("client", "0", new NeverFactory(), null, true);
        Assert.Null(capture.Error);
        using var lease = capture.RuntimeInput!;
        var result = await lease.PrepareAsync();
        Assert.True(result.Accepted, result.Error?.Message);
        Assert.Same(capture.Input!.Snapshot, result.Response!.Snapshot);
        Assert.True(session.DrainPinnedInputReadsAsync().IsCompleted);
        return (session, result.Response);
    }

    internal static WorkerProcessOptions Options()
    {
        string path = WorkerBinaryLocator.LocateBackendWorkerDll();
        Assert.True(File.Exists(path)); return new("dotnet", [path]);
    }

    private sealed class NeverFactory : IRenderFrameSessionFactory
    {
        public ValueTask<IRenderFrameSession> CreateAsync(ProjectSnapshot snapshot, CancellationToken cancellationToken = default) => throw new InvalidOperationException();
    }
    private sealed class NeverEncoder : IBackendPreviewPngEncoder
    {
        public byte[] Encode(BackendPreviewFrame frame) => throw new InvalidOperationException();
    }
}
