using System.Collections.Immutable;
using System.Runtime.CompilerServices;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Time;

namespace MakoKaraGenerator.Rendering;

/// <summary>展示单元。源文字和样式不要求逐字打轴。歌词保留原始单元供演唱算法读取。</summary>
public readonly record struct TextUnitContent(
    string Id, string Text, LyricStyleOverride? StyleOverride, PresetStyleResolution? Resolution, LyricToken? Lyric)
{
    /// <summary>真实演唱时间。没有演唱来源时为空。</summary>
    public TimeRange? Time => Lyric?.Time;
}

/// <summary>排版、绘制和脚本共同读取的源行。只在真实歌词上提供演唱与注音数据。</summary>
public sealed class TextLineContent
{
    private static readonly ConditionalWeakTable<LyricLine, TextLineContent> Lyrics = new();
    private readonly ImmutableArray<TextUnitContent> _lyricTokens;
    private readonly Lazy<ImmutableArray<TextUnitContent>>? _captionTokens;
    private Dictionary<string, int>? _index;

    internal TextLineContent(string id, string text, Func<ImmutableArray<TextUnitContent>> units,
        LyricStyleOverride style, PresetStyleResolution resolution)
    {
        Id = id;
        Text = text;
        _captionTokens = new(units);
        StyleOverride = style;
        Resolution = resolution;
    }

    internal TextLineContent(string id, string text, ImmutableArray<TextUnitContent> tokens, LyricStyleOverride? style,
        PresetStyleResolution? resolution, LyricLine? lyric = null)
    {
        Id = id;
        Text = text;
        _lyricTokens = tokens;
        StyleOverride = style;
        Resolution = resolution;
        Lyric = lyric;
    }

    /// <summary>复用真实歌词的文字视图，无需为每一帧复制单元。</summary>
    public static TextLineContent FromLyric(LyricLine line) => Lyrics.GetValue(line, static source =>
        new(source.Id, source.Text, [.. source.Tokens.Select(static token =>
            new TextUnitContent(token.Id, token.Text, token.StyleOverride, null, token))],
            source.StyleOverride, null, source));

    /// <summary>来源身份，与某次装载的身份独立。</summary>
    public string Id { get; }
    /// <summary>完整正文，排版使用该字符串的源区间。</summary>
    public string Text { get; }
    /// <summary>按内容顺序排列，保留真实分词或不可拆的文字单元。</summary>
    public ImmutableArray<TextUnitContent> Tokens => _captionTokens?.Value ?? _lyricTokens;
    /// <summary>行级样式覆写。</summary>
    public LyricStyleOverride? StyleOverride { get; }
    /// <summary>内容解析时已确定的样式与材质来源。依赖装载槽位的样式按帧求值。</summary>
    public PresetStyleResolution? Resolution { get; }
    /// <summary>可选的原始歌词行。</summary>
    public LyricLine? Lyric { get; }
    /// <summary>源行的实际演唱时间。</summary>
    public TimeRange? Time => Lyric?.Time;
    /// <summary>当前行的注音。</summary>
    public ImmutableArray<RubyAnnotation> RubyAnnotations => Lyric?.RubyAnnotations ?? [];

    /// <summary>按源单元身份查验所属行。</summary>
    public bool ContainsUnit(string id) => UnitIndex(id) >= 0;

    internal PresetStyleResolution StyleFor(string? tokenId) =>
        tokenId is null ? Resolution! : Tokens[UnitIndex(tokenId)].Resolution!;

    private int UnitIndex(string id)
    {
        var tokens = Tokens;
        if (tokens.Length > 16)
        {
            var index = Volatile.Read(ref _index) ?? LazyInitializer.EnsureInitialized(ref _index, BuildIndex);
            return index.GetValueOrDefault(id, -1);
        }
        for (int i = 0; i < tokens.Length; i++)
            if (tokens[i].Id == id) return i;
        return -1;
    }

    private Dictionary<string, int> BuildIndex()
    {
        var tokens = Tokens;
        var index = new Dictionary<string, int>(tokens.Length, StringComparer.Ordinal);
        for (int i = 0; i < tokens.Length; i++) index.Add(tokens[i].Id, i);
        return index;
    }
}

/// <summary>展示源分支。节点拥有的文字受节点作用域约束，歌词使用原始分支身份。</summary>
public sealed record TextBranch
{
    private static readonly ConditionalWeakTable<LyricBranch, TextBranch> Lyrics = new();
    private readonly ImmutableArray<TextLineContent> _lines;
    private readonly Lazy<ImmutableArray<TextLineContent>>? _lyricLines;

    internal TextBranch(string id, string ownerNodeId, ImmutableArray<TextLineContent> lines)
    {
        Id = id;
        Name = ownerNodeId;
        OwnerNodeId = ownerNodeId;
        _lines = lines;
    }

    private TextBranch(LyricBranch source)
    {
        Id = source.Id;
        Name = source.Name;
        Lyric = source;
        _lyricLines = new(() => [.. source.Lines.Select(TextLineContent.FromLyric)]);
    }

    /// <summary>同一歌词来源的多个装载复用分支视图。</summary>
    public static implicit operator TextBranch(LyricBranch branch) => Lyrics.GetValue(branch, static source => new(source));

    /// <summary>源分支身份。</summary>
    public string Id { get; init; }
    /// <summary>分支名称。</summary>
    public string Name { get; }
    /// <summary>拥有该文字的场景节点。工程级歌词不绑定固定布局节点。</summary>
    public string? OwnerNodeId { get; }
    /// <summary>原始歌词分支，仅供歌词特有的投影与调度使用。</summary>
    public LyricBranch? Lyric { get; }
    /// <summary>源分支角色。</summary>
    public LyricBranchRole Role => Lyric?.Role ?? LyricBranchRole.Custom;
    /// <summary>分支内的文字源顺序。</summary>
    public ImmutableArray<TextLineContent> Lines => _lyricLines?.Value ?? _lines;
    /// <summary>分支级样式。</summary>
    public LyricStyleOverride? StyleOverride => Lyric?.StyleOverride;
}
