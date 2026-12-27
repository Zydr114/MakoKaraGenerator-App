using System.Security.Cryptography;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Backend.Rendering;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Media;
using MakoKaraGenerator.Core.Persistence;
using MakoKaraGenerator.Rendering;

namespace MakoKaraGenerator.Backend.Hosting;

/// <summary>独立固定输入，最后一个引用结束后清理私有媒体副本。</summary>
public sealed class BackendPreparedProjectRuntimeInput : IDisposable
{
    private readonly SharedState _state;
    private IDisposable? _reference;
    private readonly object _disposeGate = new();
    internal BackendPreparedProjectRuntimeInput(ProjectSnapshot snapshot, byte[] bytes, ProjectRuntimeBackgroundGrant? grant,
        string? packageDirectory, StagedBackgroundMediaHandle? backgroundMedia = null, IDisposable? backgroundMediaReference = null,
        IDisposable? retainedAssetReference = null, BackendAudioSpectrumCache.Lease? spectrum = null)
    {
        Snapshot = snapshot;
        SourceBytes = bytes;
        Grant = grant;
        BackgroundMedia = backgroundMedia;
        _state = new(packageDirectory, backgroundMediaReference, retainedAssetReference, spectrum);
        _reference = _state.Acquire();
    }
    /// <summary>Host固定工程源对象。</summary>
    public ProjectSnapshot Snapshot { get; }
    /// <summary>完整私有Worker输入。</summary>
    public ReadOnlyMemory<byte> SourceBytes { get; }
    internal string? PreviewBaseHash { get; init; }
    public bool IsPreviewDelta => PreviewBaseHash != null;
    /// <summary>固定媒体私有授权，无背景时为空。</summary>
    public ProjectRuntimeBackgroundGrant? Grant { get; }
    /// <summary>独立引用计数的暂存背景媒体目录句柄；仅用于同会话预览更新复用，不持有旧特效包目录。</summary>
    internal StagedBackgroundMediaHandle? BackgroundMedia { get; }
    /// <summary>
    /// 作者草稿输入为 true：Worker 会话内图与材质执行逐像素检查（颜色预乘、材质区域越界）。
    /// 工程正式预览、模板库预览与导出为 false，不为检查读回。
    /// </summary>
    public bool GraphPixelChecks { get; internal init; }
    /// <summary>实际固定输入能力。</summary>
    public string SourceProfile => ProjectRuntimeInputCodec.IsRuntimeInput(SourceBytes.Span) ? ProjectRuntimeInputCodec.Profile : ProjectSnapshotSourceProfile.Select(Snapshot);
    /// <summary>调用者须在持有现有引用或注册表闸门时取得独立所有权。</summary>
    public IDisposable AcquireReference() => _state.Acquire();
    /// <summary>归还当前独立引用。</summary>
    public void Dispose()
    {
        lock (_disposeGate)
        {
            _reference?.Dispose();
            _reference = null;
        }
    }

    internal static bool HasSameBackgroundMediaIdentity(BackgroundSource previous, BackgroundSource current)
        => current.Kind is BackgroundKind.Image or BackgroundKind.Video
            && previous.Kind == current.Kind
            && current.Path is not null
            && string.Equals(previous.Path, current.Path, StringComparison.Ordinal)
            && previous.Media is { } prevMedia
            && current.Media is { } currMedia
            && string.Equals(prevMedia.Hash, currMedia.Hash, StringComparison.Ordinal)
            && prevMedia.ByteLength == currMedia.ByteLength
            && string.Equals(prevMedia.RelativePath, currMedia.RelativePath, StringComparison.Ordinal)
            && string.Equals(prevMedia.OriginalName, currMedia.OriginalName, StringComparison.Ordinal);

