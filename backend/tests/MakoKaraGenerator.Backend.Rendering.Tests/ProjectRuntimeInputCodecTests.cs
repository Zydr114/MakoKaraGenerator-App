using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Persistence;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.TestSupport;

namespace MakoKaraGenerator.Backend.Rendering.Tests;

public sealed class ProjectRuntimeInputCodecTests
{
    [Fact]
    public async Task 预热与固定源编解码并发时仍逐次校验授权与输入身份()
    {
        using TemporaryDirectory temp = new();
        var snapshot = AdvancedPresetSnapshotCodecTests.Create();
        var packages = snapshot.Effects.Packages.ToDictionary(p => (p.PackageId, p.Revision));
        var grants = snapshot.Effects.Packages.Select((p, i) =>
            new ProjectRuntimePackageGrant(p.PackageId, p.Revision, temp.FilePath($"package-{i}"))).ToArray();
        var bytes = ProjectRuntimeInputCodec.Encode(snapshot, null, grants);

        await Task.WhenAll(Task.Run(ProjectRuntimeInputCodec.PreparePreviewMetadata),
            Task.Run(ProjectRuntimeInputCodec.PreparePreviewMetadata), Task.Run(() =>
            {
                var decoded = ProjectRuntimeInputCodec.Decode(bytes, packages).Snapshot;
                Assert.Equal(snapshot, decoded);
                Assert.Equal(bytes, ProjectRuntimeInputCodec.Encode(decoded, null, grants));
            }));

        Assert.Throws<SnapshotContractException>(() => ProjectRuntimeInputCodec.Decode(bytes));
        var changed = snapshot with { Name = snapshot.Name + " changed" };
        Assert.Throws<SnapshotContractException>(() => ProjectRuntimeInputCodec.ValidateSnapshot(bytes, changed));
        int field = bytes.AsSpan().IndexOf("\"profile\""u8);
        Assert.True(field > 0);
        bytes[field + 1] = (byte)'P';
        Assert.Throws<SnapshotContractException>(() => ProjectRuntimeInputCodec.Decode(bytes, packages));
    }

    [Fact]
    public void PreviewDeltaRequiresExactSessionSourceAndGeneration()
    {
        var session = Guid.NewGuid();
        var hash = new string('a', 64);
        var color = new RgbaColor(9, 33, 131, 75);
        byte[] payload = PreviewColorDelta.Encode(session, hash, 17, color);
        Assert.Equal(color, PreviewColorDelta.Decode(payload, session, hash, 17));
        Assert.Throws<Contracts.WorkerProtocolException>(() => PreviewColorDelta.Decode(payload, Guid.NewGuid(), hash, 17));
        Assert.Throws<Contracts.WorkerProtocolException>(() => PreviewColorDelta.Decode(payload, session, new string('b', 64), 17));
        Assert.Throws<Contracts.WorkerProtocolException>(() => PreviewColorDelta.Decode(payload, session, hash, 18));
        Assert.Throws<Contracts.WorkerProtocolException>(() => PreviewColorDelta.Decode(payload.AsSpan(0, 63), session, hash, 17));
    }

    [Fact]
    public void PreviewColorPatchMatchesFullEncodingIncludingUndo()
    {
        foreach (var snapshot in new[] { StaticSnapshotFixture.Create(), AdvancedPresetSnapshotCodecTests.Create() })
        {
            var original = ProjectRuntimeInputCodec.Encode(snapshot, null);
            RgbaColor color = new(123, 2, 99, 44);
            var patched = ProjectRuntimeInputCodec.RecolorPreview(original, color, out var media);
            Assert.Null(media);
            Assert.Equal(ProjectRuntimeInputCodec.Encode(snapshot with
                { Composition = snapshot.Composition with { BackgroundColor = color } }, null), patched);
            Assert.Equal(original, ProjectRuntimeInputCodec.RecolorPreview(patched, snapshot.Composition.BackgroundColor, out _));
        }
    }

