using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Backend.Rendering;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Media;
using MakoKaraGenerator.Core.Persistence;
using MakoKaraGenerator.Media;
using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.Rendering.Abstractions;
using MakoKaraGenerator.Rendering.Skia;
using MakoKaraGenerator.Runtime.Hosting;
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.Compilation;

namespace MakoKaraGenerator.Backend.Worker;

/// <summary>只消费 Host 私有 pipe 输入；不接受 HTTP 文件路径。</summary>
internal sealed class ProjectRuntimeInput : IDisposable
{
    private readonly FfmpegVideoFrameProvider _videos;
    private readonly bool _ownsVideos;
    private readonly ProjectRuntimeBackgroundGrant? _grant;
    private readonly MediaBindingOwner? _media;
    private ProjectRuntimeInput(ProjectSnapshot snapshot, string profile, ProjectRuntimeBackgroundGrant? grant,
        ReadOnlyMemory<byte> source, IScriptCompilationService compiler, MediaBindingOwner? media,
        FfmpegVideoFrameProvider? sharedVideos = null)
    {
        Snapshot = snapshot;
        SourceProfile = profile;
        _grant = grant;
        Source = source;
        Compiler = compiler;
        _media = media;
        if (sharedVideos is not null)
        {
            _videos = sharedVideos;
            _ownsVideos = false;
        }
        else
        {
            _videos = FfmpegVideoFrameProvider.CreateSelfContained();
            _ownsVideos = true;
        }
    }
    internal ProjectSnapshot Snapshot { get; }
    internal string SourceProfile { get; }
    internal ReadOnlyMemory<byte> Source { get; }
    internal IScriptCompilationService Compiler { get; }
    internal ProjectRuntimeBackgroundGrant? Grant => _grant;
    internal ProjectMediaFeatureBinding? MediaBinding => _media?.Binding;

    // CompiledEffectPackage 的只读验证结果按编译服务实例隔离。仅在同一流内复用上一代
    // 已验证的产物提供者，避免跳过本代文件、清单和授权校验，包闭包变化也会释放旧缓存。
    internal sealed class PreviewCompilation(FixedScriptArtifactProvider compiler, ProjectEffects effects)
    {
        private readonly (string, string)[] _packages = [.. effects.Packages.Select(p => (p.PackageId, p.Revision))];

        internal IScriptCompilationService Select(ProjectEffects next, IScriptCompilationService candidate)
            => candidate is FixedScriptArtifactProvider provider && _packages.Length == next.Packages.Length &&
                _packages.SequenceEqual(next.Packages.Select(p => (p.PackageId, p.Revision))) &&
                compiler.HasSameVerifiedArtifacts(provider) ? compiler : candidate;
    }

    internal PreviewCompilation? CapturePreviewCompilation() =>
        Compiler is FixedScriptArtifactProvider compiler && !Snapshot.Effects.Packages.IsEmpty
            ? new(compiler, Snapshot.Effects) : null;

    internal sealed record PreviewBasis(ProjectSnapshot Snapshot, string Profile, ReadOnlyMemory<byte> Bytes,
        IScriptCompilationService Compiler)
    {
        internal async Task<ProjectRuntimeInput> RecolorAsync(RgbaColor color, string? expectedHash, CancellationToken token,
            FfmpegVideoFrameProvider? sharedVideos = null)
        {
            token.ThrowIfCancellationRequested();
            var bytes = ProjectRuntimeInputCodec.RecolorPreview(Bytes.Span, color, out var media);
            if (bytes == null || WorkerProtocol.ComputeSha256(bytes) != expectedHash)
                throw new WorkerProtocolException("Preview delta source mismatch.", "ProjectRuntimeSourceMismatch");
            var next = Snapshot with { Composition = Snapshot.Composition with { BackgroundColor = color }, MediaFeatureInput = media };
            var binding = media == null ? null : await MediaBindingOwner.OpenAsync(next, media, null, token).ConfigureAwait(false);
            return new(next, Profile, null, bytes, Compiler, binding, sharedVideos);
        }
    }

