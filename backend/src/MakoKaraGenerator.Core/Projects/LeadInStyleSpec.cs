using System.Collections.Immutable;
using MakoKaraGenerator.Core.Internal;

namespace MakoKaraGenerator.Core.Projects;

/// <summary>提示位置。</summary>
public enum LeadInPosition
{
    /// <summary>行首内联。</summary>
    InlinePrefix,
    /// <summary>首字上方。</summary>
    AboveStart,
    /// <summary>整行上方居中。</summary>
    AboveCenter,
}

/// <summary>尺寸推导方式。</summary>
public enum LeadInSizeMode
{
    /// <summary>按字号推导。</summary>
    Auto,
    /// <summary>固定画布像素。</summary>
    FixedPx,
}

/// <summary>起唱后的留存策略。</summary>
public enum LeadInRetentionMode
{
    /// <summary>跟随目标行退场。</summary>
    StayWithLine,
    /// <summary>起唱时消失。</summary>
    DismissAtStart,
}

/// <summary>提示单元图形。</summary>
public enum LeadInShapeKind
{
    /// <summary>音量柱。</summary>
    VolumeBars,
    /// <summary>圆点。</summary>
    Circle,
    /// <summary>圆角矩形。</summary>
    RoundedRect,
    /// <summary>胶囊。</summary>
    Capsule,
    /// <summary>菱形。</summary>
    Diamond,
    /// <summary>星形。</summary>
    Star,
    /// <summary>音符。</summary>
    MusicNote,
    /// <summary>自定义文字。</summary>
    Text,
    /// <summary>自定义矢量图。</summary>
    CustomSvg,
}

/// <summary>SVG 着色方式。</summary>
public enum LeadInSvgColorMode
{
    /// <summary>使用提示样式着色。</summary>
    SilhouetteStyle,
    /// <summary>保留原色。</summary>
    OriginalColor,
}

/// <summary>音量柱垂直对齐。</summary>
public enum LeadInVerticalAlign
{
    /// <summary>顶端对齐。</summary>
    Top,
    /// <summary>居中对齐。</summary>
    Center,
    /// <summary>底端对齐。</summary>
    Bottom,
}

/// <summary>前奏动画模式。</summary>
public enum LeadInAnimationMode
{
    /// <summary>闪烁后逐个点亮。</summary>
    BlinkThenStepFill,
    /// <summary>闪烁后连续扫色。</summary>
    BlinkThenWipeFill,
    /// <summary>逐个淡出。</summary>
    ExtinguishFade,
    /// <summary>逐个滑出。</summary>
    ExtinguishSlide,
    /// <summary>闪烁后连续擦除。</summary>
    BlinkThenErase,
    /// <summary>等分步进。</summary>
    DiscreteSteps,
}

/// <summary>前奏推进方向。</summary>
public enum LeadInDirection
{
    /// <summary>从左至右。</summary>
    LeftToRight,
    /// <summary>从右至左。</summary>
    RightToLeft,
}

/// <summary>前奏外观来源。</summary>
public enum LeadInAppearanceMode
{
    /// <summary>跟随歌词外观。</summary>
    Auto,
    /// <summary>使用独立外观。</summary>
    Custom,
}

/// <summary>前奏定位与间距。</summary>
public sealed record LeadInPlacementSpec
{
    /// <summary>默认配置。</summary>
    public static LeadInPlacementSpec Default { get; } = new();
    /// <summary>相对于歌词行的位置。</summary>
    public LeadInPosition Position { get; init; } = LeadInPosition.InlinePrefix;
    /// <summary>间距计算方式。</summary>
    public LeadInSizeMode GapMode { get; init; } = LeadInSizeMode.Auto;
    /// <summary>固定间距（像素）。</summary>
    public double GapPx { get; init; } = 10d;
    /// <summary>水平偏移（像素）。</summary>
    public double OffsetXPx { get; init; }
    /// <summary>垂直偏移（像素）。</summary>
    public double OffsetYPx { get; init; }
}

/// <summary>前奏图形与几何参数。</summary>
public sealed record LeadInShapeSpec
{
    private ImmutableArray<string> _markTexts;

