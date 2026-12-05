using System.Collections.Immutable;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Time;

namespace MakoKaraGenerator.Rendering;

/// <summary>目标行局部坐标中的一个提示单元。</summary>
public readonly record struct LeadInUnitRect(double Left, double Top, double Right, double Bottom)
{
    /// <summary>单元局部宽度。</summary>
    public double Width => Right - Left;
    /// <summary>单元局部高度。</summary>
    public double Height => Bottom - Top;
    /// <summary>单元中心横坐标。</summary>
    public double CenterX => (Left + Right) / 2d;
    /// <summary>单元中心纵坐标。</summary>
    public double CenterY => (Top + Bottom) / 2d;
}

/// <summary>与目标行共用世界变换的局部测量结果。</summary>
public sealed record LeadInGeometry
{
    /// <summary>整组左边界。</summary>
    public double GroupLeft { get; init; }
    /// <summary>整组上边界。</summary>
    public double GroupTop { get; init; }
    /// <summary>整组右边界。</summary>
    public double GroupRight { get; init; }
    /// <summary>整组下边界。</summary>
    public double GroupBottom { get; init; }
    /// <summary>单元基准尺寸（画布像素）。</summary>
    public double UnitSizePx { get; init; }
    /// <summary>从源描边宽度到单元描边宽度的比例。</summary>
    public double StrokeScale { get; init; } = 1d;
    /// <summary>按图形序号排列的局部矩形。</summary>
    public ImmutableArray<LeadInUnitRect> UnitRects { get; init; } = [];
    /// <summary>共享水平渐变的局部起点。</summary>
    public double? SharedHorizontalGradientLeft { get; init; }
    /// <summary>共享水平渐变的局部终点。</summary>
    public double? SharedHorizontalGradientRight { get; init; }
}

/// <summary>按图形序号采样的前奏单元。</summary>
public sealed record SceneLeadInUnitSample
{
    /// <summary>图形序号，与动画推进方向无关。</summary>
    public int Index { get; init; }
    /// <summary>文字特效使用的稳定源身份。</summary>
    public required string SyntheticTokenId { get; init; }
    /// <summary>文字图形显示的内容。</summary>
    public string? Text { get; init; }
    /// <summary>单元已完成推进。</summary>
    public bool IsElapsed { get; init; }
    /// <summary>单元局部推进比例（0..1）。</summary>
    public double WipeProgress { get; init; }
    /// <summary>单元自己的熄灭透明度倍率（0..1）。</summary>
    public double UnitOpacity { get; init; } = 1d;
    /// <summary>滑出产生的局部横向位移。</summary>
    public double OffsetXPx { get; init; }
    /// <summary>滑出产生的局部纵向位移。</summary>
    public double OffsetYPx { get; init; }
    /// <summary>闪烁结束后分配给单元的半开时间片，空切片为 null。</summary>
    public TimeRange? ActiveSlice { get; init; }
}

/// <summary>随一次歌词行装载采样的前奏提示。</summary>
public sealed record SceneLineLeadIn
{
    /// <summary>前奏身份。</summary>
    public required string CueId { get; init; }
    /// <summary>所属显示程序。</summary>
    public required string ProgramId { get; init; }
    /// <summary>源歌词分支。</summary>
    public required string BranchId { get; init; }
    /// <summary>目标源行。</summary>
    public required string TargetLineId { get; init; }
    /// <summary>该前奏的生效配置。</summary>
    public required LeadInStyleSpec Style { get; init; }
    /// <summary>动画实际活动的半开区间。</summary>
    public TimeRange ActiveRange { get; init; }
    /// <summary>活动时钟的整体进度（0..1）。</summary>
    public double NormalizedProgress { get; init; }
    /// <summary>独立于单元熄灭的整组闪烁倍率。</summary>
    public double GroupBlinkOpacity { get; init; } = 1d;
    /// <summary>按源图形序号排列的逐单元采样。</summary>
    public ImmutableArray<SceneLeadInUnitSample> Units { get; init; } = [];
    /// <summary>后端测量得到的行局部几何。</summary>
    public LeadInGeometry? Geometry { get; init; }
    /// <summary>按实际装载解析的两态绘制外观。</summary>
    public LyricStyle? ResolvedStyle { get; init; }
}
