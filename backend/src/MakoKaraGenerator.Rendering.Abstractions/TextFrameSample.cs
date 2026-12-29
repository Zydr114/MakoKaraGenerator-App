using System.Collections.Immutable;
using MakoKaraGenerator.Core.Lyrics;

namespace MakoKaraGenerator.Rendering;

/// <summary>
/// 一次文字行采样，包含展示内容、单元区间和可选的演唱进度。
/// </summary>
/// <remarks>
/// <para>
/// 本类型是"时间 → 画面"的唯一解释（docs/development.md §10.1 的"时间轴采样器"），
/// 预览与最终渲染都必须用它，不允许各自再算一遍进度（§3.2 硬性约束）。
/// </para>
/// <para>
/// 采样是<b>纯函数</b>：相同的文档与时刻永远得到相同结果，
/// 因此可以放心地拿去做帧缓存键与金样测试（roadmap RENDER-03 / RENDER-05）。
/// </para>
/// </remarks>
public sealed record TextFrameSample
{
    /// <summary>没有任何可显示内容的采样（时间在首行之前，或文档为空）。</summary>
    public static TextFrameSample Empty { get; } = new();

    /// <summary>采样时刻（微秒）。</summary>
    public long TimeUs { get; init; }

    /// <summary>当前行的下标；<see cref="Empty"/> 为 -1。</summary>
    public int LineIndex { get; init; } = -1;

    /// <summary>当前文字行。空采样没有此内容。</summary>
    public TextLineContent? Content { get; init; }

    /// <summary>当前行的歌词来源。独立展示行和空采样均无歌词。</summary>
    public LyricLine? Line
    {
        get => Content?.Lyric;
        init => Content = value is null ? null : TextLineContent.FromLyric(value);
    }

    /// <summary>按完整单元建立无演唱时间的采样。编辑参考行与独立文字共用。</summary>
    public static TextFrameSample Untimed(TextLineContent content, int index = -1)
    {
        var units = ImmutableArray.CreateBuilder<TokenSample>(content.Tokens.Length);
        int offset = 0;
        bool matches = true;
        foreach (var unit in content.Tokens)
        {
            matches = matches && content.Text.AsSpan(offset).StartsWith(unit.Text, StringComparison.Ordinal);
            units.Add(new(units.Count, offset, unit.Text.Length, 0, ProgressSource.Unavailable, false));
            offset += unit.Text.Length;
        }
        return new() { Content = content, LineIndex = index, Tokens = units.MoveToImmutable(),
            TokensMatchLineText = matches && offset == content.Text.Length };
    }

    /// <summary>整行已演唱的比例，恒在 0 到 1 之间。</summary>
    public double LineProgress { get; init; }

    /// <summary><see cref="LineProgress"/> 的精度来源。</summary>
    public ProgressSource LineProgressSource { get; init; } = ProgressSource.Unavailable;

    /// <summary>逐元素状态，按行内顺序。</summary>
    public ImmutableArray<TokenSample> Tokens { get; init; } = [];

    /// <summary>注音片段状态，按行内注音及片段顺序；不改变 Tokens 语义。</summary>
    public ImmutableArray<RubyTextSegmentSample> RubySegments { get; init; } = [];

    /// <summary>此刻正在演唱的元素序号；没有则为 -1。</summary>
    public int CurrentTokenIndex { get; init; } = -1;

    /// <summary>元素的文本拼接是否与行文本完全一致；不一致时逐字高亮不可信。</summary>
    public bool TokensMatchLineText { get; init; }

    /// <summary>当前行是否已经唱完（整行进度为 1）。</summary>
    public bool IsLineComplete => LineProgress >= 1d;

    /// <summary>是否有可显示的行。</summary>
    public bool HasLine => Content is not null;

    /// <summary>当前行是否带有元素。</summary>
    public bool HasTokens => !Tokens.IsEmpty;
}
