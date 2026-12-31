using System.Collections.Immutable;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.Rendering.Abstractions;
using MakoKaraGenerator.Scripting.Projection;

namespace MakoKaraGenerator.Scripting.Execution;

internal sealed class FrameSessionFactory
{
    private readonly ImmutableArray<CompiledFrameEffect> _effects;
    private readonly string _fingerprint;
    private readonly Func<ILineGeometryProvider> _geometryFactory;
    private readonly Func<ILineGeometryProvider>? _sourceGeometryFactory;
    private readonly AudioFeatures _audio;
    private readonly VisualOutputBudget _visualBudget;
    private readonly PreparedSourceMaterials? _sourceMaterials;
    private readonly V2RuntimeBudgetOptions _v2Budgets;
    private readonly ProjectMediaFeatureBinding? _mediaBinding;
    public FrameSessionFactory(ImmutableArray<CompiledFrameEffect> effects, string fingerprint,
        Func<ILineGeometryProvider> geometryFactory, AudioFeatures? audio, VisualOutputBudget? visualBudget = null,
        PreparedSourceMaterials? sourceMaterials = null, V2RuntimeBudgetOptions? v2Budgets = null, ProjectMediaFeatureBinding? mediaBinding = null,
        Func<ILineGeometryProvider>? sourceGeometryFactory = null)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(fingerprint); ArgumentNullException.ThrowIfNull(geometryFactory);
        if (effects.IsDefault || effects.IsEmpty && sourceMaterials is null || effects.Any(static item => item is null || !item.Id.IsValid || !HasExecutable(item)
            || item.Parameters is null || item.Binding is null || item.Resources is null || item.Subscription is null
            || (item.Capabilities & ~(EffectCapabilities.Transforms | EffectCapabilities.Style | EffectCapabilities.Overlay | EffectCapabilities.ImageEffects)) != 0)
            || effects.Select(static item => item.Id).Distinct().Count() != effects.Length)
            throw new ArgumentException("帧输入须有唯一有效实例与成功的固定控制器产物或真实直接图声明。", nameof(effects));
        _effects = effects; _fingerprint = fingerprint; _geometryFactory = geometryFactory;
        _sourceGeometryFactory = sourceGeometryFactory;
        _audio = audio ?? AudioFeatures.NotAnalyzed;
        _visualBudget = visualBudget ?? VisualOutputBudget.Default;
        _sourceMaterials = sourceMaterials;
        _mediaBinding = mediaBinding;
        _v2Budgets = v2Budgets ?? V2RuntimeBudgetOptions.Default;
    }
    private static bool HasExecutable(CompiledFrameEffect effect) => effect.PackageDeclaration is EffectGraphDefinition graph
        ? effect.Artifact is null && effect.EntryType is null && effect.PackageDefinition is { } package
            && package.Exports.Any(export => ReferenceEquals(export, graph)) && effect.Capabilities == EffectCapabilities.ImageEffects
        : effect.Artifact is { Succeeded: true } && !string.IsNullOrWhiteSpace(effect.EntryType)
            && effect.PackageDeclaration is null or EffectControllerDefinition;
    public ValueTask<IEvaluatedFrameSource> CreateAsync(ProjectSnapshot snapshot, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(snapshot); cancellationToken.ThrowIfCancellationRequested();
        if (!StringComparer.Ordinal.Equals(ProjectRuntimeEffectInputs.Fingerprint(snapshot), _fingerprint))
            throw new PreparedFrameException("EffectInputsMismatch", "快照效果输入指纹不匹配固定会话。");
        ProjectMediaFeatureAdmission.Validate(snapshot, _effects, _sourceMaterials, _mediaBinding, cancellationToken);
        _sourceMaterials?.ValidateSnapshot(snapshot);
        var timings = PreviewTimings.Current;
        timings?.Lap();
        ILineGeometryProvider? geometry = null, sourceGeometry = null;
        FrameEffectHost? host = null;
        try
        {
            geometry = _geometryFactory() ?? throw new InvalidOperationException("几何后端工厂返回 null。");
            if (_sourceGeometryFactory is not null)
                sourceGeometry = _sourceGeometryFactory() ?? throw new InvalidOperationException("源几何后端工厂返回 null。");
            // 准备帧归属于调用方的原始快照。先固定字幕字簇身份，再据此建立源目录与输出授权。
            var measurement = sourceGeometry ?? geometry;
            var presentation = PreviewProjectionCache.BindPresentation(snapshot,
                TextPresentationCatalog.Measure(snapshot, measurement, cancellationToken));
            var timeline = PreviewProjectionCache.Timeline(presentation, _audio, cancellationToken);
            if (timings != null) timings.Timeline = timings.Lap();
            var content = timeline.Content;
            var project = new HostProjectInputs(content, timeline.Scene,
                new(presentation.Composition.CanvasWidth, presentation.Composition.CanvasHeight), presentation.Composition.OutputDurationUs, _audio);
            var active = ProjectEffectBindingProjection.ResolvePresentations(presentation, _effects);
            var subscriptions = active.Select(effect =>
            {
                cancellationToken.ThrowIfCancellationRequested();
                return PreviewProjectionCache.Subscription(timeline, effect.Binding, effect.Subscription);
            }).ToImmutableArray();
            if (timings != null) timings.Subscriptions = timings.Lap();
            // 歌词排版只进入本会话的几何和求值视图，不能改变上一步已确定的字幕目标。
            var typography = FrameEffectHost.ConfigureTypography(presentation, project.Content, active, subscriptions, cancellationToken);
            var configured = PreviewProjectionCache.WithTypography(presentation, measurement, typography, cancellationToken);
            bool shared = ReferenceEquals(geometry, sourceGeometry);
            if (!_effects.IsEmpty || shared) geometry = new FixedInputGeometryProvider(configured, geometry);
            if (shared) sourceGeometry = geometry;
            else if (sourceGeometry is not null) sourceGeometry = new FixedInputGeometryProvider(configured, sourceGeometry);

            host = new(configured, project, geometry, new FrameEffectPlan(_effects, active, snapshot), subscriptions, _visualBudget, _sourceMaterials, timeline, _mediaBinding,
                sourceGeometry, cancellationToken)
            { V2Budgets = _v2Budgets };
            host.Load(cancellationToken);
            if (timings != null) timings.Load = timings.Lap();
            return ValueTask.FromResult<IEvaluatedFrameSource>(new FrameSession(host));
        }
        catch
        {
            if (host is not null)
            {
                try { host.Dispose(); } catch { /* 不覆盖原始初始化失败。 */ }
            }
            else
            {
                try { (geometry as IDisposable)?.Dispose(); } catch { /* 仍需释放源几何。 */ }
                if (!ReferenceEquals(sourceGeometry, geometry))
                    try { (sourceGeometry as IDisposable)?.Dispose(); } catch { /* 不覆盖原始初始化失败。 */ }
            }
            throw;
        }
    }
}
