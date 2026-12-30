using System.Collections.Immutable;

namespace MakoKaraGenerator.Scripting.V2;

/// <summary>本次求值范围内的标准演唱前沿，使用变形前的排版逻辑坐标。</summary>
public readonly ref struct SweepIndex
{
    private readonly TextGeometryIndex _index;
    private readonly ImmutableArray<LineGeometrySample> _lines;
    private readonly long _timeUs;

    internal SweepIndex(TextGeometryIndex index, ImmutableArray<LineGeometrySample> lines, long timeUs)
    {
        _index = index;
        _lines = lines;
        _timeUs = timeUs;
    }

    /// <summary>按真实装载取得行、字族、基础字或字簇的标准前沿。检查 IsAvailable 区分缺失与尚未起唱。</summary>
    public SweepField Get(TextTarget target)
    {
        ArgumentNullException.ThrowIfNull(target);
        _index.Check();
        SweepSample sample = target switch
        {
            TextTarget.Line(var line) when _index.GetLineLoad(line.BindingId)?.Target == line => Line(line),
            TextTarget.Family(var family) => Token(_index.Family(family)),
            TextTarget.Base(var basic) => Token(_index.Family(new(basic.TokenId, basic.BindingId))),
            TextTarget.Cluster(var unit) when _index.Cluster(unit) is { } cluster => Cluster(cluster),
            _ => default,
        };
        return new(_index, target, sample);
    }

    private SweepSample Line(LineTarget target)
    {
        foreach (var line in _lines)
            if (line.Target == target)
                return Single(line.ProgressPath, _index.Content.GetLine(target.LineId).TimeRange, _timeUs);
        return default;
    }

    private SweepSample Token(TokenGeometrySample? family) => Token(family, _index.Content, _timeUs);

    private static SweepSample Token(TokenGeometrySample? family, ContentCatalog content, long timeUs)
    {
        if (family?.ProgressPath is not { } path) return default;
        if (!family.SweepSegments.IsDefaultOrEmpty) return SweepSample.At(path, family.SweepSegments, timeUs);
        return content.TryGetToken(family.WithRuby.TokenId, out var source)
            ? Single(path, source!.TimeRange, timeUs) : default;
    }

    private static SweepSample Single(TextProgressPath path, TimeRange? time, long timeUs)
        => time is { } range ? SweepSample.At(path, [new(range, 0, 1)], timeUs) : default;

    private SweepSample Cluster(TextClusterGeometrySample cluster)
    {
        var unit = cluster.Target;
        // 共享连字没有唯一的演唱路径，可按任一归属词元查询该字簇的交点。
        if (cluster.OwnerTokens.Length != 1 || _index.Family(new(unit.TokenId, unit.BindingId)) is not { } family)
            return default;
        return ClusterSample(cluster, family, _index.Content, _timeUs);
    }

    internal static SweepSample ClusterSample(TextClusterGeometrySample cluster, TokenGeometrySample family,
        ContentCatalog content, long timeUs)
    {
        if (cluster.OwnerTokens.Length != 1) return default;
        if (cluster.Target.RubyId is not { } rubyId) return Token(family, content, timeUs);
        foreach (var ruby in family.Ruby)
        {
            if (ruby.RubyId != rubyId || ruby.SweepPaths.IsDefaultOrEmpty) continue;
            var segments = content.GetRuby(rubyId).Segments;
            int end = 0;
            for (int i = 0; i < segments.Length && i < ruby.SweepPaths.Length; i++)
            {
                var segment = segments[i];
                end += segment.Text.Length;
                if (cluster.Utf16Start >= end) continue;
                var path = ruby.SweepPaths[i];
                if (segment.TimeRange is not null) return Single(path, segment.TimeRange, timeUs);
                // 未定时片段沿用底字的分段时钟，但按注音自己的绘制路径推进。
                return SweepSample.At(path, family.SweepSegments, timeUs);
            }
        }
        return default;
    }
}

