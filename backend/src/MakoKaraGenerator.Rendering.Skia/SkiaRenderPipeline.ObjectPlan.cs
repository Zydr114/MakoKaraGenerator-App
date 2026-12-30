using MakoKaraGenerator.Core.Projects;
using System.Collections.Immutable;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.Rendering.Skia;

// 对象级渲染计划：主计划 §4.4 RenderExecutionPlan 限于图场景单个对象（歌词行、独立字幕或文字标记）的最小形态。
// 计划只含数据，先建后执行：建计划读取本帧准备结果与图声明，不分配表面、不绘制；执行器只照计划分配与绘制。
//
// 建计划分几步，每一步只改计划：
//   基本计划（身份、程序、图的执行序列，区域一律取程序框）
//   → 区域收紧（O7 材质区域、第 12 条图目标框）→ 工作框定稿（辉光外扩、像素对齐）
//   → 部件清单（原样或材质）→ 判空（F3）→ 层组装方式（F4）。
// 三个优化各是一步，可由对应的内部开关单独关闭供回归对照。
public sealed partial class SkiaRenderPipeline
{
    /// <summary>对象部件在计划中的处理方式。</summary>
    internal enum ObjectPartKind
    {
        /// <summary>按原样捕获该色彩部件。</summary>
        Original,
        /// <summary>执行材质，产物作为该部件的层。</summary>
        Material,
        /// <summary>本帧必然没有像素（F3）：不捕获、不执行，只占共享空层。</summary>
        KnownEmpty,
    }

    /// <summary>对象读取「下层」的来源。</summary>
    internal enum ObjectBelowSource
    {
        /// <summary>遗留调度：开始前对目标表面取一次快照，对象完成后以它为底合成并写回。</summary>
        DestinationSnapshot,
        /// <summary>前缀调度：不取快照，图与材质按属主从组合前缀惰性解析下层。</summary>
        CompositionPrefix,
    }

    /// <summary>无历史的部件层怎样叠成一张表面。</summary>
    internal enum ObjectLayerAssembly
    {
        /// <summary>逐层复制再叠加：每层新建一张表面。</summary>
        PerLayer,
        /// <summary>相邻的无历史层在同一张表面上依次绘制，共享空层跳过，只在有图链历史的层处断开（F4）。</summary>
        MergeAdjacentSourceLayers,
    }

    /// <summary>一个部件层的来历：哪个成员的哪个色彩部件、层序，以及原样捕获、材质还是已知为空。</summary>
    /// <param name="Member">整行、标记或元素族。</param>
    /// <param name="Part">色彩部件。</param>
    /// <param name="Order">层序：部件序在外、成员序在内，与逐成员直绘的叠放一致。</param>
    /// <param name="Kind">处理方式。</param>
    /// <param name="Sung">填充分两态时为已唱／未唱；不分态的部件为 null。</param>
    /// <param name="SlotHasMaterial">该成员的这个部件槽上有材质绑定（填充两态中任一态有即为真）。</param>
    /// <param name="Material">材质绑定；仅 <see cref="ObjectPartKind.Material" /> 有值。</param>
    /// <param name="MaterialProgram">材质程序；仅 <see cref="ObjectPartKind.Material" /> 有值。</param>
    /// <param name="Range">捕获的描边层（首尾均含），空值按完整部件绘制。</param>
    /// <param name="GlowExclusions">仅需由元素图单独处理的辉光，材质和不含辉光的捕获保留整行光源。</param>
    internal sealed record ObjectPartStep(ImageEffectTarget Member, SceneColorPart Part, int Order, ObjectPartKind Kind, bool? Sung,
        bool SlotHasMaterial, ObjectMaterialBinding? Material = null, SceneMaterialProgram? MaterialProgram = null, StrokeRange? Range = null,
        HashSet<string>? GlowExclusions = null)
    {
        internal ClusterSlice? Slice { get; init; }
        internal ImmutableArray<PreparedMaterialLayer> Layers { get; init; } = [];
    }

    /// <summary>一次图执行：绑定、程序与本次执行的目标框（第 12 条）。</summary>
    internal sealed record ObjectGraphStep(PreparedImageEffectBinding Binding, SceneImageGraphProgram Program, GraphRect TargetBounds);

