using System.Collections.Immutable;

namespace MakoKaraGenerator.Scripting.V2;

// 每次采样独立一个延迟表。实例共享真实排版与排序结果，不共享退场进度或写权限。
internal sealed class TextGeometryTable
{
    internal sealed record Row(ImmutableArray<TokenGeometrySample> Families,
        ImmutableArray<TextClusterGeometrySample> Source, ImmutableArray<TextClusterGeometrySample> Visual);

    internal readonly Dictionary<LineTarget, Row> Rows = [];
    internal readonly Dictionary<LineTarget, GeometrySample> Lines;
    internal readonly Dictionary<TokenFamilyTarget, TokenGeometrySample> Families;
    internal readonly Dictionary<TextClusterTarget, TextClusterGeometrySample> Clusters = [];
    internal readonly Dictionary<TokenFamilyTarget, PerformanceSample> Performances;

    internal TextGeometryTable(ImmutableArray<TokenGeometrySample> families, ImmutableArray<LineGeometrySample> lines,
        ImmutableArray<FrameToken> tokens, CancellationToken cancellation)
    {
        Lines = lines.ToDictionary(line => line.Target, line => line.BaseGeometry);
        Families = families.ToDictionary(item => item.WithRuby);
        Performances = tokens.ToDictionary(item => item.WithRuby, item => item.Performance);
        foreach (var group in families.GroupBy(item => new LineTarget(item.LineId, item.WithRuby.BindingId)))
        {
            cancellation.ThrowIfCancellationRequested();
            // 族顺序和每个真实 run 内的整形顺序由宿主提供。跨 token 连字只收录一次。
            var source = group.SelectMany(item => item.Clusters).Where(item => Clusters.TryAdd(item.Target, item)).ToImmutableArray();
            // 稳定排序保留同坐标的源序。右向左文本不能用源字符偏移或 UnitIndex 代替位置。
            Rows.Add(group.Key, new([.. group], source, [.. source.OrderBy(item => item.Geometry.AdvanceBounds.Left)]));
        }
    }
}

/// <summary>本次文字调用范围内的基础几何和冻结副本索引。查询不会授予目标写权限。</summary>
public sealed class TextGeometryIndex
{
    private readonly Lazy<TextGeometryTable> _table;
    private readonly Lazy<Dictionary<BindingId, TextLineLoad>> _loads;
    private readonly ImmutableArray<TextLineLoad> _orderedLoads;
    private readonly ImmutableArray<TextMarkGeometrySample> _marks;
    private readonly Lazy<HashSet<TokenFamilyTarget>>? _limited;
    private readonly CancellationToken _cancellation;
    private bool _expired;
    internal ContentCatalog Content { get; }

    internal TextGeometryIndex(TextFrameHostInputs frame, ImmutableArray<TextLineLoad> loads, ContentCatalog content)
    {
        Content = content;
        _cancellation = frame.CancellationToken;
        _orderedLoads = loads;
        _loads = new(() => loads.ToDictionary(load => load.Line.BindingId));
        _marks = frame.MarkGeometry;
        _table = frame.SharedGeometry ?? new(() => new(frame.Geometry, frame.LineGeometry,
            frame.Presentations.TokensInBinding, frame.CancellationToken));
        // 按词元绑定时只可见所属行的子集；全行可读不代表可以枚举其他词元。
        if (frame.Binding is EffectBinding.Tokens)
            _limited = new(() => [.. frame.Geometry.Select(item => item.WithRuby)]);
    }

    internal void Invalidate() => _expired = true;
    internal void Check()
    {
        if (_expired) throw new EffectOutputException("InvalidTextGeometryStage", "几何索引已离开本次文字调用。");
        _cancellation.ThrowIfCancellationRequested();
    }

    /// <summary>按真实装载查询实例相位，缺失或不在当前绑定内时返回空。</summary>
    public TextLineLoad? GetLineLoad(BindingId bindingId)
    {
        Check();
        return _loads.Value.GetValueOrDefault(bindingId);
    }

