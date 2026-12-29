using System.Collections.Concurrent;
using System.Collections.Immutable;
using System.Runtime.CompilerServices;
using MakoKaraGenerator.Core.Projects;

namespace MakoKaraGenerator.Rendering;

/// <summary>固定应用到实际装载帧的唯一静态投影；所有几何与绘制消费同一帧。</summary>
public static class PresetSceneStyleProjection
{
    // 解析器与父关系底层只读取不可变输入，按引用缓存，避免逐帧、逐文字对象按全曲规模重建。
    private static readonly ConditionalWeakTable<ProjectSnapshot, PresetStyleResolver> Resolvers = new();
    private static readonly ConditionalWeakTable<LyricPresentationDefinition, Dictionary<string, string?>> TreeParents = new();
    private static readonly ConditionalWeakTable<SceneDefinition, Dictionary<string, string?>> DefinitionParents = new();
    private static readonly ConditionalWeakTable<SceneFrame, ParentIndex> FrameParents = new();
    // 同一解析器下同一源行对象在同一（片段，实际父链）的投影行恒定：逐帧与每次锚点补算复用同一投影行对象，
    // 免去重复解析与样式复制，也让下游按行对象记忆的测量命中。上限只防异常的路径组合失控。
    private const int MaximumAppliedLines = 8_192;
    private sealed class AppliedLineMemo
    {
        internal ConcurrentDictionary<AppliedLineKey, TextLineContent> Lines { get; } = new(AppliedLineKeyComparer.Instance);
        internal int Count;
    }
    private readonly record struct AppliedLineKey(Core.Lyrics.LyricLine Source, string? ClipId, ImmutableArray<string> Path);
    private sealed class AppliedLineKeyComparer : IEqualityComparer<AppliedLineKey>
    {
        internal static readonly AppliedLineKeyComparer Instance = new();
        public bool Equals(AppliedLineKey x, AppliedLineKey y) => ReferenceEquals(x.Source, y.Source)
            && string.Equals(x.ClipId, y.ClipId, StringComparison.Ordinal) && x.Path.AsSpan().SequenceEqual(y.Path.AsSpan());
        public int GetHashCode(AppliedLineKey key)
        {
            HashCode hash = new();
            hash.Add(RuntimeHelpers.GetHashCode(key.Source));
            hash.Add(key.ClipId ?? string.Empty, StringComparer.Ordinal);
            foreach (string id in key.Path) hash.Add(id, StringComparer.Ordinal);
            return hash.ToHashCode();
        }
    }
    private static readonly ConditionalWeakTable<PresetStyleResolver, AppliedLineMemo> AppliedLines = new();

    /// <summary>创建只读源解析器，不生成编辑工程；同一不可变快照复用同一解析器。</summary>
    public static PresetStyleResolver Resolver(ProjectSnapshot snapshot)
    {
        ArgumentNullException.ThrowIfNull(snapshot);
        return Resolvers.GetValue(snapshot, static source =>
        {
            // 相同快照内同一来源的同类降级只写一次，避免逐帧重复输出。
            var reported = new ConcurrentDictionary<(string Source, string Path, string Code), byte>();
            return new(source.StyleOverride, source.Lyrics, source.PresetApplications, source.LyricPresentation, source.Performers)
            {
                OnEvaluationFailure = (path, error) =>
                {
                    if (reported.TryAdd((path, error.PropertyPath, error.Code), 0))
                        Console.Error.WriteLine($"MSE {path} {error.PropertyPath} [{error.Code}] {error.Message}");
                },
            };
        });
    }

    /// <summary>实际文本节点的完整根到对象链，包含动态槽位。</summary>
    public static ImmutableArray<string> NodePath(ProjectSnapshot snapshot, string nodeId, SceneFrame? frame = null)
        => Parents(snapshot, frame).Path(nodeId);

    // 同一帧的多次查询（逐行、逐文字对象、逐标记）共用一份帧层父关系；帧与展示输入都不可变。
    private static ParentIndex Parents(ProjectSnapshot snapshot, SceneFrame? frame)
    {
        ArgumentNullException.ThrowIfNull(snapshot);
        if (frame is null) return new(snapshot, null);
        var index = FrameParents.GetValue(frame, source => new(snapshot, source));
        return index.Serves(snapshot) ? index : new(snapshot, frame);
    }

