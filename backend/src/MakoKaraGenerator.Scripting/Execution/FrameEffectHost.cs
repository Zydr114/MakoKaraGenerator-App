using System.Collections.Immutable;
using System.Runtime.ExceptionServices;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.Rendering.Abstractions;
using MakoKaraGenerator.Scripting.Compilation;
using MakoKaraGenerator.Scripting.Loading;
using MakoKaraGenerator.Scripting.Projection;

namespace MakoKaraGenerator.Scripting.Execution;

internal sealed record HostProjectInputs(
    ContentCatalog Content,
    SceneCatalog Scene,
    Vector2 CanvasSize,
    long? DurationUs = null,
    AudioFeatures? AudioInput = null)
{
    public AudioFeatures Audio => AudioInput ?? AudioFeatures.NotAnalyzed;
}

internal readonly record struct FrameEffectPlan(ImmutableArray<CompiledFrameEffect> Source, ImmutableArray<CompiledFrameEffect> Active,
    ProjectSnapshot? RenderSnapshot = null);

internal sealed partial class FrameEffectHost : IDisposable
{
    private readonly ProjectSnapshot _snapshot;
    // 排版后的字幕分词只在本次效果会话内使用，准备帧仍绑定调用方传入的原始快照。
    private readonly ProjectSnapshot _renderSnapshot;
    private readonly ProjectMediaFeatureBinding? _mediaBinding;
    private readonly string? _runtimeInputsFingerprint;
    private readonly HostProjectInputs _project;
    private readonly ILineGeometryProvider _frameGeometry;
    private readonly ILineGeometryProvider _sourceGeometry;
    private readonly bool _syntheticFrame;
    private readonly ImmutableArray<CompiledFrameEffect> _definitions;
    private readonly ImmutableArray<ResolvedSourceSubscription> _subscriptions;
    private readonly ImmutableDictionary<TokenId, Core.Projects.LyricStyle> _sourceStyles;
    private readonly ImmutableDictionary<NodeId, Core.Projects.LyricStyle> _sourceMarkStyles;
    private readonly bool _canReuseSessionTokenStyles;
    private readonly BaselineStyles _baseline;
    private readonly LoadedFrameStyles _frameStyles;
    private readonly PreparedSourceMaterials? _sourceMaterials;
    private readonly TimelineProjection? _timeline;
    private readonly VisualOutputBudget _visualBudget;
    private readonly List<ActiveEffect> _instances = [];
    internal ImmutableArray<long> CutTimesUs { get; private set; } = [];
    public RuntimeDiagnosticBuffer Diagnostics { get; private set; } = new();
    public ContentCatalog Content => _project.Content;
    public FrameEffectHost(ProjectSnapshot snapshot, HostProjectInputs project, ILineGeometryProvider geometry,
        ImmutableArray<CompiledFrameEffect> definitions, ImmutableArray<ResolvedSourceSubscription> subscriptions, VisualOutputBudget visualBudget,
        PreparedSourceMaterials? sourceMaterials = null, TimelineProjection? timeline = null,
        ProjectMediaFeatureBinding? mediaBinding = null, CancellationToken cancellationToken = default)
        : this(snapshot, project, geometry, new FrameEffectPlan(definitions, definitions), subscriptions, visualBudget, sourceMaterials, timeline, mediaBinding,
            sourceGeometry: null, cancellationToken) { }

    internal FrameEffectHost(ProjectSnapshot snapshot, HostProjectInputs project, ILineGeometryProvider geometry,
        FrameEffectPlan plan, ImmutableArray<ResolvedSourceSubscription> subscriptions, VisualOutputBudget visualBudget,
        PreparedSourceMaterials? sourceMaterials, TimelineProjection? timeline,
        ProjectMediaFeatureBinding? mediaBinding, ILineGeometryProvider? sourceGeometry, CancellationToken cancellationToken)
    {
        ProjectMediaFeatureAdmission.Validate(snapshot, plan.Source, sourceMaterials, mediaBinding, cancellationToken);
        _mediaBinding = mediaBinding; _runtimeInputsFingerprint = ProjectRuntimeEffectInputs.Fingerprint(snapshot);
        _renderSnapshot = plan.RenderSnapshot ?? snapshot;
        _snapshot = snapshot; _project = project; _frameGeometry = geometry; _definitions = plan.Active; _subscriptions = subscriptions;
        _sourceGeometry = sourceGeometry ?? geometry;
        _syntheticFrame = sourceGeometry is not null;
        _visualBudget = visualBudget; _timeline = timeline;
        var styles = PreviewProjectionCache.Styles(snapshot, sourceMaterials);
        _sourceStyles = styles.Tokens;
        _sourceMarkStyles = styles.Marks;
        _canReuseSessionTokenStyles = !PresetSceneStyleProjection.Resolver(snapshot).RequiresProjection
            && snapshot.LyricPresentation.Nodes.All(static node => node.StyleOverride is null)
            && snapshot.LyricPresentation.Programs.All(static program => program.Clips.All(static clip => clip.StyleOverride is null));
        _sourceMaterials = sourceMaterials;
        _baseline = styles.Baseline;
        _frameStyles = new(styles);
        InitializeExitReplicas(timeline, cancellationToken);
    }
    internal void ValidateMediaOutput(OutputMode outputMode) => ProjectMediaFeatureAdmission.ValidateOutput(_mediaBinding, outputMode);
    private sealed record ActiveEffect(CompiledFrameEffect Definition, ScriptModule? Module,
        DeterministicRandom Random, ResolvedSourceSubscription? Subscription, string? TelemetryIdentity, PureEffectRuntime? Pure = null, HostDirectGraphRuntime? HostGraph = null);
    private ResolvedSourceSubscription SubscriptionFor(int index, TimelineProjection timeline)
    {
        var definition = _definitions[index];
        if (index < _subscriptions.Length && _subscriptions[index] is { } resolved
            && ReferenceEquals(resolved.Timeline, timeline) && resolved.Binding == definition.Binding
            && resolved.Subscription == definition.Subscription) return resolved;
        return ResolvedSourceSubscription.Create(timeline, definition.Binding, definition.Subscription);
    }

