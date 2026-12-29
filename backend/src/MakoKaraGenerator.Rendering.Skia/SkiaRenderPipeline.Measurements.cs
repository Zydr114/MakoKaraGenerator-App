using System.Collections.Immutable;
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

    private static ImmutableArray<Fx.Point2> FixedPrefixCorners(SceneLineSample line)
        => [.. SkiaSceneGeometry.RectCorners(line.LeadIn!.Geometry!).Select(line.Geometry!.Transform)
            .Select(p => new Fx.Point2(p.X, p.Y))];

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
            // Fixed prefix units have no token family. Keep their corners when final token
            // geometry replaces the measured line corners in the inspector (GroupInkProjection
            // already preserves them in FinalGroupGeometry).
            var fixedPrefixes = actual.Lines.Where(line => line.LeadIn is { Style.Effects.ParticipateInTextEffects: false, Geometry: not null })
                .ToDictionary(line => line.ElementId, FixedPrefixCorners, StringComparer.Ordinal);
            var groups = actual.GroupGeometries.ToDictionary(item => item.Target.NodeId.Value, StringComparer.Ordinal);
            var marks = prepared.FinalMarkGeometry.ToDictionary(item => item.Target.NodeId.Value, StringComparer.Ordinal);
            var byBinding = actual.Lines.ToDictionary(item => item.BindingId!, StringComparer.Ordinal);
            actual = actual with { Elements = [.. actual.Elements.Select(element =>
            {
                if (groups.TryGetValue(element.Id, out var group))
                    return element with { WorldCorners = [.. group.WorldInkCorners.Select(point => new CanvasPoint(point.X, point.Y))] };
                if (marks.TryGetValue(element.Id, out var mark))
                    return element with { WorldCorners = [.. mark.Geometry.WorldInkCorners.Select(point => new CanvasPoint(point.X, point.Y))] };
                if (element.BindingId is not { } binding || !byBinding.TryGetValue(binding, out var line)) return element;
                var tokens = prepared.FinalGeometry.Where(token => token.WithRuby.BindingId.Value == binding).ToArray();
                if (tokens.Length == 0) return element;
                var corners = element.SourceBinding.RubyId is { } rubyId
                    ? tokens.SelectMany(token => token.Ruby).Where(ruby => ruby.RubyId.Value == rubyId).SelectMany(ruby => ruby.Geometry.WorldInkCorners)
                    : LineInk();
                return element with { WorldCorners = [.. corners.Select(point => new CanvasPoint(point.X, point.Y))] };

                IEnumerable<MakoKaraGenerator.Scripting.Point2> LineInk()
                {
                    var fullLine = prepared.FinalLineGeometry.Single(item => item.Target.BindingId.Value == binding);
                    var units = tokens.SelectMany(token => token.BaseGeometry.DrawUnits).ToHashSet();
                    // Match GroupInkProjection: a partial token partition cannot
                    // replace the complete fixed line's unpartitioned glyphs.
                    if (fullLine.BaseGeometry.DrawUnits.All(units.Contains))
                    {
                        var families = tokens.SelectMany(token => token.FamilyGeometry.WorldInkCorners);
                        return fixedPrefixes.TryGetValue(line.ElementId, out var prefix) ? families.Concat(prefix) : families;
                    }
                    return fullLine.BaseGeometry.WorldInkCorners.Concat(tokens.SelectMany(token => token.Ruby)
                            .SelectMany(ruby => ruby.Geometry.WorldInkCorners));
                }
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
