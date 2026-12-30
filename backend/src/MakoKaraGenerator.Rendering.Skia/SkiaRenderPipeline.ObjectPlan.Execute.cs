using System.Collections.Immutable;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Scripting;
using SkiaSharp;

namespace MakoKaraGenerator.Rendering.Skia;

public sealed partial class SkiaRenderPipeline
{
    /// <summary>一次图场景绘制内各对象共用的输入与收集器。</summary>
    private sealed class ImageSceneRun(RenderRequest request, ImageSurfaceBudgetFrame resources, SceneBackdropFrame? backdrop,
        SKSurface sceneSurface, RenderFramePlan plan)
    {
        internal RenderRequest Request { get; } = request;
        internal ImageSurfaceBudgetFrame Resources { get; } = resources;
        /// <summary>前缀调度的下层帧；遗留调度为 null。</summary>
        internal SceneBackdropFrame? Backdrop { get; } = backdrop;
        /// <summary>最终画面所在的表面；对象画到别处（组隔离的临时表面）时原样绘制要记入捕获账。</summary>
        internal SKSurface SceneSurface { get; } = sceneSurface;
        internal RenderFramePlan Plan { get; } = plan;
        internal HashSet<PreparedImageEffectBinding> Consumed { get; } = [];
        internal HashSet<ObjectMaterialBinding> MaterialConsumed { get; } = [];
        internal ImmutableArray<RenderImageEffectDiagnostic>.Builder Diagnostics { get; } = ImmutableArray.CreateBuilder<RenderImageEffectDiagnostic>();
        internal ImmutableArray<RenderMaterialDiagnostic>.Builder MaterialWarnings { get; } = ImmutableArray.CreateBuilder<RenderMaterialDiagnostic>();
    }

    /// <summary>画一个对象：没有图、材质且不在组合导出中时原样绘制，否则先建计划再执行。</summary>
    private void DrawObjectCore(ImageSceneRun run, SKSurface main, SceneDrawItem item, ImageObjectState? export = null, SceneCompositionPrefix? outsidePrefix = null)
    {
        var request = run.Request;
        request.CancellationToken.ThrowIfCancellationRequested();
        var (bindings, materials) = run.Plan.Objects[item];
        var middle = run.Plan.Objects[item].Visuals?.Middle;
        var layers = run.Plan.Objects[item].Layers;
        var replacements = run.Plan.Objects[item].Replacements;
        if (bindings.Length == 0 && materials.Length == 0 && layers.Length == 0 && export is null
            && middle is not { Count: > 0 } && replacements is null) { DrawOriginalObject(run, main, item); return; }
        run.Consumed.UnionWith(bindings); run.MaterialConsumed.UnionWith(materials);
        ObjectOwnerCell owner = new(bindings.Length > 0 ? new(bindings[0]) : materials.Length > 0
            ? new(materials[0].Owner, "RenderMaterials", materials[0].TextTarget) : layers.Length > 0
            ? new(layers[0].Owner, "RenderMaterials", layers[0].Write.Target) : export?.CompositionOwner
            ?? replacements?.Entries[0].Owner ?? VisualOwner(request, middle![0]));
        try
        {
            var plan = BuildObjectPlan(run, item, bindings, materials, export, owner);
            owner.Value = plan.ExecutionOwner;
            if (replacements is not null)
            {
                plan = IncludeReplacementBounds(run, plan, replacements, export);
                run.Resources.ReplacedUnits = replacements.Mask;
            }
            ExecuteObjectPlan(run, main, plan, export, outsidePrefix, owner);
        }
        catch (OperationCanceledException) { throw; }
        catch (EffectFailureException) { throw; }
        catch (SourceMaterialFailureException) { throw; }
        catch (Exception error)
        {
            string code = error switch { PreparedFrameException e => e.Code, ImageGraphException e => e.Code,
                ImageSurfaceBudgetException e => e.Code, EffectPackageException e => e.Code, ShaderProgramException e => e.Code,
                EffectOutputException e => e.Code,
                _ => "SceneImageCompositionFailed" };
            throw SceneOwnerFailure(owner.Value, owner.Value.Stage, request.TimeUs, code, error);
        }
        finally { run.Resources.ReplacedUnits = null; }
    }

