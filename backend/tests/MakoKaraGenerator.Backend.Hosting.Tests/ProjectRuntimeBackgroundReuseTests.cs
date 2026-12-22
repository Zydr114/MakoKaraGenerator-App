using System.Diagnostics;
using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json.Nodes;
using MakoKaraGenerator.Application;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Backend.Rendering;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Time;
using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.TestSupport;
using SkiaSharp;

namespace MakoKaraGenerator.Backend.Hosting.Tests;

public sealed class ProjectRuntimeBackgroundReuseTests
{
    [Fact]
    public async Task 同会话歌词样式适配与特效包编辑复用暂存背景且释放旧代不删背景但删旧包目录()
    {
        using TemporaryDirectory directory = new();
        var (session, media, path) = await CreateMediaSessionAsync(directory.Path, CreatePngBytes(), BackgroundKind.Image, withPackage: true);

        var capture1 = await session.CapturePreviewInputAsync("client", "0", new NeverFactory(), null, captureRuntimeSource: true);
        Assert.Null(capture1.Error);
        BackendPreparedProjectRuntimeInput prepared1;
        using (var lease1 = capture1.RuntimeInput!)
        {
            var result1 = await lease1.PrepareAsync();
            Assert.True(result1.Accepted, result1.Error?.Message);
            prepared1 = result1.Response!;
        }

        string stagedBackgroundPath = prepared1.Grant!.FilePath;
        string stagedBackgroundDir = Path.GetDirectoryName(stagedBackgroundPath)!;
        var decodedGrant1 = await DecodeGrantWithPackagesAsync(prepared1.SourceBytes);
        string packageDir1 = Assert.Single(ProjectRuntimeInputCodec.ReadPackageGrants(prepared1.SourceBytes)).DirectoryPath;
        Assert.True(File.Exists(stagedBackgroundPath));
        Assert.True(Directory.Exists(packageDir1));
        Assert.NotEqual(stagedBackgroundDir, Path.GetDirectoryName(Path.GetDirectoryName(packageDir1)!)!);
        Assert.Equal(BackgroundFit.Contain, decodedGrant1!.Fit);
        Assert.Equal(BackgroundPlaybackMode.Loop, decodedGrant1.Playback);

        BackendPreviewPinnedInput basis1 = capture1.Input! with { PreparedInput = prepared1 };

        // 同会话修改歌词、背景色、Fit、Playback 以及替换外部特效包。
        Project edited = session.Workspace.Project with
        {
            Composition = session.Workspace.Project.Composition with { BackgroundColor = new(12, 34, 56, 255) },
            Background = session.Workspace.Project.Background with { Fit = BackgroundFit.Cover, Playback = BackgroundPlaybackMode.FreezeLastFrame },
            Lyrics = LyricsDocument.Create([LyricLine.Create("line-2", "Edited lyric", TimeRange.Create(0, 1_000_000), TimingStatus.Imported)]),
            Effects = new([CreateExternalAssetPackage("pkg.reuse.two", 2)]),
        };
        ProjectSession editedSession = AdoptSameSession(session, edited);

        var capture2 = await editedSession.CapturePreviewInputAsync("client", editedSession.ProjectRevision.ToString(CultureInfo.InvariantCulture),
            new NeverFactory(), null, captureRuntimeSource: true, previewBasis: basis1);
        Assert.Null(capture2.Error);
        BackendPreparedProjectRuntimeInput prepared2;
        using (var lease2 = capture2.RuntimeInput!)
        {
            Assert.Same(prepared1, lease2.PreviewBasis);
            var result2 = await lease2.PrepareAsync();
            Assert.True(result2.Accepted, result2.Error?.Message);
            prepared2 = result2.Response!;
        }

        string packageDir2 = Assert.Single(ProjectRuntimeInputCodec.ReadPackageGrants(prepared2.SourceBytes)).DirectoryPath;
        var decodedGrant2 = await DecodeGrantWithPackagesAsync(prepared2.SourceBytes);
        Assert.Equal(stagedBackgroundPath, prepared2.Grant!.FilePath);
        Assert.Equal(stagedBackgroundPath, decodedGrant2!.FilePath);
        Assert.Equal(BackgroundFit.Cover, prepared2.Grant.Fit);
        Assert.Equal(BackgroundFit.Cover, decodedGrant2.Fit);
        Assert.Equal(BackgroundPlaybackMode.FreezeLastFrame, prepared2.Grant.Playback);
        Assert.Equal(BackgroundPlaybackMode.FreezeLastFrame, decodedGrant2.Playback);
        Assert.Equal(media.Hash, prepared2.Grant.Sha256);
        Assert.Equal(media.ByteLength, prepared2.Grant.ByteLength);
        Assert.NotEqual(packageDir1, packageDir2);
        Assert.True(Directory.Exists(packageDir2));

        // 释放旧代输入：旧特效包目录立即删除，共享暂存背景仍保持完好。
        prepared1.Dispose();
        Assert.False(Directory.Exists(packageDir1));
        Assert.True(File.Exists(stagedBackgroundPath));
        Assert.True(Directory.Exists(packageDir2));

        // 释放最后一代输入：新特效包目录和共享暂存背景目录均被删除。
        prepared2.Dispose();
        Assert.False(Directory.Exists(packageDir2));
        Assert.False(File.Exists(stagedBackgroundPath));
        Assert.False(Directory.Exists(stagedBackgroundDir));
    }