    internal PreviewBasis? CapturePreviewBasis() => _grant == null && Snapshot.AudioSpectrum is null && Snapshot.Background == BackgroundSource.Color &&
        !ProjectRuntimeInputCodec.RequiresPackagePreparation(Snapshot) && Snapshot.MediaFeatureInput is null or MediaFeatureInput.AvailableSolid
        ? new(Snapshot, SourceProfile, Source, Compiler) : null;

    // 行宽测量只打开固定包目录，不启动脚本、音频或背景媒体会话。
    internal static async Task<IReadOnlyDictionary<(string, string), EffectPackageContents>?> ReadPackagesAsync(
        ReadOnlyMemory<byte> bytes, CancellationToken token, EffectPackageContentCache? packageCache = null)
    {
        Dictionary<(string, string), EffectPackageContents> packages = [];
        EffectPackageContentUsage packageUsage = new();
        foreach (var packageGrant in ProjectRuntimeInputCodec.ReadPackageGrants(bytes))
        {
            EnsureNoLinks(packageGrant.DirectoryPath, directory: true);
            var key = (packageGrant.PackageId, packageGrant.Revision);
            EffectPackageContents package;
            if (packageCache is not null && packageCache.TryGet(key, out EffectPackageContents? cached) && cached is not null)
            {
                packageUsage.Claim("manifest.json", cached.Manifest.Length);
                foreach (var file in cached.Files) packageUsage.Claim(file.Path, file.Content.Length);
                package = cached;
            }
            else
            {
                package = await EffectPackageStorage.ReadSupportedDirectoryWithUsageAsync(packageGrant.DirectoryPath,
                    null, packageUsage, token).ConfigureAwait(false);
                if (package.PackageId != packageGrant.PackageId || package.Revision != packageGrant.Revision)
                    throw new WorkerProtocolException("固定包目录身份已改变。", "ProjectRuntimeSourceChanged");
                packageCache?.Set(key, package);
            }
            packages.Add(key, package);
        }
        return packages.Count == 0 ? null : packages;
    }

    internal static async Task<ProjectRuntimeInput> OpenAsync(ReadOnlyMemory<byte> bytes, CancellationToken token,
        IScriptCompilationService? fixedCompiler = null,
        FfmpegVideoFrameProvider? sharedVideos = null,
        EffectPackageContentCache? packageCache = null, PreviewCompilation? priorCompilation = null)
    {
        var prepared = fixedCompiler is null ? WorkerScriptInputs.Read(bytes, token) : (Source: bytes, Compiler: fixedCompiler);
        bytes = prepared.Source;
        var packages = await ReadPackagesAsync(bytes, token, packageCache).ConfigureAwait(false);
        var input = ProjectRuntimeInputCodec.Decode(bytes, out var spectrumGrant, packages);
        if (input.Grant is { } grant)
        {
            EnsureNoLinks(grant.FilePath);
            if (!await WorkerMediaIdentity.VerifyAsync(grant.FilePath, grant.ByteLength, grant.Sha256,
                grant.Kind == BackgroundKind.Video, token).ConfigureAwait(false)) throw Changed();
            EnsureNoLinks(grant.FilePath);
        }
        token.ThrowIfCancellationRequested();
        AudioSpectrumTrack? track = null;
        MediaBindingOwner? media = null;
        try
        {
            if (spectrumGrant is not null) track = OpenSpectrum(spectrumGrant, token);
            var snapshot = track is null ? input.Snapshot : input.Snapshot with { AudioSpectrum = track };
            if (snapshot.MediaFeatureInput is { } mediaInput)
                media = await MediaBindingOwner.OpenAsync(snapshot, mediaInput, ProjectRuntimeInputCodec.ReadMediaGrant(bytes)?.ArtifactPath, token).ConfigureAwait(false);
            var compiler = priorCompilation?.Select(snapshot.Effects, prepared.Compiler) ?? prepared.Compiler;
            return new(snapshot, input.SourceProfile, input.Grant, bytes, compiler, media, sharedVideos);
        }
        catch
        {
            try { track?.Dispose(); }
            finally { media?.Dispose(); }
            throw;
        }
    }