    internal static void DeletePreparedDirectory(string directory)
    {
        const int maxAttempts = 4;
        for (int attempt = 1; ; attempt++)
        {
            try
            {
                if (!OperatingSystem.IsWindows())
                    foreach (string folder in Directory.EnumerateDirectories(directory, "*", SearchOption.AllDirectories).Prepend(directory))
                        File.SetUnixFileMode(folder, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
                Directory.Delete(directory, true);
                return;
            }
            catch (DirectoryNotFoundException) when (!Directory.Exists(directory) && !File.Exists(directory)) { return; }
            catch (Exception error) when (OperatingSystem.IsWindows() && attempt < maxAttempts && error is IOException or UnauthorizedAccessException)
            {
                Thread.Sleep(attempt * 25);
            }
        }
    }

    internal sealed class StagedBackgroundMediaHandle(string directory)
    {
        private readonly object _gate = new();
        private string? _directory = directory;
        private int _references;
        private bool _releaseStarted;

        internal IDisposable Acquire()
        {
            lock (_gate)
            {
                ObjectDisposedException.ThrowIf(_releaseStarted, this);
                _references++;
                return new Reference(this);
            }
        }

        internal IDisposable? TryAcquire()
        {
            lock (_gate)
            {
                if (_releaseStarted) return null;
                _references++;
                return new Reference(this);
            }
        }

        private void Release()
        {
            lock (_gate)
            {
                if (_references > 1) { _references--; return; }
                // 文件系统清理失败仍由最后引用持有目录，禁止对部分清理的暂存媒体重新借用。
                _releaseStarted = true;
                if (_directory is { } target)
                {
                    DeletePreparedDirectory(target);
                    _directory = null;
                }
                _references = 0;
            }
        }

        private sealed class Reference(StagedBackgroundMediaHandle owner) : IDisposable
        {
            private StagedBackgroundMediaHandle? _owner = owner;
            private readonly object _disposeGate = new();
            public void Dispose()
            {
                lock (_disposeGate)
                {
                    _owner?.Release();
                    _owner = null;
                }
            }
        }
    }

    private sealed class SharedState(string? packageDirectory, IDisposable? backgroundMediaReference,
        IDisposable? retainedAssetReference, BackendAudioSpectrumCache.Lease? spectrum)
    {
        private readonly object _gate = new();
        private string? _packageDirectory = packageDirectory;
        private IDisposable? _backgroundMediaReference = backgroundMediaReference;
        private IDisposable? _retainedAssetReference = retainedAssetReference;
        private int _references;
        private bool _releaseStarted;
        internal IDisposable Acquire()
        {
            lock (_gate) { ObjectDisposedException.ThrowIf(_releaseStarted, this); _references++; return new Reference(this); }
        }
        private void Release()
        {
            IDisposable? assetToRelease = null;
            Exception? primary = null;
            lock (_gate)
            {
                if (_references > 1) { _references--; return; }
                // 文件系统清理失败仍由最后引用持有目录，禁止对部分清理的输入重新借用。
                _releaseStarted = true;
                if (_packageDirectory is { } directory)
                {
                    try { DeletePreparedDirectory(directory); _packageDirectory = null; }
                    catch (Exception error) { primary = error; }
                }
                if (_backgroundMediaReference is { } media)
                {
                    try { media.Dispose(); _backgroundMediaReference = null; }
                    catch (Exception error) { if (primary is null) primary = error; else primary.Data["SecondaryCleanupFailure"] = error; }
                }
                if (primary is null)
                {
                    assetToRelease = Interlocked.Exchange(ref _retainedAssetReference, null);
                    _references = 0;
                }
            }
            if (primary is not null) System.Runtime.ExceptionServices.ExceptionDispatchInfo.Capture(primary).Throw();
            try { assetToRelease?.Dispose(); }
            finally { spectrum?.Dispose(); }
        }
        private sealed class Reference(SharedState owner) : IDisposable
        {
            private SharedState? _owner = owner;
            private readonly object _disposeGate = new();
            public void Dispose()
            {
                lock (_disposeGate)
                {
                    _owner?.Release();
                    _owner = null;
                }
            }
        }
    }
}

/// <summary>Writer 内捕获授权；Writer 外复制固定媒体并验证完整长度/SHA。</summary>
public sealed class BackendProjectRuntimeInputLease : IDisposable
{
    private readonly ProjectSnapshot _snapshot;
    private readonly string? _directory;
    private readonly bool _assetPath;
    private IDisposable? _assetReference;
    private Action? _releaseRead;
    private int _started;
    internal BackendProjectRuntimeInputLease(ProjectSnapshot snapshot, string? directory, bool assetPath, Action releaseRead,
        IDisposable? assetReference = null)
    { _snapshot = snapshot; _directory = directory; _assetPath = assetPath; _releaseRead = releaseRead; _assetReference = assetReference; }

