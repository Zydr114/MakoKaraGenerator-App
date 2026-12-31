using System.Collections.Immutable;
using System.Globalization;
using System.Runtime.CompilerServices;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Text;

namespace MakoKaraGenerator.Rendering;

/// <summary>由固定字体环境下的排版后端提供不可拆的源区间。测量与效果会话共享。</summary>
public interface ITextClusterProvider
{
    /// <summary>返回跨 UTF-16 位置的原子区间，完整行上的源坐标，不含绘制顺序。</summary>
    ImmutableArray<(int Start, int End)> GetIndivisibleRanges(TextLinePresentation row);
}

/// <summary>一行独立文字的展示来源。行与单元仅供现有场景和脚本接口寻址，始终没有演唱时间。</summary>
public sealed class TextLinePresentation
{
    private readonly Lazy<TextFrameSample> _sample;

    internal TextLinePresentation(ScheduledTextBlock block, int index, TextBranch branch)
    {
        Block = block;
        RowIndex = index;
        Branch = branch;
        Line = branch.Lines[index];
        _sample = new(() => TextFrameSample.Untimed(Line, index));
        BindingId = "caption-load/" + Uri.EscapeDataString(Line.Id);
        ElementId = SceneDefinitionBuilder.TextId(branch.Id, Line.Id);
    }

    /// <summary>包含富文本片段、排版与参考框的内容源。</summary>
    public ScheduledTextBlock Block { get; }
    /// <summary>字段展开并移除空行后的布局序号。</summary>
    public int RowIndex { get; }
    /// <summary>快照内的独立文字集合，不添加到工程歌词。</summary>
    public TextBranch Branch { get; }
    /// <summary>文字行的内容视图，元素按完整字素划分。</summary>
    public TextLineContent Line { get; }
    /// <summary>展示行的一次装载，与源行身份分离。</summary>
    public string BindingId { get; }
    /// <summary>展示树上的文字身份。</summary>
    public string ElementId { get; }
    /// <summary>可见区间起点。</summary>
    public long StartUs => Block.Range.StartUs;
    /// <summary>可见区间终点，不包括退场续播。</summary>
    public long EndUs => Block.Range.EndUs;

    /// <summary>解析已确定的行或单元外观。</summary>
    public PresetStyleResolution StyleFor(string? tokenId = null) => Line.StyleFor(tokenId);

    /// <summary>展示时钟不会驱动扫字。装载与冻结复用同一份无演唱采样。</summary>
    public SceneLineSample Sample(long timeUs) => new()
    {
        RichText = this, Branch = Branch,
        BindingId = BindingId, LoadStartUs = StartUs, DisplayContainerId = Block.NodeId,
        Frame = _sample.Value with { TimeUs = timeUs },
    };
}

/// <summary>所有文字的有序来源及节点装载。目录的成员由工程内容决定，与效果声明无关。</summary>
public sealed class TextPresentationCatalog
{
    private static readonly ConditionalWeakTable<ProjectSnapshot, TextPresentationCatalog> Cache = new();
    private readonly bool _measured;
    private readonly Dictionary<string, TextBranch?> _owners;
    private readonly ConditionalWeakTable<ITextClusterProvider, ProjectSnapshot> _measurements = new();
    private readonly Dictionary<string, TextLinePresentation> _byLine;
    private readonly ConditionalWeakTable<SceneDefinition, SceneDefinition> _definitions = new();

    private TextPresentationCatalog(ProjectSnapshot snapshot, ImmutableArray<TextLinePresentation> rows, bool measured = false)
    {
        _measured = measured;
        _owners = new(StringComparer.Ordinal);
        foreach (var node in snapshot.LyricPresentation.Nodes)
            if (node.TextBlock is not null) _owners.Add(node.Id, null);
        var branches = ImmutableArray.CreateBuilder<TextBranch>();
        foreach (var branch in snapshot.Lyrics.Branches) branches.Add(branch);
        foreach (var row in rows)
        {
            if (row.RowIndex != 0) continue;
            _owners[row.Block.NodeId] = row.Branch;
            branches.Add(row.Branch);
        }
        Branches = branches.ToImmutable();
        Rows = rows;
        _byLine = rows.ToDictionary(row => row.Line.Id, StringComparer.Ordinal);
    }