    [Fact]
    public async Task 基线为空或背景身份变化或暂存文件异常时回退完整拷贝与校验()
    {
        using TemporaryDirectory directory = new();
        byte[] bytesA = CreatePngBytes(new SKColor(40, 80, 120, 255));
        var (session, _, _) = await CreateMediaSessionAsync(directory.Path, bytesA, BackgroundKind.Image, withPackage: false);

        async Task<(BackendPreviewPinnedInput Pinned, BackendPreparedProjectRuntimeInput Prepared)> CaptureAndPrepare(
            ProjectSession target, BackendPreviewPinnedInput? basis)
        {
            var capture = await target.CapturePreviewInputAsync("client", target.ProjectRevision.ToString(CultureInfo.InvariantCulture),
                new NeverFactory(), null, captureRuntimeSource: true, previewBasis: basis);
            Assert.Null(capture.Error);
            using var lease = capture.RuntimeInput!;
            var prepared = await lease.PrepareAsync();
            Assert.True(prepared.Accepted, prepared.Error?.Message);
            return (capture.Input! with { PreparedInput = prepared.Response! }, prepared.Response!);
        }

        // 1. PreviewBasis 为 null -> 完整拷贝。
        var (pinned1, prepared1) = await CaptureAndPrepare(session, null);
        string path1 = prepared1.Grant!.FilePath;

        // 2. 不同 ProjectSession -> CapturePreviewInputAsync 不附加 PreviewBasis -> 新路径。
        var (otherSession, _, _) = await CreateMediaSessionAsync(directory.Path, bytesA, BackgroundKind.Image, withPackage: false);
        var (_, preparedOther) = await CaptureAndPrepare(otherSession, pinned1);
        Assert.NotEqual(path1, preparedOther.Grant!.FilePath);
        preparedOther.Dispose();

        // 3. 背景媒体身份变化（更换图片）-> 新路径。
        byte[] bytesB = CreatePngBytes(new SKColor(200, 50, 50, 255));
        MediaFileRevision mediaB = new(WorkerProtocol.ComputeSha256(bytesB), bytesB.Length, "other.png");
        string sourcePathB = Path.Combine(directory.Path, mediaB.RelativePath);
        Directory.CreateDirectory(Path.GetDirectoryName(sourcePathB)!);
        await File.WriteAllBytesAsync(sourcePathB, bytesB);
        Project changedBg = session.Workspace.Project with
        {
            Background = new() { Kind = BackgroundKind.Image, Path = sourcePathB, Media = mediaB }
        };
        AdoptSameSession(session, changedBg);
        var (_, preparedChangedBg) = await CaptureAndPrepare(session, pinned1);
        Assert.NotEqual(path1, preparedChangedBg.Grant!.FilePath);
        preparedChangedBg.Dispose();

        // 恢复原背景以测试暂存文件校验失败时的回退。
        MediaFileRevision mediaA = new(WorkerProtocol.ComputeSha256(bytesA), bytesA.Length, "image.png");
        string sourcePathA = Path.Combine(directory.Path, mediaA.RelativePath);
        AdoptSameSession(session, session.Workspace.Project with
        {
            Background = new() { Kind = BackgroundKind.Image, Path = sourcePathA, Media = mediaA }
        });

        // 4. 暂存文件长度改变 -> 回退完整拷贝。
        if (!OperatingSystem.IsWindows()) File.SetUnixFileMode(path1, UnixFileMode.UserRead | UnixFileMode.UserWrite);
        await File.WriteAllBytesAsync(path1, [1, 2, 3]);
        var (_, preparedLengthFallback) = await CaptureAndPrepare(session, pinned1);
        Assert.NotEqual(path1, preparedLengthFallback.Grant!.FilePath);
        Assert.Equal(bytesA, await File.ReadAllBytesAsync(preparedLengthFallback.Grant.FilePath));
        preparedLengthFallback.Dispose();

        // 5. 暂存文件缺失 -> 回退完整拷贝。
        File.Delete(path1);
        var (_, preparedMissingFallback) = await CaptureAndPrepare(session, pinned1);
        Assert.NotEqual(path1, preparedMissingFallback.Grant!.FilePath);
        Assert.Equal(bytesA, await File.ReadAllBytesAsync(preparedMissingFallback.Grant.FilePath));
        preparedMissingFallback.Dispose();

        // 6. 暂存文件为符号链接 -> 回退完整拷贝。
        if (!OperatingSystem.IsWindows())
        {
            File.CreateSymbolicLink(path1, sourcePathA);
            var (_, preparedSymlinkFallback) = await CaptureAndPrepare(session, pinned1);
            Assert.NotEqual(path1, preparedSymlinkFallback.Grant!.FilePath);
            Assert.Equal(bytesA, await File.ReadAllBytesAsync(preparedSymlinkFallback.Grant.FilePath));
            preparedSymlinkFallback.Dispose();
        }

        // 7. 先前输入已释放（句柄不可再获取引用）-> 回退完整拷贝。
        prepared1.Dispose();
        var (_, preparedDisposedFallback) = await CaptureAndPrepare(session, pinned1);
        Assert.NotEqual(path1, preparedDisposedFallback.Grant!.FilePath);
        Assert.Equal(bytesA, await File.ReadAllBytesAsync(preparedDisposedFallback.Grant.FilePath));
        preparedDisposedFallback.Dispose();
    }