    private TextGeometryTable.Row? Row(LineTarget line) => GetLineLoad(line.BindingId)?.Target == line
        ? _table.Value.Rows.GetValueOrDefault(line) : null;

    private bool InScope(TokenFamilyTarget family) => _limited is null || _limited.Value.Contains(family);

    internal TokenGeometrySample? Family(TokenFamilyTarget target)
    {
        var load = GetLineLoad(target.BindingId);
        if (load is null || !InScope(target)) return null;
        var family = _table.Value.Families.GetValueOrDefault(target);
        return family?.LineId == load.Line.LineId ? family : null;
    }

    private bool InScope(TextClusterGeometrySample cluster) => _limited is null
        || cluster.OwnerTokens.Any(owner => InScope(new TokenFamilyTarget(owner, cluster.Target.BindingId)));

    internal TextClusterGeometrySample? Cluster(TextClusterTarget target)
    {
        if (GetLineLoad(target.BindingId) is null) return null;
        var cluster = _table.Value.Clusters.GetValueOrDefault(target);
        return cluster is not null && InScope(cluster) ? cluster : null;
    }

    internal GlyphOutlineResult Shape(TextClusterTarget target)
    {
        ArgumentNullException.ThrowIfNull(target);
        return Cluster(target)?.ShapeSource?.Invoke(target.UnitIndex) ?? default;
    }

    internal GlyphOutline? Outline(TextClusterTarget target) => Shape(target).Outline;

    /// <summary>取得文字目标的逻辑几何，组无文字几何。缺失或超出绑定时返回空。</summary>
    public GeometrySample? Get(TextTarget target)
    {
        Check();
        return target switch
        {
            TextTarget.Line(var line) when GetLineLoad(line.BindingId)?.Target == line => _table.Value.Lines.GetValueOrDefault(line),
            TextTarget.Family(var family) => Family(family)?.FamilyGeometry,
            TextTarget.Base(var basic) => Family(new(basic.TokenId, basic.BindingId))?.BaseGeometry,
            TextTarget.Cluster(var unit) => Cluster(unit)?.Geometry,
            TextTarget.Mark(var mark) => _marks.FirstOrDefault(item => item.Target == mark)?.Geometry,
            _ => null
        };
    }

    /// <summary>
    /// 返回真实整形单元完整的源文本，包括空白、组合字符或跨词元连字。目标不在当前绑定或映射缺失时返回空值。
    /// </summary>
    public string? GetClusterText(TextClusterTarget target)
    {
        ArgumentNullException.ThrowIfNull(target);
        if (Cluster(target) is not { } unit || GetLineLoad(target.BindingId) is not { } load) return null;
        // 底字偏移以整行为原点，注音偏移以自己的 RubyRun 为原点，均不能套用词元内偏移。
        var source = Content.ClusterSource(load.Line.LineId, target.RubyId);
        if (source is null || unit.Utf16Start > source.Length - unit.Utf16Length) return null;
        return source.Substring(unit.Utf16Start, unit.Utf16Length);
    }

    /// <summary>实际墨迹框，空白单元没有墨迹。</summary>
    public Rect2? GetInkBounds(TextTarget target) => Get(target)?.InkBounds;
    /// <summary>逻辑排版占用框，包含空白。</summary>
    public Rect2? GetAdvanceBounds(TextTarget target) => Get(target)?.AdvanceBounds;
    /// <summary>逻辑基线起点。</summary>
    public Point2? GetBaseline(TextTarget target) => Get(target)?.Baseline;

    /// <summary>当前绑定内按源顺序排列的字族。</summary>
    public ImmutableArray<TokenGeometrySample> GetFamilies(LineTarget line)
    {
        var all = Row(line)?.Families ?? [];
        return _limited is null ? all : [.. all.Where(item => InScope(item.WithRuby))];
    }

    /// <summary>按真实注音身份读取指定字族的全部注音。</summary>
    public ImmutableArray<RubyGeometrySample> GetRuby(TokenFamilyTarget family) => Family(family)?.Ruby ?? [];