    private static AudioSpectrumTrack OpenSpectrum(ProjectRuntimeSpectrumGrant grant, CancellationToken token)
    {
        try
        {
            EnsureNoLinks(grant.ArtifactPath);
            var stream = new FileStream(grant.ArtifactPath, FileMode.Open, FileAccess.Read, FileShare.Read,
                64 * 1024, FileOptions.RandomAccess);
            return AudioSpectrumTrack.Open(stream, grant.SourceHash, grant.Digest, token);
        }
        catch (InvalidDataException) { throw Changed(); }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        { throw new WorkerProtocolException("固定频谱制品不可用。", "ProjectRuntimeSourceUnavailable"); }
    }

    internal string BackgroundGrantKey => _grant is null
        ? "solid"
        : $"{_grant.Kind}|{_grant.FilePath}|{_grant.Sha256}|{_grant.ByteLength}|{_grant.Fit}|{_grant.Playback}";

    internal ProjectRenderSessionFactory CreateFactory(
        bool layoutReference = false, string? editingLineId = null, string? editingCueId = null, string? renderBackend = null,
        bool enableGpuPreview = false, bool enableGpuPreviewBenchmark = false, RuntimeGpuPreparation? gpuPreparation = null,
        bool graphPixelChecks = true, PreviewTransportKind? previewTransport = null)
        => new(Compiler, _videos,
            null, layoutReference, editingLineId, editingCueId, renderBackend, enableGpuPreview, enableGpuPreviewBenchmark, gpuPreparation,
            _media?.Binding, graphPixelChecks, previewTransport,
            sharedBackgroundResolverFactory: _grant is null ? null : provider => new GrantedBackgroundResolver(_grant, provider),
            backgroundGrantKey: BackgroundGrantKey);
    /// <summary>
    /// 双输出验证的透明半程：固定输入属于普通输出时，按同一快照另建透明无媒体输入和会话工厂；
    /// 没有媒体输入或已是透明输入时返回 null，沿用原工厂。
    /// </summary>
    internal async Task<TransparentRuntimeOutput?> CreateTransparentOutputAsync(string? renderBackend, CancellationToken token)
    {
        if (Snapshot.MediaFeatureInput is not { } input || input.Context.Mapping.OutputMode == MediaOutputMode.Transparent) return null;
        var basis = Snapshot with { MediaFeatureInput = null };
        var transparent = ProjectRuntimeMediaOutputs.TransparentNoMedia(basis, token)
            ?? throw new WorkerProtocolException("固定媒体输入没有对应的媒体依赖。", "ProjectRuntimeSourceMismatch");
        var snapshot = basis with { MediaFeatureInput = transparent };
        var media = await MediaBindingOwner.OpenAsync(snapshot, transparent, null, token).ConfigureAwait(false);
        try
        {
            ProjectRenderSessionFactory factory = new(Compiler, _videos,
                null, renderBackend: renderBackend,
                mediaBinding: media.Binding,
                sharedBackgroundResolverFactory: _grant is null ? null : provider => new GrantedBackgroundResolver(_grant, provider));
            return new(snapshot, factory, media);
        }
        catch { media.Dispose(); throw; }
    }

    public void Dispose()
    {
        try { Snapshot.AudioSpectrum?.Dispose(); }
        finally
        {
            try { _media?.Dispose(); }
            finally { if (_ownsVideos) _videos.Dispose(); }
        }
    }

    /// <summary>透明半程的快照、工厂及其媒体绑定所有权。</summary>
    internal sealed class TransparentRuntimeOutput(ProjectSnapshot snapshot, ProjectRenderSessionFactory factory, IDisposable owner) : IDisposable
    {
        internal RuntimeTransparentOutput Output { get; } = new(snapshot, factory);
        public void Dispose() => owner.Dispose();
    }