    [Fact]
    public async Task 多兆字节背景媒体连续十次编辑零冗余拷贝且准备耗时显著低于完整暂存()
    {
        using TemporaryDirectory directory = new();
        // 16 MiB 模拟多兆字节视频背景文件。
        byte[] payload = new byte[16 * 1024 * 1024];
        new Random(42).NextBytes(payload);
        var (session, _, _) = await CreateMediaSessionAsync(directory.Path, payload, BackgroundKind.Video, withPackage: false);

        // 首次暂存（冷启动，拷贝 1 次）。
        var initialCapture = await session.CapturePreviewInputAsync("client", "0", new NeverFactory(), null, captureRuntimeSource: true);
        Assert.Null(initialCapture.Error);
        BackendPreparedProjectRuntimeInput initialPrepared;
        using (var lease = initialCapture.RuntimeInput!)
        {
            var res = await lease.PrepareAsync();
            Assert.True(res.Accepted, res.Error?.Message);
            initialPrepared = res.Response!;
        }
        string initialStagedPath = initialPrepared.Grant!.FilePath;
        BackendPreviewPinnedInput currentBasis = initialCapture.Input! with { PreparedInput = initialPrepared };
        BackendPreparedProjectRuntimeInput activePrepared = initialPrepared;

        const int editCount = 10;
        var reusedPaths = new HashSet<string>(StringComparer.Ordinal) { initialStagedPath };
        Stopwatch reusedWatch = Stopwatch.StartNew();
        try
        {
            for (int i = 1; i <= editCount; i++)
            {
                AdoptSameSession(session, session.Workspace.Project with
                {
                    Lyrics = LyricsDocument.Create([LyricLine.Create($"line-{i}", $"Lyric edit {i}", TimeRange.Create(0, 2_000_000), TimingStatus.Imported)]),
                    Background = session.Workspace.Project.Background with
                    {
                        Fit = i % 2 == 0 ? BackgroundFit.Contain : BackgroundFit.Cover,
                        Playback = i % 2 == 0 ? BackgroundPlaybackMode.Loop : BackgroundPlaybackMode.FreezeLastFrame,
                    },
                });
                var cap = await session.CapturePreviewInputAsync("client", session.ProjectRevision.ToString(CultureInfo.InvariantCulture),
                    new NeverFactory(), null, captureRuntimeSource: true, previewBasis: currentBasis);
                Assert.Null(cap.Error);
                using var lease = cap.RuntimeInput!;
                var res = await lease.PrepareAsync();
                Assert.True(res.Accepted, res.Error?.Message);
                BackendPreparedProjectRuntimeInput nextPrepared = res.Response!;
                // 回归断言：同会话连续编辑不得创建任何新的背景暂存文件路径。
                Assert.Equal(initialStagedPath, nextPrepared.Grant!.FilePath);
                reusedPaths.Add(nextPrepared.Grant.FilePath);
                activePrepared.Dispose();
                activePrepared = nextPrepared;
                currentBasis = cap.Input! with { PreparedInput = nextPrepared };
            }
        }
        finally
        {
            reusedWatch.Stop();
            activePrepared.Dispose();
        }
        Assert.Single(reusedPaths);
        Assert.False(File.Exists(initialStagedPath));

        // 对比基线：无 PreviewBasis 时 10 次完整暂存（每次拷贝 16 MiB + SHA-256）。
        var fullPaths = new HashSet<string>(StringComparer.Ordinal);
        Stopwatch fullWatch = Stopwatch.StartNew();
        for (int i = 1; i <= editCount; i++)
        {
            var cap = await session.CapturePreviewInputAsync("client", session.ProjectRevision.ToString(CultureInfo.InvariantCulture),
                new NeverFactory(), null, captureRuntimeSource: true, previewBasis: null);
            Assert.Null(cap.Error);
            using var lease = cap.RuntimeInput!;
            var res = await lease.PrepareAsync();
            Assert.True(res.Accepted, res.Error?.Message);
            using var prepared = res.Response!;
            fullPaths.Add(prepared.Grant!.FilePath);
        }
        fullWatch.Stop();
        Assert.Equal(editCount, fullPaths.Count);
        Assert.True(reusedWatch.Elapsed < fullWatch.Elapsed / 2,
            $"Expected reused 10-edit PrepareAsync ({reusedWatch.Elapsed.TotalMilliseconds:F1} ms) to be much faster than full staging ({fullWatch.Elapsed.TotalMilliseconds:F1} ms).");
    }

