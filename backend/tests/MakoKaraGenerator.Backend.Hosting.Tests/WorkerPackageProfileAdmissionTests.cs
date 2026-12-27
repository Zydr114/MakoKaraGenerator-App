using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Backend.Rendering;
using MakoKaraGenerator.Core.Effects;

namespace MakoKaraGenerator.Backend.Hosting.Tests;

public sealed class WorkerPackageProfileAdmissionTests
{
    private static readonly EffectPackageProfile LegacyV1 = new(2, "1.0.0", ShaderProgramDefinition.RasterProfile);
    private static readonly WorkerPackageProfileDto LegacyV1Dto = new(LegacyV1.PackageVersion, LegacyV1.SdkVersion, LegacyV1.ShaderProfile);

    [Fact]
    public void 各档握手禁止在旧版本冒报或在新版本漏报能力()
    {
        var current = Current();
        var profiles = WorkerPackageProfileAdmission.Current;
        Assert.Equal(["2.0.0", "2.1.0", "2.2.0", "2.3.0", "2.4.0", "2.5.0", "2.6.0", "2.7.0", "2.8.0", "2.9.0", "2.10.0"], profiles.Select(profile => profile.SdkVersion));
        string[][] additions =
        [
            ["image.graph.weight", "style.glow.transient", "style.shadow.transient"],
            ["cluster.opacity", "line.opacity", "timeline.events.v2"],
            ["geometry.outline", "sweep.ink"],
            ["graph.params.dynamic", "graph.space.local", "material.localUV", "shader.stdlib.v1"],
            ["geometry.deformer", "visuals.dynamicPath", "visuals.instances", "visuals.layers.extended", "visuals.mesh2d", "visuals.polyline", "visuals.ribbon"],
            ["graph.nodes.v2", "graph.surface.float", "material.glyphSdf", "material.layer.transient"],
            ["audio.gpuTexture", "audio.rhythm", "audio.spectrum", "particles.attachment", "particles.sources.v2"],
            ["geometry.history", "transform.25d", "visuals.afterimages", "visuals.textSurface"],
            ["visuals.replacement"],
            [], // 2.10 仅增加构建方法，能力保持不变。
        ];
        for (int minor = 1; minor < profiles.Length; minor++)
        {
            Assert.Equal(additions[minor - 1], profiles[minor].Capabilities!.Except(profiles[minor - 1].Capabilities!).Order(StringComparer.Ordinal));
            Assert.Empty(profiles[minor - 1].Capabilities!.Except(profiles[minor].Capabilities!));
            foreach (int index in new[] { minor - 1, minor })
            {
                var broken = profiles.ToArray();
                var incorrect = additions[minor - 1].Length == 0
                    ? profiles[index].Capabilities!.Skip(1).ToArray()
                    : profiles[index == minor ? index - 1 : minor].Capabilities;
                broken[index] = broken[index] with { Capabilities = incorrect };
                var worker = current with { SupportedPackageProfiles = broken };
                Assert.Throws<WorkerProtocolException>(() => WorkerPackageProfileAdmission.RequireCurrent(worker, "WorkerPackageUnavailable"));
                Assert.Throws<WorkerProtocolException>(() => WorkerPackageProfileAdmission.RequireInput(worker, [EffectPackageProfiles.SupportedV2Profiles[index]]));
                if (index != 0) WorkerPackageProfileAdmission.RequireInput(worker, [EffectPackageProfiles.V2Minor0]);
            }
        }
    }

    [Fact]
    public void 权限相同的旧Worker仍须明确支持新SDK档位()
    {
        var old = Current() with { SupportedPackageProfiles = WorkerPackageProfileAdmission.Current[..^1] };
        WorkerPackageProfileAdmission.RequireInput(old, [EffectPackageProfiles.V2Minor9]);
        Assert.Throws<WorkerProtocolException>(() => WorkerPackageProfileAdmission.RequireInput(old, [EffectPackageProfiles.V2]));
        Assert.Throws<WorkerProtocolException>(() => WorkerPackageProfileAdmission.RequireCurrent(old, "WorkerPackageUnavailable"));
    }

    [Theory]
    [InlineData("missing")]
    [InlineData("v1-only")]
    [InlineData("future-sdk")]
    [InlineData("wrong-shader")]
    [InlineData("wrong-capabilities")]
    public void 新Host要求实际Worker部署精确v2合同并拒绝仅v1或错配能力(string damage)
    {
        var current = Current();
        var v2 = WorkerPackageProfileAdmission.Current[^1];
        var invalid = current with { SupportedPackageProfiles = damage switch
        {
            "missing" => null,
            "v1-only" => [LegacyV1Dto],
            "future-sdk" => [v2 with { SdkVersion = "2.11.0" }],
            "wrong-shader" => [v2 with { ShaderProfile = LegacyV1.ShaderProfile }],
            "wrong-capabilities" => [v2 with { Capabilities = ["token.affine"] }],
            _ => throw new ArgumentException(damage),
        } };
        WorkerPackageProfileAdmission.RequireCurrent(current, "WorkerPackageUnavailable");
        var error = Assert.Throws<WorkerProtocolException>(() => WorkerPackageProfileAdmission.RequireCurrent(invalid, "WorkerPackageUnavailable"));
        Assert.Equal("WorkerPackageUnavailable", error.Code);
    }

