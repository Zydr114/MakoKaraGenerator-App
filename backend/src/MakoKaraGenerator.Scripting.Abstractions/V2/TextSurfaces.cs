namespace MakoKaraGenerator.Scripting.V2;

/// <summary>从当前采样的文字外观中选取的部件。All 含局部辉光与阴影，不含父组图或晚期装饰。</summary>
public enum TextSurfaceParts
{
    /// <summary>填充。</summary>
    Fill,
    /// <summary>全部描边环。</summary>
    Stroke,
    /// <summary>局部阴影。</summary>
    Shadow,
    /// <summary>局部辉光。</summary>
    Glow,
    /// <summary>按部件顺序重组填充与描边。</summary>
    FillAndStroke,
    /// <summary>当前目标的所有文字部件。</summary>
    All,
}

// 绘制批次只携带封闭的源选择，不保留脚本阶段或 GPU 资源。
internal sealed record TextSurfaceSource(TextTarget Target, TextSurfaceParts Parts, Rect2 Bounds, long TimeUs);

/// <summary>仅在当前 EvaluateVisuals 内有效的上游文字引用。不能读取像素或跨实例传递。</summary>
public readonly struct TextSurface
{
    private readonly ParticleFrame _stage;
    private readonly FinalSceneGeometry _scope;
    private readonly EffectInstanceId _owner;
    private readonly TextSurfaceSource _source;

    internal TextSurface(ParticleFrame stage, FinalSceneGeometry scope, EffectInstanceId owner, TextSurfaceSource source)
    {
        _stage = stage; _scope = scope; _owner = owner; _source = source;
    }

    private TextSurfaceSource Check()
    {
        if (_stage is null) throw new EffectOutputException("InvalidTextSurface", "文字表面必须由当前晚期求值颁发。");
        _stage.RequireOpen();
        return _source;
    }

    internal TextSurfaceSource Resolve(EffectInstanceId owner, FinalSceneGeometry? scope)
    {
        var source = Check();
        if (owner != _owner || !ReferenceEquals(_scope, scope))
            throw new EffectOutputException("InvalidTextSurface", "文字表面不属于当前实例与采样。");
        return source;
    }

    /// <summary>实际装载目标。</summary>
    public TextTarget Target => Check().Target;
    /// <summary>选择的上游部件。</summary>
    public TextSurfaceParts Parts => Check().Parts;
    /// <summary>最终画布逻辑坐标的墨迹框，UV (0,0) 至 (1,1) 的参考范围。空墨迹返回空框，装饰可延伸到框外。</summary>
    public Rect2 Bounds => Check().Bounds;
}

/// <summary>只读选择当前装载的行、字族、基础字或独立字簇。选择本身不会分配表面或改变原字绘制。</summary>
public readonly ref struct TextSurfaces
{
    private readonly VisualFrame _frame;
    internal TextSurfaces(VisualFrame frame) => _frame = frame;

    /// <summary>获得当前目标的文字表面，保留当时的扫字、可见透明度与材质。</summary>
    public TextSurface Get(TextTarget target, TextSurfaceParts parts = TextSurfaceParts.FillAndStroke)
    {
        ArgumentNullException.ThrowIfNull(target);
        if (!Enum.IsDefined(parts)) throw new ArgumentOutOfRangeException(nameof(parts));
        _frame.Particles.RequireOpen();
        var scope = _frame.FinalGeometry;
        var fonts = _frame.Particles.ClusterFonts;
        Rect2? bounds = null;
        switch (target)
        {
            case TextTarget.Line(var id) when _frame.Binding is not EffectBinding.Tokens
                && scope.Lines.FirstOrDefault(line => line.Target == id) is { } line:
                bool any = false;
                foreach (var token in scope.Tokens)
                    if (token.WithRuby.BindingId == id.BindingId)
                    {
                        AddToken(token, true); any = true;
                    }
                if (!any) Add(line.BaseGeometry);
                break;
            case TextTarget.Family(var id) when scope.Tokens.FirstOrDefault(token => token.WithRuby == id) is { } family:
                Independent(family.BaseGeometry);
                AddToken(family, true);
                break;
            case TextTarget.Base(var id) when scope.Tokens.FirstOrDefault(token => token.BaseOnly == id) is { } basic:
                Independent(basic.BaseGeometry);
                AddToken(basic, false);
                break;
            case TextTarget.Cluster(var id) when id is not null && scope.Tokens.FirstOrDefault(
                    token => token.WithRuby.TokenId == id.TokenId && token.WithRuby.BindingId == id.BindingId) is { } parent
                && parent.Clusters.FirstOrDefault(cluster => cluster.Target == id) is { } unit:
                Independent(parent.BaseGeometry);
                Independent(unit.Geometry);
                AddCluster(unit);
                break;
            default:
                throw new EffectOutputException("InvalidVisualTarget", "文字表面仅接受绑定范围内的真实行、字族、基础字或字簇。");
        }
        return new(_frame.Particles, scope, _frame.Source.InstanceId, new(target, parts, bounds ?? default, _frame.TimeUs));

        static void Independent(GeometrySample sample)
        {
            if (!sample.CanTransformIndependently)
                throw new EffectOutputException(sample.DiagnosticCode ?? "UnsupportedGlyphPartition", "共享字簇不能作为独立的文字捕获目标。");
        }

        void AddToken(TokenGeometrySample token, bool ruby)
        {
            if (token.Clusters.IsDefaultOrEmpty) { Add(ruby ? token.FamilyGeometry : token.BaseGeometry); return; }
            foreach (var cluster in token.Clusters)
                if (ruby || cluster.Target.RubyId is null) AddCluster(cluster);
        }

        void AddCluster(TextClusterGeometrySample cluster)
        {
            var geometry = cluster.Geometry;
            if (cluster.FontInkSource is { } resolve && fonts?.TryGetValue(cluster.Target, out var family) == true)
            {
                var ink = resolve(cluster.Target.UnitIndex, family);
                geometry = geometry with { InkBounds = ink, MappedInkVertices = default };
            }
            Add(geometry);
        }

        void Add(GeometrySample geometry)
        {
            foreach (var point in geometry.WorldInkCorners)
                bounds = bounds is { } r
                    ? new(Math.Min(r.Left, point.X), Math.Min(r.Top, point.Y), Math.Max(r.Right, point.X), Math.Max(r.Bottom, point.Y))
                    : new(point.X, point.Y, point.X, point.Y);
        }
    }
}

public readonly partial struct VisualFrame
{
    /// <summary>读取本次采样的上游文字表面，需声明 visuals.textSurface。</summary>
    public TextSurfaces TextSurfaces => Source.HasCapability(CapabilityNames.VisualsTextSurface)
        ? new(this) : throw new EffectOutputException("UndeclaredCapability", "包未声明 visuals.textSurface。");
}