    private void DrawOriginalObject(ImageSceneRun run, SKSurface main, SceneDrawItem item)
    {
        var request = run.Request; var resources = run.Resources;
        var output = request.ResolveTarget();
        CapturePaint? paint = ReferenceEquals(main, run.SceneSurface) ? null : new(GraphInputSource.TargetColor,
            new(true, true, true, false, SceneCaptureRegion.FillAndStroke), null, resources, checked((long)output.PixelWidth * output.PixelHeight * 8));
        DrawSceneTextObject(main.Canvas, request, item, paint, resources);
    }

    /// <summary>照计划分配、捕获、执行并合成一个对象；不再做任何「画什么、多大、什么顺序」的决定。</summary>
    private void ExecuteObjectPlan(ImageSceneRun run, SKSurface main, ObjectRenderPlan plan, ImageObjectState? export,
        SceneCompositionPrefix? outsidePrefix, ObjectOwnerCell owner, Action<SkiaGraphSurface, double>? capture = null)
    {
        var request = run.Request; var resources = run.Resources; var item = plan.Item; var bounds = plan.WorkBounds;
        using var state = new ImageObjectState(bounds, _surfaceBudget.Limits, resources)
        {
            ScopeBudget = export?.ScopeBudget, Backdrop = run.Backdrop, OutsidePrefix = outsidePrefix, TargetRegion = plan.TargetRegion,
            GraphTargets = plan.GraphTargets, Assembly = plan.Assembly,
        };
        // Prefix scheduling exports C/E and resolves Below lazily per owner.
        // Legacy scheduling retains its real destination snapshot.
        using var capturedBelow = plan.Below == ObjectBelowSource.DestinationSnapshot ? SnapshotSceneBelow(main, request, bounds, state) : null;
        var below = capturedBelow;
        using var baseGlowPartition = CreateSharedGlowPartition(request, plan, state, SceneColorPart.BaseGlow);
        using var rubyGlowPartition = CreateSharedGlowPartition(request, plan, state, SceneColorPart.RubyGlow);
        bool opacityKnown = false;
        var replacements = capture is null ? run.Plan.Objects[item].Replacements : null;
        if (replacements is not null) { state.Changed = true; state.Opacity = 1; }
        // 先处理整行／标记自身部件（保持层准入序），再按独立元素族流式执行「部件捕获／材质 → 该元素族图执行并立即释放旧层」，
        // 最后执行整行／标记级图；避免把所有元素族的原始部件同时留在内存里。
        // Parts 保持成员捕获顺序，投影只改变 Order。按成员连续消费，避免为每个字重扫整行。
        int partIndex = 0;
        AddMemberParts(plan.Target);
        // 同一部件按成员源序连续写入。每批完成后即可合并普通图层，释放逐字产物。
        int pendingMembers = 0;
        int batchSize = Math.Max(1, state.Budget.MaximumSurfaces / (2 * ColorPartOrder.Length));
        int stride = plan.TokenTargets.Length + 1;
        bool canCompact = plan.TokenTargets.Length > batchSize && InCompositionOrder(plan.Parts, stride);
        bool needsHistory = plan.Graphs.Any(step => step.Binding.Binding.Target == plan.Target);
        int graphIndex = 0;
        foreach (var token in plan.TokenTargets)
        {
            if (graphIndex < plan.Graphs.Length && plan.Graphs[graphIndex].Binding.Binding.Target == token)
                owner.Value = new(plan.Graphs[graphIndex].Binding);
            else
                for (int i = partIndex; i < plan.Parts.Length && plan.Parts[i].Member == token; i++)
                {
                    var step = plan.Parts[i];
                    if (step.Kind != ObjectPartKind.Material || step.Material is not { } material) continue;
                    owner.Value = new(material.Owner, "RenderMaterials", material.TextTarget);
                    break;
                }
            AddMemberParts(token);
            while (graphIndex < plan.Graphs.Length && plan.Graphs[graphIndex].Binding.Binding.Target == token)
                ApplyGraph(plan.Graphs[graphIndex++]);
            if (canCompact && ++pendingMembers == batchSize)
            {
                CompactCompletedLayers(request, state, stride, needsHistory);
                pendingMembers = 0;
            }
        }
        if (partIndex != plan.Parts.Length)
            throw new PreparedFrameException("SceneColorPartFrameMismatch", "部件捕获顺序与本帧的成员顺序不匹配。");
        state.AuthorGraphs.Clear();
        state.Backgrounds.Dispose();

        // 子元素全部完成后，再把真实产物交给整行／标记级图；目标内保留工程实例顺序。
        while (graphIndex < plan.Graphs.Length) ApplyGraph(plan.Graphs[graphIndex++]);

        void ApplyGraph(ObjectGraphStep graph)
        {
            owner.Value = new(graph.Binding);
            state.ScopeBudget?.Result();
            ApplyImageObjectBinding(request, graph.Binding, graph.Program, state, below, run.Diagnostics);
        }
        if (capture is not null)
        {
            // 只读表面到此为止。保持透明底，在任意文字间插层和父组合成之前交给调用方。
            if (state.Layers.Any(layer => !ReferenceEquals(layer.Surface, state.Empty)))
            {
                using var upstream = AssembleImageLayers(request, state, state.Layers, null);
                capture(upstream, opacityKnown ? state.Opacity : 1);
            }
            return;
        }
        // 整行图已消费逐成员来源，父组只按部件读取。插在描边和填充间的视觉层始终独立。
        if (plan.ClosedExport && !plan.TokenTargets.IsEmpty)
            CompactCompletedLayers(request, state, stride, needsHistory: false);
        if (run.Plan.Objects[item].Visuals?.Middle is { Count: > 0 } middle)
        {
            // Order is stable. The inserted layer follows the final base stroke at this
            // ordinal, below BaseFill and ruby. A graph-fused layer keeps its highest slot.
            int stroke = Array.IndexOf(ColorPartOrder, SceneColorPart.BaseFill) * (plan.TokenTargets.Length + 1) - 1;
            state.SetLayerBudget(checked(state.Layers.Count + 1));
            var surface = state.Own(RasterVisuals(request, state, middle));
            state.Layers.Add(new(stroke, [], surface, [], null, VisualOwner(request, middle[0])));
            state.Changed = true;
        }
        if (!state.Changed && !plan.ClosedExport) { DrawOriginalObject(run, main, item); return; }
        if (plan.ClosedExport)
        {
            state.SetLayerBudget(state.Layers.Count);
            ExportClosedImageObject(request, state, export!);
            return;
        }

        using var processed = AssembleImageLayers(request, state, state.Layers, below!);
        if (state.Opacity >= 1d)
        {
            DrawGraphSurface(main.Canvas, processed, SKBlendMode.Src);
            return;
        }
        using var final = ApplyImageObjectOpacity(request, state, processed, below!);
        DrawGraphSurface(main.Canvas, final, SKBlendMode.Src);

        void AddMemberParts(ImageEffectTarget member)
        {
            // 填充拆侧的两步相邻（未唱在前）：两侧捕获记到同一个探针上，按过渡带画过就在已唱一侧之后合并（P3 设计 §10.2）。
            WipeBandProbe? sides = null;
            GraphRect? memberBounds = null;
            int strokeStart = -1;
            while (partIndex < plan.Parts.Length && plan.Parts[partIndex].Member == member)
            {
                var step = plan.Parts[partIndex++];
                if (step.Slice is { } slice && resources.CaptureCluster is { } captureTarget
                    && !slice.Units.Contains((captureTarget.RubyId?.Value, captureTarget.UnitIndex))) continue;
                var previousSlice = resources.MaterialSlice;
                resources.MaterialSlice = step.Slice;
                try { DrawStep(step); }
                finally { resources.MaterialSlice = previousSlice; }
            }
            if (replacements is not null) AddReplacementLayers(run, plan, state, member, owner, replacements);

            void DrawStep(ObjectPartStep step)
            {
                // 材质只处理字身。装饰在两态材质合并的前后各捕获一次，避免覆盖图吞掉装饰或让扫字羽化重复叠色。
                bool behind = false, above = false;
                if (step.Part == SceneColorPart.BaseFill && step.SlotHasMaterial
                    && request.PreparedFrame is { GlyphFaces.IsEmpty: false } frame)
                {
                    foreach (var (key, face) in frame.GlyphFaces)
                    {
                        if (face.Layers.IsEmpty || step.Slice is { } slice && !slice.Units.Contains((null, key.UnitIndex))) continue;
                        bool included = member switch
                        {
                            ImageEffectTarget.Token t => t.Target.BindingId == key.BindingId && t.Target.TokenId == key.TokenId,
                            ImageEffectTarget.Line l => l.Target.BindingId == key.BindingId && !plan.ExcludedTokens.Contains(key.TokenId.Value),
                            _ => false,
                        };
                        if (!included) continue;
                        foreach (var layer in face.Layers)
                            if (layer.IsAbove) above = true;
                            else behind = true;
                        if (behind && above) break;
                    }
                }
                if (behind && step.Sung != true)
                    AddOriginal(step with { Sung = null }, null, ref memberBounds, GlyphPass.Behind);
                if (step.Range is { First: > 0 } && step.Kind != ObjectPartKind.KnownEmpty && strokeStart < 0)
                    strokeStart = state.Layers.Count;
                var band = step.Sung switch { false => sides = new(), true => sides, null => null };
                switch (step.Kind)
                {
                    case ObjectPartKind.Material: AddMaterial(step, band, ref memberBounds); break;
                    case ObjectPartKind.KnownEmpty: AddEmpty(step, band, ref memberBounds); break;
                    default: AddOriginal(step, band, ref memberBounds, behind || above ? GlyphPass.Body : GlyphPass.All); break;
                }
                if (step.Kind != ObjectPartKind.KnownEmpty && !step.Layers.IsEmpty)
                    ApplyMaterialLayers(run, plan, state, step, owner, below, band, memberBounds ?? bounds);
                if (step.Sung == false) return;
                if (step.Sung == true && sides?.Seen == true) MergeWipeSides(request, plan, state, step);
                sides = null;
                if (above) AddOriginal(step with { Sung = null }, null, ref memberBounds, GlyphPass.Above);
                if (step.Range is { First: 0 } && strokeStart >= 0)
                {
                    MergeStrokeRings(request, state, strokeStart);
                    strokeStart = -1;
                }
            }
        }

        void AddMaterial(ObjectPartStep step, WipeBandProbe? band, ref GraphRect? memberBounds)
        {
            var binding = step.Material!;
            owner.Value = new(binding.Owner, "RenderMaterials", binding.TextTarget);
            // Admit the actual additional source layer before any material input is captured.
            state.SetLayerBudget(checked(state.Layers.Count + 1));
            state.ReserveMaterialResult();
            // 仅收紧最终材质产物的像素存储，输入捕获、着色器坐标与采样仍保持完整对象工作框语义。
            var outputBounds = TightObjectRegions
                ? (memberBounds ??= MemberOriginalCaptureBounds(request, plan, step.Member, resources))
                : (GraphRect?)null;
            var executed = ExecuteObjectMaterial(request, binding, step.MaterialProgram!, step.Part, step.Sung, state, below, band, outputBounds);
            if (executed is null)
            {
                state.ReleaseMaterialResult();
                // 本扫字侧未绘制任何字形像素：直接复用共享空层，跳过整个作者材质图与覆盖合成。
                state.Empty ??= state.Own(RasterSceneSurface(request, EmptySurfaceBounds(request, bounds), state.Budget, ShaderSurfaceKind.Color, resources,
                    "CaptureSceneColorPart", static (_, _, _) => { }));
                state.Layers.Add(new(step.Order, [new(step.Member, step.Part)], state.Empty, [], null, null));
                return;
            }
            var result = state.OwnMaterialResult(executed);
            foreach (var diagnostic in result.Diagnostics)
                run.MaterialWarnings.Add(new(binding.Owner, binding.Material.Handle, diagnostic.InputId, diagnostic.Reason));
            SetOpacity(MaterialCommonOpacity(request, step.Member));
            state.Layers.Add(new(step.Order, [new(step.Member, step.Part)], result.Output, [result], step.MaterialProgram!.Graph, owner.Value));
            state.Changed = true;
        }
        bool AddOriginal(ObjectPartStep step, WipeBandProbe? band, ref GraphRect? memberBounds, GlyphPass glyphs = GlyphPass.All)
        {
            // Empty parts are still real source layers; admission must precede capture.
            state.SetLayerBudget(checked(state.Layers.Count + 1));
            // 检查关闭时不为共享空表面同步读回：未发起任何部件绘制即可证明仍是初始透明；
            // 其余按非空保留独立表面，像素不变，只可能比开启时多占表面账。
            var probe = _graphPixelChecks && capture is null && replacements is null ? null : new CaptureDrawProbe();
            var captureBounds = memberBounds ??= MemberOriginalCaptureBounds(request, plan, step.Member, resources);
            // 辉光按配方确定归属，其余部件按成员分区；存在多成员共享辉光时由整行共享辉光按精确分解拆分。
            var glowPartition = step.Kind == ObjectPartKind.Original
                ? step.Part switch
                {
                    SceneColorPart.BaseGlow => baseGlowPartition,
                    SceneColorPart.RubyGlow => rubyGlowPartition,
                    _ => null,
                }
                : null;
            var captured = glowPartition is not null
                ? glowPartition.Take(step, captureBounds, probe)
                : CaptureColorPart(request, CaptureTarget(step.Member), step.Part, captureBounds, state.Budget, resources,
                    step.GlowExclusions ?? (step.Member == plan.Target ? plan.ExcludedTokens : null), step.Sung, probe, band, step.Range, glyphs: glyphs);
            state.Own(captured);
            SetOpacity(captured.QuantizedOpacity);
            var surface = captured.Surface;
            bool empty = CapturePaint.IsRuby(step.Part) && item.Line?.Content.RubyAnnotations.IsEmpty == true;
            if (!empty && probe is null)
            {
                empty = IsEmptyOriginalSurface(surface, request.CancellationToken);
            }
            else
            {
                empty |= probe?.Drew == false;
                request.CancellationToken.ThrowIfCancellationRequested();
            }
            if (empty)
            {
                if (state.Empty is null) state.Empty = surface;
                else { state.Release(captured); surface = state.Empty; }
            }
            state.Layers.Add(new(step.Order, [new(step.Member, step.Part)], surface, [], null, null));
            return empty;
        }
        void AddEmpty(ObjectPartStep step, WipeBandProbe? band, ref GraphRect? memberBounds)
        {
            // 检查模式按原样部件捕获（表面与读回同原来）并核对判空条件没有漏掉样式来源；注音材质同样不执行。
            if (_graphPixelChecks && capture is null && replacements is null)
            {
                if (!AddOriginal(step, band, ref memberBounds))
                    throw new PreparedFrameException("SceneColorPartKnownEmptyMismatch", "预判为空的对象部件实际有像素。");
                return;
            }
            state.SetLayerBudget(checked(state.Layers.Count + 1));
            state.Empty ??= state.Own(RasterSceneSurface(request, EmptySurfaceBounds(request, bounds), state.Budget, ShaderSurfaceKind.Color, resources,
                "CaptureSceneColorPart", static (_, _, _) => { }));
            state.Layers.Add(new(step.Order, [new(step.Member, step.Part)], state.Empty, [], null, null));
        }
        // 对象至少有一个真实填充部件，共同透明度由实际捕获或材质取得；跳过的空层不参与核对。
        void SetOpacity(double value)
        {
            if (!opacityKnown) { state.Opacity = value; opacityKnown = true; }
            else if (state.Opacity != value) throw new PreparedFrameException("SceneColorPartFrameMismatch", "对象部件共同透明度不一致。");
        }
    }

