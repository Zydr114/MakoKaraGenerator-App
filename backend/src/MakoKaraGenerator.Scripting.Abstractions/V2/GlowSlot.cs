namespace MakoKaraGenerator.Scripting.V2;

/// <summary>同一装载、文字角色与演唱态内的临时辉光轮廓归属。</summary>
public enum GlowScope
{
    /// <summary>每个真实整形单元单独生成辉光。</summary>
    PerCluster,
    /// <summary>同一字族中的单元共用轮廓。</summary>
    PerFamily,
    /// <summary>同一实例同名槽在行内共享轮廓，各单元保留自己的光参数。</summary>
    Shared,
}

/// <summary>在 Declare 阶段固定的临时辉光槽及其每帧最大外扩范围。</summary>
public sealed record GlowSlot
{
    internal GlowSlot(EffectInstanceId owner, string id, double maxBlurPx, double maxSpreadPx, GlowScope scope = GlowScope.PerFamily)
    {
        if (!owner.IsValid) throw new ArgumentException("辉光槽需要有效实例身份。", nameof(owner));
        ArgumentException.ThrowIfNullOrWhiteSpace(id);
        if (!double.IsFinite(maxBlurPx) || maxBlurPx < 0 || !double.IsFinite(maxSpreadPx) || maxSpreadPx < 0)
            throw new ArgumentOutOfRangeException(nameof(maxBlurPx), "辉光槽最大模糊与外扩必须是有限非负值。");
        if (!Enum.IsDefined(scope)) throw new ArgumentOutOfRangeException(nameof(scope));
        if (3 * maxBlurPx + maxSpreadPx > int.MaxValue / 4d)
            throw new ArgumentOutOfRangeException(nameof(maxBlurPx), "辉光槽范围超出后端像素边界。");
        Scope = scope; Owner = owner; Id = id; MaxBlurPx = maxBlurPx; MaxSpreadPx = maxSpreadPx;
    }
    /// <summary>包内稳定槽位名称。</summary>
    public string Id { get; }
    /// <summary>该槽固定的最大 Gaussian sigma。</summary>
    public double MaxBlurPx { get; }
    /// <summary>该槽固定的最大外扩距离。</summary>
    public double MaxSpreadPx { get; }
    /// <summary>此槽在装载内的轮廓归属。</summary>
    public GlowScope Scope { get; }
    internal EffectInstanceId Owner { get; }
}
