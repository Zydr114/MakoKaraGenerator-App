using System.Collections.Concurrent;
using System.Collections.Immutable;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Lyrics;

namespace MakoKaraGenerator.Core.Projects;

/// <summary>最终静态外观与逐属性持久来源；不会用材质代表色替代包。</summary>
public sealed record PresetStyleResolution
{
    /// <summary>完整有效外观。</summary>
    public LyricStyle Style { get; private init; }
    /// <summary>保留表达式的完整有效定义。</summary>
    public LyricStyle Definition { get; }
    /// <summary>当前上下文有静态回退的属性。</summary>
    public ImmutableArray<StyleEvaluationDiagnostic> EvaluationDiagnostics { get; }
    /// <summary>本目标各层合并后、求值前的样式含有表达式。</summary>
    public bool HasExpressions => Definition.ContainsExpressions;
    /// <summary>属性来源的实际源路径。</summary>
    public ImmutableDictionary<LyricStyleProperty, string> Sources { get; }

    internal PresetStyleResolution(LyricStyle style, IReadOnlyDictionary<LyricStyleProperty, string> sources, ReadOnlySpan<RgbaColor> colors)
    {
        Definition = style;
        Style = style.EvaluateExpressions(colors, out var diagnostics);
        EvaluationDiagnostics = diagnostics;
        Sources = sources.ToImmutableDictionary();
    }

    /// <summary>保留逐属性源路径并替换有效样式（用于前奏按比例缩放装饰后的冻结外观）。</summary>
    public PresetStyleResolution WithStyle(LyricStyle style)
    {
        ArgumentNullException.ThrowIfNull(style);
        return ReferenceEquals(style, Style) ? this : this with { Style = style };
    }

    /// <summary>读取填充或指定描边层的包材质来源。</summary>
    public SourceMaterialReference? MaterialReference(LyricStyleProperty property) => MaterialReference(property, 0);

    /// <summary>按真实层号读取包材质来源。已唱跟随时使用未唱同层的来源。</summary>
    /// <param name="property">填充或描边属性。</param>
    /// <param name="layerIndex">从内向外的零基层号，填充只接受 0。</param>
    /// <returns>与 <see cref="SourceMaterialCatalog"/> 一致的引用。普通材质或该态没有这一层时返回空。</returns>
    public SourceMaterialReference? MaterialReference(LyricStyleProperty property, int layerIndex)
    {
        if (property == LyricStyleProperty.SungStrokes && Style.Sung.Strokes.FollowsUnsung)
            property = LyricStyleProperty.UnsungStrokes;
        bool stroke = property is LyricStyleProperty.UnsungStrokes or LyricStyleProperty.SungStrokes;
        ArgumentOutOfRangeException.ThrowIfNegative(layerIndex);
        ArgumentOutOfRangeException.ThrowIfGreaterThanOrEqual(layerIndex, stroke ? StrokeLayers.MaxCount : 1);
        MaterialSpec? material = property switch
        {
            LyricStyleProperty.UnsungFill => Style.Unsung.Fill.Material,
            LyricStyleProperty.SungFill => Style.Sung.Fill.Material,
            LyricStyleProperty.UnsungStrokes => LayerMaterial(Style.Unsung.Strokes),
            LyricStyleProperty.SungStrokes => LayerMaterial(Style.Sung.Strokes.Value),
            _ => throw new ArgumentOutOfRangeException(nameof(property)),
        };
        if (material is not MaterialSpec.PackageMaterial package) return null;
        string path = Sources[property];
        bool scene = path.EndsWith(".appearance.custom", StringComparison.Ordinal);
        bool sung = property is LyricStyleProperty.SungFill or LyricStyleProperty.SungStrokes;
        string member = stroke ? SourceMaterialCatalog.StrokeMember(layerIndex) : SourceMaterialCatalog.FillMember;
        return new(path + SourceMaterialCatalog.Suffix(sung, scene, member), stroke ? "stroke" : "fill", package);

        MaterialSpec? LayerMaterial(StrokeLayers? layers) =>
            layers is not null && layerIndex < layers.Count ? layers[layerIndex].Material : null;
    }
}