    // 深度投影可能把后处理的字插入先处理的字之间，此时不能提前合成。
    private static bool InCompositionOrder(ImmutableArray<ObjectPartStep> parts, int stride)
    {
        int previous = -1;
        foreach (var part in parts)
        {
            int slot = part.Order % stride;
            if (slot < previous) return false;
            previous = slot;
        }
        return true;
    }

    // 已执行完成员级图，后续整行、组捕获只按部件选择。跨部件图仍保持独立。
    private void CompactCompletedLayers(RenderRequest request, ImageObjectState state, int stride, bool needsHistory)
    {
        foreach (var band in state.Layers.GroupBy(layer => layer.Order / stride).ToArray())
        {
            var layers = band.OrderBy(layer => layer.Order).ToArray();
            if (layers.Length < 2 || layers.Any(layer => layer.Sources.Any(source => source.Part != ColorPartOrder[band.Key]))) continue;
            var active = layers.Where(layer => !ReferenceEquals(layer.Surface, state.Empty)).ToArray();
            var sources = layers.SelectMany(layer => layer.Sources).ToImmutableHashSet();
            if (active.Length < 2)
            {
                var retained = active.Length == 0 ? layers[^1] : active[0];
                state.Layers.RemoveAll(layer => layer.Order / stride == band.Key);
                state.Layers.Add(retained with { Sources = sources, Order = layers[^1].Order });
                continue;
            }
            ColorLayer combined;
            if (active.Any(layer => layer.ClosedPayload is not null || layer.History.Any(IsReplacementResult)))
            {
                // 同目标的后续图仍须读取历史替换范围。已闭合的独立成员可以直接按源序合成前景与擦除量。
                if (needsHistory) continue;
                var context = CompositionContext(request, state.Bounds);
                var inputs = active.Select(layer => CloseColorLayer(request, state, layer, context)).ToArray();
                var payload = state.Own(_compositionProgram.ComposePayloads(inputs, state.Resources,
                    cancellationToken: request.CancellationToken));
                combined = ClosedColorLayer(layers[^1].Order, sources, payload, active[^1].Owner);
                foreach (var input in inputs) state.Release(input);
            }
            else
            {
                var color = state.Own(AssembleImageLayers(request, state, active, null));
                combined = new(layers[^1].Order, sources, color, [], null, active[^1].Owner);
            }
            state.Layers.RemoveAll(layer => layer.Order / stride == band.Key);
            state.Layers.Add(combined);
            foreach (var layer in active)
            {
                if (layer.History.IsEmpty && layer.ClosedPayload is null)
                {
                    state.ReleaseOriginal(layer.Surface);
                    state.Release(layer.Surface);
                }
                foreach (var result in layer.History) state.Release(result);
            }
        }
        state.SetLayerBudget(state.Layers.Count);
    }