    /// <summary>一个对象本帧的完整计划。</summary>
    /// <param name="Item">被绘制的场景文字对象。</param>
    /// <param name="Target">对象自身的目标（整行、字幕节点或标记）。</param>
    /// <param name="TokenTargets">有自己图或材质的元素族，按行内顺序。</param>
    /// <param name="ExcludedTokens">上述元素族的元素 ID；对象成员的部件不含它们。</param>
    /// <param name="Parts">部件层，按建立顺序：对象成员在前，各元素族按行内顺序在后。</param>
    /// <param name="Graphs">图的执行序列：各元素族的图在前（按行内顺序），整行或标记的图在后，每个目标内保留工程实例顺序。</param>
    /// <param name="Materials">本对象的材质绑定及其程序。</param>
    /// <param name="TargetRegion">材质执行所用的对象实际区域（O7）；null 时沿用程序框。</param>
    /// <param name="GraphTargets">各图绑定的目标框，与 <paramref name="Graphs" /> 中的相同。</param>
    /// <param name="WorkBounds">对象的工作框：部件捕获、下层与层组装的范围。</param>
    /// <param name="HasGlow">对象有外发光；没有时不列辉光部件。</param>
    /// <param name="Below">下层来源。</param>
    /// <param name="ClosedExport">为真时不写目标表面，把闭合的层导出给组合调度器；工作框不超出调度器给定的框。</param>
    /// <param name="Assembly">无历史层的组装方式。</param>
    /// <param name="ExecutionOwner">执行开始时的失败属主（建计划期间为核对归属推进过的属主在此复位）。</param>
    internal sealed record ObjectRenderPlan(SceneDrawItem Item, ImageEffectTarget Target, ImmutableArray<ImageEffectTarget.Token> TokenTargets,
        HashSet<string> ExcludedTokens, ImmutableArray<ObjectPartStep> Parts, ImmutableArray<ObjectGraphStep> Graphs,
        ImmutableArray<(ObjectMaterialBinding Binding, SceneMaterialProgram Program)> Materials, GraphRect? TargetRegion,
        IReadOnlyDictionary<PreparedImageEffectBinding, GraphRect> GraphTargets, GraphRect WorkBounds, bool HasGlow,
        ObjectBelowSource Below, bool ClosedExport, ObjectLayerAssembly Assembly, SceneEffectOwner ExecutionOwner);

    /// <summary>每建成一个对象计划后调用；仅测试用来核对计划内容。</summary>
    internal Action<ObjectRenderPlan>? ObjectPlanBuilt { get; set; }

    /// <summary>当前失败应归属的效果或材质；建计划与执行逐步推进，出错时由对象入口读取。</summary>
    private sealed class ObjectOwnerCell(SceneEffectOwner value)
    {
        internal SceneEffectOwner Value { get; set; } = value;
    }

    /// <summary>为带图或材质、或处在组合导出中的对象建立计划。</summary>
    /// <remarks>
    /// 只读取本帧准备结果、几何与图声明（Warp 映射会记入本帧投影工作账），不分配表面。
    /// 目标框只由本帧几何和声明决定，不看调度器；组合导出时工作框以调度器给定的框为上限。
    /// </remarks>
    private ObjectRenderPlan BuildObjectPlan(ImageSceneRun run, SceneDrawItem item, PreparedImageEffectBinding[] bindings,
        ObjectMaterialBinding[] materials, ImageObjectState? export, ObjectOwnerCell owner)
    {
        var plan = PlanObjectBase(run, item, bindings, materials, export, owner);
        if (TightObjectRegions && (export is not null || bindings.Length > 0 || materials.Length > 0 || run.Plan.Objects[item].Layers.Length > 0))
            plan = TightenObjectRegions(run, plan, export);
        if (run.Plan.Objects[item].Visuals?.Middle.Count > 0)
        {
            var composition = run.Request.Project.Composition;
            plan = plan with { WorkBounds = export?.Bounds ?? Union(plan.WorkBounds, new(0, 0, composition.CanvasWidth, composition.CanvasHeight)) };
        }
        plan = FinishObjectWorkBounds(run, plan, export);
        plan = PlanObjectParts(run.Request, plan, owner);
        owner.Value = plan.ExecutionOwner;
        if (SkipKnownEmptyParts) plan = MarkKnownEmptyParts(run.Request, plan);
        if (SinglePassLayerAssembly) plan = plan with { Assembly = ObjectLayerAssembly.MergeAdjacentSourceLayers };
        ObjectPlanBuilt?.Invoke(plan);
        return plan;
    }

