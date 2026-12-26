using System.Collections.Immutable;

namespace MakoKaraGenerator.Scripting.V2;

/// <summary>宿主从已验证包清单适配的发射器上限，不向作者提供新的准入入口。</summary>
internal sealed record ParticleEmitterDeclaration(EmitterId Id, string Kind, long MaxLifetimeUs);

/// <summary>当前 controller 已声明的 canvas 输出及其独立能力。</summary>
internal sealed record CanvasOutputDeclaration(OutputId Id, ImmutableArray<string> Requires);

/// <summary>Declare 后、发布固定结果前的第二次声明校验；不能以构造器检查代替。</summary>
internal static class PreparedEffectDeclaration
{
    internal static void Validate(PreparedEffect prepared, DeclareContext source, ImmutableArray<string> capabilities,
        ImmutableArray<ParticleEmitterDeclaration> emitters, ImmutableArray<CanvasOutputDeclaration> outputs,
        CancellationToken token = default)
    {
        token.ThrowIfCancellationRequested(); ArgumentNullException.ThrowIfNull(prepared); ArgumentNullException.ThrowIfNull(source);
        if (!source.InstanceId.IsValid || capabilities.IsDefault || emitters.IsDefault || outputs.IsDefault
            || capabilities.Any(string.IsNullOrWhiteSpace) || capabilities.Distinct(StringComparer.Ordinal).Count() != capabilities.Length
            || prepared.Particles is null || prepared.GeometrySampling is null || prepared.VisualOutputs.IsDefault || prepared.GlowSlots.IsDefault)
            throw Invalid("固定输入、准备结果或包声明无效。");
        if (emitters.Length > ParticleLimits.MaximumEmitters) throw Budget();
        var packageCapabilities = capabilities.ToImmutableHashSet(StringComparer.Ordinal);
        if (!source.DeclaredGlows.IsEmpty) RequirePackage(CapabilityNames.StyleGlowTransient);
        HashSet<string> glowSlotIds = new(StringComparer.Ordinal);
        foreach (var slot in prepared.GlowSlots)
        {
            token.ThrowIfCancellationRequested();
            if (slot is null || slot.Owner != source.InstanceId || string.IsNullOrWhiteSpace(slot.Id)
                || !double.IsFinite(slot.MaxBlurPx) || slot.MaxBlurPx < 0 || !double.IsFinite(slot.MaxSpreadPx) || slot.MaxSpreadPx < 0
                || !glowSlotIds.Add(slot.Id) || source.DeclaredGlows.GetValueOrDefault(slot.Id) != slot)
                throw new EffectOutputException("InvalidGlowSlot", "辉光槽需要唯一名称、所属当前实例和固定的有限非负外扩范围。");
        }
        Dictionary<EmitterId, ParticleEmitterDeclaration> manifest = [];
        foreach (var emitter in emitters)
        {
            token.ThrowIfCancellationRequested();
            if (emitter is null || !emitter.Id.IsValid || emitter.Kind is not ("cursor" or "burst")
                || emitter.MaxLifetimeUs is <= 0 or > ParticleLimits.MaximumLifetimeUs || !manifest.TryAdd(emitter.Id, emitter))
                throw Invalid("发射器清单必须具有唯一身份、明确种类与合法最大寿命。");
            RequirePackage(emitter.Kind == "cursor" ? CapabilityNames.ParticlesContinuous : CapabilityNames.ParticlesBurst);
        }
        Dictionary<OutputId, CanvasOutputDeclaration> canvas = [];
        foreach (var output in outputs)
        {
            token.ThrowIfCancellationRequested();
            if (output is null || !output.Id.IsValid || output.Requires.IsDefault || output.Requires.Any(string.IsNullOrWhiteSpace)
                || output.Requires.Distinct(StringComparer.Ordinal).Count() != output.Requires.Length || !canvas.TryAdd(output.Id, output))
                throw Invalid("画布输出必须是唯一的固定声明。");
            foreach (string capability in output.Requires) RequirePackage(capability);
        }

        var schedule = prepared.Particles;
        if (schedule.Continuous.IsDefault || schedule.Bursts.IsDefault || schedule.Rhythm.IsDefault) throw Invalid("发射计划不能使用 default 集合。");
        if ((long)schedule.Continuous.Length + schedule.Bursts.Length + schedule.Rhythm.Length > ParticleLimits.MaximumEmitters) throw Budget();
        HashSet<EmitterId> planned = []; Dictionary<EmitterId, (OverlayLayer Layer, ParticleRenderMode Rendering)> renderPolicies = [];
        long rateElements = 0, burstRows = 0;
        foreach (var plan in schedule.Continuous)
        {
            token.ThrowIfCancellationRequested();
            if (plan is null || plan.Rate is null || plan.Bridge is null || !Enum.IsDefined(plan.AnchorMode)
                || !Enum.IsDefined(plan.Bridge.Mode) || plan.Bridge.Curve is null || plan.Bridge.DurationUs < 0 || plan.Bridge.GapLimitUs < 0
                || plan.Bridge.Mode == TransitionMode.Bridge && plan.Bridge.DurationUs == 0
                || plan.Rate.Segments.IsDefault || plan.Rate.EnabledRanges.IsDefault)
                throw Invalid("连续计划的速率轨、锚点或桥接策略无效。");
            var declaration = RequireEmitter(plan.Id, "cursor", CapabilityNames.ParticlesContinuous);
            if (!plan.ValidSource) throw Invalid("连续发射源、附着策略和运动空间不兼容。");
            if (plan.Source is { } geometry)
            {
                RequireOutput(new(plan.Id.Value), CapabilityNames.ParticlesSourcesV2);
                if (plan.Space != ParticleSpace.Canvas || plan.Attachment != Attachment.DetachAtBirth)
                    RequireOutput(new(plan.Id.Value), CapabilityNames.ParticlesAttachment);
                if (geometry.IsGlyph)
                    RequirePackage(geometry.Kind == EmitterSourceKind.SweepInk ? CapabilityNames.SweepInk : CapabilityNames.GeometryOutline);
            }
            ValidateParticle(plan.Particle, declaration);
            RequireRenderCapability(plan.Id, plan.Particle);
            rateElements += (long)plan.Rate.Segments.Length + plan.Rate.EnabledRanges.Length;
            if (rateElements > ParticleLimits.MaximumRateElements) throw Budget();
            long previous = -1;
            foreach (var segment in plan.Rate.Segments)
            {
                token.ThrowIfCancellationRequested();
                if (segment is null || !segment.Range.IsValid || segment.Range.StartUs < previous
                    || !double.IsFinite(segment.StartPerSecond) || segment.StartPerSecond < 0
                    || !double.IsFinite(segment.EndPerSecond) || segment.EndPerSecond < 0)
                    throw new EffectOutputException("InvalidParticleRate", "速率段必须有效、有序、互不重叠且有限非负。");
                previous = segment.Range.EndUs;
            }
            ValidateRanges(plan.Rate.EnabledRanges, token);
        }
        foreach (var plan in schedule.Bursts)
        {
            token.ThrowIfCancellationRequested();
            if (plan is null || plan.Selector is null || plan.Rows.IsDefault) throw Invalid("Burst 计划必须具有真实 selector 与明确行集合。");
            var declaration = RequireEmitter(plan.Id, "burst", CapabilityNames.ParticlesBurst);
            burstRows += plan.Rows.Length; if (burstRows > ParticleLimits.MaximumBurstRows) throw Budget();
            HashSet<EventId> eventIds = [];
            foreach (var row in plan.Rows)
            {
                token.ThrowIfCancellationRequested();
                if (row is null || !row.EventId.IsValid || row.Count < 0 || row.Anchor is null || !row.Anchor.IsValid || !eventIds.Add(row.EventId)
                    || source.Timeline.Ordinal(plan.Selector, row.EventId) is null)
                    throw Invalid("Burst 行需要属于本 selector 的真实唯一事件、非负数量与有效锚点。");
                ValidateParticle(row.Particle, declaration); RequireRenderCapability(plan.Id, row.Particle);
            }
        }

        foreach (var plan in schedule.Rhythm)
        {
            token.ThrowIfCancellationRequested();
            if (plan?.Source is not { IsRhythm: true }) throw Invalid("节奏发射计划需要 AudioBeat 或 AudioOnset。");
            var declaration = RequireEmitter(plan.Id, "burst", CapabilityNames.ParticlesBurst);
            RequirePackage(CapabilityNames.AudioRhythm);
            RequireOutput(new(plan.Id.Value), CapabilityNames.ParticlesSourcesV2);
            ValidateParticle(plan.Particle, declaration);
            RequireRenderCapability(plan.Id, plan.Particle);
        }

        HashSet<OutputId> visualIds = [];
        foreach (var output in prepared.VisualOutputs)
        {
            token.ThrowIfCancellationRequested();
            if (!IsValidVisualDeclaration(output)
                || !visualIds.Add(output.Id) || manifest.ContainsKey(new EmitterId(output.Id.Value)))
                throw new EffectOutputException("InvalidVisualDeclaration", "晚期输出需有唯一身份、明确类型和层，不能占用发射器保留身份。");
            RequireOutput(output.Id, VisualCapability(output.Primitive));
            if (output.IsExtended) RequireOutput(output.Id, CapabilityNames.VisualsLayersExtended);
            if (output.Texture is { } texture && !source.Resources.Contains(texture))
                throw new EffectOutputException("InvalidSpriteResource", "网格贴图不属于本实例固定包修订。");
            if (ResourceCapability(output.Resource) is { } resourceCapability) RequireOutput(output.Id, resourceCapability);
        }
        var sampling = prepared.GeometrySampling;
        if (!Enum.IsDefined(sampling.Mode) || sampling.ContinuousRanges.IsDefault || sampling.DiscontinuitiesUs.IsDefault)
            throw Invalid("最终几何采样策略无效。");
        if ((long)sampling.ContinuousRanges.Length + sampling.DiscontinuitiesUs.Length > ParticleLimits.MaximumSourceIntervals) throw Budget();
        ValidateRanges(sampling.ContinuousRanges, token);
        long previousTime = -1;
        foreach (long time in sampling.DiscontinuitiesUs)
        {
            token.ThrowIfCancellationRequested();
            if (time < 0 || time <= previousTime) throw Invalid("几何断点必须非负且严格递增。");
            previousTime = time;
        }
        token.ThrowIfCancellationRequested();

        void RequirePackage(string capability)
        {
            if (!packageCapabilities.Contains(capability))
                throw new EffectOutputException("UndeclaredCapability", "包未声明能力：" + capability);
        }
        void RequireOutput(OutputId id, string capability)
        {
            RequirePackage(capability);
            if (!canvas.TryGetValue(id, out var output) || !output.Requires.Contains(capability, StringComparer.Ordinal))
                throw new EffectOutputException("UndeclaredPackageOutput", "当前 controller 未声明具名 canvas 输出及其能力：" + id.Value);
        }
        ParticleEmitterDeclaration RequireEmitter(EmitterId id, string kind, string capability)
        {
            if (!id.IsValid || !planned.Add(id) || !manifest.TryGetValue(id, out var declaration) || declaration.Kind != kind)
                throw new EffectOutputException("UndeclaredEmitter", "发射计划需要唯一且与包清单种类一致的发射器身份。");
            RequireOutput(new OutputId(id.Value), capability); return declaration;
        }
        void RequireRenderCapability(EmitterId id, ParticleSpec particle)
        {
            var policy = (particle.Layer, particle.Rendering);
            if (renderPolicies.TryGetValue(id, out var previous) && previous != policy)
                throw new EffectOutputException("ParticleEmitterRenderPolicyMismatch", "同一发射器必须固定图层与自动／Custom 绘制策略。");
            renderPolicies[id] = policy;
            if (particle.Rendering == ParticleRenderMode.Dots) RequireOutput(new OutputId(id.Value), CapabilityNames.VisualsDots);
        }
    }

