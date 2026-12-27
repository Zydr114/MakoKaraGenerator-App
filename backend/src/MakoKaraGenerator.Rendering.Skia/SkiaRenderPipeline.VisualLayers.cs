using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.V2;
using SkiaSharp;

namespace MakoKaraGenerator.Rendering.Skia;

public sealed partial class SkiaRenderPipeline
{
    // Count each layer once, including groups reached through frozen aliases. A group without
    // a drawn descendant has no insertion point. All coordinates remain in final canvas space.
    private sealed class ScopedVisuals
    {
        internal List<DynamicVisualBatch> Before { get; } = [];
        internal List<DynamicVisualBatch> Middle { get; } = [];
        internal List<DynamicVisualBatch> After { get; } = [];
    }

    private static void PlanScopedVisuals(RenderRequest request, CaptureSceneIndex scene, Dictionary<SceneDrawItem, RenderObjectStep> objects)
    {
        if (request.PreparedFrame is not { } frame) return;
        var batches = frame.OverlayBatches.OfType<DynamicVisualBatch>()
            .Where(batch => batch.Target is not null && batch.ItemCount > 0).ToLookup(batch => batch.Target!);
        if (batches.Count == 0) return;
        var entered = new HashSet<string>(StringComparer.Ordinal);
        var exited = new HashSet<string>(StringComparer.Ordinal);
        foreach (var item in scene.Items)
        {
            request.CancellationToken.ThrowIfCancellationRequested();
            foreach (var group in Ancestors(item).Reverse())
                if (entered.Add(group))
                    Add(item, new TextTarget.Group(new(new(group))), VisualLayer.BehindGroup);
            if (item.Line is { BindingId: { } binding, Frame.Line.Id: { } line })
            {
                var target = new TextTarget.Line(new(new(line), new(binding)));
                Add(item, target, VisualLayer.BehindLine);
                Add(item, target, VisualLayer.BetweenStrokeAndFill);
                Add(item, target, VisualLayer.AboveLine);
            }
        }
        foreach (var item in scene.Items.Reverse())
            foreach (var group in Ancestors(item))
                if (exited.Add(group))
                    Add(item, new TextTarget.Group(new(new(group))), VisualLayer.AboveGroup);

        IEnumerable<string> Ancestors(SceneDrawItem item)
        {
            string? id = item.NodeId;
            for (int depth = 0; id is not null; depth++)
            {
                if (depth >= scene.Nodes.Count || !scene.Nodes.TryGetValue(id, out var node))
                    throw new PreparedFrameException("InvalidSceneIsolationTree", "绘制层父树含环或节点缺失。");
                if (node.Kind == SceneElementKind.Group) yield return node.SourceNodeId ?? id;
                id = node.ParentId;
            }
        }

        void Add(SceneDrawItem item, TextTarget target, VisualLayer layer)
        {
            foreach (var batch in batches[target])
            {
                if (batch.Placement != layer) continue;
                var visuals = objects[item].Visuals ??= new();
                if (layer == VisualLayer.BetweenStrokeAndFill) visuals.Middle.Add(batch);
                else if (layer is VisualLayer.BehindGroup or VisualLayer.BehindLine) visuals.Before.Add(batch);
                else visuals.After.Add(batch);
            }
        }
    }

    private static SceneEffectOwner VisualOwner(RenderRequest request, DynamicVisualBatch batch)
    {
        var owner = request.PreparedFrame!.OverlayOwners.Single(value => value.InstanceId == batch.InstanceId);
        return new(new PreparedMaterialOwner.Script(owner.InstanceId, owner.ArtifactHash)
            { PackageIdentity = owner.PackageIdentity }, "RenderOverlays", batch.Target);
    }

    private void DrawSceneObject(ImageSceneRun run, SKSurface main, SceneDrawItem item, ImageObjectState? export = null, SceneCompositionPrefix? outsidePrefix = null)
    {
        var visuals = run.Plan.Objects[item].Visuals;
        if (visuals is null) { DrawObjectCore(run, main, item, export, outsidePrefix); return; }
        using var prefix = visuals.Before.Count > 0 ? outsidePrefix?.Fork() : null;
        DrawBoundary(visuals.Before, prefix);
        DrawObjectCore(run, main, item, export, prefix ?? outsidePrefix);
        DrawBoundary(visuals.After, null);

        void DrawBoundary(List<DynamicVisualBatch> batches, SceneCompositionPrefix? append)
        {
            if (batches.Count == 0) return;
            if (export is null)
            {
                foreach (var batch in batches) _overlays.DrawDynamic(main.Canvas, run.Request, batch);
                return;
            }
            // A prefix scheduler exports color/erasure pairs. Include the new layer in the
            // destination and Below prefix without turning it into a selectable text part.
            export.SetLayerBudget(checked(export.Layers.Count + 1));
            using var surface = RasterVisuals(run.Request, export, batches);
            var payload = export.Own(_compositionProgram.CaptureCompositionPayload(surface, CompositionContext(run.Request, export.Bounds),
                export.Resources, cancellationToken: run.Request.CancellationToken));
            export.Layers.Add(ClosedColorLayer(export.Layers.Count, [], payload, VisualOwner(run.Request, batches[0])));
            append?.Append(payload);
        }
    }

    private SkiaGraphSurface RasterVisuals(RenderRequest request, ImageObjectState state, List<DynamicVisualBatch> batches)
        => RasterSceneSurface(request, state.Bounds, state.Budget, ShaderSurfaceKind.Color, state.Resources, "SceneScopedVisuals",
            (canvas, _, _) =>
            {
                var composition = request.Project.Composition;
                canvas.ClipRect(new(0, 0, composition.CanvasWidth, composition.CanvasHeight));
                foreach (var batch in batches) _overlays.DrawDynamic(canvas, request, batch);
            });
}
