using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Core.Effects;

namespace MakoKaraGenerator.Backend.Hosting;

internal static class WorkerPackageProfileAdmission
{
    internal static WorkerPackageProfileDto[] Current => [.. EffectPackageProfiles.SupportedV2Profiles.Select(From)];
    internal static void RequireCurrent(PackageRenderWorkerCapabilities capabilities, string failureCode)
    {
        if (capabilities.SupportedPackageProfiles is not { } supported
            || !Current.All(profile => supported.Any(value => Matches(value, profile))))
            throw new WorkerProtocolException("实际 Worker 未声明当前 v2 包与 SDK 部署能力。", failureCode);
    }
    internal static void RequireInput(PackageRenderWorkerCapabilities capabilities, IEnumerable<EffectPackageProfile> required)
    {
        var supported = capabilities.SupportedPackageProfiles;
        foreach (var profile in required)
        {
            if (!EffectPackageProfiles.IsSupported(profile) || supported is null || !supported.Any(value => Matches(value, From(profile))))
                throw new WorkerProtocolException("实际 Worker 未声明固定输入所需的包／SDK／shader 身份。", "WorkerPackageProfileMismatch");
        }
    }
    private static bool Matches(WorkerPackageProfileDto actual, WorkerPackageProfileDto expected)
        => actual.PackageVersion == expected.PackageVersion && actual.ShaderProfile == expected.ShaderProfile
            && SameMinor(actual.SdkVersion, expected.SdkVersion)
            && actual.Capabilities is { } capabilities
            && capabilities.Order(StringComparer.Ordinal).SequenceEqual(expected.Capabilities!.Order(StringComparer.Ordinal));
    private static WorkerPackageProfileDto From(EffectPackageProfile profile)
        => new(profile.PackageVersion, profile.SdkVersion, profile.ShaderProfile,
            [.. EffectPackageProfiles.CapabilitiesFor(profile).Order(StringComparer.Ordinal)]);
    private static bool SameMinor(string left, string right)
    {
        string[] a = left.Split('.'), b = right.Split('.');
        return a.Length == 3 && b.Length == 3 && a[0] == b[0] && a[1] == b[1];
    }
}