    // 同一字形的各圈共用抗锯齿边界。分开 SrcOver 会把两侧各 50% 的覆盖降为 75%。
    // 先在透明表面累加各圈的预乘色和擦除量，再把整组描边一次合成到下层。
    private void MergeStrokeRings(RenderRequest request, ImageObjectState state, int first)
    {
        var rings = state.Layers.GetRange(first, state.Layers.Count - first);
        var active = rings.Where(layer => !ReferenceEquals(layer.Surface, state.Empty)).ToArray();
        if (active.Length < 2) return;
        var history = active.SelectMany(layer => layer.History).Where(IsReplacementResult).ToImmutableArray();
        var context = CompositionContext(request, state.Bounds);
        List<ImageCompositionPayload> temporary = [];
        var color = Sum(ShaderSurfaceKind.Color, active.Select(layer => layer.Surface));
        ImageCompositionPayload? combined = null;
        try
        {
            if (!history.IsEmpty || active.Any(layer => layer.ClosedPayload is not null))
            {
                var erasure = Sum(ShaderSurfaceKind.Coverage, active.Select(Erasure));
                combined = state.Own(new ImageCompositionPayload(color, erasure, context));
            }
            else state.Own(color);
        }
        catch { color.Dispose(); throw; }
        finally { foreach (var payload in temporary) payload.Dispose(); }

        state.Layers.RemoveRange(first, rings.Count);
        var material = active.FirstOrDefault(layer => layer.Owner is not null);
        state.Layers.Add(new(rings[^1].Order, [.. rings.SelectMany(layer => layer.Sources)], color, history,
            material?.Graph, material?.Owner) { ClosedPayload = combined });
        state.SetLayerBudget(state.Layers.Count);
        foreach (var layer in active)
        {
            state.ReleaseOriginal(layer.Surface);
            if (layer.ClosedPayload is { } closed) state.Release(closed);
            foreach (var result in layer.History)
                if (!IsReplacementResult(result)) state.Release(result);
        }

        SkiaGraphSurface Erasure(ColorLayer layer)
        {
            if (layer.ClosedPayload is { } closed) return closed.Erasure;
            if (!layer.History.Any(IsReplacementResult)) return layer.Surface;
            var payload = _compositionProgram.CaptureCompositionPayload(layer.History, state.Resources,
                cancellationToken: request.CancellationToken);
            temporary.Add(payload);
            return payload.Erasure;
        }

        SkiaGraphSurface Sum(ShaderSurfaceKind kind, IEnumerable<SkiaGraphSurface> inputs)
        {
            var surfaces = inputs.ToArray();
            var sumBounds = TightObjectRegions && surfaces.Length > 0
                ? surfaces.Select(surface => surface.Descriptor.Bounds).Aggregate(Union)
                : state.Bounds;
            return RasterSceneSurface(request, sumBounds, state.Budget, kind, state.Resources, "MergeStrokeRings",
                (canvas, _, _) =>
                {
                    foreach (var surface in surfaces) DrawGraphSurface(canvas, surface, SKBlendMode.Plus);
                });
        }
    }