    [Fact]
    public void 固定输入核验精确v2包身份拒绝v1并允许当前SDK补丁()
    {
        var current = Current();
        EffectPackageProfile patch = EffectPackageProfiles.V2 with { SdkVersion = "2.10.7" };
        EffectPackageProfile legacyPatch = EffectPackageProfiles.V2Minor0 with { SdkVersion = "2.0.7" };
        WorkerPackageProfileAdmission.RequireInput(current, [EffectPackageProfiles.V2, patch, EffectPackageProfiles.V2Minor1, legacyPatch]);
        foreach (var profile in new[]
        {
            LegacyV1,
            LegacyV1 with { SdkVersion = "1.0.1" },
            EffectPackageProfiles.V2 with { SdkVersion = "2.11.0" },
            EffectPackageProfiles.V2 with { ShaderProfile = LegacyV1.ShaderProfile },
        })
            Assert.Equal("WorkerPackageProfileMismatch", Assert.Throws<WorkerProtocolException>(() =>
                WorkerPackageProfileAdmission.RequireInput(current, [profile])).Code);
        Assert.Equal("WorkerPackageProfileMismatch", Assert.Throws<WorkerProtocolException>(() =>
            WorkerPackageProfileAdmission.RequireInput(current with { SupportedPackageProfiles = [LegacyV1Dto] }, [patch])).Code);
    }

    [Theory]
    [InlineData("2.2.0-preview")]
    [InlineData("2.2.x")]
    [InlineData("2.2.")]
    [InlineData("2.2.01")]
    public void Worker次版本握手复用严格版本校验拒绝非法补丁段(string malformedSdkVersion)
    {
        var current = Current();
        var supported = WorkerPackageProfileAdmission.Current.ToArray();
        supported[^1] = supported[^1] with { SdkVersion = malformedSdkVersion };
        var malformedWorker = current with { SupportedPackageProfiles = supported };

        Assert.Equal("WorkerPackageUnavailable", Assert.Throws<WorkerProtocolException>(() =>
            WorkerPackageProfileAdmission.RequireCurrent(malformedWorker, "WorkerPackageUnavailable")).Code);
        Assert.Equal("WorkerPackageProfileMismatch", Assert.Throws<WorkerProtocolException>(() =>
            WorkerPackageProfileAdmission.RequireInput(malformedWorker, [EffectPackageProfiles.V2])).Code);
        Assert.Equal("WorkerPackageProfileMismatch", Assert.Throws<WorkerProtocolException>(() =>
            WorkerPackageProfileAdmission.RequireInput(current, [EffectPackageProfiles.V2 with { SdkVersion = malformedSdkVersion }])).Code);
    }

    [Fact]
    public void Worker合法补丁版本允许通过握手()
    {
        var supported = WorkerPackageProfileAdmission.Current.ToArray();
        supported[^1] = supported[^1] with { SdkVersion = "2.10.7" };
        var patchedWorker = Current() with { SupportedPackageProfiles = supported };

        WorkerPackageProfileAdmission.RequireCurrent(patchedWorker, "WorkerPackageUnavailable");
        WorkerPackageProfileAdmission.RequireInput(patchedWorker, [EffectPackageProfiles.V2]);
    }

    [Fact]
    public void 完整累积版本表能够往返且过长的握手双向拒绝()
    {
        var current = Current() with
        {
            ValidationProfiles = [PackageRenderWorkerContract.ValidationProfile],
            RuntimeInputProfile = ProjectRuntimeInputWorkerContract.Profile,
            SourceProfiles = [BackendSnapshotProfiles.PackageLyricsScene, BackendSnapshotProfiles.PackageLyricsScenePresets]
        };
        var bytes = PackageRenderWorkerContract.EncodeCapabilities(current);
        var decoded = PackageRenderWorkerContract.DecodeCapabilities(bytes);
        WorkerPackageProfileAdmission.RequireCurrent(decoded, "WorkerPackageUnavailable");
        var validation = new RuntimeValidationWorkerCapabilities(RuntimeValidationWorkerContract.Profile,
            RuntimeValidationWorkerContract.MaximumInputBytes, WorkerValidationContract.MaximumReportBytes, current);
        var reply = RuntimeValidationWorkerContract.EncodeCapabilities(validation);
        WorkerPackageProfileAdmission.RequireCurrent(
            RuntimeValidationWorkerContract.DecodeCapabilities(reply).PackageCapabilities, "WorkerPackageUnavailable");
        Assert.Throws<WorkerProtocolException>(() => PackageRenderWorkerContract.EncodeCapabilities(
            current with { EngineIdentity = new string('x', 16 * 1024) }));
        Assert.Throws<WorkerProtocolException>(() => PackageRenderWorkerContract.DecodeCapabilities(new byte[16 * 1024 + 1]));
    }

    private static PackageRenderWorkerCapabilities Current() => new("engine", PackageProjectSnapshotCodec.Profile,
        EffectPackageProfiles.V2.PackageVersion, EffectPackageProfiles.V2.SdkVersion, EffectPackageProfiles.V2.ShaderProfile,
        new string('a', 64), 1, SupportedPackageProfiles: WorkerPackageProfileAdmission.Current);
}