    [Fact]
    public async Task 注册表基线查找允许带媒体授权与特效包的工程预览输入()
    {
        using TemporaryDirectory directory = new();
        var (session, _, _) = await CreateMediaSessionAsync(directory.Path, CreatePngBytes(), BackgroundKind.Image, withPackage: true);
        var capture = await session.CapturePreviewInputAsync("client", "0", new NeverFactory(), null, captureRuntimeSource: true);
        Assert.Null(capture.Error);
        BackendPreparedProjectRuntimeInput prepared;
        using (var lease = capture.RuntimeInput!)
        {
            var res = await lease.PrepareAsync();
            Assert.True(res.Accepted, res.Error?.Message);
            prepared = res.Response!;
        }

        await using var previewRegistry = new BackendPreviewSessionRegistry(new(), new(), new NeverEncoder());
        BackendPreviewPinnedInput input = capture.Input! with
        {
            RetentionLease = prepared,
            PreparedInput = prepared,
            VerifiedProfile = prepared.SourceProfile,
        };
        var created = previewRegistry.Create("client", new(input.Source, new(64, 36)), input);
        Assert.True(created.Accepted, created.Error?.Message);
        var previewSession = created.Status!.Session;

        BackendPreviewPinnedInput? basis = previewRegistry.ReadPreviewBasis("client", previewSession.PreviewId,
            previewSession.PreviewGeneration, previewSession.Source.SourceRevision);
        Assert.NotNull(basis);
        Assert.Same(prepared, basis!.PreparedInput);
        Assert.NotNull(basis.RetentionLease);
        // 错修订或错客户端应返回 null。
        Assert.Null(previewRegistry.ReadPreviewBasis("other", previewSession.PreviewId,
            previewSession.PreviewGeneration, previewSession.Source.SourceRevision));
        Assert.Null(previewRegistry.ReadPreviewBasis("client", previewSession.PreviewId,
            "999", previewSession.Source.SourceRevision));

        // 即使预览关闭，基线持有者释放前暂存背景仍保持完好。
        string stagedPath = prepared.Grant!.FilePath;
        Assert.True((await previewRegistry.CloseAsync("client", previewSession.PreviewId,
            previewSession.PreviewGeneration, previewSession.Source.SourceRevision)).Accepted);
        Assert.True(File.Exists(stagedPath));
        basis.RetentionLease!.Dispose();
        Assert.False(File.Exists(stagedPath));
    }

