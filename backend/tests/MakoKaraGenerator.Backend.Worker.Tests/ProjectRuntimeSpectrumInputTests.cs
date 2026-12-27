using System.Text.Json.Nodes;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Backend.Rendering;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Media;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Time;
using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.TestSupport;

namespace MakoKaraGenerator.Backend.Worker.Tests;

public sealed class ProjectRuntimeSpectrumInputTests
{
    private static readonly string SourceHash = new('1', 64);

    [Theory]
    [InlineData("audio.spectrum")]
    [InlineData("audio.rhythm")]
    [InlineData("audio.gpuTexture")]
    public void 仅已启用实例且有音源才需频谱并且不可走无授权快照(string capability)
    {
        var snapshot = ProjectSnapshot.FromProject(WithEffect(capability));
        Assert.True(ProjectRuntimeInputCodec.RequiresPreparation(snapshot));
        Assert.False(ProjectRuntimeInputCodec.RequiresPreparation(ProjectSnapshot.FromProject(WithEffect(capability, enabled: false))));
        Assert.False(ProjectRuntimeInputCodec.RequiresPreparation(snapshot with { AudioPath = null, AudioMedia = null }));
        Assert.Throws<SnapshotContractException>(() => ProjectRuntimeInputCodec.Encode(snapshot, null));
        Assert.Throws<SnapshotContractException>(() => ProjectRuntimeInputCodec.Decode(PackageProjectSnapshotCodec.Encode(snapshot)));
    }

    [Fact]
    public void 可选能力只在当前档实际获权时触发且源材质无需控制器实例()
    {
        Assert.True(ProjectRuntimeSpectrumGrant.Required(ProjectSnapshot.FromProject(WithEffect("audio.spectrum", optional: true))));
        Assert.False(ProjectRuntimeSpectrumGrant.Required(ProjectSnapshot.FromProject(WithEffect("audio.future", optional: true))));
        Assert.Equal("PackageProfileMismatch", Assert.Throws<EffectPackageException>(() =>
            WithEffect("audio.spectrum", optional: true, sdk: "2.6.0")).Code);
        var package = MixedEffectPackageFixture.MaterialContents(manifest =>
        {
            manifest["sdkVersion"] = "2.10.0";
            manifest["requires"]!.AsArray().Add("audio.gpuTexture");
        });
        var project = Basis() with { Effects = new([package]) };
        Assert.False(ProjectRuntimeSpectrumGrant.Required(ProjectSnapshot.FromProject(project)));
        var style = LyricStyle.Default with { UnsungFill = new() { Material = new MaterialSpec.PackageMaterial(package.PackageId, package.Revision, "ink") } };
        Assert.True(ProjectRuntimeSpectrumGrant.Required(ProjectSnapshot.FromProject(project with
            { StyleOverride = LyricStyleOverride.FromStyle(style) })));
    }

    [Fact]
    public async Task 只读频谱按摘要绑定且持有到运行输入释放()
    {
        using TemporaryDirectory temp = new();
        var grant = WriteTrack(temp);
        var snapshot = ProjectSnapshot.FromProject(WithEffect("audio.spectrum"));
        byte[] bytes = ProjectRuntimeInputCodec.Encode(snapshot, null, spectrum: grant);
        ProjectRuntimeInputCodec.ValidateSnapshot(bytes, snapshot);
        var source = ProjectRuntimeInputCodec.Decode(bytes, out var decoded);
        Assert.Equal(grant, decoded);
        Assert.Null(source.Snapshot.AudioSpectrum);
        Assert.Equal(snapshot.EffectInputsFingerprint, source.Snapshot.EffectInputsFingerprint);
        string key = ProjectRuntimeInputCodec.PreviewProjectionKey(bytes);
        byte[] Other(ProjectRuntimeSpectrumGrant value) => ProjectRuntimeInputCodec.Encode(snapshot, null, spectrum: value);
        Assert.Equal(key, ProjectRuntimeInputCodec.PreviewProjectionKey(Other(grant with { ArtifactPath = temp.FilePath("other.mks") })));
        Assert.NotEqual(key, ProjectRuntimeInputCodec.PreviewProjectionKey(Other(grant with { Digest = new('e', 64) })));
        Assert.Null(ProjectRuntimeInputCodec.RecolorPreview(bytes, new(1, 2, 3), out _));
        var bins = new float[AudioSpectrumTrack.BinCount];
        AudioSpectrumTrack track;
        using (var runtime = await ProjectRuntimeInput.OpenAsync(bytes, CancellationToken.None))
        {
            Assert.Null(runtime.CapturePreviewBasis());
            track = Assert.IsType<AudioSpectrumTrack>(runtime.Snapshot.AudioSpectrum);
            Assert.Equal(grant.Digest, track.Digest);
            Assert.Equal("SnapshotAudioSpectrumUnsupported",
                Assert.Throws<SnapshotContractException>(() => PackageProjectSnapshotCodec.Encode(runtime.Snapshot)).Code);
            ProjectRuntimeInputCodec.ValidateSnapshot(bytes, runtime.Snapshot);
            Assert.NotEqual(ProjectRuntimeEffectInputs.Fingerprint(snapshot), ProjectRuntimeEffectInputs.Fingerprint(runtime.Snapshot));
            Assert.True(track.TryReadAt(20_000, bins));
            Assert.Equal(.125f, bins[12]);
            Assert.True(track.TryReadAt(0, bins));
            Assert.Equal(.5f, bins[12]);
        }
        Assert.Throws<ObjectDisposedException>(() => track.ReadHop(0, bins));
    }