/// <summary>只读源样式解析器；场景装载路径由实际帧传入，不猜测动态槽位。</summary>
public sealed class PresetStyleResolver
{
    private readonly LyricStyleOverride? _projectOverride;
    private readonly Dictionary<string, LyricStyleOverride> _nodes;
    private readonly Dictionary<string, (string ProgramId, LyricStyleOverride Style)> _clips;
    private readonly IReadOnlyDictionary<string, RgbaColor> _performers;
    private readonly LyricsDocument _lyrics;
    /// <summary>渲染宿主可观察属性回退；只读响应始终携带完整诊断。</summary>
    public Action<string, StyleEvaluationDiagnostic>? OnEvaluationFailure { get; init; }
    private readonly PresetApplications _applications;
    private readonly HashSet<string> _tokenPresets;
    private readonly ImmutableDictionary<string, (LyricBranch Branch, LyricLine Line)> _lines;
    // 解析器只读不可变输入，同一参数的结果恒定：逐帧与每次锚点补算重复解析同一行／文字对象时复用，
    // 不再逐次叠加各层并分配来源表。上限只防异常的路径组合失控，超出后照常解析不再记忆。
    private const int MaximumLyricsMemo = 16_384;
    private readonly ConcurrentDictionary<LyricsKey, PresetStyleResolution> _lyricsMemo = new(LyricsKeyComparer.Instance);
    private int _lyricsMemoCount;

    /// <summary>捕获不可变源引用，不保存另一份编辑工程。</summary>
    public PresetStyleResolver(LyricStyleOverride? styleOverride, LyricsDocument lyrics, PresetApplications applications,
        LyricPresentationDefinition presentation)
        : this(styleOverride, lyrics, applications, presentation, default) { }

    /// <summary>创建按演唱者分色的样式解析器。</summary>
    public PresetStyleResolver(LyricStyleOverride? styleOverride, LyricsDocument lyrics, PresetApplications applications,
        LyricPresentationDefinition presentation, ImmutableArray<PerformerDefinition> performers)
    {
        ArgumentNullException.ThrowIfNull(presentation);
        ArgumentNullException.ThrowIfNull(lyrics);
        ArgumentNullException.ThrowIfNull(applications);
        _lyrics = lyrics;
        _projectOverride = styleOverride;
        _applications = applications;
        _tokenPresets = applications.Items
            .Where(static application => application.Enabled && application.Target.Kind == ProjectEffectBindingKind.Tokens)
            .Select(static application => application.Target.Ids[0]).ToHashSet(StringComparer.Ordinal);
        _nodes = presentation.Nodes.Where(node => node.StyleOverride is not null)
            .ToDictionary(node => node.Id, node => node.StyleOverride!, StringComparer.Ordinal);
        _clips = presentation.Programs.SelectMany(program => program.Clips.Where(clip => clip.StyleOverride is not null)
            .Select(clip => (ClipId: clip.Id, ProgramId: program.Id, clip.StyleOverride)))
            .ToDictionary(item => item.ClipId, item => (item.ProgramId, item.StyleOverride!), StringComparer.Ordinal);
        _performers = performers.IsDefaultOrEmpty ? ImmutableDictionary<string, RgbaColor>.Empty
            : performers.ToDictionary(p => p.Id, p => p.Color, StringComparer.Ordinal);
        RequiresProjection = !_applications.Items.IsEmpty || _projectOverride is not null || _nodes.Count != 0 || _clips.Count != 0
            || ContainsExpressionDefinitions(styleOverride, lyrics, applications, presentation);
        _lines = lyrics.Branches.SelectMany(branch => branch.Lines.Select(line =>
            new KeyValuePair<string, (LyricBranch, LyricLine)>(line.Id, (branch, line)))).ToImmutableDictionary(StringComparer.Ordinal);
    }

    /// <summary>任一启用的样式层是否含表达式，可在建立歌词索引或显示计划前排除纯静态工程。</summary>
    public static bool ContainsExpressionDefinitions(LyricStyleOverride? styleOverride, LyricsDocument lyrics,
        PresetApplications applications, LyricPresentationDefinition presentation) =>
        styleOverride?.ContainsExpressions == true
        || applications.Items.Any(item => item.Enabled && item.Snapshot.Style.ContainsExpressions
            && StyleBatchEditor.CopyProperties(LyricStyleOverride.Empty, item.Snapshot.Style, item.Snapshot.Properties).ContainsExpressions)
        || presentation.Nodes.Any(node => node.StyleOverride?.ContainsExpressions == true
            || node.TextBlock?.Rows.Any(row => row.StyleOverride?.ContainsExpressions == true
                || row.Spans.Any(span => span.StyleOverride?.ContainsExpressions == true)) == true)
        || presentation.Programs.Any(program => program.Clips.Any(clip => clip.StyleOverride?.ContainsExpressions == true))
        || lyrics.Branches.Any(branch => branch.StyleOverride?.ContainsExpressions == true
            || branch.Lines.Any(line => line.StyleOverride?.ContainsExpressions == true
                || line.Tokens.Any(token => token.StyleOverride?.ContainsExpressions == true)));

