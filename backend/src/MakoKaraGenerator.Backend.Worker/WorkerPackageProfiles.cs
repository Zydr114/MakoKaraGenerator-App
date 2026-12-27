using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Core.Effects;

namespace MakoKaraGenerator.Backend.Worker;

internal static class WorkerPackageProfiles
{
    internal static WorkerPackageProfileDto[] Current => [.. EffectPackageProfiles.SupportedV2Profiles.Select(From)];
    private static WorkerPackageProfileDto From(EffectPackageProfile profile)
        => new(profile.PackageVersion, profile.SdkVersion, profile.ShaderProfile,
            [.. EffectPackageProfiles.CapabilitiesFor(profile).Order(StringComparer.Ordinal)]);
}