    [Fact]
    public async Task 频谱拒绝错源错版越权缺失损坏与链接()
    {
        using TemporaryDirectory temp = new();
        var grant = WriteTrack(temp);
        var snapshot = ProjectSnapshot.FromProject(WithEffect("audio.spectrum"));
        byte[] Encode(ProjectRuntimeSpectrumGrant value) => ProjectRuntimeInputCodec.Encode(snapshot, null, spectrum: value);
        Assert.Throws<SnapshotContractException>(() => Encode(grant with { Profile = "other" }));
        Assert.Throws<SnapshotContractException>(() => Encode(grant with { SourceHash = new('2', 64) }));
        Assert.Throws<SnapshotContractException>(() => Encode(grant with { ArtifactPath = "test.mks" }));
        Assert.Throws<SnapshotContractException>(() => ProjectRuntimeInputCodec.Encode(
            ProjectSnapshot.FromProject(WithEffect("audio.spectrum", enabled: false)), null, spectrum: grant));
        async Task Reject(ProjectRuntimeSpectrumGrant value, string failure)
        {
            var error = await Assert.ThrowsAsync<WorkerProtocolException>(() => ProjectRuntimeInput.OpenAsync(Encode(value), CancellationToken.None));
            Assert.Equal(failure, error.Code);
        }
        await Reject(grant with { Digest = new('3', 64) }, "ProjectRuntimeSourceChanged");
        await Reject(grant with { ArtifactPath = temp.FilePath("missing.mks") }, "ProjectRuntimeSourceUnavailable");
        if (!OperatingSystem.IsWindows())
        {
            string link = temp.FilePath("link.mks");
            File.CreateSymbolicLink(link, grant.ArtifactPath);
            await Reject(grant with { ArtifactPath = link }, "ProjectRuntimeSourceUnavailable");
        }
        await File.WriteAllBytesAsync(grant.ArtifactPath, [1, 2, 3]);
        await Reject(grant, "ProjectRuntimeSourceChanged");
    }

    private static ProjectRuntimeSpectrumGrant WriteTrack(TemporaryDirectory temp)
    {
        string path = temp.FilePath("test.mks");
        using var stream = File.Create(path);
        using var writer = new AudioSpectrumTrackWriter(stream, SourceHash);
        float[] bins = new float[AudioSpectrumTrack.RowValues];
        bins[12] = .5f;
        writer.Append(bins);
        bins[12] = .125f;
        writer.Append(bins);
        return new(AudioSpectrumTrack.Profile, SourceHash, writer.Complete(new('b', 64), 961), path);
    }

    private static Project Basis() => Project.Create("spectrum", Composition.Create(640, 360, FrameRate.Fps30, outputDurationUs: 500_000),
        LyricsDocument.Create([LyricLine.Create("row", "A", new(0, 400_000), TimingStatus.Edited,
            [LyricToken.Create("word", "A", new(0, 400_000), TimingStatus.Edited)])])) with
        { AudioPath = "/not-read/main.wav", AudioMedia = new(SourceHash, 4096, "main.wav") };

    private static Project WithEffect(string capability, bool enabled = true, bool optional = false, string sdk = "2.10.0")
    {
        var files = EffectPackageFixture.Files();
        var manifest = EffectPackageFixture.Manifest(files);
        manifest["sdkVersion"] = sdk;
        manifest["exports"]![0]!["bindingKinds"] = new JsonArray("project");
        if (optional)
        {
            manifest["optionalRequires"] = new JsonArray(new JsonObject
            {
                ["capability"] = capability,
                ["fallback"] = new JsonObject { ["kind"] = "authorBranch", ["outputs"] = new JsonArray("scale") },
            });
            manifest["exports"]![0]!["outputs"]!.AsArray().Add(new JsonObject
            {
                ["id"] = "react", ["kind"] = "StyleModulation", ["target"] = "tokenFamily",
                ["requires"] = new JsonArray(capability), ["dependsOn"] = new JsonArray(),
            });
        }
        else manifest["requires"]!.AsArray().Add(capability);
        var package = EffectPackageContents.Create(EffectPackageFixture.Bytes(manifest), EffectPackageFixture.Inputs(files), EffectPackageFixture.Profile);
        return Basis() with { Effects = new([package], [new() { Id = "effect", Name = "Effect", Enabled = enabled,
            PackageId = package.PackageId, Revision = package.Revision, ExportId = "scale", Subscription = new("project") }]) };
    }
}