    /// <summary>基本计划：对象身份、程序与图的执行序列；区域一律取程序框，部件未列。</summary>
    private ObjectRenderPlan PlanObjectBase(ImageSceneRun run, SceneDrawItem item, PreparedImageEffectBinding[] bindings,
        ObjectMaterialBinding[] materials, ImageObjectState? export, ObjectOwnerCell owner)
    {
        var programs = bindings.Select(binding => { owner.Value = new(binding); return _imageEffects!.GetProgram(binding.Binding.Graph); }).ToArray();
        var materialPrograms = materials.Select(binding => { owner.Value = new(binding.Owner, "RenderMaterials", binding.TextTarget); return _imageEffects!.GetMaterial(binding.Material.Handle); }).ToArray();
        var target = item.Target;
        var layers = run.Plan.Objects[item].Layers;
        var tokenTargets = bindings.Select(binding => binding.Binding.Target).Concat(materials.Select(binding => binding.Target))
            .Concat(layers.Select(layer => layer.Target)).OfType<ImageEffectTarget.Token>()
            .Distinct().OrderBy(token => LeadInSyntheticTokenId.TryParse(token.Target.TokenId.Value, out _, out int index)
                ? index - LeadInShapeSpec.MaxCount : TokenIndex(token.Target.TokenId.Value)).ToImmutableArray();
        HashSet<string> excluded = tokenTargets.Select(token => token.Target.TokenId.Value).ToHashSet(StringComparer.Ordinal);
        // 实际执行顺序：各元素族的图在前（按行内顺序），整行或标记的图在后；每个目标内保留工程实例顺序。
        ImmutableArray<ObjectGraphStep> sequence = [];
        if (bindings.Length > 0)
        {
            var byTarget = bindings.Select((binding, i) => new ObjectGraphStep(binding, programs[i], programs[i].Bounds))
                .ToLookup(step => step.Binding.Binding.Target);
            var steps = ImmutableArray.CreateBuilder<ObjectGraphStep>(bindings.Length);
            foreach (var token in tokenTargets) steps.AddRange(byTarget[token]);
            steps.AddRange(byTarget[target]);
            sequence = steps.ToImmutable();
        }
        var materialSet = materials.Select((binding, index) => (binding, materialPrograms[index])).ToImmutableArray();
        var composition = run.Request.Project.Composition;
        GraphRect bounds = export is null && sequence.IsEmpty && materialSet.IsEmpty
            ? new(0, 0, composition.CanvasWidth, composition.CanvasHeight)
            : ObjectWorkBounds(sequence, materialSet, null, export);
        return new(item, target, tokenTargets, excluded, [], sequence, materialSet, null,
            sequence.ToDictionary(step => step.Binding, step => step.TargetBounds), bounds,
            false, run.Backdrop is null ? ObjectBelowSource.DestinationSnapshot : ObjectBelowSource.CompositionPrefix,
            export is not null, ObjectLayerAssembly.PerLayer, owner.Value);

        int TokenIndex(string id)
        {
            var tokens = item.Line!.Content.Tokens;
            for (int i = 0; i < tokens.Length; i++) if (tokens[i].Id == id) return i;
            return -1;
        }
    }

    /// <summary>收紧前的工作框：各图程序框加声明外扩、各材质程序框的并集；组合导出取调度器给定的框。收紧见 <see cref="TightenObjectRegions" />。</summary>
    private static GraphRect ObjectWorkBounds(ImmutableArray<ObjectGraphStep> graphs,
        ImmutableArray<(ObjectMaterialBinding Binding, SceneMaterialProgram Program)> materials, GraphRect? region, ImageObjectState? export)
        => export?.Bounds ?? graphs.Select(step => step.TargetBounds.Expand(step.Program.Graph.Plan.Definition.MaximumExpandPx))
            .Concat(materials.Select(material => MaterialWorkBounds(region, material.Program))).Aggregate(Union);

