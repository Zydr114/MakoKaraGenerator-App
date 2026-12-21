using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.Rendering;

/// <summary>固定帧中的临时辉光贡献及其真实实例归属。</summary>
public sealed record PreparedTransientGlow(EffectInstanceId InstanceId, string ArtifactHash,
    EffectPackageIdentity? PackageIdentity, TextWrite.TransientGlow Write);

/// <summary>固定帧中的临时阴影贡献及其真实实例归属。</summary>
public sealed record PreparedTransientShadow(EffectInstanceId InstanceId, string ArtifactHash,
    EffectPackageIdentity? PackageIdentity, TextWrite.TransientShadow Write);