    /// <summary>
    /// 把刚加入的未唱、已唱两侧（层表末尾两层）按扫字遮罩合并成一层，占原来两层的位置。
    /// </summary>
    /// <remarks>
    /// 两侧各画本侧硬区 ∪ 过渡带，在带内重叠；依次合成会让下层透出来（两侧都不透明时带内为 已唱·m + 未唱·(1 − m)² + 下层·m(1 − m)）。
    /// 每侧先求（前景 c，擦除 k）：原样一侧 k = α，材质一侧取其链上历史（SourceOver 为 α，ReplaceCoveredBackdrop 为声明覆盖与历史替换范围的并）；
    /// 合并后的一对为 (lerp(c<sub>U</sub>, c<sub>S</sub>, m), lerp(k<sub>U</sub>, k<sub>S</sub>, m))，以闭合对的形式进入层组装或组合导出，
    /// 按替换规则合成一次，恰好等于两侧完整结果的交叉淡化。
    /// 合并层保留两侧的材质历史：后续图读取它时，历史替换范围与不合并时相同。
    /// m 由该部件的已唱覆盖 ÷ 字形覆盖得到，两张覆盖按与部件捕获相同的行／族世界矩阵与扫字分区画出。
    /// </remarks>
    private void MergeWipeSides(RenderRequest request, ObjectRenderPlan plan, ImageObjectState state, ObjectPartStep step)
    {
        int index = state.Layers.Count - 2;
        ColorLayer unsung = state.Layers[index], sung = state.Layers[index + 1];
        PartSource source = new(step.Member, step.Part);
        if (!unsung.Sources.SetEquals([source]) || !sung.Sources.SetEquals([source]))
            throw new PreparedFrameException("SceneWipeSidesMismatch", "扫字拆侧的两层不相邻或不属于同一部件。");
        var target = CaptureTarget(step.Member);
        var excluded = step.Member == plan.Target ? plan.ExcludedTokens : null;
        var resources = state.Resources; var cancellationToken = request.CancellationToken;
        var merged = state.Own(SkiaWipeRenderer.MixSides(_compositionProgram, resources,
            CompositionContext(request, state.Bounds), (unsung.Surface, unsung.History), (sung.Surface, sung.History),
            step.Part, CaptureCoverage, cancellationToken));
        var material = sung.History.IsEmpty ? unsung : sung;
        // 合并对由 RasterPayloadPair 独立拥有颜色与擦除；最终组装和叶到父组导出都优先读取 ClosedPayload。
        // 只有本对象后续的整行图或同成员图还可能用历史求替换范围，此时必须保留两侧的完整历史。
        bool readsHistory = plan.Graphs.Any(graph => graph.Binding.Binding.Target is ImageEffectTarget.Line
            || graph.Binding.Binding.Target == step.Member);
        var history = unsung.History.AddRange(sung.History);
        state.Layers.RemoveRange(index, 2);
        state.Layers.Add(new(step.Order, [source], merged.Color, readsHistory ? history : [], material.Graph, material.Owner)
            { ClosedPayload = merged });
        state.SetLayerBudget(state.Layers.Count);
        state.ReleaseOriginal(unsung.Surface);
        state.ReleaseOriginal(sung.Surface);
        if (!readsHistory)
            foreach (var result in history.Distinct())
                if (!state.Layers.Any(layer => layer.History.Contains(result))) state.Release(result);

        SkiaGraphSurface CaptureCoverage(GraphInputSource source, SceneCaptureRecipe recipe)
        {
            var item = SelectCaptureItems(request.PreparedFrame!.HierarchyScene, target, recipe).Single();
            return RasterSceneSurface(request, state.Bounds, state.Budget, ShaderSurfaceKind.Coverage, state.Resources, "CaptureWipeCoverage",
                (canvas, resources, bytes) =>
                {
                    var paint = new CapturePaint(source, recipe, CaptureTokenId(target), resources, bytes, step.Part, excluded, Range: step.Range);
                    if (item.Line is { } line) DrawSceneLine(canvas, request, request.Project.Composition, line, paint);
                });
        }
    }
}