    /// <summary>全部文字源，歌词保持工程顺序，局部文字按节点顺序追加。</summary>
    public ImmutableArray<TextBranch> Branches { get; }
    /// <summary>节点是否拥有局部文字，包括已停用或字段展开后为空的节点。</summary>
    public bool OwnsText(string nodeId) => _owners.ContainsKey(nodeId);
    /// <summary>指定节点当前存在的内容来源。</summary>
    public TextBranch? ForOwner(string nodeId) => _owners.GetValueOrDefault(nodeId);
    /// <summary>已投影的字幕行，顺序与场景中块、行的顺序一致。</summary>
    public ImmutableArray<TextLinePresentation> Rows { get; }
    /// <summary>按源行身份查询字幕，普通歌词返回空。</summary>
    public TextLinePresentation? Find(string lineId) => _byLine.GetValueOrDefault(lineId);

    /// <summary>取得快照独有的展示行，含当前未显示的行。</summary>
    public static TextPresentationCatalog For(ProjectSnapshot snapshot) => Cache.GetValue(snapshot, static key => Build(key, null, default));

    internal static TextPresentationCatalog For(ProjectSnapshot snapshot, CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        if (Cache.TryGetValue(snapshot, out var value)) return value;
        return BuildCancellable(snapshot, token);
    }

    private static TextPresentationCatalog BuildCancellable(ProjectSnapshot snapshot, CancellationToken token) =>
        Cache.GetValue(snapshot, key => Build(key, null, token));

    // 只有歌词排版改变时才允许沿用字幕来源，派生和目录绑定必须同时完成。
    // 改动文字、字体环境或颜色的普通快照仍通过 For 创建自己的目录。
    internal static ProjectSnapshot WithLyricTypography(ProjectSnapshot presentation, ILineGeometryProvider geometry,
        TokenTypographyProjection? typography)
    {
        if (typography is null) return presentation;
        var view = presentation with { TokenTypography = typography };
        var catalog = For(presentation);
        if (catalog._measured || catalog.Rows.IsEmpty)
            Cache.Add(view, catalog);
        else
        {
            // 无连字时，提供者的缓存仍指向声明前的快照。只共享行，不共享这一缓存。
            // 没有测量能力的提供者不能把尚未确认的字素边界标记为已测量。
            bool measured = geometry is ITextClusterProvider provider
                && catalog._measurements.TryGetValue(provider, out var result) && ReferenceEquals(result, presentation);
            Cache.Add(view, new TextPresentationCatalog(view, catalog.Rows, measured));
        }
        return view;
    }

    /// <summary>在脚本取得源身份前合并共用同一字形的字幕单元。逐字歌词的打轴边界永远保持原样。</summary>
    public static ProjectSnapshot Measure(ProjectSnapshot snapshot, ILineGeometryProvider geometry, CancellationToken cancellationToken)
    {
        if (geometry is not ITextClusterProvider provider) return snapshot;
        cancellationToken.ThrowIfCancellationRequested();
        var catalog = For(snapshot, cancellationToken);
        if (catalog._measured || catalog.Rows.IsEmpty) return snapshot;
        if (catalog._measurements.TryGetValue(provider, out var cached)) return cached;
        Dictionary<string, bool[]>? joins = null;
        foreach (var row in catalog.Rows)
        {
            cancellationToken.ThrowIfCancellationRequested();
            // 只需要字素边界。测量时不为不可见行预建逐字 ID、索引及采样。
            var text = row.Line.Text;
            if (StringInfo.GetNextTextElementLength(text) == text.Length) continue;
            var ranges = provider.GetIndivisibleRanges(row);
            if (ranges.IsEmpty) continue;
            var joined = new bool[row.Line.Text.Length];
            foreach (var (start, end) in ranges)
                joined.AsSpan(start + 1, end - start - 1).Fill(true);
            if (GraphemeSplitter.Enumerate(text).Any(unit => joined[unit.Start]))
                (joins ??= new(StringComparer.Ordinal)).Add(row.Line.Id, joined);
        }
        return catalog._measurements.GetValue(provider, _ =>
        {
            if (joins is null) return snapshot;
            // 实际字簇只属于本次排版视图。派生快照可能更换文字、字体或歌词，不能复制旧目录。
            var view = snapshot with { };
            Cache.Add(view, Build(snapshot, joins, cancellationToken));
            return view;
        });
    }

    // 字素已含组合音标与连接符。只有实际字形跨越字素边界时才把它们当作同一个脚本目标。
    private static IEnumerable<TextElementRange> Units(string text, bool[]? joins)
    {
        if (joins is null) return GraphemeSplitter.Enumerate(text);
        return Joined();
        IEnumerable<TextElementRange> Joined()
        {
            int start = 0;
            foreach (var unit in GraphemeSplitter.Enumerate(text))
            {
                if (unit.End < text.Length && joins[unit.End]) continue;
                yield return new(start, unit.End - start, text[start..unit.End]);
                start = unit.End;
            }
        }
    }