    [Fact]
    public async Task 大字体包固定目录授权不占消息预算且还原原完整包身份()
    {
        using TemporaryDirectory temp = new();
        var package = PackageFontFixture.Contents();
        Assert.True(package.Files.Single(file => file.Role == "font").Content.Length > StaticProjectSnapshotCodec.MaximumBytes);
        var project = PackageSnapshotContractFixture.ToProject(StaticSnapshotFixture.Create()) with { Effects = new([package]) };
        var source = ProjectSnapshot.FromProject(project);
        Assert.True(ProjectRuntimeInputCodec.RequiresPreparation(source));
        string path = temp.FilePath("package"); EffectPackageStorage.Publish(path, package);
        var grants = new ProjectRuntimePackageGrant[] { new(package.PackageId, package.Revision, path) };
        byte[] bytes = ProjectRuntimeInputCodec.Encode(source, null, grants);
        Assert.Null(ProjectRuntimeInputCodec.RecolorPreview(bytes, RgbaColor.White, out _));
        Assert.True(bytes.Length < 64 * 1024);
        Assert.Equal(ProjectRuntimeInputCodec.Profile, ProjectRuntimeInputCodec.ValidateEnvelope(bytes));
        ProjectRuntimeInputCodec.ValidateSnapshot(bytes, source);
        Assert.Equal(source.Composition, ProjectRuntimeInputCodec.ReadComposition(bytes));
        var loaded = await EffectPackageStorage.ReadDirectoryAsync(path, package.Profile);
        var restored = ProjectRuntimeInputCodec.Decode(bytes, new Dictionary<(string, string), EffectPackageContents>
            { [(loaded.PackageId, loaded.Revision)] = loaded }).Snapshot;
        Assert.Equal(source, restored);
        Assert.Equal(package.Revision, restored.Effects.Packages[0].Revision);
        Assert.Equal(package.Files.Single(file => file.Role == "font").Content.ToArray(),
            restored.Effects.Packages[0].Files.Single(file => file.Role == "font").Content.ToArray());
    }

    [Theory]
    [InlineData(BackgroundKind.Image, BackgroundFit.Contain, BackgroundPlaybackMode.Loop)]
    [InlineData(BackgroundKind.Video, BackgroundFit.Cover, BackgroundPlaybackMode.FreezeLastFrame)]
    public void 固定媒体与高级预设共用完整输入且不读取私有文件(BackgroundKind kind, BackgroundFit fit, BackgroundPlaybackMode playback)
    {
        var source = AdvancedPresetSnapshotCodecTests.Create();
        var media = new MediaFileRevision(new string('a', 64), 12345, kind == BackgroundKind.Image ? "背景.png" : "背景.mp4");
        string hostPrivatePath = HostPath("/private/immutable/input");
        source = source with { Background = new() { Kind = kind, Path = HostPath("/host/only/背景"), Media = media, Fit = fit, Playback = playback } };
        source = source with { EffectInputsFingerprint = MakoKaraGenerator.Core.Effects.ProjectEffectInputs.Fingerprint(ProjectSnapshotSourceProject.Restore(source)) };
        var grant = new ProjectRuntimeBackgroundGrant(kind, media.RelativePath, hostPrivatePath, media.Hash,
            media.ByteLength, media.OriginalName, fit, playback);
        byte[] bytes = ProjectRuntimeInputCodec.Encode(source, grant);
        Assert.Null(ProjectRuntimeInputCodec.RecolorPreview(bytes, RgbaColor.White, out _));
        Assert.True(ProjectRuntimeInputCodec.IsRuntimeInput(bytes));
        var copy = ProjectRuntimeInputCodec.Decode(bytes);
        Assert.Equal(ProjectRuntimeInputCodec.Profile, copy.SourceProfile);
        Assert.Equal(grant, copy.Grant);
        Assert.Equal(source with { Background = source.Background with { Path = media.RelativePath } }, copy.Snapshot);
        Assert.Equal(bytes, ProjectRuntimeInputCodec.Encode(copy.Snapshot, grant));
    }

    [Fact]
    public void 原五来源保持原字节且非法授权不能覆盖媒体身份()
    {
        var source = AdvancedPresetSnapshotCodecTests.Create();
        Assert.Equal(ProjectSnapshotSourceProfile.Encode(source), ProjectRuntimeInputCodec.Encode(source, null));
        var copy = ProjectRuntimeInputCodec.Decode(ProjectRuntimeInputCodec.Encode(source, null));
        Assert.Null(copy.Grant); Assert.Equal(source, copy.Snapshot);
        Assert.Throws<SnapshotContractException>(() => ProjectRuntimeInputCodec.Encode(source,
            new(BackgroundKind.Video, "invalid", HostPath("/private/input"), new string('a', 64), 123, "x.mp4", BackgroundFit.Cover, BackgroundPlaybackMode.Loop)));
    }

    private static string HostPath(string unixPath) =>
        OperatingSystem.IsWindows() ? @"C:" + unixPath.Replace('/', '\\') : unixPath;
}