    /// <summary>是否需要按装载上下文投影歌词样式。</summary>
    public bool RequiresProjection { get; }

    /// <summary>复用解析器的歌词索引，字幕和临时布局试样不属于原工程歌词。</summary>
    public LyricLine? FindSourceLine(string lineId) => _lines.TryGetValue(lineId, out var source) ? source.Line : null;

    /// <summary>解析源或实际场景中的歌词；节点顺序为根到直属父节点。</summary>
    public PresetStyleResolution ResolveLyrics(string lineId, string? tokenId = null,
        string? clipId = null, IReadOnlyList<string>? nodePath = null)
    {
        if (!_lines.TryGetValue(lineId, out var source)) throw new ArgumentException("歌词行已失效。", nameof(lineId));
        // 场景路径通常就是不可变数组（拆箱不复制）；其他列表复制一次，记忆键不引用可变输入。
        var path = nodePath switch { null => default, ImmutableArray<string> array => array, _ => [.. nodePath] };
        var key = new LyricsKey(lineId, tokenId, clipId, path);
        if (_lyricsMemo.TryGetValue(key, out var cached)) return cached;
        LyricToken? token = tokenId is null ? null : source.Line.Tokens.SingleOrDefault(item => item.Id == tokenId)
            ?? throw new ArgumentException("文字对象不属于所选行。", nameof(tokenId));
        // 只有未覆写、未单独应用模板的文字对象可以继承同一装载路径的行结果。
        // 表达式依赖逐字演唱者且带有求值诊断，仍按原有粒度独立求值。
        bool inherits = token is { StyleOverride: null or { IsEmpty: true } } && !_tokenPresets.Contains(token.Id);
        var lineKey = key with { TokenId = null };
        if (inherits && _lyricsMemo.TryGetValue(lineKey, out var line) && !line.HasExpressions)
        {
            Remember(key, line);
            return line;
        }
        var resolved = ResolveLyrics(source, lineId, token, clipId, nodePath);
        Remember(key, resolved);
        // 建源基线时通常先查字再查行，此时第一字也能为后续对象提供静态行结果。
        if (inherits && !resolved.HasExpressions) Remember(lineKey, resolved);
        return resolved;
    }

    private void Remember(LyricsKey key, PresetStyleResolution resolution)
    {
        if (Volatile.Read(ref _lyricsMemoCount) < MaximumLyricsMemo && _lyricsMemo.TryAdd(key, resolution))
            Interlocked.Increment(ref _lyricsMemoCount);
    }

    private PresetStyleResolution ResolveLyrics((LyricBranch Branch, LyricLine Line) source, string lineId, LyricToken? token,
        string? clipId, IReadOnlyList<string>? nodePath)
    {
        var layers = TargetLayers(source.Branch, nodePath, clipId, includeSelf: true);
        string branchPath = "lyrics.branches." + source.Branch.Id;
        string linePath = branchPath + ".lines." + source.Line.Id;
        Apply(layers, new(ProjectEffectBindingKind.Lines, ids: [lineId]));
        layers.Overlay(source.Line.StyleOverride, linePath + ".styleOverride");
        if (token is not null)
        {
            Apply(layers, new(ProjectEffectBindingKind.Tokens, ids: [token.Id]));
            layers.Overlay(token.StyleOverride, linePath + ".tokens." + token.Id + ".styleOverride");
        }
        return Complete(layers, source.Branch, source.Line, token);
    }

    /// <summary>解析工程、分支、节点或片段；路径从根到目标节点或片段容器。</summary>
    public PresetStyleResolution ResolveTarget(LyricBranch? branch = null, IReadOnlyList<string>? nodePath = null, string? clipId = null)
        => Complete(TargetLayers(branch, nodePath, clipId, includeSelf: clipId is null), branch);