    /// <summary>Host背景媒体特征分析服务；未安装时媒体查询得到无背景贡献输入。</summary>
    public BackendMediaFeatureService? MediaFeatures { get; set; }
    internal BackendAudioSpectrumCache? AudioSpectra { get; set; }
    internal string? SpectrumSourcePath { get; init; }

    /// <summary>消费者以透明背景输出；媒体查询得到透明输出无背景贡献输入。</summary>
    public bool TransparentOutput { get; set; }

    /// <summary>导出等最终消费者等待背景分析完成，而不是固定为分析中输入。</summary>
    public bool WaitForMediaFeatures { get; set; }

    /// <summary>作者草稿输入要求 Worker 会话执行图／材质逐像素检查；见 <see cref="BackendPreparedProjectRuntimeInput.GraphPixelChecks"/>。</summary>
    internal bool GraphPixelChecks { get; set; }
    internal BackendPreparedProjectRuntimeInput? PreviewBasis { get; set; }

    /// <summary>测试专用准备闸门：模拟异步媒体准备耗时与取消。</summary>
    internal Func<CancellationToken, Task>? PrepareBarrierForTests { get; set; }

    /// <summary>
    /// 非最终消费者最多等待背景分析完成的时长；超时后按检查结果固定为分析中输入。
    /// 默认零（只等检查）；<see cref="WaitForMediaFeatures"/>为真时不限时等待。
    /// </summary>
    public TimeSpan MediaFeatureCompletionWait
    {
        get => _completionWait;
        set => _completionWait = value >= TimeSpan.Zero ? value : throw new ArgumentOutOfRangeException(nameof(value));
    }

    /// <summary>服务自有试样背景是确定的生成图片，分析一次后本次运行内复用；首个试样最多等这么久拿到最终结果。</summary>
    internal static readonly TimeSpan TemplateSampleMediaFeatureWait = TimeSpan.FromSeconds(20);
    private TimeSpan _completionWait;
    private TimeSpan CompletionWait => WaitForMediaFeatures ? Timeout.InfiniteTimeSpan : _completionWait;

    /// <summary>独立模板样本没有工程文件句柄，仅允许Color背景并复用完整固定包闭包准备。</summary>
    public static BackendProjectRuntimeInputLease CreateDetached(ProjectSnapshot snapshot)
    {
        ArgumentNullException.ThrowIfNull(snapshot);
        if (snapshot.Background != BackgroundSource.Color) throw new ArgumentException("独立样本须使用Color背景。", nameof(snapshot));
        return new(snapshot, null, false, static () => { });
    }

    /// <summary>
    /// 可信组合根生成的自有工坊媒体；准备结束前调用者持有其目录，仍复制并核验内容。
    /// 背景分析最多等待<see cref="TemplateSampleMediaFeatureWait"/>拿到最终结果。
    /// </summary>
    public static BackendProjectRuntimeInputLease CreateOwnedTemplateSample(ProjectSnapshot snapshot, string directory)
    {
        ArgumentNullException.ThrowIfNull(snapshot);
        string root = Path.GetFullPath(directory);
        if (snapshot.Background is not { Kind: BackgroundKind.Image, Media: not null, Path: { } path }
            || Path.GetFullPath(Path.GetDirectoryName(path)!) != root)
            throw new ArgumentException("试样背景必须属于其独立自有媒体目录。", nameof(snapshot));
        string? audio = ProjectRuntimeSpectrumGrant.Required(snapshot) ? snapshot.AudioPath : null;
        if (audio is not null && (!Path.IsPathFullyQualified(audio) || Path.GetDirectoryName(Path.GetFullPath(audio)) != root))
            throw new ArgumentException("试样音频必须属于其独立自有媒体目录。", nameof(snapshot));
        return new(snapshot, root, true, static () => { })
            { MediaFeatureCompletionWait = TemplateSampleMediaFeatureWait, SpectrumSourcePath = audio };
    }

