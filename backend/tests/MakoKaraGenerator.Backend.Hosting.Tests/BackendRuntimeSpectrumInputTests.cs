using System.Text;
using System.Text.Json.Nodes;
using CliWrap;
using MakoKaraGenerator.Application;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Backend.Rendering;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Media;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Media;
using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.Runtime.Hosting.Tests;
using MakoKaraGenerator.Scripting.Compilation;
using MakoKaraGenerator.TestSupport;

namespace MakoKaraGenerator.Backend.Hosting.Tests;

public sealed class BackendRuntimeSpectrumInputTests
{
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task 固定任务接管后取消或归还原读取授权失败仍可回收频谱(bool failRelease)
    {
        using TemporaryDirectory temp = new();
        await using var registry = CreateRegistry(temp, out var resources);
        var session = await CreateSession(temp, registry, resources);
        var worker = Executor();
        registry.ConfigureAnalysisTasks(worker, await worker.ProbeAsync());
        using var cache = new BackendAudioSpectrumCache(temp.FilePath("tiny"), worker, diskBytes: 220_000);
        using var cancel = new CancellationTokenSource();
        using var audio = resources.AcquireReference("client", session.AudioAssetId, out var asset);
        BackendPreparedProjectRuntimeInput? owned = null;
        using var lease = new BackendProjectRuntimeInputLease(CreateSnapshot(session), null, false, () =>
        {
            if (failRelease) throw new IOException("release read");
            cancel.Cancel();
        }) { AudioSpectra = cache, SpectrumSourcePath = asset.StoragePath };

        Task<BackendPreparedProjectRuntimeInput> Prepare() =>
            registry.PrepareJobRuntimeInputAsync(lease, input => owned = input, cancel.Token);
        string artifact;
        try
        {
            if (failRelease) await Assert.ThrowsAsync<IOException>(Prepare);
            else await Assert.ThrowsAnyAsync<OperationCanceledException>(Prepare);
            Assert.NotNull(owned);
            _ = ProjectRuntimeInputCodec.Decode(owned.SourceBytes, out var grant);
            artifact = grant!.ArtifactPath;
            Assert.True(File.Exists(artifact));
        }
        finally { owned?.Dispose(); }

        // 容量只够一条频谱。若旧租约泄漏，新音源将得到 AudioSpectrumCacheFull。
        string path = temp.FilePath("silent.wav");
        WavWriter.Write(path, new float[48_000], 48_000);
        using var next = await cache.AcquireAsync(new(path, new FileInfo(path).Length,
            WorkerProtocol.ComputeSha256(await File.ReadAllBytesAsync(path))));
        Assert.False(File.Exists(artifact));
    }

