using System.Collections.Immutable;
using System.Globalization;
using System.Runtime.CompilerServices;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Text;

namespace MakoKaraGenerator.Rendering;

/// <summary>由固定字体环境下的排版后端提供不可拆的源区间。仅在建立效果会话时调用。</summary>
public interface ITextClusterProvider
{
    /// <summary>返回跨 UTF-16 位置的原子区间，完整行上的源坐标，不含绘制顺序。</summary>
    ImmutableArray<(int Start, int End)> GetIndivisibleRanges(TextLinePresentation row);
}

/// <summary>一行独立文字的展示来源。行与单元仅供现有场景和脚本接口寻址，始终没有演唱时间。</summary>
public sealed class TextLinePresentation
{
    private readonly Dictionary<string, PresetStyleResolution> _styles;
    private readonly LyricBranchPresentation _presentation;
    private readonly LyricFrameSample _sample;

    internal TextLinePresentation(ScheduledTextBlock block, int index, LyricBranch branch,
        Dictionary<string, PresetStyleResolution> styles)
    {
        Block = block;
        RowIndex = index;
        Branch = branch;
        Line = branch.Lines[index];
        _styles = styles;
        _presentation = new() { BranchId = branch.Id };
        _sample = LyricSampler.SampleLine(Line, 0, index);
        BindingId = "caption-load/" + Uri.EscapeDataString(Line.Id);
        ElementId = SceneDefinitionBuilder.TextId(branch.Id, Line.Id);
    }

    /// <summary>包含富文本片段、排版与参考框的内容源。</summary>
    public ScheduledTextBlock Block { get; }
    /// <summary>字段展开并移除空行后的布局序号。</summary>
    public int RowIndex { get; }
    /// <summary>快照内的独立文字集合，不添加到工程歌词。</summary>
    public LyricBranch Branch { get; }
    /// <summary>兼容文字行接口的内容视图，元素按完整字素划分。</summary>
    public LyricLine Line { get; }
    /// <summary>展示行的一次装载，与源行身份分离。</summary>
    public string BindingId { get; }
    /// <summary>展示树上的文字身份。</summary>
    public string ElementId { get; }
    /// <summary>可见区间起点。</summary>
    public long StartUs => Block.Range.StartUs;
    /// <summary>可见区间终点，不包括退场续播。</summary>
    public long EndUs => Block.Range.EndUs;

    /// <summary>给宿主校验当前可寻址单元，不按身份前缀猜测归属。</summary>
    public bool ContainsUnit(string id) => _styles.ContainsKey(id);

    /// <summary>解析独立文字的样式和材质来源。整行基准不覆盖片段的局部排版。</summary>
    public PresetStyleResolution StyleFor(string? tokenId = null) =>
        tokenId is null ? Block.RowStyles[RowIndex] : _styles[tokenId];

    /// <summary>展示时钟不会驱动扫字。装载与冻结复用同一份无演唱采样。</summary>
    public SceneLineSample Sample(long timeUs) => new()
    {
        Caption = this, Branch = Branch, Presentation = _presentation,
        BindingId = BindingId, LoadStartUs = StartUs, DisplayContainerId = Block.NodeId,
        Frame = _sample with { TimeUs = timeUs },
    };
}

/// <summary>按快照建立需要文字目标的展示行目录。普通组和材质沿用整块绘制。</summary>
public sealed class TextPresentationCatalog
{
    private static readonly ConditionalWeakTable<ProjectSnapshot, TextPresentationCatalog> Cache = new();
    private static readonly TextPresentationCatalog Empty = new([]);
    private readonly Dictionary<string, TextLinePresentation> _byLine;
    private readonly ConditionalWeakTable<SceneDefinition, SceneDefinition> _definitions = new();

    private TextPresentationCatalog(ImmutableArray<TextLinePresentation> rows)
    {
        Rows = rows;
        _byLine = rows.ToDictionary(row => row.Line.Id, StringComparer.Ordinal);
    }

    /// <summary>已投影的字幕行，顺序与场景中块、行的顺序一致。</summary>
    public ImmutableArray<TextLinePresentation> Rows { get; }
    /// <summary>按源行身份查询字幕，普通歌词返回空。</summary>
    public TextLinePresentation? Find(string lineId) => _byLine.GetValueOrDefault(lineId);

    /// <summary>取得快照独有的展示行，含当前未显示的行。</summary>
    public static TextPresentationCatalog For(ProjectSnapshot snapshot) =>
        snapshot.MeasuredCaptions ?? (snapshot.Effects.Packages.IsEmpty ? Empty : Cache.GetValue(snapshot, Build));