    /// <summary>复制已授权媒体，完整校验后发布独立固定输入。</summary>
    public async Task<BackendOperationResult<BackendPreparedProjectRuntimeInput>> PrepareAsync(CancellationToken token = default)
    {
        ObjectDisposedException.ThrowIf(Interlocked.Exchange(ref _started, 1) != 0 || _releaseRead is null, this);
        string? packageDirectory = null;
        string? mediaDirectory = null;
        IDisposable? backgroundMediaReference = null;
        IDisposable? transferredAssetReference = null;
        BackendAudioSpectrumCache.Lease? spectrum = null;
        try
        {
            token.ThrowIfCancellationRequested();
            if (PrepareBarrierForTests is { } barrier)
                await barrier(token).ConfigureAwait(false);
            token.ThrowIfCancellationRequested();
            ProjectRuntimeSpectrumGrant? spectrumGrant = null;
            if (ProjectRuntimeSpectrumGrant.Required(_snapshot))
            {
                if (SpectrumSourcePath is not { } source || _snapshot.AudioMedia is not { } audio)
                    return SpectrumFailure("ProjectRuntimeAudioUnauthorized");
                if (AudioSpectra is null) return SpectrumFailure("WorkerAnalysisUnavailable");
                // 只使用捕获时固定的受管路径。原工程路径及输出是否混音均不决定读取权限。
                try
                {
                    ProjectDirectoryHandles.EnsurePathHasNoLinks(source);
                    BackendAudioInputInfo info;
                    using (var input = File.OpenRead(source))
                        info = BackendAudioInputClassifier.Classify(input, audio.ByteLength);
                    spectrum = await AudioSpectra.AcquireAsync(new(source, audio.ByteLength, audio.Hash, info.AudioProfile),
                        cancellationToken: token).ConfigureAwait(false);
                    spectrumGrant = new(AudioSpectrumTrack.Profile, spectrum.SourceHash, spectrum.Digest, spectrum.Path);
                }
                catch (WorkerProtocolException error) { return SpectrumFailure(error.Code); }
                catch (RenderSessionFailureException error) { return SpectrumFailure(error.Code); }
                catch (Exception error) when (error is IOException or UnauthorizedAccessException or InvalidDataException
                    or ArgumentException or NotSupportedException or OverflowException)
                { return SpectrumFailure("ProjectRuntimeSpectrumInvalid"); }
                token.ThrowIfCancellationRequested();
            }
            bool externalPackages = ProjectRuntimeInputCodec.RequiresPackagePreparation(_snapshot);
            if (spectrum is null && !externalPackages && !TransparentOutput && !GraphPixelChecks && PreviewBasis is { } prior &&
                ProjectRuntimeInputCodec.RecolorPreview(prior.SourceBytes.Span, _snapshot.Composition.BackgroundColor, out _) is { } bytes)
            {
                token.ThrowIfCancellationRequested();
                return BackendOperationResult<BackendPreparedProjectRuntimeInput>.Success(new(_snapshot, bytes, null, null)
                    { PreviewBaseHash = WorkerProtocol.ComputeSha256(prior.SourceBytes.Span) });
            }
            ProjectRuntimePackageGrant[] packageGrants = [];
            if (externalPackages)
            {
                packageDirectory = Directory.CreateTempSubdirectory("makokara-runtime-input-").FullName;
                if (!OperatingSystem.IsWindows()) File.SetUnixFileMode(packageDirectory, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
                List<ProjectRuntimePackageGrant> packages = [];
                EffectPackageContentUsage usage = new();
                foreach (var package in _snapshot.Effects.Packages)
                {
                    token.ThrowIfCancellationRequested();
                    usage.Claim("manifest.json", package.Manifest.Length);
                    foreach (var file in package.Files) usage.Claim(file.Path, file.Content.Length);
                    string directory = Path.Combine(packageDirectory, "packages", package.Revision.Replace(':', '_'));
                    EffectPackageStorage.Publish(directory, package);
                    if (!OperatingSystem.IsWindows())
                    {
                        foreach (string file in Directory.EnumerateFiles(directory, "*", SearchOption.AllDirectories))
                            File.SetUnixFileMode(file, UnixFileMode.UserRead);
                        foreach (string folder in Directory.EnumerateDirectories(directory, "*", SearchOption.AllDirectories).OrderByDescending(value => value.Length).Append(directory))
                            File.SetUnixFileMode(folder, UnixFileMode.UserRead | UnixFileMode.UserExecute);
                    }
                    packages.Add(new(package.PackageId, package.Revision, directory));
                }
                packageGrants = [.. packages];
            }
            if (_snapshot.Background == BackgroundSource.Color)
            {
                var (solid, _) = await BackendMediaFeatureInputs.AttachAsync(_snapshot, null, MediaFeatures, TransparentOutput, CompletionWait, token).ConfigureAwait(false);
                var result = new BackendPreparedProjectRuntimeInput(_snapshot,
                    ProjectRuntimeInputCodec.Encode(solid, null, packageGrants, spectrum: spectrumGrant), null, packageDirectory, spectrum: spectrum)
                    { GraphPixelChecks = GraphPixelChecks };
                spectrum = null;
                packageDirectory = null; return BackendOperationResult<BackendPreparedProjectRuntimeInput>.Success(result);
            }
            if (_directory is null || _snapshot.Background is not { Media: { } media, Path: { } path } background
                || background.Kind is not (BackgroundKind.Image or BackgroundKind.Video)) return Unavailable();
            string grantPath;
            BackendPreparedProjectRuntimeInput.StagedBackgroundMediaHandle? backgroundMedia = null;
            if (TryReuseStagedBackgroundMedia(background, media, out string? reusedPath, out BackendPreparedProjectRuntimeInput.StagedBackgroundMediaHandle? reusedHandle,
                out IDisposable? reusedReference))
            {
                grantPath = reusedPath!;
                backgroundMedia = reusedHandle;
                backgroundMediaReference = reusedReference;
            }
            else
            {
                string root = Path.GetFullPath(_directory);
                string expected = _assetPath ? Path.GetFullPath(path)
                    : Path.GetFullPath(Path.Combine(root, media.RelativePath.Replace('/', Path.DirectorySeparatorChar)));
                string normalizedPath = OperatingSystem.IsWindows() ? path.Replace('/', Path.DirectorySeparatorChar) : path;
                if (expected != normalizedPath || Path.GetFullPath(path) != expected || !Directory.Exists(root) || !File.Exists(expected)) return Unavailable();
                ProjectDirectoryHandles.EnsurePathHasNoLinks(expected);
                if (!await MediaIdentityVerificationCache.VerifyOrReuseAsync(expected, media.ByteLength, media.Hash, token).ConfigureAwait(false))
                    return Changed();

                const long SmallMediaCopyThresholdBytes = 4L * 1024 * 1024;
                bool canBorrowManagedImmutableAsset = media.ByteLength > SmallMediaCopyThresholdBytes
                    && _assetPath
                    && _assetReference is not null;
                if (canBorrowManagedImmutableAsset)
                {
                    // 大体积受管不可变媒体直接引用原始存储路径，并将资产引用所有权移交给固定输入，
                    // 避免整片拷贝同时确保预览/导出生命周期内不受工程关闭、撤销淘汰或过期清理影响。
                    grantPath = expected;
                    transferredAssetReference = Interlocked.Exchange(ref _assetReference, null);
                }
                else
                {
                    // 小体积媒体以及非受管工程目录文件一律生成私有只读副本，彻底隔离外部修改或删除。
                    mediaDirectory = Directory.CreateTempSubdirectory("makokara-runtime-input-").FullName;
                    if (!OperatingSystem.IsWindows()) File.SetUnixFileMode(mediaDirectory, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
                    string output = Path.Combine(mediaDirectory, Path.GetFileName(media.RelativePath));
                    File.Copy(expected, output, overwrite: false);
                    if (!OperatingSystem.IsWindows()) File.SetUnixFileMode(output, UnixFileMode.UserRead);
                    grantPath = output;
                    backgroundMedia = new(mediaDirectory);
                    backgroundMediaReference = backgroundMedia.Acquire();
                    mediaDirectory = null;
                }
            }
            var grant = new ProjectRuntimeBackgroundGrant(background.Kind, media.RelativePath, grantPath, media.Hash,
                media.ByteLength, media.OriginalName, background.Fit, background.Playback);
            var (attached, artifact) = await BackendMediaFeatureInputs.AttachAsync(_snapshot, grantPath, MediaFeatures, TransparentOutput, CompletionWait, token).ConfigureAwait(false);
            var prepared = new BackendPreparedProjectRuntimeInput(_snapshot,
                ProjectRuntimeInputCodec.Encode(attached, grant, packageGrants, artifact, spectrumGrant),
                grant, packageDirectory, backgroundMedia, backgroundMediaReference, transferredAssetReference, spectrum)
                { GraphPixelChecks = GraphPixelChecks };
            spectrum = null;
            packageDirectory = null;
            backgroundMediaReference = null;
            transferredAssetReference = null;
            return BackendOperationResult<BackendPreparedProjectRuntimeInput>.Success(prepared);
        }
        catch (SnapshotContractException error)
        { return BackendOperationResult<BackendPreparedProjectRuntimeInput>.Rejected(new(error.Code == "SnapshotSizeExceeded" ? BackendErrorCode.ResourceTooLarge : BackendErrorCode.CommandNotSupported,
            "固定运行输入无法准备。", "source", FailureCode: error.Code)); }
        catch (EffectPackageException error)
        { return BackendOperationResult<BackendPreparedProjectRuntimeInput>.Rejected(new(error.Code is "PackageFileCapacityExceeded" or "PackageFileBudgetExceeded"
            or "PackageFileCountExceeded" or "PackageContentBudgetExceeded" ? BackendErrorCode.ResourceTooLarge : BackendErrorCode.CommandNotSupported,
            "固定包闭包无法准备。", "source", FailureCode: error.Code)); }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or ArgumentException or NotSupportedException or OverflowException)
        { return Unavailable(); }
        finally
        {
            try
            {
                try { backgroundMediaReference?.Dispose(); }
                finally
                {
                    try { if (mediaDirectory is not null) BackendPreparedProjectRuntimeInput.DeletePreparedDirectory(mediaDirectory); }
                    finally { if (packageDirectory is not null) BackendPreparedProjectRuntimeInput.DeletePreparedDirectory(packageDirectory); }
                }
            }
            finally
            {
                try
                {
                    try { spectrum?.Dispose(); }
                    finally { transferredAssetReference?.Dispose(); }
                }
                finally
                {
                    try { Interlocked.Exchange(ref _assetReference, null)?.Dispose(); }
                    finally { Interlocked.Exchange(ref _releaseRead, null)?.Invoke(); }
                }
            }
        }
    }

    private bool TryReuseStagedBackgroundMedia(BackgroundSource background, MediaFileRevision media,
        out string? stagedFilePath, out BackendPreparedProjectRuntimeInput.StagedBackgroundMediaHandle? handle,
        out IDisposable? handleReference)
    {
        stagedFilePath = null;
        handle = null;
        handleReference = null;
        if (GraphPixelChecks || PreviewBasis is not { GraphPixelChecks: false, Grant: { } priorGrant, BackgroundMedia: { } priorHandle } prior)
            return false;
        if (!BackendPreparedProjectRuntimeInput.HasSameBackgroundMediaIdentity(prior.Snapshot.Background, background)
            || priorGrant.Kind != background.Kind
            || !string.Equals(priorGrant.LogicalPath, media.RelativePath, StringComparison.Ordinal)
            || !string.Equals(priorGrant.Sha256, media.Hash, StringComparison.Ordinal)
            || priorGrant.ByteLength != media.ByteLength
            || !string.Equals(priorGrant.OriginalName, media.OriginalName, StringComparison.Ordinal))
            return false;
        IDisposable? reference = priorHandle.TryAcquire();
        if (reference is null) return false;
        try
        {
            string stagedPath = priorGrant.FilePath;
            if (!File.Exists(stagedPath)) { reference.Dispose(); return false; }
            ProjectDirectoryHandles.EnsurePathHasNoLinks(stagedPath);
            FileInfo info = new(stagedPath);
            if (!info.Exists || info.Length != media.ByteLength) { reference.Dispose(); return false; }
            stagedFilePath = stagedPath;
            handle = priorHandle;
            handleReference = reference;
            return true;
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or ArgumentException or NotSupportedException)
        {
            reference.Dispose();
            return false;
        }
    }
    /// <summary>归还当前独立引用。</summary>
    public void Dispose()
    {
        if (Interlocked.CompareExchange(ref _started, 1, 0) == 0)
        {
            try { Interlocked.Exchange(ref _assetReference, null)?.Dispose(); }
            finally { Interlocked.Exchange(ref _releaseRead, null)?.Invoke(); }
        }
    }
    private static BackendOperationResult<BackendPreparedProjectRuntimeInput> Unavailable() => BackendOperationResult<BackendPreparedProjectRuntimeInput>.Rejected(new(
        BackendErrorCode.CommandNotSupported, "固定媒体授权闭包不可用。", "background", FailureCode: "ProjectRuntimeSourceUnavailable"));
    private static BackendOperationResult<BackendPreparedProjectRuntimeInput> Changed() => BackendOperationResult<BackendPreparedProjectRuntimeInput>.Rejected(new(
        BackendErrorCode.CommandNotSupported, "固定媒体长度或内容已改变。", "background", FailureCode: "ProjectRuntimeSourceChanged"));
    private static BackendOperationResult<BackendPreparedProjectRuntimeInput> SpectrumFailure(string code) =>
        BackendOperationResult<BackendPreparedProjectRuntimeInput>.Rejected(new(
            BackendErrorCode.TaskUnavailable, "主音轨频谱输入无法准备。", "audio", FailureCode: code));
}

public sealed partial class ProjectSession
{
    private readonly object _pinnedInputReadGate = new();
    private int _pinnedInputReaders;
    private TaskCompletionSource? _pinnedInputReadsDrained;