    public void Load(CancellationToken cancellationToken)
    {
        try
        {
            Unload(); _instances.Clear(); Diagnostics = new();
            for (int index = 0; index < _definitions.Length; index++)
            {
                cancellationToken.ThrowIfCancellationRequested();
                var definition = _definitions[index];
                try
                {
                    definition.Parameters.ValidateResources(definition.Resources);
                    if (definition.PackageDeclaration is EffectGraphDefinition graph)
                    {
                        var package = definition.PackageDefinition!;
                        DirectGraphEffectValidation.Validate(package, graph, definition.Binding);
                        var handle = definition.Resources.GetGraph(graph.Id);
                        if (handle.Identity.PackageId != package.Contents.PackageId
                            || handle.Identity.Revision != package.Contents.Revision)
                            throw new EffectOutputException("InvalidGraphResource", "直接图句柄不属于本实例固定包修订。");
                        PackageSdkParameters.Validate(package, graph, definition.Parameters, definition.Resources);
                    }
                }
                catch (EffectOutputException error) { throw Failure(definition, "ValidateInputs", 0, error, Diagnostics.Snapshot()); }
                catch (EffectPackageException error) { throw Failure(definition, "ValidateInputs", 0, new EffectOutputException(error.Code, error.Message), Diagnostics.Snapshot()); }
                catch (KeyNotFoundException error) { throw Failure(definition, "ValidateInputs", 0, new EffectOutputException("InvalidGraphResource", error.Message), Diagnostics.Snapshot()); }
                if (!definition.IsV2)
                    throw Failure(definition, "Load", 0, new EffectOutputException("PackageProfileUnsupported", "仅支持 SDK v2 效果包。"), Diagnostics.Snapshot());
                var active = definition.PackageDeclaration is EffectGraphDefinition ? LoadHostDirectGraph(index) : LoadPure(index, cancellationToken);
                _instances.Add(active);
            }
            CutTimesUs = [.. _instances.SelectMany(item => item.Pure?.Source.Cuts ?? []).Distinct().Order()];
        }
        catch
        {
            try { Unload(); } catch { /* 保留原始失败。 */ }
            throw;
        }
    }
    public PreparedRenderFrame Evaluate(long timeUs, OutputMode outputMode, RenderTarget target,
        RuntimeDiagnosticBuffer diagnostics, CancellationToken cancellationToken,
        V2AnchorQueryBudget? anchorBudget = null, VisualInputs? visuals = null)
    {
        ValidateMediaOutput(outputMode);
        bool synthetic = _syntheticFrame && anchorBudget is null;
        var timing = PreviewTimings.Current;
        long start = PreviewTimings.Start(timing);
        var scene = (synthetic ? _frameGeometry : _sourceGeometry).GetSceneFrame(_snapshot, timeUs);
        if (timing != null) timing.Layout += PreviewTimings.Elapsed(start);
        cancellationToken.ThrowIfCancellationRequested();
        if (!synthetic) scene = ExtendExitReplicas(scene, cancellationToken);
        FrameBindingScope scope = new(scene);
        bool sessionStyles = _snapshot.TokenTypography is null && !PresetSceneStyleProjection.Resolver(_snapshot).RequiresProjection && !scene.Lines.Any(static line =>
            line.ExitReplica is not null || line.LeadIn is { Style.Effects.ParticipateInTextEffects: true });
        var sourceMarkStyles = _snapshot.PresetApplications.Items.IsEmpty ? _sourceMarkStyles : StaticStyleProjection.MarkStyles(_snapshot, scene);
        var baseline = _baseline;
        ImmutableDictionary<TokenFamilyTarget, Core.Projects.LyricStyle>? loadedStyles = null;
        if (!sessionStyles) (loadedStyles, baseline) = _frameStyles.Resolve(scene, sourceMarkStyles);
        var sourceGroupIds = scene.Elements.Where(static node => node.SourceNodeId is null).Select(static node => node.Id).ToHashSet(StringComparer.Ordinal);
        var sourceGroups = scene.GroupGeometries.Where(group => sourceGroupIds.Contains(group.Target.NodeId.Value)).ToImmutableArray();
        var allTokens = FrameProjection.Tokens(scene);
        Lazy<V2.TextGeometryTable>? sharedGeometry = null;
        Dictionary<TokenFamilyTarget, Affine2> combined = [];
        Dictionary<BaseTokenTarget, Affine2> baseTransforms = [];
        Dictionary<BaseTokenTarget, StyleUpdate> baseStyles = [];
        Dictionary<(BaseTokenTarget, MaterialSlot), ActiveEffect> baseMaterialOwners = [];
        Dictionary<V2.TextClusterTarget, Affine2> clusterTransforms = [];
        Dictionary<V2.TextClusterTarget, StyleUpdate>? clusterStyles = null;
        Dictionary<(V2.TextClusterTarget, MaterialSlot), PreparedMaterialOwner>? clusterOwners = null;
        Dictionary<V2.TextTarget, ActiveEffect> partitionOwners = [];
        Dictionary<V2.TextTarget, PreparedTextWarpBinding> textWarps = [];
        var projections = ImmutableArray.CreateBuilder<PreparedProjectionBinding>();
        var conflicts = anchorBudget is null ? new FrameConflicts(scene) : null;
        if (conflicts is not null && _snapshot.TokenTypography?.CompetingRules is { } competing)
            conflicts.ObserveTypography(_snapshot, _definitions, competing);
        TextWarpBudget warpBudget = new();
        GraphBindingBudget graphBudget = new(GraphBindingBudget.Scope.Frame);
        MaterialUniformScopes materialScopes = new();
        Dictionary<TokenFamilyTarget, StyleUpdate> styles = [];
        Dictionary<TokenFamilyTarget, ActiveEffect> styleOwners = [];
        Dictionary<TextMarkTarget, Affine2> markTransforms = [];
        Dictionary<TextMarkTarget, StyleUpdate> markStyles = [];
        Dictionary<TextMarkTarget, ActiveEffect> markOwners = [];
        Dictionary<LineTarget, Affine2> lineTransforms = [];
        Dictionary<GroupTarget, Affine2> groupTransforms = [];
        Dictionary<GroupTarget, double> groupOpacities = [];
        ImmutableDictionary<V2.TextClusterTarget, V2.GlyphFace>.Builder? glyphFaces = null;
        ImmutableDictionary<V2.TextClusterTarget, string>.Builder? clusterFonts = null;
        var textOpacities = ImmutableArray.CreateBuilder<(V2.TextTarget Target, double Factor)>();
        Dictionary<GroupTarget, ActiveEffect> groupOpacityOwners = [];
        var allLines = FrameProjection.Lines(scene, _project.Scene);
        var allMarks = scene.TextMarks.IsEmpty ? [] : FrameProjection.MarksFromLines(scene, allLines);
        var frameGroups = FrameProjection.Groups(scene);
        Dictionary<TokenFamilyTarget, TokenGeometrySample>? tokenGeomLookup = null;
        Dictionary<TextMarkTarget, TextMarkGeometrySample>? markGeomLookup = null;
        Dictionary<LineTarget, LineGeometrySample>? lineGeomLookup = null;
        Dictionary<GroupTarget, GroupGeometrySample>? groupGeomLookup = null;
        // 模板逐行应用时实例按行／元素绑定、数量随全曲行数增长。Lines／Tokens 绑定的四类范围只经由行身份／元素身份判定
        // （Tokens 不含标记与组，Lines 不含组），绑定的行或元素都不在本帧时范围必为空，免去逐目标扫描与分配。
        HashSet<LineId>? frameLineIds = null; HashSet<TokenId>? frameTokenIds = null;
        bool OutsideFrame(EffectBinding binding) => binding switch
        {
            EffectBinding.Lines bound => !bound.Ids.Any((frameLineIds ??= [.. allTokens.Select(static token => token.LineId),
                .. allLines.Select(static line => line.LineId), .. allMarks.Select(static mark => mark.TargetLine.LineId)]).Contains),
            EffectBinding.Tokens bound => !bound.Ids.Any((frameTokenIds ??= [.. allTokens.Select(static token => token.TokenId),
                .. scene.Lines.SelectMany(static line => line.Content.Tokens).Select(static token => new TokenId(token.Id))]).Contains),
            _ => false,
        };
        List<PreparedImageEffectBinding> imageEffects = [];
        var transientGlows = ImmutableArray.CreateBuilder<PreparedTransientGlow>();
        var transientShadows = ImmutableArray.CreateBuilder<PreparedTransientShadow>();
        Dictionary<(EffectInstanceId, int), PreparedMaterialLayer> materialLayers = [];
        var sourceBindings = _sourceMaterials?.Bindings(scene) ?? [];
        Dictionary<(ImageEffectTarget, PreparedMaterialSlot), PreparedMaterialBinding> materials = sourceBindings.ToDictionary(binding => (binding.Target, binding.Slot));
        foreach (var binding in sourceBindings)
            if (binding.Target is ImageEffectTarget.Token token) styles.TryAdd(token.Target, new());
            else if (binding.Target is ImageEffectTarget.Mark mark) markStyles.TryAdd(mark.Target, new());
        foreach (var active in _instances)
        {
            cancellationToken.ThrowIfCancellationRequested();
            var definition = active.Definition;
            bool outside = OutsideFrame(definition.Binding);
            var tokens = outside ? [] : allTokens.Where(token => scope.ContainsToken(definition.Binding, token)).ToImmutableArray();
            var lines = outside ? [] : allLines.Where(line => scope.ContainsLine(definition.Binding, line)).ToImmutableArray();
            var marks = outside ? [] : allMarks.Where(mark => scope.ContainsMark(definition.Binding, mark)).ToImmutableArray();
            var writableGroups = outside ? [] : sourceGroups.Where(group => scope.ContainsGroup(definition.Binding, group.Target)).ToImmutableArray();
            // 本时刻绑定范围内没有任何目标的纯实例（含宿主直接图）不能写文字或图绑定（越界写入一律拒绝），
            // 纯求值又没有跨帧状态（随机数按流键取值），输出必为空：正式帧与锚点补算都不调用，
            // 也不计入锚点文字调用，避免逐行应用模板时随全曲行数线性放大。
            if (tokens.IsEmpty && lines.IsEmpty && marks.IsEmpty && writableGroups.IsEmpty) continue;
            anchorBudget?.TextCall();
            ImmutableArray<TokenGeometrySample> scopedGeometry;
            if (tokens.IsEmpty) scopedGeometry = [];
            else if (tokens.Length == allTokens.Length && allTokens.Length == scene.TokenGeometries.Length) scopedGeometry = scene.TokenGeometries;
            else
            {
                var targets = new HashSet<TokenFamilyTarget>(tokens.Length);
                foreach (var token in tokens) targets.Add(token.WithRuby);
                scopedGeometry = scene.TokenGeometries.Where(item => targets.Contains(item.WithRuby)).ToImmutableArray();
            }
            ImmutableArray<TextMarkGeometrySample> scopedMarks;
            if (marks.IsEmpty) scopedMarks = [];
            else
            {
                var markSet = new HashSet<TextMarkTarget>(marks.Length);
                foreach (var mark in marks) markSet.Add(mark.Target);
                scopedMarks = scene.MarkGeometries.Where(mark => markSet.Contains(mark.Target)).ToImmutableArray();
            }
            ImmutableArray<LineGeometrySample> scopedLines;
            if (lines.IsEmpty) scopedLines = [];
            else if (lines.Length == allLines.Length && allLines.Length == scene.LineGeometries.Length) scopedLines = scene.LineGeometries;
            else
            {
                var lineSet = new HashSet<LineTarget>(lines.Length);
                foreach (var line in lines) lineSet.Add(line.Target);
                scopedLines = scene.LineGeometries.Where(line => lineSet.Contains(line.Target)).ToImmutableArray();
            }
            V2.TextFrameHostInputs frame = new(timeUs, baseline,
                new() { TokensInBinding = tokens, LinesInBinding = lines, MarksInBinding = marks, Groups = frameGroups },
                scopedGeometry, scopedLines, scopedMarks, sourceGroups, definition.Binding, outputMode, cancellationToken)
            {
                SharedGeometry = sharedGeometry ??= new(() => new(scene.TokenGeometries, scene.LineGeometries, allTokens, cancellationToken)),
                LineLoads = active.Pure is null ? default : PresentationIndex.ProjectLineLoads(timeUs, scope, lines,
                    definition.PackageDefinition!.Contents.LineExitDurationUs, _presentationIndex, synthetic),
            };
            if (active.Pure?.Instance is V2.IPureVisualEffect) visuals?.Remember(definition.Id, scene, frame.Presentations);
            FrameOutput? output = null;
            start = PreviewTimings.Start(timing);
            Invoke(active, "Evaluate", timeUs, diagnostics, () =>
            {
                using (MeasureAuthor(active, "Evaluate"))
                {
                    if (active.HostGraph is not null) output = EvaluateHostDirectGraph(active, frame, writableGroups);
                    else output = EvaluatePure(active, frame, scene, writableGroups, cancellationToken);
                }
            });
            if (timing != null) timing.Evaluate += PreviewTimings.Elapsed(start);
            Invoke(active, "ComposeOutputs", timeUs, diagnostics, () =>
            {
                ValidatePureGraphWrites(definition, output!, graphBudget, cancellationToken);
                foreach (var write in output!.TextWrites)
                {
                    cancellationToken.ThrowIfCancellationRequested();
                    conflicts?.Observe(definition, write);
                    if (write is V2.TextWrite.Transform3D or V2.TextWrite.Camera)
                    {
                        warpBudget.Charge(write);
                        projections.Add(new(definition.Id, definition.RuntimeHash, definition.PackageIdentity, write));
                    }
                    if (write is V2.TextWrite.Replacement replacement && conflicts is not null)
                        visuals?.Replacements.Request(scene, definition, replacement, conflicts.Replacement);
                    if (write is V2.TextWrite.MaterialLayer layer)
                    {
                        graphBudget.ChargeLayer(definition.Id, layer, cancellationToken);
                        materialLayers[(definition.Id, layer.Id)] = PrepareMaterialLayer(definition, layer);
                    }
                    if (write is V2.TextWrite.Glyph { Target: V2.TextTarget.Cluster glyphTarget } glyph)
                    {
                        (glyphFaces ??= ImmutableDictionary.CreateBuilder<V2.TextClusterTarget, V2.GlyphFace>())[glyphTarget.Value] = glyph.Face;
                        partitionOwners[glyph.Target] = active;
                    }
                    if (write is V2.TextWrite.FontFamily { Target: V2.TextTarget.Cluster cluster } font)
                    {
                        (clusterFonts ??= ImmutableDictionary.CreateBuilder<V2.TextClusterTarget, string>())[cluster.Value] = font.FamilyName;
                        partitionOwners[font.Target] = active;
                    }
                    if (write is V2.TextWrite.Opacity { Target: V2.TextTarget.Line or V2.TextTarget.Cluster } opacity)
                    {
                        textOpacities.Add((opacity.Target, opacity.Factor));
                        partitionOwners[opacity.Target] = active;
                    }
                    if (write is V2.TextWrite.Fill or V2.TextWrite.Strokes or V2.TextWrite.MaterialUniform)
                        materialScopes.Observe(active, write, graphBudget, conflicts, cancellationToken);
                }
                ValidatePackageOutput(definition, output!, cancellationToken);
                foreach (var write in output!.TransientGlows) graphBudget.ChargeTransientStyle(write, cancellationToken);
                foreach (var write in output.TransientShadows) graphBudget.ChargeTransientStyle(write, cancellationToken);
                ComposeWarps(active, output!, warpBudget, textWarps);
                foreach (var transform in output!.BaseTransforms)
                {
                    var matrix = transform.LocalMatrix.Compose(baseTransforms.GetValueOrDefault(transform.Target, Affine2.Identity));
                    if (!matrix.TryInverse(out _)) throw new EffectOutputException("InvalidTransform", "跨实例基础字变换不可逆。");
                    baseTransforms[transform.Target] = matrix;
                    partitionOwners[new V2.TextTarget.Base(transform.Target)] = active;
                }
                foreach (var style in output.BaseStyles)
                {
                    baseStyles[style.Target] = baseStyles.TryGetValue(style.Target, out var previousBase) ? previousBase.Then(style.Update) : style.Update;
                    partitionOwners[new V2.TextTarget.Base(style.Target)] = active;
                    foreach (var slot in MaterialSlots(style.Update)) baseMaterialOwners[(style.Target, slot)] = active;
                }
                foreach (var (leaf, update) in output.ClusterStyles)
                {
                    clusterStyles ??= [];
                    clusterOwners ??= [];
                    clusterStyles[leaf] = clusterStyles.TryGetValue(leaf, out var prior) ? prior.Then(update) : update;
                    partitionOwners[new V2.TextTarget.Cluster(leaf)] = active;
                    var owner = new PreparedMaterialOwner.Script(definition.Id, definition.RuntimeHash) { PackageIdentity = definition.PackageIdentity };
                    foreach (var slot in MaterialSlots(update)) clusterOwners[(leaf, slot)] = owner;
                }
                foreach (var transform in output.ClusterTransforms)
                {
                    var matrix = transform.LocalMatrix.Compose(clusterTransforms.GetValueOrDefault(transform.Target, Affine2.Identity));
                    if (!matrix.TryInverse(out _)) throw new EffectOutputException("InvalidTransform", "跨实例字簇变换不可逆。");
                    clusterTransforms[transform.Target] = matrix;
                    partitionOwners[new V2.TextTarget.Cluster(transform.Target)] = active;
                }
                foreach (var style in output!.TokenStyles)
                {
                    styles[style.Target] = styles.TryGetValue(style.Target, out var previous) ? previous.Then(style.Update) : style.Update;
                    styleOwners[style.Target] = active;
                    TrackMaterials(new ImageEffectTarget.Token(style.Target), style.Update,
                        styles[style.Target].ApplyMaterials(baseline.Get(style.Target)), active, materials);
                }
                if (!output.TokenTransforms.IsEmpty)
                {
                    if (tokenGeomLookup is null)
                    {
                        tokenGeomLookup = new Dictionary<TokenFamilyTarget, TokenGeometrySample>(scene.TokenGeometries.Length);
                        foreach (var item in scene.TokenGeometries) tokenGeomLookup[item.WithRuby] = item;
                    }
                    foreach (var transform in output.TokenTransforms)
                    {
                        var local = transform.LocalMatrix.Compose(combined.GetValueOrDefault(transform.Target, Affine2.Identity));
                        if (!local.TryInverse(out _)) throw new EffectOutputException("InvalidTransform", "跨实例变换组合不可逆。");
                        var basis = tokenGeomLookup[transform.Target].FamilyGeometry;
                        _ = (basis with { BaseWorldMatrix = basis.BaseWorldMatrix.Compose(local) }).WorldInkCorners;
                        combined[transform.Target] = local;
                    }
                }
                foreach (var style in output.MarkStyles)
                {
                    markStyles[style.Target] = markStyles.TryGetValue(style.Target, out var previous) ? previous.Then(style.Update) : style.Update;
                    markOwners[style.Target] = active;
                    TrackMaterials(new ImageEffectTarget.Mark(style.Target), style.Update,
                        markStyles[style.Target].ApplyMaterials(baseline.Get(style.Target)), active, materials);
                }
                if (!output.MarkTransforms.IsEmpty)
                {
                    if (markGeomLookup is null)
                    {
                        markGeomLookup = new Dictionary<TextMarkTarget, TextMarkGeometrySample>(scene.MarkGeometries.Length);
                        foreach (var item in scene.MarkGeometries) markGeomLookup[item.Target] = item;
                    }
                    foreach (var transform in output.MarkTransforms)
                    {
                        var local = transform.LocalMatrix.Compose(markTransforms.GetValueOrDefault(transform.Target, Affine2.Identity));
                        if (!local.TryInverse(out _)) throw new EffectOutputException("InvalidTransform", "跨实例标记变换组合不可逆。");
                        var basis = markGeomLookup[transform.Target].Geometry;
                        _ = (basis with { BaseWorldMatrix = basis.BaseWorldMatrix.Compose(local) }).WorldInkCorners;
                        markTransforms[transform.Target] = local;
                    }
                }
                ComposeLines(output.LineTransforms, lineTransforms, scene, ref lineGeomLookup);
                ComposeGroups(output.GroupTransforms, groupTransforms, scene, ref groupGeomLookup);
                foreach (var opacity in output.GroupOpacities)
                {
                    double factor = groupOpacities.GetValueOrDefault(opacity.Target, 1) * opacity.Factor;
                    if (!double.IsFinite(factor)) throw new EffectOutputException("InvalidStyleOpacity", "跨实例组透明度组合溢出。");
                    groupOpacities[opacity.Target] = factor; groupOpacityOwners[opacity.Target] = active;
                }
                if (groupTransforms.Count != 0 && (!output.LineTransforms.IsEmpty || !output.GroupTransforms.IsEmpty))
                    _ = SceneAffineProjection.Apply(scene, [.. lineTransforms.Select(static pair => new LineTransform(pair.Key, pair.Value))],
                        [.. groupTransforms.Select(static pair => new GroupTransform(pair.Key, pair.Value))]);
                imageEffects.AddRange(output.ImageEffects.Select(binding => new PreparedImageEffectBinding(definition.Id, definition.RuntimeHash, binding)
                { PackageIdentity = definition.PackageIdentity }));
                transientGlows.AddRange(output.TransientGlows.Select(write => new PreparedTransientGlow(definition.Id,
                    definition.RuntimeHash, definition.PackageIdentity, write)));
                transientShadows.AddRange(output.TransientShadows.Select(write => new PreparedTransientShadow(definition.Id,
                    definition.RuntimeHash, definition.PackageIdentity, write)));
            });
        }
        materialScopes.Complete(styles, markStyles, baseStyles, baseMaterialOwners, baseline, styleOwners, markOwners, materials, timeUs, diagnostics, cancellationToken);
        // 只在所有实例合并后校验最终 alpha，允许先乘大于 1 再缩小。
        var finalStyles = ImmutableArray.CreateBuilder<TokenFamilyStyle>(styles.Count);
        StaticStyleProjection.Drawing[] projected = styleOwners.Count == 0 ? [] : new StaticStyleProjection.Drawing[styles.Count];
        foreach (var pair in styles)
        {
            if (styleOwners.TryGetValue(pair.Key, out var owner))
                Invoke(owner, "ComposeOutputs", timeUs, diagnostics, () => projected[finalStyles.Count] = StaticStyleProjection.ProjectDrawingStyle(
                    loadedStyles is null ? _sourceStyles[pair.Key.TokenId] : loadedStyles[pair.Key], pair.Value, _sourceMaterials));
            finalStyles.Add(new(pair.Key, pair.Value));
        }
        foreach (var pair in markStyles.Where(pair => markOwners.ContainsKey(pair.Key)))
            Invoke(markOwners[pair.Key], "ComposeOutputs", timeUs, diagnostics, () => StaticStyleProjection.ApplyDrawingStyle(sourceMarkStyles[pair.Key.NodeId], pair.Value, _sourceMaterials));
        foreach (var pair in groupOpacities)
            Invoke(groupOpacityOwners[pair.Key], "ComposeOutputs", timeUs, diagnostics, () =>
            {
                if (pair.Value is < 0 or > 1) throw new EffectOutputException("InvalidStyleOpacity", "最终组透明度必须在 [0,1]，不夹值。");
            });
        if (loadedStyles is null && sessionStyles && _canReuseSessionTokenStyles && !scene.Lines.IsEmpty)
        {
            var reused = ImmutableDictionary.CreateBuilder<TokenFamilyTarget, Core.Projects.LyricStyle>();
            foreach (var line in scene.Lines)
            {
                BindingId binding = new(line.BindingId!);
                foreach (var token in line.Content.Tokens)
                    reused.Add(new(new(token.Id), binding), _sourceStyles[new(token.Id)]);
            }
            loadedStyles = reused.ToImmutable();
        }
        var finalBaseTransforms = baseTransforms.Count == 0
            ? ImmutableArray<V2.BaseTokenTransform>.Empty
            : [.. baseTransforms.Where(static pair => pair.Value != Affine2.Identity).Select(static pair => new V2.BaseTokenTransform(pair.Key, pair.Value))];
        var finalBaseStyles = baseStyles.Count == 0
            ? ImmutableArray<V2.BaseTokenStyle>.Empty
            : [.. baseStyles.Select(static pair => new V2.BaseTokenStyle(pair.Key, pair.Value))];
        var finalClusterTransforms = clusterTransforms.Count == 0
            ? ImmutableArray<V2.TextClusterTransform>.Empty
            : [.. clusterTransforms.Where(static pair => pair.Value != Affine2.Identity).Select(static pair => new V2.TextClusterTransform(pair.Key, pair.Value))];
        var finalWarps = textWarps.Count == 0
            ? ImmutableArray<PreparedTextWarpBinding>.Empty
            : [.. textWarps.Values];
        bool hasPartitions = !finalBaseTransforms.IsEmpty || !finalBaseStyles.IsEmpty || !finalClusterTransforms.IsEmpty;
        bool hasActiveWarps = false;
        foreach (var warp in finalWarps)
            if (warp.HasMapping) { hasActiveWarps = true; break; }

        var prepared = new PreparedRenderFrame(_renderSnapshot, timeUs, outputMode, target, scene,
            [.. combined.Where(static pair => pair.Value != Affine2.Identity).Select(static pair => new TokenFamilyTransform(pair.Key, pair.Value))],
            finalStyles.MoveToImmutable(), diagnostics.Snapshot(),
            [.. markTransforms.Where(static pair => pair.Value != Affine2.Identity).Select(static pair => new TextMarkTransform(pair.Key, pair.Value))],
            [.. markStyles.Select(static pair => new TextMarkStyle(pair.Key, pair.Value))],
            [.. lineTransforms.Where(static pair => pair.Value != Affine2.Identity).Select(static pair => new LineTransform(pair.Key, pair.Value))],
            [.. groupTransforms.Where(static pair => pair.Value != Affine2.Identity).Select(static pair => new GroupTransform(pair.Key, pair.Value))], [.. materials.Values], _sourceMaterials,
            conflicts?.Complete() ?? [],
            loadedSourceStyles: loadedStyles,
            deferDerivedProjections: hasPartitions || hasActiveWarps, projected: projected);
        if (groupOpacities.Count > 0)
            prepared = prepared.WithGroupOpacities([.. groupOpacities.Select(pair => new PreparedGroupOpacity(groupOpacityOwners[pair.Key].Definition.Id,
                groupOpacityOwners[pair.Key].Definition.RuntimeHash, new(pair.Key, pair.Value))
                { PackageIdentity = groupOpacityOwners[pair.Key].Definition.PackageIdentity })]);
        if (transientGlows.Count > 0 || transientShadows.Count > 0)
            prepared = prepared.WithTransientStyles(transientGlows.ToImmutable(), transientShadows.ToImmutable());
        if (materialLayers.Count > 0) prepared = prepared.WithMaterialLayers([.. materialLayers.Values]);
        if (imageEffects.Count > 0)
            prepared = prepared.WithImageEffects([.. imageEffects]);
        try
        {
            if (hasPartitions)
            {
                prepared = prepared.WithTextPartitions(finalBaseTransforms, finalBaseStyles, finalClusterTransforms,
                    ComposeBaseMaterials(prepared, baseStyles, baseMaterialOwners, timeUs, diagnostics, cancellationToken),
                    deferDerivedProjections: hasActiveWarps);
            }
            if (glyphFaces is not null) prepared = prepared.WithGlyphFaces(glyphFaces.ToImmutable());
            if (clusterFonts is not null) prepared = prepared.WithClusterFonts(clusterFonts.ToImmutable());
            if (clusterStyles is not null) prepared = prepared.WithClusterStyles(clusterStyles, clusterOwners!);
            if (textOpacities.Count > 0) prepared = prepared.WithTextOpacities(textOpacities.ToImmutable());
            if (!finalWarps.IsEmpty)
            {
                prepared = prepared.WithTextWarps(finalWarps);
            }
            if (projections.Count > 0)
            {
                try { prepared = prepared.WithProjections(projections.ToImmutable()); }
                catch (PreparedFrameException error)
                {
                    var owner = projections.LastOrDefault(item => item.Write.Target == error.TextTarget) ?? projections[^1];
                    var active = _instances.Single(item => item.Definition.Id == owner.InstanceId);
                    throw Failure(active.Definition, "ComposeOutputs", timeUs, error, diagnostics.Snapshot());
                }
            }
            return prepared;
        }
        catch (PreparedFrameException error) when (error.TextTarget is { } warpTarget && textWarps.ContainsKey(warpTarget))
        {
            var owner = textWarps[warpTarget];
            var active = _instances.Single(item => item.Definition.Id == owner.InstanceId);
            throw Failure(active.Definition, "ComposeOutputs", timeUs, error, diagnostics.Snapshot());
        }
        catch (PreparedFrameException error) when (error.TextTarget is { } partition && partitionOwners.ContainsKey(partition))
        {
            throw Failure(partitionOwners[error.TextTarget!].Definition, "ComposeOutputs", timeUs, error, diagnostics.Snapshot());
        }
    }
    public void Unload()
    {
        _v2AnchorMemo.Clear(); _v2PrepareBudget = new(); _v2CursorCuts.Clear(); _v2CursorCutCount = 0; _v2AnchorBreakpoints = default;
        var owned = _instances.ToArray(); _instances.Clear(); List<Exception> failures = [];
        foreach (var active in owned)
        {
            active.Pure?.Source.Indexes.Invalidate();
            try { active.Module?.Dispose(); }
            catch (Exception error) { failures.Add(Failure(active.Definition, "Dispose", 0, error, Diagnostics.Snapshot())); }
        }
        if (failures.Count > 0)
        {
            var first = (EffectFailureException)failures[0];
            throw new EffectFailureException(first.InstanceId, first.ArtifactHash, "Dispose", 0, "ScriptDisposeFailed",
                new AggregateException("会话实例释放失败。", failures), first.PackageIdentity) { Diagnostic = first.Diagnostic, DiagnosticSnapshot = first.DiagnosticSnapshot ?? Diagnostics.Snapshot() };
        }
    }
    public void Dispose()
    {
        List<Exception> failures = [];
        try { Unload(); } catch (Exception error) { failures.Add(error); }
        try { (_frameGeometry as IDisposable)?.Dispose(); } catch (Exception error) { failures.Add(error); }
        if (!ReferenceEquals(_sourceGeometry, _frameGeometry))
            try { (_sourceGeometry as IDisposable)?.Dispose(); } catch (Exception error) { failures.Add(error); }
        if (failures.Count == 1) ExceptionDispatchInfo.Throw(failures[0]);
        if (failures.Count > 1)
        {
            var aggregate = new AggregateException("会话释放失败。", failures);
            if (failures[0] is EffectFailureException first)
                throw new EffectFailureException(first.InstanceId, first.ArtifactHash, first.Stage, first.TimeUs, first.Code, aggregate, first.PackageIdentity)
                    { Diagnostic = first.Diagnostic };
            throw aggregate;
        }
    }
}