    /// <summary>SVG 源码的 UTF-8 字节上限。</summary>
    public const int MaximumSvgBytes = 64 * 1024;
    /// <summary>单元数量下限。</summary>
    public const int MinCount = 1;
    /// <summary>单元数量上限。</summary>
    public const int MaxCount = 16;
    /// <summary>默认配置。</summary>
    public static LeadInShapeSpec Default { get; } = new();
    /// <summary>提示单元图形。</summary>
    public LeadInShapeKind Kind { get; init; } = LeadInShapeKind.VolumeBars;
    /// <summary>提示单元数量。</summary>
    public int Count { get; init; } = 4;
    /// <summary>单元尺寸计算方式。</summary>
    public LeadInSizeMode SizeMode { get; init; } = LeadInSizeMode.Auto;
    /// <summary>自动尺寸相对字号的比例。</summary>
    public double SizeRatio { get; init; } = 0.72d;
    /// <summary>固定尺寸（像素）。</summary>
    public double FixedSizePx { get; init; } = 48d;
    /// <summary>单元间距与尺寸之比。</summary>
    public double SpacingRatio { get; init; } = 0.22d;
    /// <summary>最高柱与最矮柱之比。</summary>
    public double HeightRatio { get; init; } = 3.0d;
    /// <summary>柱宽与整体高度之比。</summary>
    public double ColumnWidthRatio { get; init; } = 0.24d;
    /// <summary>音量柱的垂直对齐方式。</summary>
    public LeadInVerticalAlign VerticalAlign { get; init; } = LeadInVerticalAlign.Center;
    /// <summary>圆角半径比例。</summary>
    public double CornerRadiusRatio { get; init; } = 0.38d;
    /// <summary>按步骤排列的文字单元。</summary>
    public ImmutableArray<string> MarkTexts
    {
        get => _markTexts.IsDefault ? [] : _markTexts;
        init => _markTexts = value;
    }
    /// <summary>自定义图形的静态 SVG 源码。</summary>
    public string? SvgXml { get; init; }
    /// <summary>自定义 SVG 的着色方式。</summary>
    public LeadInSvgColorMode SvgColorMode { get; init; } = LeadInSvgColorMode.SilhouetteStyle;

    /// <summary>按图形参数与文字序列内容比较。</summary>
    public bool Equals(LeadInShapeSpec? other) => other is not null
        && Kind == other.Kind
        && Count == other.Count
        && SizeMode == other.SizeMode
        && SizeRatio.Equals(other.SizeRatio)
        && FixedSizePx.Equals(other.FixedSizePx)
        && SpacingRatio.Equals(other.SpacingRatio)
        && HeightRatio.Equals(other.HeightRatio)
        && ColumnWidthRatio.Equals(other.ColumnWidthRatio)
        && VerticalAlign == other.VerticalAlign
        && CornerRadiusRatio.Equals(other.CornerRadiusRatio)
        && MarkTexts.SequenceEqual(other.MarkTexts, StringComparer.Ordinal)
        && SvgXml == other.SvgXml
        && SvgColorMode == other.SvgColorMode;

    /// <inheritdoc/>
    public override int GetHashCode()
    {
        HashCode hash = new();
        hash.Add(Kind);
        hash.Add(Count);
        hash.Add(SizeMode);
        hash.Add(SizeRatio);
        hash.Add(FixedSizePx);
        hash.Add(SpacingRatio);
        hash.Add(HeightRatio);
        hash.Add(ColumnWidthRatio);
        hash.Add(VerticalAlign);
        hash.Add(CornerRadiusRatio);
        SequenceEquality.AddContentHash(ref hash, MarkTexts);
        hash.Add(SvgXml);
        hash.Add(SvgColorMode);
        return hash.ToHashCode();
    }
}

/// <summary>前奏动画与活动时钟。</summary>
public sealed record LeadInAnimationSpec
{
    /// <summary>默认配置。</summary>
    public static LeadInAnimationSpec Default { get; } = new();
    /// <summary>提示动画模式。</summary>
    public LeadInAnimationMode Mode { get; init; } = LeadInAnimationMode.BlinkThenStepFill;
    /// <summary>动画推进方向。</summary>
    public LeadInDirection Direction { get; init; } = LeadInDirection.LeftToRight;
    /// <summary>填充或擦除前的闪烁次数。</summary>
    public int FlashCount { get; init; } = 3;
    /// <summary>单次闪烁与填充阶段的时长比。</summary>
    public double FlashDurationRatio { get; init; } = 1.0d;
    /// <summary>闪烁最低不透明度。</summary>
    public double FlashMinOpacity { get; init; }
    /// <summary>闪烁过渡时长比例。</summary>
    public double FlashTransitionRatio { get; init; } = 0.67d;
    /// <summary>扫色边缘羽化比例。</summary>
    public double FeatherRatio { get; init; } = 0.06d;
    /// <summary>单元熄灭过渡时长比例。</summary>
    public double ExtinguishTransitionRatio { get; init; } = 0.67d;
    /// <summary>滑出角度（度）。</summary>
    public double SlideAngleDeg { get; init; }
    /// <summary>滑出距离（像素）。</summary>
    public double SlideDistancePx { get; init; } = 18.0d;
    /// <summary>从总时长扣除的等待时间（微秒）。</summary>
    public long WaitingTimeUs { get; init; }
    /// <summary>活动终点相对起唱点的偏移（微秒）。</summary>
    public long TimeOffsetUs { get; init; }
}

