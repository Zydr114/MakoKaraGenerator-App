using System.Collections.Immutable;
using MakoKaraGenerator.Scripting;

namespace MakoKaraGenerator.Rendering.Skia;

public sealed partial class SkiaRenderPipeline
{
    private sealed record RenderObjectStep(PreparedImageEffectBinding[] Graphs, ObjectMaterialBinding[] Materials)
    {
        internal ScopedVisuals? Visuals { get; set; }
        internal PreparedMaterialLayer[] Layers { get; init; } = [];
        internal ReplacementPlan? Replacements { get; init; }
    }

    // One immutable scene order for ordinary drawing, target captures and both group schedulers.
    // A leaf can still use the direct path when neither a graph nor a parent needs an isolated result.
    private sealed record RenderFramePlan(CaptureSceneIndex Scene, PreparedImageEffectBinding[] Bindings,
        ObjectMaterialBinding[] Materials, Dictionary<SceneDrawItem, RenderObjectStep> Objects,
        Dictionary<string, ImmutableArray<PreparedImageEffectBinding>> GroupGraphs,
        Dictionary<string, PreparedGroupOpacity> GroupOpacities);

    private RenderFramePlan BuildRenderFramePlan(RenderRequest request, SceneFrame? measuredScene)
    {
        var prepared = request.PreparedFrame;
        var frame = prepared?.HierarchyScene ?? measuredScene ?? _geometry.GetSceneFrame(request.Project, request.TimeUs, request.LayoutLineId);
        var scene = SceneIndex(frame, prepared);
        var graphs = prepared?.ImageEffects.ToArray() ?? [];
        var materials = prepared is null ? Array.Empty<ObjectMaterialBinding>()
            : PackageMaterials(prepared).ToArray();
        var objects = new Dictionary<SceneDrawItem, RenderObjectStep>(ReferenceEqualityComparer.Instance);
        foreach (var item in scene.Items)
        {
            request.CancellationToken.ThrowIfCancellationRequested();
            // 字幕以自身组标识导出真实部件，图仍由组调度器在子层闭合后执行一次。
            objects.Add(item, new([.. graphs.Where(binding => binding.Binding.Target is not ImageEffectTarget.Group
                    && Belongs(binding.Binding.Target, item))],
                [.. materials.Where(binding => Belongs(binding.Target, item))])
            {
                Replacements = PlanReplacements(request, item),
                Layers = prepared is null || prepared.MaterialLayers.IsEmpty ? [] :
                    [.. prepared.MaterialLayers.Where(layer => layer.Write.Opacity > 0 && Belongs(layer.Target, item))],
            });
        }
        PlanScopedVisuals(request, scene, objects);
        var groups = graphs.Where(binding => binding.Binding.Target is ImageEffectTarget.Group)
            .GroupBy(binding => ((ImageEffectTarget.Group)binding.Binding.Target).Target.NodeId.Value)
            .ToDictionary(group => group.Key, group => group.ToImmutableArray(), StringComparer.Ordinal);
        var opacity = (prepared?.GroupOpacities ?? []).Where(value => scene.Nodes[value.Opacity.Target.NodeId.Value].SourceNodeId is null)
            .ToDictionary(value => value.Opacity.Target.NodeId.Value, StringComparer.Ordinal);
        return new(scene, graphs, materials, objects, groups, opacity);
    }
}