    /// <summary>
    /// 收紧后各图与材质要求的工作范围：图目标框加声明外扩与取样距离，材质工作框同样并入取样距离。
    /// 节点可在声明的取样偏移内读取目标框之外的输入（下层、背景），工作框须包住这段距离，否则读到的是框外的透明或边缘像素。
    /// </summary>
    private static IEnumerable<GraphRect> SampledWorkBounds(ImmutableArray<ObjectGraphStep> graphs,
        ImmutableArray<(ObjectMaterialBinding Binding, SceneMaterialProgram Program)> materials, GraphRect? region)
        => graphs.Select(step => step.TargetBounds.Expand(step.Program.Graph.Plan.Definition.MaximumExpandPx + GraphSampleReachPx(step.Program.Graph)))
            .Concat(materials.Select(material => MaterialWorkBounds(region, material.Program, GraphSampleReachPx(material.Program.Graph))));

    /// <summary>
    /// 区域收紧：材质按本帧对象实际区域执行（O7），图按绑定目标的实际区域执行（第 12 条）。
    /// 两者都只由本帧几何决定，两条调度路径一致；工作框随之收紧。
    /// </summary>
    /// <remarks>
    /// 收紧前，输入在整框（独立对象为程序框加外扩，组合导出为调度器的框）内捕获，图与材质按声明的取样偏移读到目标框之外的下层或背景；
    /// 收紧后两条路径都把声明的取样距离并入工作框（<see cref="SampledWorkBounds" />），这类读取照旧成立。
    /// 工作框不超出收紧前的整框：整框之外本来就没有捕获的像素，越界读取在两种框下都落到同一条边上，像素与整框一致。
    /// 组合导出的对象没有图或材质时也要捕获全部部件，工作框另并入对象自身的范围；这个范围按调度器给定的框裁剪而不是按画布
    /// （组图可能把画布外的像素移进画面），并且只在逐元素几何能代表整个对象时使用，否则沿用调度器的框。
    /// 没有材质的对象若带网格映射（Warp），求范围要动用本帧共享的投影工作账，为不新增预算失败，同样沿用调度器的框。
    /// </remarks>
    private ObjectRenderPlan TightenObjectRegions(ImageSceneRun run, ObjectRenderPlan plan, ImageObjectState? export)
    {
        var request = run.Request; var composition = request.Project.Composition;
        bool hasMaterials = plan.Materials.Length > 0 || run.Plan.Objects[plan.Item].Layers.Length > 0;
        bool needsLineBounds = export is not null || !plan.TokenTargets.IsEmpty;
        bool wholeObject = needsLineBounds && ObjectInkCoversWholeObject(request, plan.Item);
        // 对象的墨迹范围只算一次：材质区域按画布裁剪，组合导出的对象范围按调度器的框裁剪。
        var ink = hasMaterials || wholeObject ? ObjectInkRegion(request, plan.Item, run.Resources, projectWarp: hasMaterials) : null;
        var region = hasMaterials ? ClampObjectRegion(ink, new(0, 0, composition.CanvasWidth, composition.CanvasHeight)) : null;
        var targets = GraphTargetBounds(request, plan.Item, plan.Target, plan.Graphs.Select(step => (step.Binding, step.Program)), run.Resources);
        var graphs = plan.Graphs.Select(step => step with { TargetBounds = targets[step.Binding] }).ToImmutableArray();
        var whole = plan.WorkBounds;
        plan = plan with { TargetRegion = region, GraphTargets = targets, Graphs = graphs };
        if (export is null)
        {
            // 独立对象至少有一个图或材质；收紧后的目标框都在程序框内，相交结果不会为空。
            var work = SampledWorkBounds(graphs, plan.Materials, region).DefaultIfEmpty(region ?? whole).Aggregate(Union);
            if (!plan.TokenTargets.IsEmpty)
            {
                // The token graph runs in its own bounds. Assembly also paints the remaining lyrics and prefix.
                if (!wholeObject || ClampObjectRegion(ink, whole) is not { } lineBounds) return plan;
                work = Union(work, lineBounds);
            }
            var sampled = Intersect(work, whole);
            return sampled.IsValid ? plan with { WorkBounds = sampled } : plan;
        }
        if (!wholeObject || ClampObjectRegion(ink, export.Bounds) is not { } own) return plan;
        var clipped = Intersect(SampledWorkBounds(graphs, plan.Materials, region).Aggregate(own, Union), export.Bounds);
        return clipped.IsValid ? plan with { WorkBounds = clipped } : plan;
    }