    /// <summary>Owns the validated artifact reader and the bounded sampler for this fixed runtime input only.</summary>
    private sealed class MediaBindingOwner : IDisposable
    {
        private static readonly MediaFeatureTrackCodec Codec = new(new MediaMomentKernel(), new MediaAbValueValidator());
        private readonly MediaFeatureSampler _sampler;
        private readonly IMediaFeatureTrackReader? _reader;
        private MediaBindingOwner(MediaFeatureSampler sampler, IMediaFeatureTrackReader? reader)
        { _sampler = sampler; _reader = reader; Binding = new(sampler); }
        internal ProjectMediaFeatureBinding Binding { get; }

        internal static async Task<MediaBindingOwner> OpenAsync(ProjectSnapshot snapshot, MediaFeatureInput input,
            string? artifactPath, CancellationToken token)
        {
            var plan = ProjectMediaDependencyResolver.Resolve(snapshot.Effects, snapshot.StyleOverride, snapshot.Lyrics,
                snapshot.LyricPresentation, snapshot.PresetApplications, token);
            var budget = new MediaWorkingSetBudget(MediaAbCapacityV1.MaximumRuntimeCpuCacheBytes);
            IMediaFeatureTrackReader? reader = null;
            try
            {
                if (input is MediaFeatureInput.AvailableFile file)
                {
                    if (artifactPath is null) throw new WorkerProtocolException("固定媒体特征缺少制品授权。", "ProjectRuntimeSourceUnavailable");
                    EnsureNoLinks(artifactPath);
                    var stream = new FileStream(artifactPath, FileMode.Open, FileAccess.Read, FileShare.Read, 1,
                        FileOptions.Asynchronous | FileOptions.RandomAccess);
                    try { reader = await Codec.OpenValidatedAsync(stream, file.Source, file.Artifact, budget, token).ConfigureAwait(false); }
                    catch { await stream.DisposeAsync().ConfigureAwait(false); throw; }
                }
                return new(new MediaFeatureSampler(input, plan, reader, budget, token), reader);
            }
            catch (MediaAbException error)
            {
                if (reader is not null) await reader.DisposeAsync().ConfigureAwait(false);
                throw new WorkerProtocolException("固定媒体特征制品不可用：" + error.Failure, "ProjectRuntimeSourceChanged");
            }
            catch
            {
                if (reader is not null) await reader.DisposeAsync().ConfigureAwait(false);
                throw;
            }
        }

        public void Dispose()
        {
            try { _sampler.Dispose(); }
            finally { _reader?.DisposeAsync().AsTask().GetAwaiter().GetResult(); }
        }
    }

    private sealed class GrantedBackgroundResolver(ProjectRuntimeBackgroundGrant grant, IVideoFrameProvider videos) : IBackgroundFrameSourceResolver
    {
        private readonly BackgroundFrameSourceResolver _resolver = new(videos);
        public IBackgroundFrameSource? Resolve(BackgroundSource source) => Resolve(source, CancellationToken.None);
        public IBackgroundFrameSource? Resolve(BackgroundSource source, CancellationToken token)
        {
            if (source.Kind != grant.Kind || source.Path != grant.LogicalPath || source.Media?.Hash != grant.Sha256
                || source.Media.ByteLength != grant.ByteLength || source.Fit != grant.Fit || source.Playback != grant.Playback)
                throw new WorkerProtocolException("背景来源与固定媒体授权不匹配。", "ProjectRuntimeSourceMismatch");
            EnsureNoLinks(grant.FilePath);
            return _resolver.Resolve(source with { Path = grant.FilePath }, token);
        }
        public void Dispose() => _resolver.Dispose();
    }
    private static void EnsureNoLinks(string path, bool directory = false)
    {
        FileSystemInfo? item = directory ? new DirectoryInfo(path) : new FileInfo(path);
        while (item is not null)
        {
            if (!item.Exists || item.Attributes.HasFlag(FileAttributes.ReparsePoint))
                throw new WorkerProtocolException("固定媒体授权文件不可用。", "ProjectRuntimeSourceUnavailable");
            item = item is FileInfo file ? file.Directory : ((DirectoryInfo)item).Parent;
        }
    }
    private static WorkerProtocolException Changed() => new("固定媒体内容已改变。", "ProjectRuntimeSourceChanged");
}