    /// <summary>按源字族及其内部整形序排列真实单元，跨词元连字只返回一次。</summary>
    public ImmutableArray<TextClusterGeometrySample> ClustersInSourceOrder(LineTarget line)
        => Scoped(Row(line)?.Source ?? []);

    /// <summary>按基础布局的逻辑横坐标从左向右排列，位置相同保留源序。</summary>
    public ImmutableArray<TextClusterGeometrySample> ClustersInVisualOrder(LineTarget line)
        => Scoped(Row(line)?.Visual ?? []);

    private ImmutableArray<TextClusterGeometrySample> Scoped(ImmutableArray<TextClusterGeometrySample> all)
        => _limited is null ? all : [.. all.Where(InScope)];

    /// <summary>文字层级为行、字族、基础字、基础字簇。注音字簇直接归字族，共享连字没有唯一父节点。</summary>
    public TextTarget? GetParent(TextTarget target)
    {
        Check();
        return target switch
        {
            TextTarget.Family(var family) when Family(family) is { } value => new TextTarget.Line(new(value.LineId, family.BindingId)),
            TextTarget.Base(var basic) when Family(new(basic.TokenId, basic.BindingId)) is { } value => new TextTarget.Family(value.WithRuby),
            TextTarget.Cluster(var unit) when Cluster(unit) is { OwnerTokens.Length: 1 } => unit.RubyId is null
                ? new TextTarget.Base(new(unit.TokenId, unit.BindingId)) : new TextTarget.Family(new(unit.TokenId, unit.BindingId)),
            _ => null
        };
    }

    /// <summary>读取文字子目标，跨词元单元保留在每个相关基础字下。</summary>
    public ImmutableArray<TextTarget> GetChildren(TextTarget target)
    {
        Check();
        return target switch
        {
            TextTarget.Line(var line) => [.. GetFamilies(line).Select(item => new TextTarget.Family(item.WithRuby))],
            TextTarget.Family(var family) when Family(family) is { } value => [new TextTarget.Base(value.BaseOnly),
                .. value.Clusters.Where(item => item.Target.RubyId is not null).Select(item => new TextTarget.Cluster(item.Target))],
            TextTarget.Base(var basic) when Family(new(basic.TokenId, basic.BindingId)) is { } value =>
                [.. value.Clusters.Where(item => item.Target.RubyId is null).Select(item => new TextTarget.Cluster(item.Target))],
            _ => []
        };
    }

    /// <summary>从当前绑定内全部装载建立只读字簇选择器。</summary>
    public TextSelector Select() { Check(); return new(this); }

    internal ImmutableArray<TextClusterGeometrySample> Select(TextSelector selector, bool visual)
    {
        Check();
        var result = ImmutableArray.CreateBuilder<TextClusterGeometrySample>();
        foreach (var load in _orderedLoads)
        {
            if (selector.Binding is { } binding && load.Line.BindingId != binding) continue;
            if (Row(load.Target) is not { } row) continue;
            foreach (var cluster in visual ? row.Visual : row.Source)
                if (InScope(cluster) && selector.Matches(cluster)) result.Add(cluster);
        }
        return result.ToImmutable();
    }

    internal bool Matches(TokenFamilyTarget family, PerformerId? singer, bool chorus, TextSingingPhase? phase)
    {
        if (!InScope(family)) return false;
        if (singer is not null || chorus)
        {
            if (!Content.TryGetToken(family.TokenId, out var token) || token is null
                || singer is { } id && !token.PerformerIds.Contains(id) || chorus && !token.IsChorus) return false;
        }
        if (phase is null) return true;
        if (!_table.Value.Performances.TryGetValue(family, out var performance)) return false;
        return phase == (performance.IsCurrent ? TextSingingPhase.Current : performance.IsSung ? TextSingingPhase.Sung
            : performance.Progress is null ? TextSingingPhase.Missing : TextSingingPhase.Pending);
    }
}