    private static async Task<(ProjectSession Session, MediaFileRevision Media, string Path)> CreateMediaSessionAsync(
        string root, byte[] bytes, BackgroundKind kind, bool withPackage)
    {
        MediaFileRevision media = new(WorkerProtocol.ComputeSha256(bytes), bytes.Length, kind == BackgroundKind.Video ? "bg.mp4" : "bg.png");
        string path = Path.Combine(root, media.RelativePath);
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        await File.WriteAllBytesAsync(path, bytes);
        Project project = ProjectWorkspace.CreateNew("reuse-test").Project with
        {
            Composition = new() { CanvasWidth = 64, CanvasHeight = 36 },
            Background = new() { Kind = kind, Path = path, Media = media, Fit = BackgroundFit.Contain, Playback = BackgroundPlaybackMode.Loop },
            Effects = withPackage ? new([CreateExternalAssetPackage("pkg.reuse.one", 1)]) : ProjectEffects.Empty,
        };
        ProjectSession session = new("project", "host", "client", ProjectWorkspace.Adopt(project), "", 0,
            TimeProvider.System, new(), new("host", 100)) { PinnedInputDirectory = root };
        return (session, media, path);
    }

    private static ProjectSession AdoptSameSession(ProjectSession session, Project next)
    {
        // 通过内部 Workspace 替换同一 ProjectSession 中的 Project（保持同一 ProjectSession 实例）。
        var field = typeof(ProjectSession).GetField("<Workspace>k__BackingField",
            System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.NonPublic)!;
        field.SetValue(session, ProjectWorkspace.Adopt(next));
        return session;
    }

    private static async Task<ProjectRuntimeBackgroundGrant?> DecodeGrantWithPackagesAsync(ReadOnlyMemory<byte> bytes)
    {
        Dictionary<(string, string), EffectPackageContents> packages = [];
        EffectPackageContentUsage usage = new();
        foreach (var packageGrant in ProjectRuntimeInputCodec.ReadPackageGrants(bytes))
        {
            var package = await MakoKaraGenerator.Core.Persistence.EffectPackageStorage
                .ReadSupportedDirectoryWithUsageAsync(packageGrant.DirectoryPath, null, usage, CancellationToken.None);
            packages.Add((package.PackageId, package.Revision), package);
        }
        return ProjectRuntimeInputCodec.Decode(bytes, packages.Count == 0 ? null : packages).Grant;
    }

    private static EffectPackageContents CreateExternalAssetPackage(string packageId, byte marker)
    {
        Dictionary<string, byte[]> files = EffectPackageFixture.Files(marker);
        byte[] tile = CreatePngBytes(new SKColor(marker, 20, 30, 255));
        files["assets/tile.png"] = tile;
        JsonObject manifest = EffectPackageFixture.Manifest(files);
        manifest["packageId"] = packageId;
        JsonArray fileList = (JsonArray)manifest["files"]!;
        foreach (JsonNode? entry in fileList)
            if (entry is JsonObject obj && obj["path"]?.GetValue<string>() == "assets/tile.png")
                obj["role"] = "image";
        return EffectPackageContents.Create(EffectPackageFixture.Bytes(manifest), EffectPackageFixture.Inputs(files), EffectPackageFixture.Profile);
    }

    private static byte[] CreatePngBytes(SKColor? color = null)
    {
        using SKBitmap bitmap = new(8, 8);
        bitmap.Erase(color ?? new SKColor(30, 90, 180, 255));
        using SKImage image = SKImage.FromBitmap(bitmap);
        using SKData encoded = image.Encode(SKEncodedImageFormat.Png, 100);
        return encoded.ToArray();
    }

    private sealed class NeverFactory : IRenderFrameSessionFactory
    {
        public ValueTask<IRenderFrameSession> CreateAsync(ProjectSnapshot snapshot, CancellationToken cancellationToken = default)
            => throw new InvalidOperationException();
    }

    private sealed class NeverEncoder : IBackendPreviewPngEncoder
    {
        public byte[] Encode(BackendPreviewFrame frame) => throw new InvalidOperationException();
    }
}