    /// <summary>工作框定稿：并入原样辉光的外扩；框一旦被收紧，按输出像素对齐（组合导出时仍不超出调度器的框）。</summary>
    private ObjectRenderPlan FinishObjectWorkBounds(ImageSceneRun run, ObjectRenderPlan plan, ImageObjectState? export)
    {
        var request = run.Request; var bounds = plan.WorkBounds;
        bool tightened = export is null
            ? plan.TargetRegion is not null || plan.Graphs.Any(step => step.TargetBounds != step.Program.Bounds)
            : bounds != export.Bounds;
        bool hasGlow = HasOriginalGlow(request, plan.Item);
        if (hasGlow) bounds = IncludeOriginalGlowBounds(request, plan.Item, bounds, run.Resources);
        if (tightened)
        {
            bounds = AlignToOutputPixels(request, bounds);
            if (export is not null)
            {
                var clipped = Intersect(bounds, export.Bounds);
                bounds = clipped.IsValid ? clipped : export.Bounds;
            }
        }
        return plan with { WorkBounds = bounds, HasGlow = hasGlow };
    }

    /// <summary>列出部件层：每个成员按色彩部件顺序，有材质绑定的槽执行材质，其余原样捕获。</summary>
    private ObjectRenderPlan PlanObjectParts(RenderRequest request, ObjectRenderPlan plan, ObjectOwnerCell owner)
    {
        var prepared = request.PreparedFrame!;
        var parts = ImmutableArray.CreateBuilder<ObjectPartStep>();
        // 每个捕获目标只按填充和描边分一次槽。基础字可能覆盖族材质，注音仍需按族目标查找。
        var materialSlots = plan.Materials.IsEmpty ? null : plan.Materials.Where(material => material.Binding.Layer is null)
            .GroupBy(material => (material.Binding.CaptureTarget, Stroke: PreparedMaterialSlots.IsStroke(material.Binding.Slot)))
            .ToDictionary(group => group.Key, group => group.ToArray());
        HashSet<string> baseGlow = new(StringComparer.Ordinal), rubyGlow = new(StringComparer.Ordinal);
        if (plan.HasGlow)
        {
            var composition = request.Project.Composition;
            var output = request.ResolveTarget();
            double scaleX = output.ScaleXOf(composition), scaleY = output.ScaleYOf(composition);
            foreach (var step in plan.Graphs)
            {
                if (step.Binding.Binding.Target is not ImageEffectTarget.Token token) continue;
                owner.Value = new(step.Binding);
                ImageGraphBindings.ValidateParameters(step.Program.Graph.Plan, step.Binding.Binding.Parameters);
                var context = new ImageGraphFrameContext(request.TimeUs, composition.CanvasWidth, composition.CanvasHeight,
                    step.TargetBounds, scaleX, scaleY, step.Binding.Binding.Parameters, request.TransparentBackground);
                var declarations = step.Program.Graph.ActiveInputs(context, () => _backgroundFrames.BackgroundMediaAvailable(request));
                string id = token.Target.TokenId.Value;
                bool hasTarget = false;
                foreach (var input in declarations)
                {
                    var source = SelectedInputSource(input, step.Binding.Binding.Parameters);
                    if (!SceneCaptureChannels.IsSupported(source)) continue;
                    hasTarget = true;
                    if (source != GraphInputSource.TargetColor) continue;
                    var recipe = step.Program.GetInputRecipe(input.Id);
                    if (!recipe.IncludeGlow) continue;
                    baseGlow.Add(id);
                    if (recipe.IncludeRuby) rubyGlow.Add(id);
                }
                // 没有目标输入的图会替换绑定目标的全部部件。
                if (!hasTarget) { baseGlow.Add(id); rubyGlow.Add(id); }
            }
        }
        if (prepared.Projections.IsEmpty || plan.TokenTargets.IsEmpty)
        {
            AddParts(plan.Target, 0);
            for (int i = 0; i < plan.TokenTargets.Length; i++) AddParts(plan.TokenTargets[i], i + 1);
        }
        else
        {
            // 深度只决定图层合成槽位。捕获、图执行与共享辉光归属必须沿用原成员次序。
            var slots = OrderProjectedMembers(prepared, plan).Select((member, slot) => (member, slot))
                .ToDictionary(entry => entry.member, entry => entry.slot);
            AddParts(plan.Target, slots[plan.Target]);
            foreach (var token in plan.TokenTargets) AddParts(token, slots[token]);
        }
        return plan with { Parts = parts.ToImmutable() };

        void AddParts(ImageEffectTarget member, int memberOrder)
        {
            var slices = MaterialSlices(prepared, plan, member);
            var family = CaptureTarget(member);
            var basic = member is ImageEffectTarget.Token token
                && prepared.BaseAppearances.ContainsKey(new(token.Target.TokenId, token.Target.BindingId))
                ? new SceneCaptureTarget.Base(new(token.Target.TokenId, token.Target.BindingId)) : family;
            AddSlice(member, memberOrder, slices, null, basic, family);
            foreach (var slice in slices)
            {
                int start = parts.Count;
                AddSlice(member, memberOrder, slices, slice, basic, family);
                for (int i = start; i < parts.Count; i++) parts[i] = parts[i] with { Slice = slice };
            }
        }

        void AddSlice(ImageEffectTarget member, int memberOrder, ImmutableArray<ClusterSlice> slices, ClusterSlice? slice,
            SceneCaptureTarget basic, SceneCaptureTarget withRuby)
        {
            for (int partOrder = 0; partOrder < ColorPartOrder.Length; partOrder++)
            {
                var part = ColorPartOrder[partOrder];
                if (!slices.IsEmpty && (slice is null ? slices.Any(item => item.Includes(part)) : !slice.Includes(part))) continue;
                if (member is ImageEffectTarget.Mark or ImageEffectTarget.Group && CapturePaint.IsRuby(part)) continue;
                if (part is SceneColorPart.BaseGlow or SceneColorPart.RubyGlow)
                {
                    var excluded = part == SceneColorPart.BaseGlow ? baseGlow : rubyGlow;
                    if (!plan.HasGlow || member is ImageEffectTarget.Token family && !excluded.Contains(family.Target.TokenId.Value)) continue;
                    parts.Add(new(member, part, partOrder * (plan.TokenTargets.Length + 1) + memberOrder, ObjectPartKind.Original,
                        null, false, GlowExclusions: member == plan.Target ? excluded : null));
                    continue;
                }
                int order = partOrder * (plan.TokenTargets.Length + 1) + memberOrder;
                if (part is SceneColorPart.BaseShadow or SceneColorPart.RubyShadow)
                {
                    parts.Add(new(member, part, order, ObjectPartKind.Original, null, false));
                    continue;
                }
                var captureTarget = CapturePaint.IsRuby(part) ? withRuby : basic;
                var transient = SelectLayers(prepared, member, part);
                var slot = materialSlots?.GetValueOrDefault((captureTarget, IsStrokePart(part))) ?? [];
                if (slot.Length > 0 && (slice is not null || !prepared.ClusterMaterials.IsEmpty))
                    slot = [.. slot.Where(material => slice?.Selects(material.Binding) ?? material.Binding.Cluster is null)];
                if (slot.Length == 0 && transient.Length == 0)
                {
                    if (part is not (SceneColorPart.BaseOuterStroke or SceneColorPart.RubyOuterStroke))
                        parts.Add(new(member, part, order, ObjectPartKind.Original, null, false));
                    continue;
                }
                var strokeIndices = IsStrokePart(part) ? slot.Select(m => PreparedMaterialSlots.StrokeIndex(m.Binding.Slot))
                    .Concat(transient.Select(layer => (int)layer.Write.Part - 1)).Distinct().OrderDescending().ToArray() : [];
                if (part is SceneColorPart.BaseOuterStroke or SceneColorPart.RubyOuterStroke)
                {
                    // 最外侧连续的普通描边仍一次捕获。无包材质时由完整描边部件直接绘制。
                    if (strokeIndices.Length != 0)
                    {
                        int first = strokeIndices[0] + 1;
                        if (first < StrokeLayers.MaxCount)
                            parts.Add(new(member, part, order, ObjectPartKind.Original, null, false, Range: new(first, StrokeLayers.MaxCount - 1)));
                    }
                    continue;
                }
                if (!IsStrokePart(part)) AddPair(PreparedMaterialSlot.UnsungFill, PreparedMaterialSlot.SungFill, null);
                else
                {
                    // 从外到内，每个有包材质的层独立执行，间隔中的连续普通描边合并捕获。
                    int last = -1;
                    foreach (int index in strokeIndices)
                    {
                        if (last > index) AddOriginal(new(index + 1, last));
                        AddPair(PreparedMaterialSlots.Stroke(false, index), PreparedMaterialSlots.Stroke(true, index), new(index, index));
                        last = index - 1;
                    }
                    if (last >= 0) AddOriginal(new(0, last));
                }

                void AddOriginal(StrokeRange range) =>
                    parts.Add(new(member, part, order, ObjectPartKind.Original, null, false, Range: range));

                void AddPair(PreparedMaterialSlot unsungSlot, PreparedMaterialSlot sungSlot, StrokeRange? range)
                {
                    var unsung = slot.SingleOrDefault(m => m.Binding.Slot == unsungSlot);
                    var sung = slot.SingleOrDefault(m => m.Binding.Slot == sungSlot);
                    if (range is null && slice is null && SameLayeredFill(prepared, captureTarget, transient)
                        || transient.Length == 0 && range.HasValue && unsung.Binding is not null && sung.Binding is not null
                            && PreparedMaterialSlots.SameMaterial(unsung.Binding.Material, sung.Binding.Material))
                        AddSide(unsung, null);
                    else
                    {
                        // 两侧必须相邻；扫字过渡带合并时使用同一层的覆盖。
                        AddSide(unsung, false);
                        AddSide(sung, true);
                    }

                    void AddSide((ObjectMaterialBinding Binding, SceneMaterialProgram Program) material, bool? side)
                    {
                        ImmutableArray<PreparedMaterialLayer> layers = transient.Length == 0 ? [] :
                            [.. transient.Where(layer => (range is null || (int)layer.Write.Part - 1 == range.Value.First)
                                && (layer.Write.State == TextState.Both || (layer.Write.State == TextState.Sung) == side))];
                        if (material.Binding is null)
                        {
                            parts.Add(new(member, part, order, ObjectPartKind.Original, side, true, Range: range) { Layers = layers });
                            return;
                        }
                        owner.Value = new(material.Binding.Owner, "RenderMaterials", material.Binding.TextTarget);
                        parts.Add(new(member, part, order, ObjectPartKind.Material, side, true, material.Binding, material.Program, range) { Layers = layers });
                    }
                }
            }
        }
    }