    /// <summary>按真实祖先路径解析独立字幕。目标节点可以略过手动层，得到可恢复的模板基值。</summary>
    public PresetStyleResolution ResolveTextBlock(IReadOnlyList<string> nodePath, TextBlockRow? row = null,
        TextBlockSpan? span = null, bool includeNodeOverride = true)
    {
        if (nodePath is not { Count: > 0 } || row is null && span is not null)
            throw new ArgumentException("文本块需要完整节点路径，片段需要所属行。");
        var layers = TargetLayers(null, nodePath, null, includeSelf: true, textBlock: true, includeNodeOverride: includeNodeOverride);
        if (row?.StyleOverride is { } rowStyle)
            layers.Overlay(rowStyle, SourceMaterialCatalog.TextBlockStylePath(nodePath[^1], row));
        if (span?.StyleOverride is { } spanStyle)
            layers.Overlay(spanStyle, SourceMaterialCatalog.TextBlockStylePath(nodePath[^1], row!, span));
        return Complete(layers, null);
    }

    /// <summary>预览新建字幕，先解析工程和可继承的祖先层，再投影拟应用的模板属性。</summary>
    public PresetStyleResolution ResolveTextBlockPreset(StyleTemplate template, IReadOnlyList<string>? ancestors = null)
    {
        ArgumentNullException.ThrowIfNull(template);
        var layers = TargetLayers(null, ancestors, null, includeSelf: false, textBlock: true);
        layers.Overlay(StyleBatchEditor.CopyProperties(LyricStyleOverride.Empty, template.Style, template.Properties),
            $"templates.{template.Id}.style");
        return Complete(layers, null);
    }

    /// <summary>从已解析的块或行继续应用下一级覆写，复用没有修改的父结果及来源。</summary>
    public PresetStyleResolution ResolveTextBlockChild(PresetStyleResolution parent, string nodeId, TextBlockRow row, TextBlockSpan? span = null)
    {
        var style = span is null ? row.StyleOverride : span.StyleOverride;
        if (style is null || style.IsEmpty) return parent;
        var layers = new Layers(parent);
        layers.Overlay(style, SourceMaterialCatalog.TextBlockStylePath(nodeId, row, span));
        return Complete(layers, null);
    }

    /// <summary>独立前奏使用目标行的演唱者上下文，并保留源定义与诊断。</summary>
    public PresetStyleResolution ResolveLineAppearance(LyricStyle style, string path, string lineId)
    {
        var source = _lines[lineId];
        return Complete(new Layers(style, path), source.Branch, source.Line);
    }

    private PresetStyleResolution Complete(Layers layers, LyricBranch? branch, LyricLine? line = null, LyricToken? token = null)
    {
        if (!layers.ContainsExpressions) return layers.Complete([]);
        var ids = branch is null ? [] : PerformerColorResolver.ResolvePerformerIds(branch, line, token);
        var result = layers.Complete(PerformerColorResolver.ResolvePerformerColors(_performers, ids).AsSpan());
        if (OnEvaluationFailure is { } report)
            foreach (var failure in result.EvaluationDiagnostics) report(result.Sources[failure.Property], failure);
        return result;
    }

    private Layers TargetLayers(LyricBranch? branch, IReadOnlyList<string>? nodePath, string? clipId, bool includeSelf,
        bool textBlock = false, bool includeNodeOverride = true)
    {
        var layers = new Layers(LyricStyle.Default, "default", textBlock);
        Apply(layers, new(ProjectEffectBindingKind.Project));
        layers.Overlay(_projectOverride, "styleOverride");
        if (branch is not null)
        {
            Apply(layers, new(ProjectEffectBindingKind.Branch, id: branch.Id));
            layers.Overlay(branch.StyleOverride, $"lyrics.branches.{branch.Id}.styleOverride");
        }
        ApplyNodes(layers, nodePath, includeSelf, includeNodeOverride);
        if (clipId is not null)
        {
            Apply(layers, new(ProjectEffectBindingKind.Clips, ids: [clipId]));
            if (_clips.TryGetValue(clipId, out var clip))
                layers.Overlay(clip.Style, $"lyricPresentation.programs.{clip.ProgramId}.clips.{clipId}.styleOverride");
        }
        return layers;
    }

