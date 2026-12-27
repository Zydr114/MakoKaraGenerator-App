using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Backend.Rendering;
using MakoKaraGenerator.Core.Effects;

namespace MakoKaraGenerator.Backend.Hosting.Tests;

public sealed class WorkerPackageProfileAdmissionTests
{
    private static readonly EffectPackageProfile LegacyV1 = new(2, "1.0.0", ShaderProgramDefinition.RasterProfile);
    private static readonly WorkerPackageProfileDto LegacyV1Dto = new(LegacyV1.PackageVersion, LegacyV1.SdkVersion, LegacyV1.ShaderProfile);

    [Fact]
    public void 仅声明当前SDK且握手不能缺失或增加能力()
    {
        var current = Current();
        var profile = Assert.Single(WorkerPackageProfileAdmission.Current);
        Assert.Equal("2.10.0", profile.SdkVersion);
        var capabilities = profile.Capabilities!;
        Assert.Equal(EffectPackageProfiles.SupportedV2Capabilities.Order(StringComparer.Ordinal), capabilities);
        foreach (string[] incorrect in new[] { capabilities[1..], capabilities.Append("unknown").ToArray() })
        {
            var worker = current with { SupportedPackageProfiles = [profile with { Capabilities = incorrect }] };
            Assert.Throws<WorkerProtocolException>(() => WorkerPackageProfileAdmission.RequireCurrent(worker, "WorkerPackageUnavailable"));
            Assert.Throws<WorkerProtocolException>(() => WorkerPackageProfileAdmission.RequireInput(worker, [EffectPackageProfiles.V2]));
        }
    }

    [Fact]
    public void 即使能力相同也拒绝历史SDK的握手和输入()
    {
        var current = Current();
        var profile = Assert.Single(WorkerPackageProfileAdmission.Current);
        for (int minor = 0; minor < 10; minor++)
        {
            string sdk = $"2.{minor}.0";
            var old = current with { SupportedPackageProfiles = [profile with { SdkVersion = sdk }] };
            Assert.Throws<WorkerProtocolException>(() => WorkerPackageProfileAdmission.RequireCurrent(old, "WorkerPackageUnavailable"));
            Assert.Throws<WorkerProtocolException>(() => WorkerPackageProfileAdmission.RequireInput(old, [EffectPackageProfiles.V2]));
            Assert.Throws<WorkerProtocolException>(() => WorkerPackageProfileAdmission.RequireInput(current,
                [EffectPackageProfiles.V2 with { SdkVersion = sdk }]));
        }
    }

    [Theory]
    [InlineData("missing")]
    [InlineData("v1-only")]
    [InlineData("mixed-sdk")]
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
            "mixed-sdk" => [v2 with { SdkVersion = "2.9.0" }, v2],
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
        WorkerPackageProfileAdmission.RequireInput(current, [EffectPackageProfiles.V2, patch]);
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
    [InlineData("2.10.0-preview")]
    [InlineData("2.10.x")]
    [InlineData("2.10.")]
    [InlineData("2.10.01")]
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
    public void 单一版本表能够往返且过长的握手双向拒绝()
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