    [Fact]
    public async Task 固定主音轨与透明预览共享缓存且最后一次归还前不淘汰()
    {
        using TemporaryDirectory temp = new();
        await using var registry = CreateRegistry(temp, out var resources);
        var session = await CreateSession(temp, registry, resources);
        ProjectSnapshot snapshot = CreateSnapshot(session);
        var worker = Executor();
        registry.ConfigureAnalysisTasks(worker, await worker.ProbeAsync());
        using var cache = new BackendAudioSpectrumCache(temp.FilePath("tiny"), worker, diskBytes: 220_000);
        session.AudioSpectra = cache;
        using var lease = session.AcquireProjectRuntimeInput(snapshot);
        var result = await lease.PrepareAsync();
        Assert.True(result.Accepted, result.Error?.FailureCode);
        using var prepared = result.Response!;
        Assert.Null(prepared.Snapshot.AudioAnalysis);
        Assert.Null(prepared.Snapshot.AudioSpectrum);
        Assert.Equal(ProjectRuntimeInputCodec.Profile, prepared.SourceProfile);
        _ = ProjectRuntimeInputCodec.Decode(prepared.SourceBytes, out var grant);
        Assert.NotNull(grant);
        Assert.Equal(snapshot.AudioMedia!.Hash, grant.SourceHash);
        using (var track = AudioSpectrumTrack.Open(File.OpenRead(grant.ArtifactPath), grant.SourceHash, grant.Digest))
        {
            float[] bins = new float[AudioSpectrumTrack.BinCount];
            Assert.True(track.TryReadAt(100_000, bins));
            Assert.InRange(bins[64], .4999f, .5001f);
        }
        using (var again = session.AcquireProjectRuntimeInput(snapshot))
        {
            again.TransparentOutput = true;
            again.WaitForMediaFeatures = true;
            var transparent = await again.PrepareAsync();
            Assert.True(transparent.Accepted, transparent.Error?.FailureCode);
            using var copy = transparent.Response!;
            _ = ProjectRuntimeInputCodec.Decode(copy.SourceBytes, out var other);
            Assert.Equal(grant, other);
        }
        using var retained = prepared.AcquireReference();
        prepared.Dispose();
        string path = temp.FilePath("silent.wav");
        WavWriter.Write(path, new float[48_000], 48_000);
        var next = new BackendAudioAnalysisGrant(path, new FileInfo(path).Length,
            WorkerProtocol.ComputeSha256(await File.ReadAllBytesAsync(path)));
        var pressure = await Assert.ThrowsAsync<RenderSessionFailureException>(() => cache.AcquireAsync(next));
        Assert.Equal("AudioSpectrumCacheFull", pressure.Code);
        retained.Dispose();
        using var alternate = await cache.AcquireAsync(next);
        Assert.False(File.Exists(grant.ArtifactPath));
    }

    [Fact]
    public async Task 不读取未授权快照路径且无音源及禁用效果不开启分析()
    {
        using TemporaryDirectory temp = new();
        await using var registry = CreateRegistry(temp, out var resources);
        var session = await CreateSession(temp, registry, resources);
        ProjectSnapshot snapshot = CreateSnapshot(session);
        using var detached = BackendProjectRuntimeInputLease.CreateDetached(snapshot);
        Assert.Equal("ProjectRuntimeAudioUnauthorized", (await detached.PrepareAsync()).Error!.FailureCode);
        using var wrong = session.AcquireProjectRuntimeInput(snapshot with { AudioMedia = new(new('d', 64), 2048, "other.wav") });
        Assert.Equal("ProjectRuntimeAudioUnauthorized", (await wrong.PrepareAsync()).Error!.FailureCode);
        using var unavailable = session.AcquireProjectRuntimeInput(snapshot);
        Assert.Equal("WorkerAnalysisUnavailable", (await unavailable.PrepareAsync()).Error!.FailureCode);
        foreach (var basis in new[] { snapshot with { AudioPath = null, AudioMedia = null },
            snapshot with { Effects = new(snapshot.Effects.Packages, []) } })
        {
            using var lease = session.AcquireProjectRuntimeInput(PackageWorkerRuntimeFixture.Fingerprint(basis));
            var result = await lease.PrepareAsync();
            Assert.True(result.Accepted, result.Error?.FailureCode);
            using var prepared = result.Response!;
            _ = ProjectRuntimeInputCodec.Decode(prepared.SourceBytes, out var grant);
            Assert.Null(grant);
        }
        using var cancelled = session.AcquireProjectRuntimeInput(snapshot);
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => cancelled.PrepareAsync(new CancellationToken(true)));
        await session.DrainPinnedInputReadsAsync().WaitAsync(TimeSpan.FromSeconds(1));
        Assert.Empty(Directory.GetFiles(temp.Path, "*.mks", SearchOption.AllDirectories));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    [Trait("Category", "RequiresVulkan")]
    public async Task 透明静音导出仍按主音轨频谱调制实际编码的透明度(bool shutter)
    {
        using TemporaryDirectory temp = new();
        await using var registry = CreateRegistry(temp, out var resources);
        var worker = Executor();
        registry.ConfigureAnalysisTasks(worker, await worker.ProbeAsync());
        var session = await CreateSession(temp, registry, resources);
        // 启用快门时故意在 100 ms 中心关闭缩放。仅真正求值子样本的编码器才能得到放大的字。
        var basis = CreateSnapshot(session, suppressCenter: shutter);
        var snapshot = PackageWorkerRuntimeFixture.Fingerprint(basis with
            { Composition = basis.Composition with { FrameRate = new(10, 1), MotionBlur = new() { Enabled = shutter } } });
        using var lease = session.AcquireProjectRuntimeInput(snapshot);
        lease.TransparentOutput = true;
        lease.WaitForMediaFeatures = true;
        var result = await lease.PrepareAsync();
        Assert.True(result.Accepted, result.Error?.FailureCode);
        using var prepared = result.Response!;
        var exporter = new WorkerBackendExportExecutor(GpuOptions(), TestMediaToolPaths.Ffmpeg, TestMediaToolPaths.Ffprobe);
        await exporter.ProbeAsync();
        string candidate = temp.FilePath("alpha.mov");
        var report = await exporter.ExecuteAsync(snapshot,
            new("transparentProRes4444", false, candidate, null, RuntimeSource: prepared.SourceBytes));
        Assert.True(report.IsVerified);
        Assert.True(report.HasAlpha);
        Assert.Equal(7, report.FramesWritten);
        using MemoryStream raw = new();
        await Cli.Wrap(TestMediaToolPaths.Ffmpeg).WithArguments(["-v", "error", "-i", candidate,
            "-vf", "alphaextract", "-f", "rawvideo", "-pix_fmt", "gray", "pipe:1"])
            .WithStandardOutputPipe(PipeTarget.ToStream(raw)).ExecuteAsync();
        const int pixels = 320 * 180;
        Assert.Equal(7 * pixels, raw.Length);
        byte[] frames = raw.ToArray();
        int Coverage(int frame)
        {
            int count = 0;
            foreach (byte sample in frames.AsSpan(frame * pixels, pixels))
                if (sample >= 32) count++;
            return count;
        }
        // 第 1 帧为 100 ms 的正弦，第 5 帧为 500 ms 的静音。
        Assert.True(Coverage(5) > 0);
        Assert.True(Coverage(1) > Coverage(5) * 1.5, $"tone={Coverage(1)}, silence={Coverage(5)}");
    }