/// <summary>单个真实目标的标准演唱前沿。读取与调用均局限于当前求值。</summary>
public readonly ref struct SweepField
{
    private readonly TextGeometryIndex _index;
    private readonly TextTarget _target;
    private readonly SweepSample _sample;

    internal SweepField(TextGeometryIndex index, TextTarget target, SweepSample sample)
    {
        _index = index;
        _target = target;
        _sample = sample;
    }

    private SweepSample Sample
    {
        get
        {
            _index.Check();
            return _sample;
        }
    }

    /// <summary>是否有真实时间与非零长度路径。不可用时数值为零，交点为空，到达时间与年龄查询返回 false。</summary>
    public bool IsAvailable => Sample.IsAvailable;
    /// <summary>路径的归一化进度，范围 [0,1]。</summary>
    public double Progress => Sample.Progress;
    /// <summary>前沿在逻辑基线的交点。</summary>
    public Point2 Position => Sample.Position;
    /// <summary>沿演唱路径的单位切线，停顿时保持方向。</summary>
    public Vector2 Tangent => new(Direction, 0);
    /// <summary>切线顺时针转九十度所得单位法线（画布 Y 向下）。</summary>
    public Vector2 Normal => new(0, Direction);
    /// <summary>逻辑像素每秒。停顿、起唱前及完成后为零。</summary>
    public double Speed => Sample.Speed;
    /// <summary>向右为 1，向左为 -1，不可用为 0。</summary>
    public int Direction => Sample.Direction;
    /// <summary>当前分段、停顿前最后一段或最近的首尾段。</summary>
    public SweepSegment? Segment => Sample.Segment;
    /// <summary>是否正处于两个有效演唱分段之间的停顿。</summary>
    public bool InGap => Sample.InGap;
    /// <summary>点到前沿的有向逻辑像素距离，已扫过一侧为负。</summary>
    public double Distance(Point2 point) => Sample.Distance(point);
    /// <summary>标准已唱覆盖率，默认硬切换，可显式指定线性过渡带宽度（逻辑像素）。</summary>
    public double Coverage(Point2 point, double featherPx = 0) => Sample.Coverage(point, featherPx);
    /// <summary>把前沿投到自定义字位，返回按演唱方向计算的局部已唱宽度比例。范围外夹到 [0,1]。</summary>
    public double ProjectTo(Rect2 bounds)
    {
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(bounds.Width);
        var sample = Sample;
        if (!sample.IsActive) return sample.Coverage(bounds.Center);
        return Math.Clamp(sample.Direction > 0 ? (sample.Position.X - bounds.Left) / bounds.Width
            : (bounds.Right - sample.Position.X) / bounds.Width, 0, 1);
    }

    /// <summary>指定区域在源坐标点的遮罩值。widthPx 是窄带总宽，featherPx 是每条边的线性过渡宽度。</summary>
    public double RegionCoverage(Point2 point, SweepRegion region, double widthPx = 2, double featherPx = 0)
        => SweepMask.Create(Sample, region, widthPx, featherPx).At(point.X);

    internal (TextTarget Target, SweepSample Sample) Resolve(TextGeometryIndex index)
    {
        _index?.Check();
        if (!ReferenceEquals(index, _index))
            throw new EffectOutputException("InvalidVisualTarget", "扫字场必须来自本次晚期调用。");
        return (_target, _sample);
    }

    /// <summary>标准前沿首次经过该点的歌曲微秒时刻。点在路径横向范围外返回 false。</summary>
    public bool TryArrivalTime(Point2 point, out long timeUs) => Sample.TryArrivalTime(point, out timeUs);
    /// <summary>当前歌曲微秒减首次经过时刻，负值表示尚未到达。</summary>
    public bool TryAge(Point2 point, out long ageUs) => Sample.TryAge(point, out ageUs);

    /// <summary>查询当前前沿与从属字簇矢量填充的交集。端点按逻辑坐标从上到下排列。停顿时保留前沿。</summary>
    public ImmutableArray<InkSpan> GetInkSpans(TextClusterTarget cluster)
    {
        ArgumentNullException.ThrowIfNull(cluster);
        if (!Sample.IsActive || _index.Cluster(cluster) is not { } unit) return [];
        bool matches = _target switch
        {
            TextTarget.Cluster(var target) => target == cluster,
            TextTarget.Family(var family) => family.BindingId == cluster.BindingId && unit.OwnerTokens.Contains(family.TokenId),
            TextTarget.Base(var basic) => cluster.RubyId is null && basic.BindingId == cluster.BindingId && unit.OwnerTokens.Contains(basic.TokenId),
            TextTarget.Line(var line) => line.BindingId == cluster.BindingId,
            _ => false,
        };
        if (!matches || _index.Outline(cluster) is not { } outline) return [];
        return outline.GetInkSpans(Position.X);
    }

    /// <summary>仅根据真实字簇身份定位，调用方传入的几何不会改变交点。</summary>
    public ImmutableArray<InkSpan> GetInkSpans(TextClusterGeometrySample cluster)
    {
        ArgumentNullException.ThrowIfNull(cluster);
        return GetInkSpans(cluster.Target);
    }
}

public readonly partial struct TextFrame
{
    /// <summary>标准演唱前沿与笔画交集，需声明 sweep.ink。</summary>
    public SweepIndex Sweep => Source.HasCapability(CapabilityNames.SweepInk)
        ? new(GeometryIndex, LineGeometry, TimeUs)
        : throw new EffectOutputException("UndeclaredCapability", "包未声明 sweep.ink。");
}

public readonly partial struct VisualFrame
{
    /// <summary>本次晚期绑定的标准演唱前沿。沿用变形前排版坐标和真实分段，需声明 sweep.ink。</summary>
    public SweepIndex Sweep => Source.HasCapability(CapabilityNames.SweepInk)
        ? new(Particles.Geometry(in this), FinalGeometry.Lines, TimeUs)
        : throw new EffectOutputException("UndeclaredCapability", "包未声明 sweep.ink。");
}