    /// <summary>在脚本取得源身份前合并共用同一字形的字幕单元。逐字歌词的打轴边界永远保持原样。</summary>
    public static ProjectSnapshot Measure(ProjectSnapshot snapshot, ILineGeometryProvider geometry, CancellationToken cancellationToken)
    {
        if (geometry is not ITextClusterProvider provider) return snapshot;
        Dictionary<string, bool[]>? joins = null;
        foreach (var row in For(snapshot).Rows)
        {
            cancellationToken.ThrowIfCancellationRequested();
            if (row.Line.Tokens.Length < 2) continue;
            var ranges = provider.GetIndivisibleRanges(row);
            if (ranges.IsEmpty) continue;
            var joined = new bool[row.Line.Text.Length];
            foreach (var (start, end) in ranges)
                joined.AsSpan(start + 1, end - start - 1).Fill(true);
            if (row.Sample(0).Frame.Tokens.Any(unit => joined[unit.Utf16Start]))
                (joins ??= new(StringComparer.Ordinal)).Add(row.Line.Id, joined);
        }
        return joins is null ? snapshot : snapshot with { MeasuredCaptions = Build(snapshot, joins) };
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

    // 节点上的文字导出可以显式涵盖后代。需要逐元素坐标的材质也必须使用同一份行和字形几何。
    private static IEnumerable<ScheduledTextBlock> TextTargets(ProjectSnapshot snapshot)
    {
        var blocks = TextBlockSchedule.For(snapshot);
        if (blocks.IsEmpty) yield break;
        var direct = new HashSet<string>(StringComparer.Ordinal);
        var inherited = new HashSet<string>(StringComparer.Ordinal);
        var packages = new Dictionary<(string, string), EffectPackageDefinition>();
        EffectPackageDefinition Read(string id, string revision)
        {
            if (!packages.TryGetValue((id, revision), out var package))
                packages.Add((id, revision), package = EffectPackageDefinition.Read(snapshot.Effects.GetPackage(id, revision)));
            return package;
        }
        bool RequiresUnits(SourceMaterialReference reference)
        {
            var material = reference.Material;
            var package = Read(material.PackageId, material.Revision);
            var export = package.GetMaterial(material.ExportId);
            return package.ImageGraphs[export.GraphPath].Plan.Definition.Space == GraphCoordinateSpace.Token;
        }
        foreach (var effect in snapshot.Effects.Instances)
        {
            if (!effect.Enabled || effect.Binding.Kind != ProjectEffectBindingKind.Node) continue;
            var export = Read(effect.PackageId, effect.Revision).GetExport(effect.ExportId);
            if (!TextBlockStyleSupport.RequiresTextLines(export)) continue;
            direct.Add(effect.Binding.Id!);
            if (effect.Binding.IncludeDescendants) inherited.Add(effect.Binding.Id!);
        }
        foreach (var block in blocks)
            if (direct.Contains(block.NodeId)
                || inherited.Count != 0 && PresetSceneStyleProjection.NodePath(snapshot, block.NodeId).Any(inherited.Contains)
                || block.Styles.Any(style => SourceMaterialCatalog.Collect(style).Any(RequiresUnits)))
                yield return block;
    }

    private static TextPresentationCatalog Build(ProjectSnapshot snapshot) => Build(snapshot, null);

    private static TextPresentationCatalog Build(ProjectSnapshot snapshot, Dictionary<string, bool[]>? joins)
    {
        var blocks = TextTargets(snapshot).ToArray();
        if (blocks.Length == 0) return Empty;

        // 工程允许用户自定义来源 ID。即使与内部候选名相同，也不给脚本跨来源的写权。
        var ids = new HashSet<string>(StringComparer.Ordinal);
        foreach (var branch in snapshot.Lyrics.Branches)
        {
            ids.Add(branch.Id);
            foreach (var line in branch.Lines)
            {
                ids.Add(line.Id);
                foreach (var token in line.Tokens) ids.Add(token.Id);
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
            var lines = ImmutableArray.CreateBuilder<LyricLine>(block.Content.Rows.Length);
            var styles = new List<Dictionary<string, PresetStyleResolution>>();
            foreach (var row in block.Content.Rows)
            {
                string lineId = Allocate(branchId + "/row/" + Uri.EscapeDataString(row.Id));
                while (nodes.Contains(SceneDefinitionBuilder.TextId(branchId, lineId))) lineId = Allocate("_" + lineId);
                var resolutions = block.SpanStyles[lines.Count];
                var basis = block.RowStyles[lines.Count].Style;
                var unitStyles = new Dictionary<string, PresetStyleResolution>(StringComparer.Ordinal);
                var tokens = ImmutableArray.CreateBuilder<LyricToken>();
                string text = string.Concat(row.Spans.Select(span => span.Text));
                int spanIndex = 0, end = row.Spans[0].Text!.Length;
                foreach (var unit in Units(text, joins?.GetValueOrDefault(lineId)))
                {
                    int start = unit.Start;
                    while (start >= end) end += row.Spans[++spanIndex].Text!.Length;
                    // 修改颜色或拆分片段不会改变文字单元身份。跨片段字素由首字符的样式负责。
                    string id = Allocate(lineId + "/unit/" + start.ToString(CultureInfo.InvariantCulture));
                    var resolution = resolutions[spanIndex];
                    unitStyles.Add(id, resolution);
                    tokens.Add(LyricToken.Create(id, unit.Text, styleOverride: resolution.Style == basis
                        ? null : LyricStyleOverride.FromStyle(resolution.Style)));
                }
                styles.Add(unitStyles);
                lines.Add(LyricLine.Create(lineId, text, tokens: tokens, styleOverride: LyricStyleOverride.FromStyle(basis)));
            }
            var source = LyricBranch.Create(branchId, block.NodeId, lines: lines.MoveToImmutable(), timingMode: LyricBranchTimingMode.None);
            for (int i = 0; i < source.Lines.Length; i++)
                rows.Add(new(block, i, source, styles[i]));
        }
        return new(rows.ToImmutable());
    }
}
