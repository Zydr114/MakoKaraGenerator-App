using System.Globalization;
using System.Diagnostics;
using System.Buffers.Binary;
using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Threading.Channels;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Backend.Hosting;
using MakoKaraGenerator.Backend.Rendering.Skia;
using MakoKaraGenerator.Application;
using MakoKaraGenerator.Core.Persistence;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Media;
using MakoKaraGenerator.Rendering;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Hosting.Server.Features;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;

namespace MakoKaraGenerator.Backend.Server.Tests;

/// <summary>
/// Shared HTTP transport fixture/helpers for preview/session domain tests.
/// Extracted so domain test classes can run in parallel under xUnit class-level parallelism.
/// </summary>
public abstract class PreviewTransportTestBase
{

    protected static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web)
    { Converters = { new JsonStringEnumConverter(JsonNamingPolicy.CamelCase) } };


    protected static string FindWorkerApphost()
    {
        string path = WorkerBinaryLocator.LocateBackendWorker();
        Assert.True(File.Exists(path)); return path;
    }


    protected static async Task<BackendErrorResponse> Error(HttpResponseMessage response, HttpStatusCode status, BackendErrorCode code)
    {
        Assert.Equal(status, response.StatusCode);
        Assert.Equal("application/problem+json", response.Content.Headers.ContentType!.MediaType);
        BackendErrorResponse error = (await response.Content.ReadFromJsonAsync<BackendErrorResponse>(Json))!;
        Assert.Equal(code, error.Code);
        return error;
    }


    protected static async Task WaitUntil(Func<bool> condition)
    {
        using CancellationTokenSource timeout = new(TimeSpan.FromSeconds(10));
        while (!condition()) await Task.Delay(10, timeout.Token);
    }


    protected static RenderFrameInspection InspectionSample() => new(new(1920, 1080), false, [], [], [], [], [],
        new(1, 0.5, 0, 0, 0, 0, 0.25, 0, 0, 0, 0, 0, 0, 0, 0, [], 0, new(0, 0, 0, 0, 0), 40.125), new(0, 0, 0, 0, 0));

    protected static byte[] AnalysisWave()
    {
        using MemoryStream stream = new(); using BinaryWriter writer = new(stream);
        writer.Write("RIFF"u8); writer.Write(164); writer.Write("WAVEfmt "u8); writer.Write(16); writer.Write((short)1); writer.Write((short)1);
        writer.Write(8000); writer.Write(16000); writer.Write((short)2); writer.Write((short)16); writer.Write("data"u8); writer.Write(128); writer.Write(new byte[128]); return stream.ToArray();
    }

    protected sealed class AnalysisExecutor : IBackendAnalysisExecutor
    {
        internal readonly TaskCompletionSource Entered = new(TaskCreationOptions.RunContinuationsAsynchronously); internal readonly TaskCompletionSource Release = new(TaskCreationOptions.RunContinuationsAsynchronously);
        internal CancellationToken Token; internal int Calls; internal byte[]? Canonical; internal string? Path; internal string? AudioProfile;
        public void ValidateInput(BackendAudioAnalysisGrant grant) { }
        public Task<BackendAnalysisCapabilities> ProbeAsync(CancellationToken cancellationToken = default) => Task.FromResult(new BackendAnalysisCapabilities(true, true));
        public async Task<byte[]> ExecuteAsync(BackendAudioAnalysisGrant grant, IProgress<BackendAnalysisProgressDto>? progress = null, CancellationToken cancellationToken = default)
        {
            Calls++; Token = cancellationToken; Path = grant.Path; AudioProfile = grant.AudioProfile; Entered.TrySetResult(); progress?.Report(new("decoding", "384", null, "8000")); await Release.Task.WaitAsync(cancellationToken);
            Canonical = AudioAnalysisJson.Encode(new(grant.Sha256, new string('b', 64), 384, [new(0, .1234567890123456, .5, .25, .8)])); return Canonical;
        }
    }


    protected sealed class ControlledRetention(bool failFirst) : IDisposable
    {
        internal int Count;
        public void Dispose()
        {
            Count++;
            if (failFirst && Count == 1) throw new IOException("first failed");
        }
    }


    // Models a successful earlier handshake only; native open still executes the real Worker factory.
    protected sealed class PreviouslyVerifiedProfileFactory(IRenderFrameSessionFactory inner)
        : IRenderFrameSessionFactory, IBackendPreviewProfileCapability
    {
        internal List<string> Profiles { get; } = [];
        internal int OpenAttempts;
        public ValueTask<BackendErrorResponse?> EnsureProfileAsync(string profile, CancellationToken cancellationToken = default)
        {
            Assert.Contains(profile, new[] { BackendSnapshotProfiles.StaticLyricsScene, BackendSnapshotProfiles.StaticLyricsSceneAnalysis });
            Profiles.Add(profile);
            return ValueTask.FromResult<BackendErrorResponse?>(null);
        }
        public ValueTask<IRenderFrameSession> CreateAsync(ProjectSnapshot snapshot, CancellationToken cancellationToken = default)
        {
            Interlocked.Increment(ref OpenAttempts);
            return inner.CreateAsync(snapshot, cancellationToken);
        }
    }


    // Deliberately exposes the historical interfaces without claiming fixed runtime input support.
    protected sealed class LegacyPreviewFactory(IRenderFrameSessionFactory inner)
        : IRenderFrameSessionFactory, IBackendPreviewProfileCapability
    {
        public ValueTask<BackendErrorResponse?> EnsureProfileAsync(string profile, CancellationToken cancellationToken = default) =>
            ((IBackendPreviewProfileCapability)inner).EnsureProfileAsync(profile, cancellationToken);
        public ValueTask<IRenderFrameSession> CreateAsync(ProjectSnapshot snapshot, CancellationToken cancellationToken = default) =>
            inner.CreateAsync(snapshot, cancellationToken);
    }


    protected sealed class Clock : TimeProvider
    {
        private DateTimeOffset _now = DateTimeOffset.UtcNow;
        public override DateTimeOffset GetUtcNow() => _now;
        internal void Advance(int seconds) => _now = _now.AddSeconds(seconds);
    }


    protected sealed class Fixture : IAsyncDisposable
    {
        internal readonly TemporaryDirectory _directory = new();
        internal readonly Clock Clock = new();
        internal readonly Factory Factory = new();
        internal readonly ValidationExecutor Validation = new();
        internal readonly ExportExecutor Exporter = new();
        internal readonly AnalysisExecutor Analyzer = new();
        internal ResourceStore Resources = null!;
        internal ProjectSessionRegistry Projects = null!;
        internal ProjectSession Project = null!;
        internal BackendPreviewSessionRegistry Previews = null!;
        internal PreviewBackendService Service = null!;
        internal ClientRegistry Clients = null!;
        internal ClientRegistrationResponse Client = null!;
        internal HttpClient Http = null!;
        private WebApplication _app = null!;
        internal LoopbackSecurity _security = null!;
        internal PreviewSourceDto Source => new("project", Project.ProjectSessionId, "0");
        internal RequestMetadataDto Metadata() => new(Guid.NewGuid().ToString("N"), "host", Clock.GetUtcNow().AddMinutes(1));
        internal PreviewSessionRequest CreateRequest() => new(Source, new(1, 1), Metadata: Metadata());
        internal PreviewFrameCommandRequest FrameRequest(PreviewSessionResponse session, long sequence, long time) =>
            new(session.Source.SourceRevision, session.PreviewGeneration, sequence.ToString(CultureInfo.InvariantCulture), time.ToString(CultureInfo.InvariantCulture), "playback", Metadata());

        internal static async Task<Fixture> Create(bool enabled = true, int leaseSeconds = 300, long rawBudget = 4 * 1024 * 1024,
            IRenderFrameSessionFactory? injectedFactory = null, bool exportFixture = false, bool analysisFixture = false,
            byte[]? analysisBytes = null, bool compressedAnalysis = false, bool compressedExport = false, bool emptyClient = false,
            LoadedWaveform? waveformOverride = null, WaveformCache? waveformCache = null, bool presetProfile = false,
            IBackendExportExecutor? injectedExportExecutor = null, BackendExportCapabilities? exportCapabilities = null,
            bool packageProfile = false, bool imageProfile = false,
            long? maxAssetBytes = null, long? maxAssetQuotaBytes = null, int maxAssets = 4096,
            BackendRenderBackendConfiguration? renderBackends = null, bool audioModels = false, HttpMessageHandler? marketHandler = null,
            IBackendValidationExecutor? injectedValidationExecutor = null, DesktopConsumerIdentity? desktopIdentity = null)
        {
            Fixture fixture = new();
            BackendHostOptions options = new() { ResourceRoot = Path.Combine(fixture._directory.Path, "resources"), UnreferencedAssetLifetimeSeconds = 1,
                MaxAssetBytes = maxAssetBytes, MaxAssetQuotaBytes = maxAssetQuotaBytes, MaxAssets = maxAssets };
            fixture.Resources = new(options, fixture.Clock);
            fixture._security = new(options.ResourceRoot);
            fixture.Clients = new("host", fixture._security.BootstrapToken,
                new() { TokenLifetimeSeconds = 120, LeaseLifetimeSeconds = leaseSeconds, MaxClients = emptyClient ? 1 : 16 }, fixture.Clock);
            fixture.Client = fixture.Clients.Register(fixture._security.BootstrapToken, new()).Response!;
            WaveformPeakBuilder peaks = new(); peaks.Append(new float[24_000]);
            LoadedWaveform waveform = waveformOverride ?? new(new AudioStreamInfo(3_000_000, 8_000, 1, "pcm", "wav"), peaks.Build(8_000));
            fixture.Projects = new("host", fixture.Resources, new((_, _) => Task.FromResult<LoadedWaveform?>(waveform)), fixture.Clock, clients: fixture.Clients,
                waveformCache: waveformCache);
            fixture.Projects.ConfigurePersistence(new()
            {
                StateRoot = Path.Combine(fixture._directory.Path, "state"),
                AllowedProjectRoots = new Dictionary<string, string>(StringComparer.Ordinal)
                {
                    ["preview-test-root"] = Path.Combine(fixture._directory.Path, "projects"),
                },
            });
            fixture.Projects.ConfigureValidationTasks(enabled ? injectedValidationExecutor ?? fixture.Validation : null);
            fixture.Projects.ConfigureExportTasks(enabled ? injectedExportExecutor ?? fixture.Exporter : null, exportCapabilities ?? new(enabled, enabled, enabled,
                AudioProfiles: compressedExport ? [BackendAudioInputProfiles.Pcm16Wave, BackendAudioInputProfiles.Mp3, BackendAudioInputProfiles.Flac,
                    BackendAudioInputProfiles.Aac, BackendAudioInputProfiles.Mov, BackendAudioInputProfiles.Ogg] : null,
                ExecutionProfiles: compressedExport ? [WorkerExportContract.ExecutionProfile, WorkerExportContract.CompressedExecutionProfile] : null));
            fixture.Projects.ConfigureAnalysisTasks(enabled && analysisFixture ? fixture.Analyzer : null,
                new(enabled && analysisFixture, enabled && analysisFixture,
                    AudioProfiles: compressedAnalysis ? [BackendAudioInputProfiles.Pcm16Wave, BackendAudioInputProfiles.Mp3, BackendAudioInputProfiles.Flac,
                        BackendAudioInputProfiles.Aac, BackendAudioInputProfiles.Mov, BackendAudioInputProfiles.Ogg] : null,
                    SourceProfiles: compressedAnalysis ? [BackendAudioInputProfiles.LegacyAnalysisSource, BackendAudioInputProfiles.CompressedAnalysisSource] : null));
            StoredAsset audio = await fixture.Resources.UploadAsync(fixture.Client.ClientId, "song.wav", "audio/wav", new MemoryStream(analysisBytes ?? (analysisFixture ? AnalysisWave() : [1, 2, 3])));
            StoredAsset lyrics = await fixture.Resources.UploadAsync(fixture.Client.ClientId, "song.lrc", "text/plain", new MemoryStream(exportFixture ? "[00:00.00]<00:00.00>hello<00:03.00>\n"u8.ToArray() : "[00:00.00]hello\n"u8.ToArray()));
            if (!emptyClient)
                fixture.Project = (await fixture.Projects.CreateAsync(fixture.Client.ClientId,
                    new("preview", audio.AssetId, lyrics.AssetId, new(640, 360, 30, 1, OutputDurationUs: 3000000), Metadata: fixture.Metadata()))).Session!;
            PreviewFrameHandleStore frames = new(); PreviewDiagnosticsStore diagnostics = new();
            fixture.Previews = new(frames, diagnostics, new SkiaBackendPreviewPngEncoder());
            string[] previewProfiles = presetProfile
                ? [BackendSnapshotProfiles.StaticLyricsScene, BackendSnapshotProfiles.StaticLyricsSceneAnalysis, BackendSnapshotProfiles.StaticLyricsScenePresets]
                : [BackendSnapshotProfiles.StaticLyricsScene, BackendSnapshotProfiles.StaticLyricsSceneAnalysis];
            if (packageProfile) previewProfiles = [.. previewProfiles, MakoKaraGenerator.Backend.Rendering.PackageProjectSnapshotCodec.Profile];
            if (packageProfile && presetProfile) previewProfiles = [.. previewProfiles, BackendSnapshotProfiles.PackageLyricsScenePresets];
            if (injectedFactory is IBackendRuntimePreviewFactory)
                previewProfiles = [.. previewProfiles, ProjectRuntimeInputWorkerContract.Profile];
            PreviewRuntimeInfoResponse runtime = new(enabled, enabled ? "configured-unverified" : "disabled", "static-lyrics-scene-v1", "worker-process", 1280, 720, rawBudget,
                enabled ? null : new(BackendErrorCode.PreviewUnavailable, "Worker未部署。"),
                SourceProfiles: previewProfiles);
            fixture.Service = new(fixture.Projects, fixture.Previews, fixture.Resources, fixture.Clients,
                enabled ? injectedFactory ?? fixture.Factory : null, runtime, renderBackends);
            WebApplicationBuilder builder = WebApplication.CreateBuilder(); builder.Logging.ClearProviders();
            builder.WebHost.UseUrls("http://127.0.0.1:0");
            builder.Services.ConfigureHttpJsonOptions(configure =>
            {
                configure.SerializerOptions.PropertyNamingPolicy = JsonNamingPolicy.CamelCase;
                configure.SerializerOptions.Converters.Add(new JsonStringEnumConverter(JsonNamingPolicy.CamelCase));
            });
            builder.Services.AddSingleton(fixture.Resources); builder.Services.AddSingleton(fixture.Projects);
            if (audioModels) builder.Services.AddSingleton(new AudioModelStore(fixture._directory.Path));
            builder.Services.AddSingleton(fixture.Clients); builder.Services.AddSingleton(fixture._security);
            builder.Services.AddSingleton(fixture.Service); builder.Services.AddSingleton(new AcceptedOperationTracker());
            builder.Services.AddSingleton(new UploadPreparationLimits()); builder.Services.AddSingleton(frames); builder.Services.AddSingleton(diagnostics);
            ServerEndpoints.AddMakoMcp(builder.Services, fixture.Clock);
            if (desktopIdentity is not null) builder.Services.AddSingleton(desktopIdentity);
            if (marketHandler is not null) builder.Services.AddSingleton(_ => new McpMarket(marketHandler));
            fixture._app = builder.Build(); ServerEndpoints.Configure(fixture._app); await fixture._app.StartAsync();
            fixture._security.Started(fixture._app.Services, "host");
            string address = fixture._app.Services.GetRequiredService<IServer>().Features.Get<IServerAddressesFeature>()!.Addresses.Single();
            fixture.Http = new() { BaseAddress = new(address), Timeout = TimeSpan.FromSeconds(10) };
            fixture.SetHeaders();
            return fixture;
        }

        private void SetHeaders()
        {
            Http.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", Client.AccessToken);
            Http.DefaultRequestHeaders.Remove("X-Mako-Client-Id"); Http.DefaultRequestHeaders.Add("X-Mako-Client-Id", Client.ClientId);
        }
        internal void Resume() { Client = Clients.Register(_security.BootstrapToken, new(ResumeClientId: Client.ClientId, ResumeToken: Client.ResumeToken)).Response!; SetHeaders(); }
        internal async Task<PreviewSessionResponse> CreatePreview()
        {
            using HttpResponseMessage response = await Http.PostAsJsonAsync("/api/v1/preview-sessions", CreateRequest(), Json);
            Assert.Equal(HttpStatusCode.Created, response.StatusCode);
            return (await response.Content.ReadFromJsonAsync<PreviewSessionResponse>(Json))!;
        }
        internal async Task<ProjectSession> OpenNoAudioProject(Project? project = null, string directoryName = "no-audio")
        {
            string directory = Path.Combine(_directory.Path, "projects", directoryName);
            ProjectStore.Save(project ?? ProjectWorkspace.CreateNew("no-audio").Project with
            {
                AudioPath = null,
                AudioMedia = null,
                AudioAnalysis = null,
            }, directory);
            using HttpResponseMessage handleResponse = await Http.PostAsJsonAsync("/api/v1/file-handles",
                new FileHandleRequest("preview-test-root", directoryName, Metadata: Metadata()), Json);
            Assert.Equal(HttpStatusCode.Created, handleResponse.StatusCode);
            FileHandleResponse handle = (await handleResponse.Content.ReadFromJsonAsync<FileHandleResponse>(Json))!;
            using HttpResponseMessage openResponse = await Http.PostAsJsonAsync("/api/v1/project-sessions/open-jobs",
                new OpenProjectSessionRequest(handle.HandleId, Metadata: Metadata()), Json);
            Assert.Equal(HttpStatusCode.Accepted, openResponse.StatusCode);
            JobResponse accepted = (await openResponse.Content.ReadFromJsonAsync<JobResponse>(Json))!;
            using CancellationTokenSource timeout = new(TimeSpan.FromSeconds(10));
            while (true)
            {
                JobResponse current = (await Http.GetFromJsonAsync<JobResponse>($"/api/v1/jobs/{accepted.JobId}", Json, timeout.Token))!;
                if (current.State is "succeeded" or "failed" or "cancelled")
                {
                    Assert.Equal("succeeded", current.State);
                    Assert.NotNull(current.ProjectSessionId);
                    Assert.True(Projects.TryGet(Client.ClientId, current.ProjectSessionId!, out ProjectSession? session));
                    return session!;
                }
                await Task.Delay(10, timeout.Token);
            }
        }
        internal async Task<PreviewSessionStateResponse> WaitReady(string id)
        {
            using CancellationTokenSource timeout = new(TimeSpan.FromSeconds(10));
            while (true)
            {
                PreviewSessionStateResponse current = (await Http.GetFromJsonAsync<PreviewSessionStateResponse>($"/api/v1/preview-sessions/{id}", Json, timeout.Token))!;
                if (current.Session.State == "failed") Assert.Null(current.Failure);
                if (current.Session.State == "ready") return current;
                await Task.Delay(10, timeout.Token);
            }
        }
        public async ValueTask DisposeAsync()
        {
            Http.Dispose(); await _app.StopAsync(); await Service.DisposeAsync(); await Projects.DisposeAsync();
            await _app.DisposeAsync(); _security.Dispose(); _directory.Dispose();
        }
    }


    protected sealed class ExportExecutor : IBackendExportExecutor
    {
        internal static readonly byte[] Bytes = "transport-export-seam"u8.ToArray();
        internal readonly TaskCompletionSource Entered = new(TaskCreationOptions.RunContinuationsAsynchronously);
        internal readonly TaskCompletionSource Release = new(TaskCreationOptions.RunContinuationsAsynchronously);
        internal CancellationToken Token; internal int Calls; internal RenderSessionFailureException? Failure;
        internal BackendExportExecutionInput? Input;
        internal ProjectSnapshot? CapturedSnapshot;
        public Task<BackendExportCapabilities> ProbeAsync(CancellationToken cancellationToken = default) => Task.FromResult(new BackendExportCapabilities(true, true, true));
        public void ValidateInput(ProjectSnapshot snapshot, BackendExportExecutionInput input) { }
        public async Task<ExportReportDto> ExecuteAsync(ProjectSnapshot snapshot, BackendExportExecutionInput input,
            IProgress<BackendJobProgressDto>? progress = null, CancellationToken cancellationToken = default)
        {
            CapturedSnapshot = snapshot;
            Interlocked.Increment(ref Calls); Token = cancellationToken; Input = input; Entered.TrySetResult(); await Release.Task.WaitAsync(cancellationToken);
            await File.WriteAllBytesAsync(input.CandidatePath, Bytes, cancellationToken);
            if (Failure is not null) throw Failure;
            var c = snapshot.Composition; var plan = MakoKaraGenerator.Core.Time.CompositionFramePlan.Create(c.OutputDurationUs!.Value, c.FrameRate);
            string duration = plan.VideoDurationUs.ToString(CultureInfo.InvariantCulture);
            return new(input.Format, input.IncludeAudio, plan.TotalFrames, plan.TotalFrames, plan.TotalFrames, 0, 0, c.CanvasWidth, c.CanvasHeight,
                c.FrameRate.Numerator, c.FrameRate.Denominator, duration, duration, input.IncludeAudio ? duration : null, "h264", input.IncludeAudio ? "aac" : null, "yuv420p", false,
                Bytes.Length, WorkerProtocol.ComputeSha256(Bytes), [], [], true, input.IncludeAudio ? duration : null, true);
        }
    }


    protected sealed class ValidationExecutor : IBackendValidationExecutor
    {
        internal readonly TaskCompletionSource Entered = new(TaskCreationOptions.RunContinuationsAsynchronously);
        internal readonly TaskCompletionSource Release = new(TaskCreationOptions.RunContinuationsAsynchronously);
        internal CancellationToken Token;
        internal int Calls;
        public async Task<ValidationReportDto> ExecuteAsync(ProjectSnapshot snapshot, int framesPerOutput,
            IProgress<BackendJobProgressDto>? progress = null, CancellationToken cancellationToken = default)
        {
            Interlocked.Increment(ref Calls); Token = cancellationToken; Entered.TrySetResult();
            await Release.Task.WaitAsync(cancellationToken);
            return new(true, framesPerOutput, framesPerOutput, [], []);
        }
    }


    protected sealed record CreateCall(TaskCompletionSource Release, CancellationToken Token);

    protected sealed record RenderCall(TaskCompletionSource Release, CancellationToken Token);

    protected sealed class Factory : IRenderFrameSessionFactory, IBackendPreviewProfileCapability
    {
        internal readonly Channel<RenderCall> Calls = Channel.CreateUnbounded<RenderCall>();
        internal readonly Channel<CreateCall> Creates = Channel.CreateUnbounded<CreateCall>();
        internal bool PauseCreate;
        internal bool IgnoreCreateCancellation;
        internal bool ThrowCreate;
        internal bool Recoverable;
        internal BackendErrorResponse? ProfileError;
        internal int ProfileChecks;
        internal int Created;
        internal int Disposed;
        internal Task<RenderCall> NextRender() => Calls.Reader.ReadAsync().AsTask().WaitAsync(TimeSpan.FromSeconds(10));
        internal Task<CreateCall> NextCreate() => Creates.Reader.ReadAsync().AsTask().WaitAsync(TimeSpan.FromSeconds(10));
        public ValueTask<BackendErrorResponse?> EnsureProfileAsync(string profile, CancellationToken cancellationToken = default)
        {
            Interlocked.Increment(ref ProfileChecks);
            return ValueTask.FromResult(ProfileError);
        }
        public async ValueTask<IRenderFrameSession> CreateAsync(ProjectSnapshot snapshot, CancellationToken cancellationToken = default)
        {
            Interlocked.Increment(ref Created);
            if (ThrowCreate) throw new InvalidOperationException("controlled runtime create failure");
            if (PauseCreate)
            {
                TaskCompletionSource release = new(TaskCreationOptions.RunContinuationsAsynchronously);
                Creates.Writer.TryWrite(new(release, cancellationToken));
                if (IgnoreCreateCancellation) await release.Task.ConfigureAwait(false);
                else await release.Task.WaitAsync(cancellationToken).ConfigureAwait(false);
            }
            return new Session(this);
        }
        private sealed class Session(Factory owner) : IRenderFrameSession, IBackendPreviewCancellationRecoverable
        {
            public bool CanReuseAfterCancellation => owner.Recoverable;
            public async ValueTask<RenderFrame> RenderAsync(RenderRequest request, CancellationToken cancellationToken = default)
            {
                TaskCompletionSource release = new(TaskCreationOptions.RunContinuationsAsynchronously);
                owner.Calls.Writer.TryWrite(new(release, cancellationToken));
                await release.Task.WaitAsync(cancellationToken).ConfigureAwait(false);
                RenderFrame frame = new([0, 0, 255, 255], request.ResolveTarget(), PixelFormat.Bgra8888Premultiplied, request.TimeUs);
                if (request.Inspect) frame.AttachInspection(InspectionSample());
                return frame;
            }
            public ValueTask DisposeAsync() { Interlocked.Increment(ref owner.Disposed); return ValueTask.CompletedTask; }
        }
    }

    protected sealed class NodeHttpHarness(Fixture fixture, string? sessionId = null)
    {
        internal string Path { get; } = "/api/v1/project-sessions/" + (sessionId ?? fixture.Project.ProjectSessionId);
        internal string Revision { get; set; } = "0";
        internal async Task<ProjectOrchestrationResponse> Read() => await ReadAt(Revision);
        internal async Task<ProjectOrchestrationResponse> ReadAt(string revision) => (await fixture.Http.GetFromJsonAsync<ProjectOrchestrationResponse>(Path + "/orchestration?expectedRevision=" + revision, Json))!;
        internal Task<HttpResponseMessage> Post(ProjectCommandDto command, string revision, RequestMetadataDto? metadata = null)
        {
            metadata ??= fixture.Metadata();
            return fixture.Http.PostAsJsonAsync(Path + "/commands", new ProjectCommandRequest(revision, command, metadata.RequestId, metadata.HostInstanceId, metadata.ValidUntilUtc), Json);
        }
        internal async Task<ProjectCommandResponse> Send(ProjectCommandDto command)
        {
            using HttpResponseMessage response = await Post(command, Revision);
            Assert.True(response.StatusCode == HttpStatusCode.OK, await response.Content.ReadAsStringAsync());
            ProjectCommandResponse result = (await response.Content.ReadFromJsonAsync<ProjectCommandResponse>(Json))!;
            Assert.Equal(Revision, result.PreviousRevision);
            if (result.Changed) Assert.Equal((int.Parse(Revision, CultureInfo.InvariantCulture) + 1).ToString(CultureInfo.InvariantCulture), result.ProjectRevision);
            Revision = result.ProjectRevision; return result;
        }
        internal async Task Reject(ProjectCommandDto command, HttpStatusCode status, BackendErrorCode code, string? failureCode = null)
        {
            using HttpResponseMessage response = await Post(command, Revision);
            Assert.True(response.StatusCode == status, await response.Content.ReadAsStringAsync());
            BackendErrorResponse error = (await response.Content.ReadFromJsonAsync<BackendErrorResponse>(Json))!;
            Assert.Equal(code, error.Code); Assert.Equal(failureCode, error.FailureCode);
        }
    }

    protected sealed class PreparationExecutor : IBackendAudioPreparationExecutor
    {
        internal int Calls; internal bool Block; internal bool RejectInput; internal bool NoStream;
        internal CancellationToken Token; internal RenderSessionFailureException? Failure;
        internal readonly TaskCompletionSource Entered = new(TaskCreationOptions.RunContinuationsAsynchronously);
        internal readonly TaskCompletionSource Release = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public void ValidateInput(BackendAudioPreparationGrant grant) { }
        public async Task<LoadedWaveform?> ExecuteAsync(BackendAudioPreparationGrant grant, CancellationToken cancellationToken = default)
        {
            Calls++; Token = cancellationToken; Entered.TrySetResult(); if (Failure is not null) throw Failure;
            if (RejectInput) throw new IOException("/private/audio ffmpeg raw arguments");
            if (NoStream) return null;
            if (Block) await Release.Task.WaitAsync(cancellationToken);
            WaveformPeakBuilder builder = new(); builder.Append(new float[24000]); return new(new(9_000_000, 8000, 1, "pcm", "wav"), builder.Build(8000));
        }
    }


        protected sealed record PackageRenderCall(TaskCompletionSource Release);