    [Fact]
    [Trait("Category", "RequiresVulkan")]
    public async Task 真实分析与渲染Worker在没有旧四标量时按频谱缩放且透明倒序跳转一致()
    {
        using TemporaryDirectory temp = new();
        await using var registry = CreateRegistry(temp, out var resources);
        var worker = Executor();
        registry.ConfigureAnalysisTasks(worker, await worker.ProbeAsync());
        var session = await CreateSession(temp, registry, resources);
        ProjectSnapshot snapshot = CreateSnapshot(session);
        Assert.Null(snapshot.AudioAnalysis);
        using var lease = session.AcquireProjectRuntimeInput(snapshot);
        lease.TransparentOutput = true;
        var result = await lease.PrepareAsync();
        Assert.True(result.Accepted, result.Error?.FailureCode);
        using var prepared = result.Response!;
        await using WorkerProcessProxy proxy = new(GpuOptions());
        TimeSpan timeout = TimeSpan.FromSeconds(30);
        var handle = await proxy.OpenRuntimeInputSessionAsync(prepared.SourceBytes, timeout);
        async Task<byte[]> Frame(long timeUs, long sequence) =>
            (await proxy.RenderPackageSessionAsync(new(handle.SessionId, handle.SourceSha256,
                320, 180, timeUs, true, sequence), timeout)).Payload;
        byte[] silent = await Frame(500_000, 1);
        byte[] tone = await Frame(100_000, 2);
        Assert.Equal(silent, await Frame(500_000, 3));
        Assert.Equal(tone, await Frame(100_000, 4));
        await proxy.ClosePackageSessionAsync(handle, 5, timeout);
        static int Coverage(byte[] bgra) => bgra.Where((alpha, i) => i % 4 == 3 && alpha != 0).Count();
        Assert.True(Coverage(silent) > 0);
        Assert.True(Coverage(tone) > Coverage(silent) * 1.5, $"tone={Coverage(tone)}, silence={Coverage(silent)}");
    }

