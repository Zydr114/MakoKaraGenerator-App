using System.Collections.Immutable;

namespace MakoKaraGenerator.Scripting.V2;

/// <summary>源词元的演唱状态，与行是否退场相互独立。</summary>
public enum TextSingingPhase
{
    /// <summary>无可用演唱进度。</summary>
    Missing,
    /// <summary>尚未开始。</summary>
    Pending,
    /// <summary>处于半开演唱窗口。</summary>
    Current,
    /// <summary>已完成。</summary>
    Sung,
}

/// <summary>本次文字求值内不可变的字簇筛选器。共享单元须有同一个范围内的所属词元满足演唱条件。</summary>
public readonly struct TextSelector
{
    private readonly TextGeometryIndex _index;
    internal BindingId? Binding { get; private init; }
    private PerformerId? Singer { get; init; }
    private TextSingingPhase? Phase { get; init; }
    private bool Base { get; init; }
    private bool Ruby { get; init; }
    private bool Ink { get; init; }
    private bool Independent { get; init; }
    private bool Chorus { get; init; }

    internal TextSelector(TextGeometryIndex index) => _index = index;

    /// <summary>限定真实装载身份，包括仍在场的冻结副本。</summary>
    public TextSelector InLoad(BindingId bindingId)
        => bindingId.IsValid ? this with { Binding = bindingId } : throw new ArgumentException("无效装载。", nameof(bindingId));
    /// <summary>仅基础字。</summary>
    public TextSelector BaseOnly() => this with { Base = true };
    /// <summary>仅真实注音字簇。</summary>
    public TextSelector RubyOnly() => this with { Ruby = true };
    /// <summary>保留继承解析后含该演唱者的词元。</summary>
    public TextSelector WhereSinger(PerformerId singer)
        => singer.IsValid ? this with { Singer = singer } : throw new ArgumentException("无效演唱者。", nameof(singer));
    /// <summary>仅保留有至少两位演唱者的词元。</summary>
    public TextSelector ChorusOnly() => this with { Chorus = true };
    /// <summary>限定词元演唱阶段；注音跟随其所附着的词元。</summary>
    public TextSelector WherePhase(TextSingingPhase phase)
        => Enum.IsDefined(phase) ? this with { Phase = phase } : throw new ArgumentOutOfRangeException(nameof(phase));
    /// <summary>仅保留有真实墨迹的字簇。</summary>
    public TextSelector WithInk() => this with { Ink = true };
    /// <summary>排除共享连字与整形关联不精确的单元。</summary>
    public TextSelector IndependentOnly() => this with { Independent = true };
    /// <summary>按帧装载顺序、行内逻辑横坐标从左向右排列。</summary>
    public ImmutableArray<TextClusterGeometrySample> InVisualOrder() => _index.Select(this, true);
    /// <summary>按帧装载顺序、行内源顺序排列。</summary>
    public ImmutableArray<TextClusterGeometrySample> InSourceOrder() => _index.Select(this, false);

    internal bool Matches(TextClusterGeometrySample cluster)
    {
        if (Base && cluster.Target.RubyId is not null || Ruby && cluster.Target.RubyId is null
            || Ink && cluster.Geometry.InkBounds is null || Independent && !cluster.Geometry.CanTransformIndependently)
            return false;
        if (Singer is null && !Chorus && Phase is null) return true;
        foreach (var owner in cluster.OwnerTokens)
            if (_index.Matches(new(owner, cluster.Target.BindingId), Singer, Chorus, Phase)) return true;
        return false;
    }
}