    /// <summary>
    /// 判空（F3）：本帧必然没有像素的部件改为已知为空，不捕获、不执行材质，只占共享空层；层数与层序不变。
    /// 注音部件（含注音材质）按成员拥有的注音判空；原样描边与阴影只在该成员所选态的所有可能样式都未启用时为空，描边材质仍执行。
    /// </summary>
    private static ObjectRenderPlan MarkKnownEmptyParts(RenderRequest request, ObjectRenderPlan plan)
    {
        var line = plan.Item.Line?.Content;
        // 同一成员的样式只枚举一次；两侧只在这个小集合上分别判定，不按部件重新扫描整行。
        var members = plan.Parts.Select(step => step.Member).Distinct().ToDictionary(member => member, member =>
        {
            var styles = ObjectPartStyles(request, plan.Item, member, plan.ExcludedTokens);
            bool ruby = line is not null && !line.RubyAnnotations.Any(annotation => member is ImageEffectTarget.Token token
                ? annotation.BaseTokenId == token.Target.TokenId.Value : !plan.ExcludedTokens.Contains(annotation.BaseTokenId));
            var known = MemberKnownEmptyParts(styles, ruby);
            if (request.PreparedFrame is { } prepared)
            {
                bool HasShadow(TextState state) => prepared.TransientShadows.Any(item => item.Write.State == state
                    && item.Write.Weight > 0 && item.Spec.IsEnabled && BelongsToMember(item.Write.Target, member, plan.ExcludedTokens));
                known = (known.Both with { Shadow = !HasShadow(TextState.Unsung) && !HasShadow(TextState.Sung) && known.Both.Shadow },
                    known.Unsung with { Shadow = !HasShadow(TextState.Unsung) && known.Unsung.Shadow },
                    known.Sung with { Shadow = !HasShadow(TextState.Sung) && known.Sung.Shadow });
            }
            return known;
        });
        // 整行文字完全由独立成员接管时，原样成员已没有基础字；保留不能独立分区时原捕获的明确错误。
        var geometry = request.PreparedFrame!.FinalGeometry;
        bool noOriginalBase = plan.Item.Line is { Frame.TokensMatchLineText: true, Content: { } source }
            && !source.Tokens.IsEmpty && source.Tokens.All(token => plan.ExcludedTokens.Contains(token.Id))
            && (plan.Item.Line.LeadIn is null || plan.Item.Line.LeadIn.Style.Effects.ParticipateInTextEffects
                && plan.Item.Line.LeadIn.Units.All(unit => plan.ExcludedTokens.Contains(unit.SyntheticTokenId)))
            && geometry.Count(token => token.WithRuby.BindingId.Value == plan.Item.Line.BindingId && !LeadInSyntheticTokenId.IsSynthetic(token.WithRuby.TokenId.Value)) == source.Tokens.Length
            && geometry.All(token => token.WithRuby.BindingId.Value != plan.Item.Line.BindingId || token.BaseGeometry.CanTransformIndependently)
            && geometry.Where(token => token.WithRuby.BindingId.Value == plan.Item.Line.BindingId).Select(token => token.WithRuby.TokenId.Value).Where(id => !LeadInSyntheticTokenId.IsSynthetic(id)).ToHashSet(StringComparer.Ordinal)
                .SetEquals(source.Tokens.Select(token => token.Id));
        return plan with { Parts = [.. plan.Parts.Select(step =>
        {
            // 辉光按 GlowExclusions 独立判空：注音辉光看未被拆走的注音，基础辉光仅在整行基础字全被辉光接管时为空。
            if (step.GlowExclusions is { } excluded)
            {
                bool glowEmpty = step.Part == SceneColorPart.RubyGlow
                    ? line is not null && !line.RubyAnnotations.Any(annotation => !excluded.Contains(annotation.BaseTokenId))
                    : noOriginalBase && excluded.Count == plan.ExcludedTokens.Count;
                return glowEmpty ? step with { Kind = ObjectPartKind.KnownEmpty, Material = null, MaterialProgram = null } : step;
            }
            var member = members[step.Member];
            var known = step.Sung switch { false => member.Unsung, true => member.Sung, null => member.Both };
            bool empty = known.Contains(step.Part, step.SlotHasMaterial)
                || noOriginalBase && step.Member == plan.Target && !CapturePaint.IsRuby(step.Part) && step.Kind == ObjectPartKind.Original;
            return empty ? step with { Kind = ObjectPartKind.KnownEmpty, Material = null, MaterialProgram = null } : step;
        })] };
    }

    private static bool BelongsToMember(TextTarget target, ImageEffectTarget member, HashSet<string> excluded) => (target, member) switch
    {
        (TextTarget.Family family, ImageEffectTarget.Token token) => family.Value == token.Target,
        (TextTarget.Base basic, ImageEffectTarget.Token token) => basic.Value == new BaseTokenTarget(token.Target.TokenId, token.Target.BindingId),
        (TextTarget.Family family, ImageEffectTarget.Line line) => family.Value.BindingId == line.Target.BindingId && !excluded.Contains(family.Value.TokenId.Value),
        (TextTarget.Base basic, ImageEffectTarget.Line line) => basic.Value.BindingId == line.Target.BindingId && !excluded.Contains(basic.Value.TokenId.Value),
        (TextTarget.Mark mark, ImageEffectTarget.Mark expected) => mark.Value == expected.Target,
        _ => false,
    };
}