    /// <summary>解析当前真实行／元素，未装载的源不猜测未来槽位。</summary>
    public static PresetStyleResolution Lyrics(ProjectSnapshot snapshot, string lineId, string? tokenId = null,
        SceneFrame? frame = null, PresetStyleResolver? resolver = null)
    {
        var sample = frame?.Lines.FirstOrDefault(line => line.Content.Id == lineId && line.ExitReplica is null)
            ?? frame?.Lines.FirstOrDefault(line => line.Content.Id == lineId);
        if (sample is not null) return LyricsForBinding(snapshot, sample, tokenId, frame!, resolver);
        if (TextPresentationCatalog.For(snapshot).Find(lineId) is { } caption) return caption.StyleFor(tokenId);
        var basis = (resolver ?? Resolver(snapshot)).ResolveLyrics(lineId, tokenId, null, null);
        return snapshot.TokenTypography?.Resolve(basis, tokenId, null, []) ?? basis;
    }

    /// <summary>按真实装载解析源外观；退出副本使用隐藏左极限的固定来源，不读取当前槽位。</summary>
    public static PresetStyleResolution LyricsForBinding(ProjectSnapshot snapshot, SceneLineSample sample, string? tokenId,
        SceneFrame frame, PresetStyleResolver? resolver = null)
    {
        ArgumentNullException.ThrowIfNull(sample);
        if (sample.ExitReplica is { } exit) return ExitStyle(exit, tokenId);
        if (sample.Content.Resolution is not null) return sample.Content.StyleFor(tokenId);
        var source = LayoutReferenceScene.StyleSource(snapshot, sample);
        if (!ReferenceEquals(source, snapshot)) resolver = null;
        var path = NodePath(source, sample.ElementId, frame);
        var basis = (resolver ?? Resolver(source)).ResolveLyrics(sample.Content.Id, tokenId, sample.DisplayClipId, path);
        return source.TokenTypography?.Resolve(basis, tokenId, sample.DisplayClipId, path) ?? basis;
    }

    /// <summary>真实提示组／标记来源及其节点自身样式应用；与歌词工程／分支／槽位预设解耦。</summary>
    public static PresetStyleResolution Mark(ProjectSnapshot snapshot, string nodeId,
        SceneFrame? frame = null, PresetStyleResolver? resolver = null)
        => throw new PreparedFrameException("InvalidMarkParent", "行内前奏没有独立标记节点。");

    /// <summary>将生效外观写到只读帧副本，保持所有源ID／时间／文字与正式装载身份。</summary>
    public static SceneFrame ApplyLines(ProjectSnapshot snapshot, SceneFrame frame)
    {
        var resolver = Resolver(snapshot);
        var typography = snapshot.TokenTypography;
        if (typography is null && !resolver.RequiresProjection && frame.Lines.All(line => line.LeadIn is not { ResolvedStyle: null })) return frame;
        var memo = AppliedLines.GetValue(resolver, static _ => new());
        ParentIndex? parents = null;
        return frame with { Lines = [.. frame.Lines.Select(sample =>
        {
            if (sample.Frame.Line is null) return sample;
            if (sample.LeadIn is { ResolvedStyle: null } leadIn)
                sample = sample with { LeadIn = leadIn with { ResolvedStyle = LeadInStyleResolver.ResolveForBinding(snapshot, sample, frame, resolver) } };
            if (typography is null && !resolver.RequiresProjection) return sample;
            var source = sample.Frame.Line!;
            if (sample.ExitReplica is { } exit)
                return sample with { Frame = sample.Frame with { Content = Project(source, tokenId => ExitStyle(exit, tokenId)) } };
            // 同一装载的行与各文字对象共用一条实际父链，每行只求一次。
            var path = (parents ??= Parents(snapshot, frame)).Path(sample.ElementId);
            AppliedLineKey key = new(source, sample.DisplayClipId, path);
            if (!memo.Lines.TryGetValue(key, out var line))
            {
                line = Project(source, tokenId =>
                {
                    var resolved = resolver.ResolveLyrics(source.Id, tokenId, sample.DisplayClipId, path);
                    return typography?.Resolve(resolved, tokenId, sample.DisplayClipId, path) ?? resolved;
                });
                if (Volatile.Read(ref memo.Count) < MaximumAppliedLines && memo.Lines.TryAdd(key, line))
                    Interlocked.Increment(ref memo.Count);
            }
            return sample with { Frame = sample.Frame with { Content = line } };
        })] };
    }

