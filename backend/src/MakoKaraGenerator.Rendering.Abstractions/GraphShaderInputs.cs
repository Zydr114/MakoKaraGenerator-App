using System.Collections.Immutable;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Projects;

namespace MakoKaraGenerator.Rendering;

/// <summary>源扫字段。X 保留整形后的实际方向，时间为歌曲绝对微秒。</summary>
public readonly record struct GraphSweepSegment(double StartX, double EndX, long StartUs, long EndUs);

/// <summary>宿主按本次图目标冻结的 Shader 自动输入。所有几何框都使用变形前的逻辑坐标。</summary>
public record GraphShaderInputs
{
    /// <summary>当前目标从画布到源逻辑坐标的逆仿射。</summary>
    public SceneMatrix CanvasToLocal { get; init; } = SceneMatrix.Identity;
    /// <summary>当前作用域的源框。</summary>
    public GraphRect? TargetBounds { get; init; }
    /// <summary>当前行源框。</summary>
    public GraphRect? LineBounds { get; init; }
    /// <summary>当前词元源框。</summary>
    public GraphRect? TokenBounds { get; init; }
    /// <summary>当前实际整形单元的源框。</summary>
    public GraphRect? GlyphBounds { get; init; }
    /// <summary>原始墨迹框。</summary>
    public GraphRect? InkBounds { get; init; }
    /// <summary>逻辑像素字号。</summary>
    public double FontSize { get; init; }
    /// <summary>整形单元在行内从零开始的视觉序号。</summary>
    public double VisualIndex { get; init; }
    /// <summary>作用域字簇数。</summary>
    public double ClusterCount { get; init; }
    /// <summary>宿主提供的确定性种子。</summary>
    public double Seed { get; init; }
    /// <summary>装载进度。</summary>
    public double RevealProgress { get; init; }
    /// <summary>退场进度。</summary>
    public double ExitProgress { get; init; }
    /// <summary>真实演唱进度。</summary>
    public double SingingProgress { get; init; }
    /// <summary>有向扫字进度。</summary>
    public double SweepProgress { get; init; }
    /// <summary>当前扫字前沿 X。</summary>
    public double SweepPositionX { get; init; }
    /// <summary>扫字速度，逻辑像素每秒。</summary>
    public double SweepSpeed { get; init; }
    /// <summary>扫字方向，正向 1，反向 -1，缺失 0。</summary>
    public double SweepDirection { get; init; }
    /// <summary>当前时刻已到达真实起唱时间。</summary>
    public bool SweepStarted { get; init; }
    /// <summary>原始演唱段，按首次到达顺序排列。</summary>
    public ImmutableArray<GraphSweepSegment> SweepSegments { get; init; } = [];
}
