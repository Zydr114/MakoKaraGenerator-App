using System.Collections.Immutable;

namespace MakoKaraGenerator.Core.Projects;

/// <summary>歌曲字段。引用只保存稳定标识，显示名称和值均可编辑。</summary>
public sealed record SongField(string Id, string Name, string Value);

/// <summary>子项的排列方向。</summary>
public enum StackDirection
{
    /// <summary>从上到下。</summary>
    Vertical,
    /// <summary>从左到右。</summary>
    Horizontal,
}

/// <summary>在轴的可用空间内对齐。</summary>
public enum StackAlignment
{
    /// <summary>起点。</summary>
    Start,
    /// <summary>居中。</summary>
    Center,
    /// <summary>终点。</summary>
    End,
}

/// <summary>堆叠容器与文本块共用的局部排版参数。间距和内边距采用画布逻辑像素。</summary>
public sealed record StackLayoutSpec
{
    /// <summary>主轴方向。</summary>
    public StackDirection Direction { get; init; }
    /// <summary>全部内容沿主轴的对齐方式。</summary>
    public StackAlignment MainAlign { get; init; } = StackAlignment.Center;
    /// <summary>各项沿交叉轴的对齐方式。</summary>
    public StackAlignment CrossAlign { get; init; } = StackAlignment.Center;
    /// <summary>相邻项之间的额外间距。</summary>
    public double GapPx { get; init; } = 12;
    /// <summary>四边内边距。</summary>
    public double PaddingPx { get; init; }

    /// <summary>检查枚举及有限非负间距。</summary>
    public bool IsValid => Enum.IsDefined(Direction) && Enum.IsDefined(MainAlign) && Enum.IsDefined(CrossAlign)
        && GapPx is >= 0 and <= 65536 && PaddingPx is >= 0 and <= 65536;
}

/// <summary>相对主歌词和合成时间的文本块显示规则。</summary>
public enum TextBlockTimeMode
{
    /// <summary>到首句实际出现，包含预显和前奏。</summary>
    BeforeFirstVisible,
    /// <summary>到首句起唱。</summary>
    BeforeFirstSung,
    /// <summary>全片。</summary>
    FullDuration,
    /// <summary>末句唱完到片尾。</summary>
    AfterLastSung,
    /// <summary>指定区间。</summary>
    Custom,
}

/// <summary>保存时间规则。起止偏移在规则计算之后应用。</summary>
public sealed record TextBlockTiming
{
    /// <summary>时段类型。</summary>
    public TextBlockTimeMode Mode { get; init; }
    /// <summary>自定义起点。</summary>
    public long StartUs { get; init; }
    /// <summary>自定义终点。</summary>
    public long EndUs { get; init; }
    /// <summary>起点偏移，可以为负。</summary>
    public long StartOffsetUs { get; init; }
    /// <summary>终点偏移，可以为负。</summary>
    public long EndOffsetUs { get; init; }
}

/// <summary>文本片段。固定文字和字段引用必选其一。</summary>
public sealed record TextBlockSpan
{
    /// <summary>行内标识。</summary>
    public required string Id { get; init; }
    /// <summary>固定的单行文字。</summary>
    public string? Text { get; init; }
    /// <summary>歌曲字段标识。</summary>
    public string? FieldId { get; init; }
    /// <summary>相对于本行的外观覆写。</summary>
    public LyricStyleOverride? StyleOverride { get; init; }
}

/// <summary>纵向排版的一行，内容无独立时间轴。</summary>
public sealed record TextBlockRow
{
    /// <summary>块内标识。</summary>
    public required string Id { get; init; }
    /// <summary>所有引用字段为空时连同标签一起隐藏。</summary>
    public bool HideWhenEmpty { get; init; } = true;
    /// <summary>本行与下一行之间额外的像素间距。</summary>
    public double SpaceAfterPx { get; init; }
    /// <summary>相对于整块的外观覆写。</summary>
    public LyricStyleOverride? StyleOverride { get; init; }
    /// <summary>按显示顺序保存的片段。</summary>
    public ImmutableArray<TextBlockSpan> Spans { get; init; } = [];

    /// <inheritdoc/>
    public bool Equals(TextBlockRow? other) => other is not null && Id == other.Id && HideWhenEmpty == other.HideWhenEmpty
        && SpaceAfterPx == other.SpaceAfterPx && StyleOverride == other.StyleOverride && Spans.SequenceEqual(other.Spans);
    /// <inheritdoc/>
    public override int GetHashCode()
    {
        HashCode hash = new();
        hash.Add(Id); hash.Add(HideWhenEmpty); hash.Add(SpaceAfterPx); hash.Add(StyleOverride);
        foreach (var span in Spans) hash.Add(span);
        return hash.ToHashCode();
    }
}

/// <summary>独立文本块。由所在场景节点提供身份、变换及固定参考矩形。</summary>
public sealed record SceneTextBlock
{
    /// <summary>是否显示。</summary>
    public bool Enabled { get; init; } = true;
    /// <summary>整块的时间规则。</summary>
    public TextBlockTiming Timing { get; init; } = new();
    /// <summary>块内各行纵向排列。</summary>
    public StackLayoutSpec Layout { get; init; } = new();
    /// <summary>块内文字的基础外观覆写。</summary>
    public LyricStyleOverride? StyleOverride { get; init; }
    /// <summary>按显示顺序保存的行。</summary>
    public ImmutableArray<TextBlockRow> Rows { get; init; } = [];

    /// <inheritdoc/>
    public bool Equals(SceneTextBlock? other) => other is not null && Enabled == other.Enabled && Timing == other.Timing
        && Layout == other.Layout && StyleOverride == other.StyleOverride && Rows.SequenceEqual(other.Rows);
    /// <inheritdoc/>
    public override int GetHashCode()
    {
        HashCode hash = new();
        hash.Add(Enabled); hash.Add(Timing); hash.Add(Layout); hash.Add(StyleOverride);
        foreach (var row in Rows) hash.Add(row);
        return hash.ToHashCode();
    }
}