    private static WorkerProcessOptions GpuOptions() => new(PackageWorkerRuntimeFixture.WorkerApphost())
    {
        RenderBackend = "gpu",
        ScriptCompilationService = new ScriptCompiler(Path.Combine(AppContext.BaseDirectory, "script-refs", "net10.0")),
    };

    private static WorkerBackendAnalysisExecutor Executor() =>
        new(new WorkerProcessOptions("dotnet", [WorkerBinaryLocator.LocateBackendWorkerDll()]),
            TestMediaToolPaths.Ffmpeg, TestMediaToolPaths.Ffprobe);

    private static ProjectSessionRegistry CreateRegistry(TemporaryDirectory temp, out ResourceStore resources)
    {
        resources = new(new() { ResourceRoot = temp.FilePath("uploads") });
        WaveformPeakBuilder peaks = new();
        peaks.Append(new float[48_000]);
        LoadedWaveform sample = new(new(1_000_000, 48_000, 1, "pcm", "wav"), peaks.Build(48_000));
        var registry = new ProjectSessionRegistry("host", resources, new((_, _) => Task.FromResult<LoadedWaveform?>(sample)));
        registry.ConfigurePersistence(new() { StateRoot = temp.FilePath("state") });
        return registry;
    }

    private static async Task<ProjectSession> CreateSession(TemporaryDirectory temp, ProjectSessionRegistry registry, ResourceStore resources)
    {
        string path = temp.FilePath("tone.wav");
        float[] samples = new float[48_000];
        for (int i = 0; i < 14_400; i++) samples[i] = (float)(.5 * Math.Sin(Math.Tau * 1500 * i / 48_000));
        WavWriter.Write(path, samples, 48_000);
        using var stream = File.OpenRead(path);
        var audio = await resources.UploadAsync("client", "tone.wav", "audio/wav", stream);
        var result = await registry.CreateAsync("client", new("spectrum", audio.AssetId, null,
            new(320, 180, OutputDurationUs: 1_000_000),
            Metadata: new(Guid.NewGuid().ToString("N"), "host", DateTimeOffset.UtcNow.AddMinutes(1))));
        Assert.True(result.Accepted, result.Error?.Message);
        return result.Session!;
    }

    private static ProjectSnapshot CreateSnapshot(ProjectSession session, bool suppressCenter = false)
    {
        var files = EffectPackageFixture.Files();
        files["src/PackEffect.cs"] = Encoding.UTF8.GetBytes(EffectPackageFixture.EffectSource.Replace(
            "double peak = frame.Parameters.GetNumber(\"peak\");", """
            var spectrum = frame.Audio.Mix.Spectrum(frame.TimeUs);
            double peak = spectrum.Bins.Length == 1025 && spectrum.Bins[64] > 0.49f ? 1.8 : 1;
            """ + (suppressCenter ? "\nif (frame.TimeUs == 100000) peak = 1;\n" : ""), StringComparison.Ordinal));
        var manifest = EffectPackageFixture.Manifest(files);
        manifest["sdkVersion"] = "2.10.0";
        manifest["requires"]!.AsArray().Add("audio.spectrum");
        manifest["exports"]![0]!["bindingKinds"] = new JsonArray("project");
        var package = EffectPackageContents.Create(EffectPackageFixture.Bytes(manifest),
            EffectPackageFixture.Inputs(files), EffectPackageFixture.Profile);
        var basis = PackageWorkerRuntimeFixture.Create("scale");
        return PackageWorkerRuntimeFixture.Fingerprint(basis with
        {
            AudioMedia = session.Workspace.Project.AudioMedia,
            AudioPath = session.Workspace.Project.AudioPath,
            Effects = new([package], [new() { Id = "effect", Name = "Effect", PackageId = package.PackageId,
                Revision = package.Revision, ExportId = "scale", Subscription = new("project") }]),
        });
    }
}
