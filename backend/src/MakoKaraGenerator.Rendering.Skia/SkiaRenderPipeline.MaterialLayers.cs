using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.Rendering.Skia;

public sealed partial class SkiaRenderPipeline
{
    private static IEnumerable<ObjectMaterialBinding> PackageMaterials(PreparedRenderFrame frame)
    {
        foreach (var binding in frame.Materials) yield return ObjectMaterialBinding.From(binding);
        foreach (var binding in frame.BaseMaterials) yield return ObjectMaterialBinding.From(binding);
        foreach (var binding in frame.ClusterMaterials)
        {
            var leaf = binding.Target;
            BaseTokenTarget basic = new(leaf.TokenId, leaf.BindingId);
            ImageEffectTarget.Token token = new(new(leaf.TokenId, leaf.BindingId));
            var capture = leaf.RubyId is null && frame.BaseAppearances.ContainsKey(basic)
                ? new SceneCaptureTarget.Base(basic) : CaptureTarget(token);
            yield return new(binding.Owner, token, capture, binding.Slot, binding.Material) { Cluster = leaf };
        }
        foreach (var layer in frame.MaterialLayers)
        {
            if (layer.Write.Opacity == 0 || layer.Write.Material is not MaterialValue.PackageMaterial material) continue;
            var capture = CaptureTarget(layer.Target);
            bool sung = layer.Write.State == TextState.Sung;
            var slot = layer.Write.Part == MaterialPart.Fill
                ? sung ? PreparedMaterialSlot.SungFill : PreparedMaterialSlot.UnsungFill
                : PreparedMaterialSlots.Stroke(sung, (int)layer.Write.Part - 1);
            yield return new(layer.Owner, layer.Target, capture, slot, material) { Layer = layer };
        }
    }

    // 两态一致时保留一次完整捕获，避免过渡带内重复栅格化同一字形。
    private static bool SameLayeredFill(PreparedRenderFrame frame, SceneCaptureTarget capture,
        PreparedMaterialLayer[] layers)
    {
        if (layers.Length == 0 || layers.Any(layer => layer.Write.State != TextState.Both)) return false;
        var style = capture switch
        {
            SceneCaptureTarget.Base basic => frame.GetBaseAppearance(basic.Target),
            SceneCaptureTarget.Token token => frame.GetEffectiveTokenAppearance(token.Target),
            SceneCaptureTarget.Mark mark => frame.GetEffectiveMarkAppearance(mark.Target),
            _ => null,
        };
        if (style is null || style.Wipe.Highlight is not null) return false;
        if (style.Unsung.Fill is MaterialValue.PackageMaterial left && style.Sung.Fill is MaterialValue.PackageMaterial right)
            return PreparedMaterialSlots.SameMaterial(left, right);
        return style.Unsung.Fill == style.Sung.Fill;
    }

    private static PreparedMaterialLayer[] SelectLayers(PreparedRenderFrame frame, ImageEffectTarget member, SceneColorPart part)
    {
        bool stroke = IsStrokePart(part);
        if (frame.MaterialLayers.IsEmpty || !stroke && part is not (SceneColorPart.BaseFill or SceneColorPart.RubyFill)) return [];
        return [.. frame.MaterialLayers.Where(layer => layer.Write.Opacity > 0 && layer.Target == member
            && (layer.Write.Part != MaterialPart.Fill) == stroke
            && (!CapturePaint.IsRuby(part) || layer.Write.Target is not TextTarget.Base))];
    }

    private void ApplyMaterialLayers(ImageSceneRun run, ObjectRenderPlan plan, ImageObjectState state,
        ObjectPartStep step, ObjectOwnerCell owner, SkiaGraphSurface? below, WipeBandProbe? band, GraphRect memberBounds)
    {
        var request = run.Request;
        var original = state.Layers[^1];
        var surface = original.Surface;
        var graph = original.Graph;
        var history = original.History.Where(IsReplacementResult).ToList();
        foreach (var layer in step.Layers)
        {
            request.CancellationToken.ThrowIfCancellationRequested();
            owner.Value = new(layer.Owner, "RenderMaterials", layer.Write.Target);
            state.ScopeBudget?.Result();
            var capture = CaptureTarget(layer.Target);
            if (!CapturePaint.IsRuby(step.Part) && capture is SceneCaptureTarget.Token token
                && request.PreparedFrame!.BaseAppearances.ContainsKey(new(token.Target.TokenId, token.Target.BindingId)))
                capture = new SceneCaptureTarget.Base(new(token.Target.TokenId, token.Target.BindingId));
            var (opacity, weightClusters) = MaterialWeights(request, capture, step.Part);
            var (binding, program) = plan.Materials.FirstOrDefault(entry => ReferenceEquals(entry.Binding.Layer, layer));
            var fallback = layer.Appearance ?? program.Package.GetMaterialDefinition(binding.Material.Handle).Fallback;
            // 纯色／渐变层只在本成员的真实覆盖内着色，可复用原样部件的保守捕获框。
            // 作者材质仍需完整工作框，保证纹理采样、替换蒙版和越界验证语义不变。
            var captureBounds = binding is null ? memberBounds : state.Bounds;
            using var region = CaptureSceneMaterialRegion(request, capture, step.Part, fallback, step.Sung,
                captureBounds, state.Budget, state.Resources, band, step.Range?.First ?? 0, weightClusters);
            ImageGraphResult? result = null;
            if (binding is not null)
            {
                result = state.Own(ExecuteObjectMaterial(request, binding with { CaptureTarget = capture }, program,
                    step.Part, step.Sung, state, below, band, layerCapture: region)!);
                foreach (var diagnostic in result.Diagnostics)
                    run.MaterialWarnings.Add(new(layer.Owner, binding.Material.Handle, diagnostic.InputId, diagnostic.Reason));
                if (IsReplacementResult(result))
                {
                    history.Add(result);
                    graph = program.Graph;
                }
            }

            var blended = state.Own(_compositionProgram.BlendMaterialLayer(surface, region, result, layer.Write, opacity,
                CompositionContext(request, state.Bounds), state.Resources, request.CancellationToken));
            if (!ReferenceEquals(surface, original.Surface)) state.Release(surface);
            if (result is not null && !IsReplacementResult(result)) state.Release(result);
            surface = blended;
        }
        // 把混合后的表面移交给原有部件／历史管理，扫字合并和后续图消费完
        // 即可释放。替换材质保留原图持有的真实蒙版。
        state.Owned.Remove(surface);
        if (history.Count == 0)
        {
            state.Own(new SceneColorPartResult(request, CaptureTarget(step.Member), step.Part, surface,
                state.Opacity, SkiaColors.ToOpacityByte((float)state.Opacity)));
        }
        else
        {
            var last = history[^1];
            history[^1] = state.Own(new ImageGraphResult(last.Plan, surface, last.Coverage, true, false,
                last.Context, last.Diagnostics, last.PeakSurfaces, last.PeakBytes));
        }
        state.Layers[^1] = original with { Surface = surface, History = [.. history], Graph = graph, Owner = owner.Value };
        state.ReleaseOriginal(original.Surface);
        foreach (var prior in original.History)
            if (!IsReplacementResult(prior)) state.Release(prior);
        state.Changed = true;
    }
}