    private static TextLineContent Project(Core.Lyrics.LyricLine source, Func<string?, PresetStyleResolution> resolve)
    {
        // 演唱采样保留完整投影。文字行同时保留逐属性来源，避免把投影中继承的值误认成单元写入。
        var line = resolve(null);
        var tokens = ImmutableArray.CreateBuilder<Core.Lyrics.LyricToken>(source.Tokens.Length);
        var units = ImmutableArray.CreateBuilder<TextUnitContent>(source.Tokens.Length);
        foreach (var token in source.Tokens)
        {
            var resolution = resolve(token.Id);
            var overlay = resolution.Style == line.Style ? null :
                StyleBatchEditor.CopyProperties(LyricStyleOverride.Empty, resolution.Style, TokenStyleSupport.SupportedAtTokenLevel);
            var projected = token with { StyleOverride = overlay };
            tokens.Add(projected);
            units.Add(new(token.Id, token.Text, overlay, resolution, projected));
        }
        var lyric = source with { StyleOverride = LyricStyleOverride.FromStyle(line.Style), Tokens = tokens.MoveToImmutable() };
        return new(source.Id, source.Text, units.MoveToImmutable(), lyric.StyleOverride, line, lyric);
    }

    private static PresetStyleResolution ExitStyle(ExitReplicaMetadata exit, string? tokenId)
        => tokenId is null ? exit.LineStyle : exit.TokenStyles.TryGetValue(new(tokenId), out var value) ? value
            : throw new PreparedFrameException("MissingBaselineTarget", "退出副本缺少隐藏左极限的元素外观。");

    /// <summary>
    /// 实际父关系的分层视图，后层覆盖前层：展示树节点 → 场景定义元素 → 本帧装载行与已测量元素。
    /// 前两层只依赖不可变输入并按引用缓存；帧层只含本帧对象，不随全曲行数增长。
    /// </summary>
    private sealed class ParentIndex
    {
        private readonly LyricPresentationDefinition _presentation;
        private readonly Core.Lyrics.LyricsDocument _lyrics;
        private readonly Dictionary<string, string?> _tree;
        private readonly Dictionary<string, string?>? _definition;
        private readonly Dictionary<string, string?>? _frame;

        internal ParentIndex(ProjectSnapshot snapshot, SceneFrame? frame)
        {
            _presentation = snapshot.LyricPresentation; _lyrics = snapshot.Lyrics;
            _tree = TreeParents.GetValue(snapshot.LyricPresentation.WithDefaultPrograms(snapshot.Lyrics),
                static tree => tree.Nodes.ToDictionary(node => node.Id, node => node.ParentId, StringComparer.Ordinal));
            if (frame is null) return;
            _definition = DefinitionParents.GetValue(frame.Definition, static definition =>
            {
                Dictionary<string, string?> parents = new(StringComparer.Ordinal);
                foreach (var node in definition.Elements) parents[node.Id] = node.ParentId;
                return parents;
            });
            _frame = new(StringComparer.Ordinal);
            foreach (var line in frame.Lines) _frame[line.ElementId] = line.ParentId;
            foreach (var node in frame.Elements) _frame[node.Id] = node.ParentId;
        }

        /// <summary>父关系只读取快照的展示树与歌词；两者引用相同即可复用。</summary>
        internal bool Serves(ProjectSnapshot snapshot)
            => ReferenceEquals(_presentation, snapshot.LyricPresentation) && ReferenceEquals(_lyrics, snapshot.Lyrics);

        internal ImmutableArray<string> Path(string nodeId)
        {
            List<string> path = [];
            HashSet<string> seen = new(StringComparer.Ordinal);
            string? current = nodeId;
            while (current is not null)
            {
                if (!seen.Add(current)) throw new PreparedFrameException("InvalidSceneTransform", "样式继承的实际父链循环。");
                path.Add(current);
                current = Parent(current);
            }
            path.Reverse();
            return [.. path];
        }

        private string? Parent(string id)
            => _frame is not null && _frame.TryGetValue(id, out var parent) ? parent
                : _definition is not null && _definition.TryGetValue(id, out parent) ? parent
                : _tree.GetValueOrDefault(id);
    }
}