protected sealed class PreviewRouteFactory : IRenderFrameSessionFactory, IBackendPreviewProfileCapability
    {
        internal int Created;
        internal int Disposed;
        internal List<string> Profiles { get; } = [];
        internal List<(int Width, int Height, bool Transparent, long TimeUs)> Frames { get; } = [];
        internal bool BlockRender;
        internal bool IgnoreRenderCancellation;
        internal Channel<PackageRenderCall> BlockedRenders { get; } = Channel.CreateUnbounded<PackageRenderCall>();
        internal ProjectSnapshot? Snapshot;
        internal Task<PackageRenderCall> NextRender() => BlockedRenders.Reader.ReadAsync().AsTask().WaitAsync(TimeSpan.FromSeconds(10));
        public ValueTask<BackendErrorResponse?> EnsureProfileAsync(string profile, CancellationToken cancellationToken = default)
        { Profiles.Add(profile); return ValueTask.FromResult<BackendErrorResponse?>(null); }
        public ValueTask<IRenderFrameSession> CreateAsync(ProjectSnapshot snapshot, CancellationToken cancellationToken = default)
        { Created++; Snapshot = snapshot; return ValueTask.FromResult<IRenderFrameSession>(new Session(this)); }
        private sealed class Session(PreviewRouteFactory owner) : IRenderFrameSession
        {
            public async ValueTask<RenderFrame> RenderAsync(RenderRequest request, CancellationToken cancellationToken = default)
            {
                RenderTarget target = request.ResolveTarget();
                lock (owner.Frames)
                    owner.Frames.Add((target.PixelWidth, target.PixelHeight, request.TransparentBackground, request.TimeUs));
                if (owner.BlockRender)
                {
                    TaskCompletionSource release = new(TaskCreationOptions.RunContinuationsAsynchronously);
                    owner.BlockedRenders.Writer.TryWrite(new(release));
                    if (owner.IgnoreRenderCancellation) await release.Task.ConfigureAwait(false);
                    else await release.Task.WaitAsync(cancellationToken).ConfigureAwait(false);
                }
                byte[] pixels = new byte[target.PixelWidth * target.PixelHeight * 4];
                return new RenderFrame(pixels, target, PixelFormat.Bgra8888Premultiplied, request.TimeUs);
            }
            public ValueTask DisposeAsync() { Interlocked.Increment(ref owner.Disposed); return ValueTask.CompletedTask; }
        }
    }


    protected static ProjectCommandRequest AnalysisCommand(Fixture fixture, string revision, ProjectCommandDto command)
    { RequestMetadataDto metadata = fixture.Metadata(); return new(revision, command, metadata.RequestId, metadata.HostInstanceId, metadata.ValidUntilUtc); }

    protected static async Task<JobResponse> CompleteAnalysis(Fixture fixture)
    {
        using HttpResponseMessage accepted = await fixture.Http.PostAsJsonAsync($"/api/v1/project-sessions/{fixture.Project.ProjectSessionId}/analysis-jobs", new AnalysisJobRequest("0", fixture.Metadata()), Json);
        JobResponse job = (await accepted.Content.ReadFromJsonAsync<JobResponse>(Json))!;
        await fixture.Analyzer.Entered.Task.WaitAsync(TimeSpan.FromSeconds(8)); fixture.Analyzer.Release.TrySetResult();
        await WaitUntil(() => fixture.Projects.ReadJob(fixture.Client.ClientId, job.JobId).Response!.State == "succeeded");
        return fixture.Projects.ReadJob(fixture.Client.ClientId, job.JobId).Response!;
    }

    protected static async Task BasicFfmpeg(string[] arguments)
    {
        ProcessStartInfo start = new(TestMediaToolPaths.Ffmpeg) { UseShellExecute = false, RedirectStandardError = true, RedirectStandardOutput = true };
        foreach (string argument in arguments) start.ArgumentList.Add(argument);
        using Process process = Process.Start(start)!;
        Task<string> error = process.StandardError.ReadToEndAsync();
        Task<string> output = process.StandardOutput.ReadToEndAsync();
        using CancellationTokenSource deadline = new(TimeSpan.FromSeconds(30));
        try { await process.WaitForExitAsync(deadline.Token); }
        finally { if (!process.HasExited) { process.Kill(entireProcessTree: true); await process.WaitForExitAsync(CancellationToken.None); } }
        Assert.True(process.ExitCode == 0, await error); _ = await output;
    }

    protected static async Task<ProjectCommandResponse> BasicMediaCommand(Fixture f, string revision, ProjectCommandDto command)
    {
        using HttpResponseMessage response = await f.Http.PostAsJsonAsync("/api/v1/project-sessions/" + f.Project.ProjectSessionId + "/commands", BasicMediaRequest(f, revision, command), Json);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        return (await response.Content.ReadFromJsonAsync<ProjectCommandResponse>(Json))!;
    }


    protected static ProjectCommandRequest BasicMediaRequest(Fixture f, string revision, ProjectCommandDto command)
    {
        RequestMetadataDto metadata = f.Metadata();
        return new(revision, command, metadata.RequestId, metadata.HostInstanceId, metadata.ValidUntilUtc);
    }

    protected static async Task<JobResponse> BasicMediaTerminal(Fixture f, JobResponse job)
    {
        using CancellationTokenSource deadline = new(TimeSpan.FromSeconds(30));
        do
        {
            job = (await f.Http.GetFromJsonAsync<JobResponse>("/api/v1/jobs/" + job.JobId, Json, deadline.Token))!;
            if (job.State is "succeeded" or "failed" or "cancelled") { Assert.Equal("succeeded", job.State); return job; }
            await Task.Delay(10, deadline.Token);
        } while (true);
    }

    protected static async Task<StoredAsset> BasicUpload(Fixture f, string name, byte[] bytes)
    {
        using ByteArrayContent content = new(bytes); content.Headers.ContentType = new("audio/wav");
        using HttpRequestMessage request = new(HttpMethod.Post, "/api/v1/assets"); request.Content = content;
        RequestMetadataDto metadata = f.Metadata();
        request.Headers.Add("X-Mako-Asset-Name", name);
        request.Headers.Add("X-Mako-Request-Id", metadata.RequestId);
        request.Headers.Add("X-Mako-Host-Instance-Id", metadata.HostInstanceId);
        request.Headers.Add("X-Mako-Valid-Until-Utc", metadata.ValidUntilUtc!.Value.ToString("O", CultureInfo.InvariantCulture));
        using HttpResponseMessage response = await f.Http.SendAsync(request);
        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        AssetResponse asset = (await response.Content.ReadFromJsonAsync<AssetResponse>(Json))!;
        return f.Resources.GetAuthorized(f.Client.ClientId, asset.AssetId);
    }

    protected static async Task<ProjectWaveformResponse> AssertBasicWaveform(Fixture f, string route, LoadedWaveform expected)
    {
        ProjectWaveformResponse metadata = (await f.Http.GetFromJsonAsync<ProjectWaveformResponse>(route + "/waveform", Json))!;
        Assert.True(metadata.Available); Assert.Equal(expected.Peaks.SampleCount.ToString(CultureInfo.InvariantCulture), metadata.SampleCount);
        Assert.Equal(expected.Peaks.LevelCount, metadata.Levels!.Length);
        foreach (WaveformLevelDto level in metadata.Levels)
        {
            byte[] bytes = await f.Http.GetByteArrayAsync(route + "/waveform/peaks?waveformId=" + metadata.WaveformId + "&level=" + level.Level + "&start=0&count=" + level.BucketCount);
            Assert.Equal(level.BucketCount * 8, bytes.Length);
            for (int index = 0; index < level.BucketCount; index++)
            {
                PeakRange peak = expected.Peaks.GetBucketPeak(level.Level, index);
                Assert.Equal(BitConverter.SingleToInt32Bits(peak.Min), BinaryPrimitives.ReadInt32LittleEndian(bytes.AsSpan(index * 8)));
                Assert.Equal(BitConverter.SingleToInt32Bits(peak.Max), BinaryPrimitives.ReadInt32LittleEndian(bytes.AsSpan(index * 8 + 4)));
            }
        }
        return metadata;
    }

    protected static (byte[] Bytes, LoadedWaveform Waveform) BasicWave(int rate, int sampleCount, int frequency)
    {
        short[] pcm = [.. Enumerable.Range(0, sampleCount).Select(index => (short)(Math.Sin(index * frequency * 2d * Math.PI / rate) * 20000))];
        using MemoryStream stream = new(); using BinaryWriter writer = new(stream);
        writer.Write("RIFF"u8); writer.Write(36 + sampleCount * 2); writer.Write("WAVEfmt "u8); writer.Write(16); writer.Write((short)1); writer.Write((short)1);
        writer.Write(rate); writer.Write(rate * 2); writer.Write((short)2); writer.Write((short)16); writer.Write("data"u8); writer.Write(sampleCount * 2);
        foreach (short value in pcm) writer.Write(value);
        var peaks = WaveformPeakPyramid.Build(pcm.Select(value => value / 32768f).ToArray(), rate);
        return (stream.ToArray(), new(new(peaks.DurationUs, rate, 1, "pcm_s16le", "wav"), peaks));
    }


    protected static async Task<byte[]> CapturePreviewPng(Fixture f, string revision)
    {
        PreviewSessionRequest request = new(new("project", f.Project.ProjectSessionId, revision), new(320, 180), Metadata: f.Metadata());
        using HttpResponseMessage createdResponse = await f.Http.PostAsJsonAsync("/api/v1/preview-sessions", request, Json);
        Assert.Equal(HttpStatusCode.Created, createdResponse.StatusCode);
        PreviewSessionResponse created = (await createdResponse.Content.ReadFromJsonAsync<PreviewSessionResponse>(Json))!;
        using HttpResponseMessage accepted = await f.Http.PostAsJsonAsync(
            $"/api/v1/preview-sessions/{created.PreviewId}/frame-requests", f.FrameRequest(created, 1, 0), Json);
        Assert.Equal(HttpStatusCode.Accepted, accepted.StatusCode);
        PreviewSessionStateResponse ready = await f.WaitReady(created.PreviewId);
        using HttpResponseMessage content = await f.Http.GetAsync(ready.Session.LatestFrame!.Content.ContentUrl);
        Assert.Equal(HttpStatusCode.OK, content.StatusCode);
        return await content.Content.ReadAsByteArrayAsync();
    }


    protected static byte[] CompressedCandidate(string profile)
    {
        if (profile == BackendAudioInputProfiles.Mp3)
        { byte[] frame = new byte[417]; frame[0] = 255; frame[1] = 251; frame[2] = 144; return frame; }
        byte[] flac = new byte[43]; "fLaC"u8.CopyTo(flac); flac[4] = 128; flac[7] = 34;
        BinaryPrimitives.WriteUInt16BigEndian(flac.AsSpan(8), 16); BinaryPrimitives.WriteUInt16BigEndian(flac.AsSpan(10), 4096);
        BinaryPrimitives.WriteUInt64BigEndian(flac.AsSpan(18), 48000UL << 44 | 1UL << 41 | 15UL << 36); return flac;
    }


    protected static LeadInStyleSpecDto InlineLeadInStyle { get; } = new(
        new("InlinePrefix", "Auto", 10, 0, 0), "StayWithLine",
        new("VolumeBars", 4, "Auto", .72, 48, .22, 3, .24, "Center", .38, [], null, "SilhouetteStyle"),
        new("DiscreteSteps", "LeftToRight", 0, 1, 0, .67, .06, .67, 0, 18, "0", "0"),
        new("Auto", null, 1), new(true, false));


    protected static OrchestrationStructureCommandResultDto NodeResult(ProjectCommandResponse result, string operation, int count)
    {
        Assert.True(result.Changed); Assert.NotNull(result.StructureResult);
        OrchestrationStructureCommandResultDto structure = result.StructureResult;
        Assert.Equal(operation, structure.Operation); Assert.True(structure.Changed);
        Assert.NotNull(structure.NodeId); Assert.NotNull(structure.CreatedNodeIds);
        Assert.Equal(count, structure.CreatedNodeIds.Length);
        Assert.Equal(structure.NodeId, structure.CreatedNodeIds[0]);
        Assert.Equal(count, structure.CreatedNodeIds.Distinct(StringComparer.Ordinal).Count());
        Assert.Equal(["orchestration", "renderInputs"], result.ChangeSet.Areas);
        return structure;
    }


    protected static async Task<JobResponse> NodeTerminal(Fixture f, HttpResponseMessage response)
    {
        Assert.True(response.StatusCode == HttpStatusCode.Accepted, await response.Content.ReadAsStringAsync());
        JobResponse accepted = (await response.Content.ReadFromJsonAsync<JobResponse>(Json))!;
        using CancellationTokenSource timeout = new(TimeSpan.FromSeconds(45));
        while (true)
        {
            JobResponse current = (await f.Http.GetFromJsonAsync<JobResponse>("/api/v1/jobs/" + accepted.JobId, Json, timeout.Token))!;
            if (current.State is "succeeded" or "failed" or "cancelled")
            { Assert.True(current.State == "succeeded", current.Error?.ToString()); return current; }
            await Task.Delay(10, timeout.Token);
        }
    }


    protected static Project PackageProject()
    {
        Project project = ProjectWorkspace.CreateNew("package-preview").Project;
        var contents = MakoKaraGenerator.TestSupport.EffectPackageFixture.Contents();
        return project with { Effects = new([contents]) };
    }


    protected static async Task RequestRouteFrame(Fixture f, PreviewSessionResponse preview, long sequence)
    {
        using HttpResponseMessage accepted = await f.Http.PostAsJsonAsync($"/api/v1/preview-sessions/{preview.PreviewId}/frame-requests",
            f.FrameRequest(preview, sequence, sequence), Json);
        Assert.Equal(HttpStatusCode.Accepted, accepted.StatusCode);
        Assert.NotNull((await f.WaitReady(preview.PreviewId)).Session.LatestFrame);
    }


    protected static Task<HttpResponseMessage> PostRawEditing(Fixture f, string revision, string command, string? requestId = null)
    {
        RequestMetadataDto metadata = f.Metadata();
        using JsonDocument parsed = JsonDocument.Parse(command);
        string body = JsonSerializer.Serialize(new { expectedRevision = revision, command = parsed.RootElement,
            requestId = requestId ?? metadata.RequestId, hostInstanceId = metadata.HostInstanceId, validUntilUtc = metadata.ValidUntilUtc }, Json);
        return f.Http.PostAsync($"/api/v1/project-sessions/{f.Project.ProjectSessionId}/commands", new StringContent(body, Encoding.UTF8, "application/json"));
    }


    protected static BackendRenderBackendConfiguration SdkV2GpuDevices()
    {
        BackendRenderBackendConfiguration configuration = new(new WorkerProcessOptions("missing-worker"), "vulkan");
        configuration.ConfigureGpuStreamDevice(_ => Task.FromResult(new RenderBackendDeviceInfoDto("fixture", "device", "driver", "1.3")));
        return configuration;
    }

    protected const string TemplateRoot = "/api/v1/template-libraries";

    protected static async Task<Fixture> TemplateFixture()
    { var fixture = await Fixture.Create(); fixture.Projects.ConfigureTemplateLibrary(); return fixture; }

    protected static string TemplateRequest(Fixture f, string revision, string command, RequestMetadataDto? metadata = null) =>
        "{\"expectedRevision\":" + JsonSerializer.Serialize(revision) + ",\"metadata\":" + JsonSerializer.Serialize(metadata ?? f.Metadata(), Json) + ",\"command\":" + command + "}";

    protected static Task<HttpResponseMessage> TemplatePost(Fixture f, string revision, string command, RequestMetadataDto? metadata = null, string library = "personal") =>
        f.Http.PostAsync(TemplateRoot + "/" + library + "/commands", new StringContent(TemplateRequest(f, revision, command, metadata), Encoding.UTF8, "application/json"));

    protected static async Task<TemplateLibraryCommandResponse> TemplateSuccess(HttpResponseMessage response)
    { Assert.Equal(HttpStatusCode.OK, response.StatusCode); return (await response.Content.ReadFromJsonAsync<TemplateLibraryCommandResponse>(Json))!; }

    protected static async Task<TemplateListResponse> TemplateList(Fixture f, string library = "personal") =>
        (await f.Http.GetFromJsonAsync<TemplateListResponse>(TemplateRoot + "/" + library + "/templates", Json))!;

    protected static async Task<byte[]> TransferBytes(IEnumerable<StyleTemplate> templates)
    {
        using TemporaryDirectory temporary = new(); string path = temporary.FilePath("source.mktpl");
        await StyleTemplateTransfer.WriteArchiveAsync(path, templates);
        return await File.ReadAllBytesAsync(path);
    }

    protected static async Task<TemplateArchiveExportResponse> TransferExport(Fixture f, string revision, string[] ids)
    {
        using var response = await f.Http.PostAsJsonAsync(TemplateRoot + "/personal/exports", new TemplateArchiveExportRequest(revision, ids, f.Metadata()), Json);
        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        return (await response.Content.ReadFromJsonAsync<TemplateArchiveExportResponse>(Json))!;
    }


    protected static async Task<TemplateImportPreflightResponse> TransferPreflight(Fixture f, byte[] bytes)
    {
        var asset = await f.Resources.UploadAsync(f.Client.ClientId, "templates.mktpl", "application/octet-stream", new MemoryStream(bytes));
        using var response = await f.Http.PostAsJsonAsync(TemplateRoot + "/personal/imports/preflight", new TemplateImportPreflightRequest(asset.AssetId, f.Metadata()), Json);
        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        return (await response.Content.ReadFromJsonAsync<TemplateImportPreflightResponse>(Json))!;
    }
}
