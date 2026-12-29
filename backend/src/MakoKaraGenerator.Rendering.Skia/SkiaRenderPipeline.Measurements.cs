using MakoKaraGenerator.Core.Projects;
using Fx = MakoKaraGenerator.Scripting;

namespace MakoKaraGenerator.Rendering.Skia;

public sealed partial class SkiaRenderPipeline
{
    /// <summary>一次真实整形测量，并将同一 SceneFrame 直接交给绘制，不重采样。</summary>
    public MeasuredRenderFrame MeasureAndRender(RenderRequest request, bool layoutReference, string? editingLineId = null, string? editingCueId = null)
    {
        lock (_device.SynchronizationRoot)
            return MeasureAndRenderCore(request, layoutReference, editingLineId, editingCueId);
    }

    private MeasuredRenderFrame MeasureAndRenderCore(RenderRequest request, bool layoutReference, string? editingLineId, string? editingCueId)
    {
        // 准备与绘制使用请求时钟，字幕按该时刻筛选。绘制后的行编辑结果遵循 line-reference-v1。
        SceneFrame Report(SceneFrame rendered)
        {
            if (editingLineId is null || layoutReference) return rendered;
            long referenceUs = rendered.LeadIns.SingleOrDefault()?.Range.StartUs ?? 0;
            return rendered.TimeUs == referenceUs ? rendered : rendered with { TimeUs = referenceUs };
        }

        if (request.PreparedFrame is { } prepared)
        {
            var actual = prepared.HierarchyScene with { TokenGeometries = prepared.FinalGeometry,
                LineGeometries = prepared.FinalLineGeometry, MarkGeometries = prepared.FinalMarkGeometry,
                GroupGeometries = prepared.FinalGroupGeometry };
            var projected = prepared.HierarchyScene with { LineGeometries = prepared.FinalLineGeometry };
            var lineInk = GroupInkProjection.Lines(projected, prepared.FinalGeometry)
                .ToDictionary(item => item.Line.BindingId!, item => item.Ink, StringComparer.Ordinal);
            Dictionary<(string Binding, string Ruby), Fx.GeometrySample> rubyInk = [];
            foreach (var token in prepared.FinalGeometry)
                foreach (var ruby in token.Ruby) rubyInk.Add((token.WithRuby.BindingId.Value, ruby.RubyId.Value), ruby.Geometry);
            var groups = actual.GroupGeometries.ToDictionary(item => item.Target.NodeId.Value, StringComparer.Ordinal);
            var marks = prepared.FinalMarkGeometry.ToDictionary(item => item.Target.NodeId.Value, StringComparer.Ordinal);
            actual = actual with { Elements = [.. actual.Elements.Select(element =>
            {
                if (groups.TryGetValue(element.Id, out var group))
                    return element with { WorldCorners = [.. group.WorldInkCorners.Select(point => new CanvasPoint(point.X, point.Y))] };
                if (marks.TryGetValue(element.Id, out var mark))
                    return element with { WorldCorners = [.. mark.Geometry.WorldInkCorners.Select(point => new CanvasPoint(point.X, point.Y))] };
                if (element.BindingId is not { } binding) return element;
                if (element.SourceBinding.RubyId is { } rubyId)
                    return rubyInk.TryGetValue((binding, rubyId), out var ruby)
                        ? element with { WorldCorners = [.. ruby.WorldInkCorners.Select(point => new CanvasPoint(point.X, point.Y))] }
                        : element;
                if (lineInk.TryGetValue(binding, out var ink))
                    return element with { WorldCorners = [.. ink.Select(point => new CanvasPoint(point.X, point.Y))] };
                return element;
            })] };
            Dictionary<string, SceneTreeGeometry> actualReferences = [];
            var actualNodes = SceneTreeGeometryResolver.Resolve(request.Project.LyricPresentation.WithDefaultPrograms(request.Project.Lyrics).Nodes,
                request.Project.Composition.CanvasWidth, request.Project.Composition.CanvasHeight, actualReferences).ToDictionary();
            foreach (var element in actual.Elements)
                if (actualNodes.TryGetValue(element.Id, out var node)) actualNodes[element.Id] = node with { WorldMatrix = element.WorldMatrix, Pivot = element.Pivot };
            return new(RenderCore(request, actual), Report(actual), actualNodes, actualReferences);
        }
        if (ProjectRuntimeEffectInputs.Fingerprint(request.Project) is not null)
            throw new PreparedFrameException("SceneMeasurementUnsupported", "效果测量需要同一 Runtime 准备帧。");
        var snapshot = layoutReference ? LayoutReferenceScene.CreateSnapshot(request.Project) : request.Project;
        var scene = _geometry.MeasureSceneFrame(snapshot, request.TimeUs, editingLineId, layoutReference, editingCueId);
        Dictionary<string, SceneTreeGeometry> references = [];
        var nodes = SceneTreeGeometryResolver.Resolve(snapshot.LyricPresentation.WithDefaultPrograms(snapshot.Lyrics).Nodes,
            snapshot.Composition.CanvasWidth, snapshot.Composition.CanvasHeight, references);
        var draw = ReferenceEquals(snapshot, request.Project) ? request : request with { Project = snapshot, Exposure = null };
        return new(RenderCore(draw, scene, time => _geometry.MeasureSceneFrame(snapshot, time, editingLineId, layoutReference, editingCueId)),
            Report(scene), nodes, references);
    }
}