    /// <summary>标记保持提示组／自身源外观，仅继承显式绑定在提示组或标记节点的模板，不继承工程／分支歌词预设。</summary>
    public PresetStyleResolution ResolveMark(LyricStyle appearance, string appearancePath,
        LyricStyleOverride? ownOverride, string ownPath, IReadOnlyList<string> nodePath, string? branchId = null)
    {
        var layers = new Layers(appearance, appearancePath);
        if (nodePath is { Count: >= 2 })
        {
            // Marks inherit only their direct parent container preset (when IncludeDescendants is enabled),
            // ignoring outer ancestors such as root/default containers even if a full container path is passed.
            var parentTarget = new ProjectEffectBinding(ProjectEffectBindingKind.Node, id: nodePath[^2]);
            if (_applications.Find(parentTarget) is { Enabled: true } application && application.Target.IncludeDescendants)
                Apply(layers, parentTarget);
        }
        layers.Overlay(ownOverride, ownPath);
        if (nodePath is { Count: > 0 })
            Apply(layers, new(ProjectEffectBindingKind.Node, id: nodePath[^1]));
        return Complete(layers, branchId is null ? null : _lyrics.Branches.FirstOrDefault(branch => branch.Id == branchId));
    }

    private void Apply(Layers layers, ProjectEffectBinding target)
    {
        if (_applications.Find(target) is not { Enabled: true } application) return;
        layers.Overlay(StyleBatchEditor.CopyProperties(LyricStyleOverride.Empty,
            application.Snapshot.Style, application.Snapshot.Properties), "presetApplications." + application.Id + ".snapshot.style");
    }

    private void ApplyNodes(Layers layers, IReadOnlyList<string>? path, bool includeSelf, bool includeNodeOverride)
    {
        if (path is null) return;
        for (int index = 0; index < path.Count; index++)
        {
            var target = new ProjectEffectBinding(ProjectEffectBindingKind.Node, id: path[index]);
            if (_applications.Find(target) is { } application &&
                (includeSelf && index == path.Count - 1 || application.Target.IncludeDescendants)) Apply(layers, target);
            if ((includeNodeOverride || index < path.Count - 1) && _nodes.TryGetValue(path[index], out var style))
                layers.Overlay(style, SourceMaterialCatalog.NodeStylePath(path[index]));
        }
    }

    // 路径为 default 表示未给出场景路径，与空路径区分。
    private readonly record struct LyricsKey(string LineId, string? TokenId, string? ClipId, ImmutableArray<string> Path);

    private sealed class LyricsKeyComparer : IEqualityComparer<LyricsKey>
    {
        public static readonly LyricsKeyComparer Instance = new();

        public bool Equals(LyricsKey x, LyricsKey y)
            => string.Equals(x.LineId, y.LineId, StringComparison.Ordinal) && string.Equals(x.TokenId, y.TokenId, StringComparison.Ordinal)
                && string.Equals(x.ClipId, y.ClipId, StringComparison.Ordinal)
                && (x.Path.IsDefault ? y.Path.IsDefault : !y.Path.IsDefault && x.Path.AsSpan().SequenceEqual(y.Path.AsSpan()));

        public int GetHashCode(LyricsKey key)
        {
            HashCode hash = new();
            hash.Add(key.LineId, StringComparer.Ordinal);
            hash.Add(key.TokenId ?? string.Empty, StringComparer.Ordinal);
            hash.Add(key.ClipId ?? string.Empty, StringComparer.Ordinal);
            hash.Add(key.Path.IsDefault ? -1 : key.Path.Length);
            if (!key.Path.IsDefault)
                foreach (string id in key.Path) hash.Add(id, StringComparer.Ordinal);
            return hash.ToHashCode();
        }
    }

    private sealed class Layers
    {
        private LyricStyle _style;
        private readonly Dictionary<LyricStyleProperty, string> _sources;

        private readonly bool _textBlock;

        public Layers(PresetStyleResolution parent)
        {
            _style = parent.Definition;
            _sources = new(parent.Sources);
            _textBlock = true;
        }

        public Layers(LyricStyle style, string path, bool textBlock = false)
        {
            _textBlock = textBlock;
            _style = style;
            _sources = LyricStylePropertyExtensions.All.ToDictionary(property => property, _ => path);
        }

        public void Overlay(LyricStyleOverride? overlay, string path)
        {
            if (overlay is null || overlay.IsEmpty) return;
            if (_textBlock) overlay = TextBlockStyleSupport.Project(overlay);
            var resolved = LyricStyleResolver.Resolve(_style, lineOverride: overlay);
            foreach (var property in LyricStylePropertyExtensions.All)
                if (resolved.SourceOf(property) == LyricStyleSource.Line) _sources[property] = path;
            _style = resolved.Style;
        }

        public bool ContainsExpressions => _style.ContainsExpressions;

        public PresetStyleResolution Complete(ReadOnlySpan<RgbaColor> colors) => new(_style, _sources, colors);
    }
}
