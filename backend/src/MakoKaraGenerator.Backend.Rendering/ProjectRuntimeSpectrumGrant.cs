using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Media;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Rendering;

namespace MakoKaraGenerator.Backend.Rendering;

/// <summary>私有只读频谱制品授权。仅允许主音轨和已启用输出，原始音频路径不参与制品读取。</summary>
public sealed record ProjectRuntimeSpectrumGrant(string Profile, string SourceHash, string Digest, string ArtifactPath)
{
    /// <summary>检查实际生效的实例、预设和源材质。无音源时脚本通过可用性查询识别缺失。</summary>
    public static bool Required(ProjectSnapshot snapshot)
    {
        ArgumentNullException.ThrowIfNull(snapshot);
        static bool Audio(string capability) => capability is "audio.spectrum" or "audio.rhythm" or "audio.gpuTexture";
        if (snapshot.AudioPath is null || !snapshot.Effects.Packages.Any(package =>
            package.Requires.Any(Audio) || package.OptionalRequires.Any(item => Audio(item.Capability)))) return false;

        foreach (var instance in snapshot.Effects.Instances)
        {
            if (!instance.Enabled) continue;
            var package = snapshot.Effects.GetPackage(instance.PackageId, instance.Revision);
            if (package.Requires.Any(Audio)) return true;
            // 可选能力按控制器解析，避免同包的其他导出误触发分析。
            if (package.OptionalRequires.Any(item => Audio(item.Capability))
                && EffectPackageDefinition.Read(package).GetExport(instance.ExportId) is EffectControllerDefinition controller
                && controller.Capabilities.Any(Audio)) return true;
        }
        foreach (var reference in SourceMaterialCatalog.CollectForRuntime(snapshot.StyleOverride, snapshot.Lyrics,
            snapshot.LyricPresentation, snapshot.PresetApplications))
        {
            var material = reference.Material;
            if (snapshot.Effects.GetPackage(material.PackageId, material.Revision).Requires.Any(Audio)) return true;
        }
        return false;
    }

    internal static void Validate(ProjectSnapshot snapshot, ProjectRuntimeSpectrumGrant? grant)
    {
        if (Required(snapshot) != (grant is not null) || snapshot.AudioSpectrum is { } track && track.Digest != grant?.Digest)
            throw Invalid();
        if (grant is null) return;
        if (snapshot.EffectInputsFingerprint is null || snapshot.AudioMedia is not { } audio || grant.SourceHash != audio.Hash)
            throw Invalid();
        grant.ValidateShape();
    }

    internal void ValidateShape()
    {
        try
        {
            MediaFileRevision.ValidateHash(SourceHash);
            MediaFileRevision.ValidateHash(Digest);
            if (Profile != AudioSpectrumTrack.Profile || string.IsNullOrWhiteSpace(ArtifactPath)
                || !Path.IsPathFullyQualified(ArtifactPath) || Path.GetFullPath(ArtifactPath) != ArtifactPath
                || !ArtifactPath.EndsWith(".mks", StringComparison.Ordinal)) throw Invalid();
        }
        catch (ArgumentException) { throw Invalid(); }
    }

    private static SnapshotContractException Invalid() =>
        new("ProjectRuntimeSpectrumInvalid", "频谱制品授权与当前音源、能力或固定摘要不符。");
}
