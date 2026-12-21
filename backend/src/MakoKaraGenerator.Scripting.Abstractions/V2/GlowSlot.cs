namespace MakoKaraGenerator.Scripting.V2;

/// <summary>在 Declare 阶段固定的临时辉光槽及其每帧最大外扩范围。</summary>
public sealed record GlowSlot
{
    internal GlowSlot(EffectInstanceId owner, string id, double maxBlurPx, double maxSpreadPx)
    {
        if (!owner.IsValid) throw new ArgumentException("辉光槽需要有效实例身份。", nameof(owner));
        ArgumentException.ThrowIfNullOrWhiteSpace(id);
        if (!double.IsFinite(maxBlurPx) || maxBlurPx < 0 || !double.IsFinite(maxSpreadPx) || maxSpreadPx < 0)
            throw new ArgumentOutOfRangeException(nameof(maxBlurPx), "辉光槽最大模糊与外扩必须是有限非负值。");
        Owner = owner; Id = id; MaxBlurPx = maxBlurPx; MaxSpreadPx = maxSpreadPx;
    }
    /// <summary>包内稳定槽位名称。</summary>
    public string Id { get; }
    /// <summary>该槽固定的最大 Gaussian sigma。</summary>
    public double MaxBlurPx { get; }
    /// <summary>该槽固定的最大外扩距离。</summary>
    public double MaxSpreadPx { get; }
    internal EffectInstanceId Owner { get; }
}