    /// <summary>Registry-installed background media-feature analysis; never owned by this session.</summary>
    internal BackendMediaFeatureService? MediaFeatures { get; set; }
    internal BackendAudioSpectrumCache? AudioSpectra { get; set; }
    internal ResourceStore? SpectrumResources { get; set; }

    /// <summary>测试专用准备闸门，传递给新获取的运行时输入租约。</summary>
    internal Func<CancellationToken, Task>? PrepareBarrierForTests { get; set; }

    // Only under Writer after owner/revision/close checks. No IO or Worker operation.
    internal BackendProjectRuntimeInputLease AcquireProjectRuntimeInput(ProjectSnapshot snapshot)
    {
        lock (_pinnedInputReadGate)
            if (_pinnedInputReaders++ == 0) _pinnedInputReadsDrained = new(TaskCreationOptions.RunContinuationsAsynchronously);
        IDisposable? assetReference = null;
        IDisposable? audioReference = null;
        bool assetPath = snapshot.Background.Path is { } path && _backgroundHistory.ContainsKey(path);
        try
        {
            if (assetPath) assetReference = _backgroundHistory[snapshot.Background.Path!].AcquireReference();
            string? source = null;
            if (SpectrumResources is { } resources && !string.IsNullOrEmpty(AudioAssetId)
                && snapshot.AudioMedia is { } media && ProjectRuntimeSpectrumGrant.Required(snapshot))
            {
                try
                {
                    audioReference = resources.AcquireReference(OwnerClientId, AudioAssetId, out StoredAsset audio);
                    if (media.Hash == audio.Sha256 && media.ByteLength == audio.Size) source = audio.StoragePath;
                }
                catch (ResourceStoreException) { /* 缺少授权时由 PrepareAsync 返回具名失败，绝不回退到工程路径。 */ }
            }
            return new(snapshot, assetPath ? Path.GetDirectoryName(snapshot.Background.Path) : PinnedInputDirectory,
                assetPath, audioReference is null ? ReleasePinnedInputRead : ReleaseAudioRead, assetReference)
            {
                MediaFeatures = MediaFeatures, PrepareBarrierForTests = PrepareBarrierForTests,
                AudioSpectra = AudioSpectra, SpectrumSourcePath = source,
            };
        }
        catch
        {
            try { assetReference?.Dispose(); }
            finally { ReleaseAudioRead(); }
            throw;
        }

        void ReleaseAudioRead()
        {
            try { audioReference?.Dispose(); }
            finally { ReleasePinnedInputRead(); }
        }
    }

    private void ReleasePinnedInputRead()
    {
        lock (_pinnedInputReadGate)
            if (--_pinnedInputReaders == 0) _pinnedInputReadsDrained!.TrySetResult();
    }

    // Closing admission is blocked under Writer before this is called. Never await under Writer.
    internal Task DrainPinnedInputReadsAsync()
    {
        lock (_pinnedInputReadGate)
            return _pinnedInputReaders == 0 ? Task.CompletedTask : _pinnedInputReadsDrained!.Task;
    }
}