    private static void ValidateParticle(ParticleSpec? particle, ParticleEmitterDeclaration declaration)
    {
        if (particle is null) throw Invalid("发射计划必须具有封闭粒子描述。");
        particle.Validate();
        if (particle.LifetimeUs > declaration.MaxLifetimeUs)
            throw new EffectOutputException("ParticleLifetimeExceeded", "实际粒子寿命超过包发射器声明。");
    }
    private static void ValidateRanges(ImmutableArray<TimeRange> ranges, CancellationToken token)
    {
        long previous = -1;
        foreach (var range in ranges)
        {
            token.ThrowIfCancellationRequested();
            if (!range.IsValid || range.StartUs < previous) throw Invalid("时间窗必须有效、有序且互不重叠。");
            previous = range.EndUs;
        }
    }
    internal static string VisualCapability(VisualPrimitiveKind kind) => kind switch
    {
        VisualPrimitiveKind.Dots => CapabilityNames.VisualsDots, VisualPrimitiveKind.Segments => CapabilityNames.VisualsSegments,
        VisualPrimitiveKind.Trails => CapabilityNames.VisualsTrails, VisualPrimitiveKind.Sprites => CapabilityNames.VisualsSprites,
        VisualPrimitiveKind.Paths => CapabilityNames.VisualsPaths,
        VisualPrimitiveKind.DynamicPath => CapabilityNames.VisualsDynamicPath,
        VisualPrimitiveKind.Mesh2D => CapabilityNames.VisualsMesh2D,
        VisualPrimitiveKind.Ribbon => CapabilityNames.VisualsRibbon,
        VisualPrimitiveKind.Polyline => CapabilityNames.VisualsPolyline,
        VisualPrimitiveKind.Instances => CapabilityNames.VisualsInstances,
        VisualPrimitiveKind.TextSurface => CapabilityNames.VisualsTextSurface,
        _ => throw new EffectOutputException("InvalidVisualDeclaration", "未知晚期图元种类。"),
    };
    internal static string? ResourceCapability(VisualResourceKind kind) => kind switch
    {
        VisualResourceKind.None => null,
        VisualResourceKind.SvgVector => CapabilityNames.SvgVector,
        VisualResourceKind.SvgAtlas => CapabilityNames.SvgAtlas,
        _ => throw new EffectOutputException("InvalidVisualDeclaration", "未知晚期资源种类。"),
    };
    internal static bool IsValidVisualDeclaration(VisualOutputDeclaration? output)
        => output is not null && output.Id.IsValid && Enum.IsDefined(output.Primitive) && Enum.IsDefined(output.Layer)
            && output.ValidPlacement && Enum.IsDefined(output.Resource) && (output.Primitive switch
            {
                VisualPrimitiveKind.TextSurface => output.Resource == VisualResourceKind.None
                    && output.Placement is VisualLayer.AboveText or VisualLayer.BehindText,
                VisualPrimitiveKind.Paths => output.Resource == VisualResourceKind.SvgVector,
                VisualPrimitiveKind.Sprites => output.Resource is VisualResourceKind.None or VisualResourceKind.SvgAtlas,
                _ => output.Resource == VisualResourceKind.None,
            });
    private static EffectOutputException Invalid(string message) => new("InvalidParticleDeclaration", message);
    private static EffectOutputException Budget() => new("ParticlePrepareBudgetExceeded", "声明超过发射器、速率段、启用窗或 Burst 行的固定预算。");
}