    internal SceneDefinition Extend(SceneDefinition source) => Rows.IsEmpty ? source : _definitions.GetValue(source, definition =>
    {
        var elements = definition.Elements.ToBuilder();
        foreach (var row in Rows)
            elements.Add(new()
            {
                Id = row.ElementId, Kind = SceneElementKind.Text, ParentId = row.Block.NodeId,
                SourceBinding = new(row.Branch.Id, row.Line.Id), Order = elements.Count,
            });
        return definition with { Elements = elements.ToImmutable() };
    });

    private static TextPresentationCatalog Build(ProjectSnapshot snapshot, Dictionary<string, bool[]>? joins, CancellationToken token)
    {
        var blocks = TextBlockSchedule.For(snapshot, token);
        if (blocks.IsEmpty) return new(snapshot, []);

        // 工程允许用户自定义来源 ID。即使与内部候选名相同，也不给脚本跨来源的写权。
        var ids = new HashSet<string>(StringComparer.Ordinal);
        // 只有前缀匹配的源 ID 才可能与生成的身份冲突，避免延迟工厂长期持有全曲索引。
        void Reserve(string id)
        {
            if (id.AsSpan().TrimStart('_').StartsWith("caption/", StringComparison.Ordinal)) ids.Add(id);
        }
        foreach (var branch in snapshot.Lyrics.Branches)
        {
            Reserve(branch.Id);
            foreach (var line in branch.Lines)
            {
                token.ThrowIfCancellationRequested();
                Reserve(line.Id);
                foreach (var lyricToken in line.Tokens) Reserve(lyricToken.Id);
            }
        }
        var nodes = snapshot.LyricPresentation.WithDefaultPrograms(snapshot.Lyrics).Nodes.Select(node => node.Id).ToHashSet(StringComparer.Ordinal);
        string Allocate(string id)
        {
            while (!ids.Add(id)) id = "_" + id;
            return id;
        }

        var rows = ImmutableArray.CreateBuilder<TextLinePresentation>();
        foreach (var block in blocks)
        {
            string branchId = Allocate("caption/" + Uri.EscapeDataString(block.NodeId));
            var lines = ImmutableArray.CreateBuilder<TextLineContent>(block.Content.Rows.Length);
            foreach (var row in block.Content.Rows)
            {
                token.ThrowIfCancellationRequested();
                string lineId = Allocate(branchId + "/row/" + Uri.EscapeDataString(row.Id));
                while (nodes.Contains(SceneDefinitionBuilder.TextId(branchId, lineId))) lineId = Allocate("_" + lineId);
                lines.Add(CreateLine(lineId, row, block.SpanStyles[lines.Count], block.RowStyles[lines.Count],
                    joins?.GetValueOrDefault(lineId), ids));
            }
            var source = new TextBranch(branchId, block.NodeId, lines.MoveToImmutable());
            for (int i = 0; i < source.Lines.Length; i++) rows.Add(new(block, i, source));
        }
        return new(snapshot, rows.ToImmutable(), measured: joins is not null);
    }

    // 行身份在目录发布前全部固定。转义后的唯一行 ID 和 UTF-16 偏移确定单元身份，
    // 读取次序不参与分配。工厂只读保留表，永不在并行渲染时增删共享 ID。
    private static TextLineContent CreateLine(string lineId, TextBlockRow row, ImmutableArray<PresetStyleResolution> resolutions,
        PresetStyleResolution basis, bool[]? joins, HashSet<string> reserved)
    {
        string text = string.Concat(row.Spans.Select(span => span.Text));
        return new(lineId, text, CreateUnits, LyricStyleOverride.FromStyle(basis.Style), basis);

        ImmutableArray<TextUnitContent> CreateUnits()
        {
            var tokens = ImmutableArray.CreateBuilder<TextUnitContent>(text.Length);
            int spanIndex = 0, end = row.Spans[0].Text!.Length;
            foreach (var unit in Units(text, joins))
            {
                int start = unit.Start;
                while (start >= end) end += row.Spans[++spanIndex].Text!.Length;
                // 跨片段字素由首字符的样式负责。片段拆分或颜色改变不影响单元身份。
                string id = string.Create(CultureInfo.InvariantCulture, $"{lineId}/unit/{start}");
                while (reserved.Contains(id)) id = "_" + id;
                tokens.Add(new(id, unit.Text, row.Spans[spanIndex].StyleOverride, resolutions[spanIndex], null));
            }
            return tokens.DrainToImmutable();
        }
    }
}