/// <summary>前奏双态外观。</summary>
public sealed record LeadInAppearanceSpec
{
    /// <summary>默认配置。</summary>
    public static LeadInAppearanceSpec Default { get; } = new();
    /// <summary>继承行外观或独立设置。</summary>
    public LeadInAppearanceMode Mode { get; init; } = LeadInAppearanceMode.Auto;
    /// <summary>独立设置的待唱与已过外观。</summary>
    public SceneTextAppearance? Custom { get; init; }
    /// <summary>整体不透明度。</summary>
    public float Opacity { get; init; } = 1f;
}

/// <summary>前奏与文字特效的联动策略。</summary>
public sealed record LeadInEffectPolicy
{
    /// <summary>默认配置。</summary>
    public static LeadInEffectPolicy Default { get; } = new();
    /// <summary>是否参与文字特效。</summary>
    public bool ParticipateInTextEffects { get; init; } = true;
    /// <summary>是否联动唱字强调。</summary>
    public bool SyncSingingEmphasis { get; init; }
}

/// <summary>显示程序的前奏样式，可由单条前奏整体覆盖。</summary>
public sealed record LeadInStyleSpec
{
    /// <summary>定位与间距。</summary>
    public LeadInPlacementSpec Placement { get; init; } = LeadInPlacementSpec.Default;
    /// <summary>起唱后的留存策略。</summary>
    public LeadInRetentionMode Retention { get; init; } = LeadInRetentionMode.StayWithLine;
    /// <summary>提示单元的图形。</summary>
    public LeadInShapeSpec Shape { get; init; } = LeadInShapeSpec.Default;
    /// <summary>倒计时动画。</summary>
    public LeadInAnimationSpec Animation { get; init; } = LeadInAnimationSpec.Default;
    /// <summary>提示的双态外观。</summary>
    public LeadInAppearanceSpec Appearance { get; init; } = LeadInAppearanceSpec.Default;
    /// <summary>文字特效联动策略。</summary>
    public LeadInEffectPolicy Effects { get; init; } = LeadInEffectPolicy.Default;

    /// <summary>默认行前音量柱。</summary>
    public static LeadInStyleSpec Default => VolumeBars;
    /// <summary>闪烁后逐柱点亮，起唱后随行保留。</summary>
    public static LeadInStyleSpec VolumeBars { get; } = new();
    /// <summary>闪烁后连续扫色的行前音量柱。</summary>
    public static LeadInStyleSpec VolumeBarsWipe { get; } = VolumeBars with
    {
        Animation = new() { Mode = LeadInAnimationMode.BlinkThenWipeFill },
    };
    /// <summary>首字上方从右至左淡出的四个圆点。</summary>
    public static LeadInStyleSpec AboveDots { get; } = new()
    {
        Placement = new() { Position = LeadInPosition.AboveStart },
        Retention = LeadInRetentionMode.DismissAtStart,
        Shape = new() { Kind = LeadInShapeKind.Circle },
        Animation = new() { Mode = LeadInAnimationMode.ExtinguishFade, Direction = LeadInDirection.RightToLeft },
    };
    /// <summary>首字上方从右至左滑出的三颗星。</summary>
    public static LeadInStyleSpec AboveStars { get; } = AboveDots with
    {
        Shape = new() { Kind = LeadInShapeKind.Star, Count = 3 },
        Animation = AboveDots.Animation with { Mode = LeadInAnimationMode.ExtinguishSlide },
    };
    /// <summary>行首从左至右淡出的三个倒数数字。</summary>
    public static LeadInStyleSpec InlineCountdownText { get; } = new()
    {
        Retention = LeadInRetentionMode.DismissAtStart,
        Shape = new() { Kind = LeadInShapeKind.Text, Count = 3, MarkTexts = ["3", "2", "1"] },
        Animation = new() { Mode = LeadInAnimationMode.ExtinguishFade },
    };
}
