using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.V2;
using MakoKaraGenerator.Core.Projects;

namespace MakoKaraGenerator.Rendering;

/// <summary>固定帧中的临时辉光贡献及其真实实例归属。</summary>
public sealed record PreparedTransientGlow
{
    /// <summary>固定临时辉光与其作者。</summary>
    public PreparedTransientGlow(EffectInstanceId instanceId, string artifactHash,
        EffectPackageIdentity? packageIdentity, TextWrite.TransientGlow write)
    {
        InstanceId = instanceId; ArtifactHash = artifactHash; PackageIdentity = packageIdentity;
        Write = write ?? throw new ArgumentNullException(nameof(write));
        Spec = StaticStyleProjection.Glow(write.Value) ?? throw new PreparedFrameException("InvalidPreparedTransientStyle", "临时辉光值不能为空。");
    }
    /// <summary>固定一个已经准备好的辉光贡献。</summary>
    public PreparedTransientGlow(EffectInstanceId instanceId, string artifactHash, EffectPackageIdentity? packageIdentity,
        TextTarget target, TextState state, GlowValue value, double weight, bool crossFade, string? slotId = null,
        GlowScope scope = GlowScope.PerFamily)
        : this(instanceId, artifactHash, packageIdentity, new TextWrite.TransientGlow(target, state, value, weight, crossFade, slotId, scope)) { }
    /// <summary>写入实例。</summary>
    public EffectInstanceId InstanceId { get; }
    /// <summary>编译产物身份。</summary>
    public string ArtifactHash { get; }
    /// <summary>固定包来源。</summary>
    public EffectPackageIdentity? PackageIdentity { get; }
    /// <summary>原始调用顺序记录。</summary>
    public TextWrite.TransientGlow Write { get; }
    /// <summary>绘制后端的固定辉光描述。</summary>
    public GlowSpec Spec { get; }
    /// <summary>本次采样中所有实例的辉光写入序号，归并到绘制目标后仍保留。</summary>
    public int Order { get; internal init; }
}

/// <summary>固定帧中的临时阴影贡献及其真实实例归属。</summary>
public sealed record PreparedTransientShadow
{
    /// <summary>固定临时阴影与其作者。</summary>
    public PreparedTransientShadow(EffectInstanceId instanceId, string artifactHash,
        EffectPackageIdentity? packageIdentity, TextWrite.TransientShadow write)
    {
        InstanceId = instanceId; ArtifactHash = artifactHash; PackageIdentity = packageIdentity;
        Write = write ?? throw new ArgumentNullException(nameof(write));
        Spec = StaticStyleProjection.Shadow(write.Value) ?? throw new PreparedFrameException("InvalidPreparedTransientStyle", "临时阴影值不能为空。");
    }
    /// <summary>固定一个已经准备好的阴影贡献。</summary>
    public PreparedTransientShadow(EffectInstanceId instanceId, string artifactHash, EffectPackageIdentity? packageIdentity,
        TextTarget target, TextState state, ShadowValue value, double weight)
        : this(instanceId, artifactHash, packageIdentity, new TextWrite.TransientShadow(target, state, value, weight)) { }
    /// <summary>写入实例。</summary>
    public EffectInstanceId InstanceId { get; }
    /// <summary>编译产物身份。</summary>
    public string ArtifactHash { get; }
    /// <summary>固定包来源。</summary>
    public EffectPackageIdentity? PackageIdentity { get; }
    /// <summary>原始调用顺序记录。</summary>
    public TextWrite.TransientShadow Write { get; }
    /// <summary>绘制后端的固定阴影描述。</summary>
    public ShadowSpec Spec { get; }
}
