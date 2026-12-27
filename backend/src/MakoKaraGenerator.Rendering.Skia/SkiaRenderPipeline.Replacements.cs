using System.Collections.Immutable;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.Rendering.Skia;

public sealed partial class SkiaRenderPipeline
{
    private sealed record ReplacementStep(PreparedTextReplacement Source, TokenFamilyTarget? Family,
        TextSurfaceBatch Batch, SceneEffectOwner Owner, GraphRect Destination)
    {
        internal GraphRect TargetBounds { get; set; }
    }
    private sealed record ReplacementPlan(ImmutableArray<ReplacementStep> Entries, ReplacementMask Mask);

    // 仅作用于对象部件的本次捕获。上游文字引用、原始几何覆盖和其他装载均不受影响。
    internal sealed class ReplacementMask
    {
        private readonly Dictionary<(string? Ruby, int Unit), TextSurfaceParts> _units = [];
        private readonly Dictionary<string, TextSurfaceParts> _lead = new(StringComparer.Ordinal);
        private TextSurfaceParts? _line;
        internal void Add(PreparedTextReplacement item)
        {
            if (item.Target is TextTarget.Line) _line = item.Parts;
            foreach (var cluster in item.Clusters)
            {
                if (LeadInSyntheticTokenId.IsSynthetic(cluster.TokenId.Value)) _lead[cluster.TokenId.Value] = item.Parts;
                else _units[(cluster.RubyId?.Value, cluster.UnitIndex)] = item.Parts;
            }
        }
        internal bool HidesLeadIn(string id, SceneColorPart part) => _lead.TryGetValue(id, out var parts) && Includes(parts, part);
        internal bool Hides(string? ruby, int unit, SceneColorPart part)
            => _line is { } whole ? Includes(whole, part)
                : _units.TryGetValue((ruby, unit), out var parts) && Includes(parts, part);
    }

    private static SceneColorPart MainPart(SceneColorPart part) => part switch
    {
        SceneColorPart.BaseOuterStroke => SceneColorPart.BaseStroke,
        SceneColorPart.RubyOuterStroke => SceneColorPart.RubyStroke,
        _ => part,
    };

    private static bool Includes(TextSurfaceParts parts, SceneColorPart part) => parts switch
    {
        TextSurfaceParts.Fill => part is SceneColorPart.BaseFill or SceneColorPart.RubyFill,
        TextSurfaceParts.Stroke => IsStrokePart(part),
        TextSurfaceParts.FillAndStroke => part is SceneColorPart.BaseFill or SceneColorPart.RubyFill || IsStrokePart(part),
        TextSurfaceParts.Shadow => part is SceneColorPart.BaseShadow or SceneColorPart.RubyShadow,
        TextSurfaceParts.Glow => part is SceneColorPart.BaseGlow or SceneColorPart.RubyGlow,
        _ => true,
    };

    private static void RemoveReplacedUnits(List<TextRun> runs, int count, ReplacementMask mask, SceneColorPart part)
    {
        int remaining = 0;
        for (int i = 0; i < runs.Count; i++)
        {
            var run = runs[i];
            var units = run.Units.IsDefault ? Enumerable.Range(0, run.Ruby?.Shaped.DrawUnits.Length ?? count) : run.Units.AsEnumerable();
            var kept = units.Where(index => !mask.Hides(run.Ruby?.Id, index, part)).ToImmutableArray();
            if (kept.IsEmpty) continue;
            runs[remaining++] = kept.Length == (run.Units.IsDefault ? run.Ruby?.Shaped.DrawUnits.Length ?? count : run.Units.Length)
                ? run : run with { Units = kept };
        }
        runs.RemoveRange(remaining, runs.Count - remaining);
    }

    private static ReplacementPlan? PlanReplacements(RenderRequest request, SceneDrawItem item)
    {
        if (request.PreparedFrame is not { Replacements.IsEmpty: false } frame || item.Line is null) return null;
        var entries = ImmutableArray.CreateBuilder<ReplacementStep>();
        var mask = new ReplacementMask();
        foreach (var source in frame.Replacements)
        {
            if (item.Line.BindingId != source.BindingId.Value || source.Bounds.Width == 0 || source.Bounds.Height == 0) continue;
            request.CancellationToken.ThrowIfCancellationRequested();
            bool affine = TextReplacementMesh.TryFullMapping(source.Mesh, source.Bounds, out var map);
            if (affine && map == Affine2.Identity) continue;
            var family = source.Target switch
            {
                TextTarget.Family(var target) => target,
                TextTarget.Base(var target) => new TokenFamilyTarget(target.TokenId, target.BindingId),
                TextTarget.Cluster(var target) => new TokenFamilyTarget(target.TokenId, target.BindingId),
                _ => null,
            };
            var mesh = source.Mesh;
            GraphRect dest = new(mesh.Vertices.Min(v => v.Position.X), mesh.Vertices.Min(v => v.Position.Y),
                mesh.Vertices.Max(v => v.Position.X), mesh.Vertices.Max(v => v.Position.Y));
            TextSurfaceBatch batch = new(source.InstanceId, new("replacement"), OverlayLayer.AboveText,
                new(source.Target, source.Parts, source.Bounds, frame.TimeUs), affine ? [map] : [], [], affine ? [] : [mesh]);
            SceneEffectOwner owner = new(new PreparedMaterialOwner.Script(source.InstanceId, source.ArtifactHash)
                { PackageIdentity = source.PackageIdentity }, "RenderReplacement", source.Target);
            entries.Add(new(source, family, batch, owner, dest));
            mask.Add(source);
        }
        return entries.Count == 0 ? null : new(entries.ToImmutable(), mask);
    }

    private ObjectRenderPlan IncludeReplacementBounds(ImageSceneRun run, ObjectRenderPlan plan, ReplacementPlan replacements, ImageObjectState? export)
    {
        var request = run.Request;
        var composition = request.Project.Composition;
        var limit = export?.Bounds ?? new GraphRect(0, 0, composition.CanvasWidth, composition.CanvasHeight);
        var work = plan.WorkBounds;
        if (plan.Graphs.IsEmpty && plan.Materials.IsEmpty && run.Plan.Objects[plan.Item].Visuals?.Middle is not { Count: > 0 }
            && ObjectInkCoversWholeObject(request, plan.Item)
            && ClampObjectRegion(ObjectInkRegion(request, plan.Item, run.Resources), limit) is { } body)
            work = body;
        foreach (var entry in replacements.Entries)
        {
            var destination = entry.Destination;
            if (!entry.Batch.Transforms.IsEmpty && SourceInk(entry) is { } ink)
            {
                // 全域仿射可继续使用归一化框外的真实阴影、描边及辉光。
                var map = entry.Batch.Transforms[0];
                Point2[] corners = [map.Map(new(ink.Left, ink.Top)), map.Map(new(ink.Right, ink.Top)),
                    map.Map(new(ink.Right, ink.Bottom)), map.Map(new(ink.Left, ink.Bottom))];
                destination = new(corners.Min(p => p.X), corners.Min(p => p.Y), corners.Max(p => p.X), corners.Max(p => p.Y));
            }
            if (ClampObjectRegion(destination, limit) is not { } visible) continue;
            entry.TargetBounds = AlignToOutputPixels(request, visible);
            work = Union(work, visible);
        }
        var aligned = AlignToOutputPixels(request, work);
        return plan with { WorkBounds = export is null ? aligned : Intersect(aligned, export.Bounds) };

        GraphRect? SourceInk(ReplacementStep entry)
        {
            run.Resources.CaptureCluster = (entry.Source.Target as TextTarget.Cluster)?.Value;
            try { return ObjectInkRegion(request, plan.Item, run.Resources, entry.Family); }
            finally { run.Resources.CaptureCluster = null; }
        }
    }

    // 每个成员在自己的图运行之前接收对应部件。为同一部件的多个碎片只保留一张合成层，
    // 逐目标使用上游紧致捕获并立即释放，按原色彩顺序保留邻字、注音和未获权的部件。
    private void AddReplacementLayers(ImageSceneRun run, ObjectRenderPlan plan, ImageObjectState state, ImageEffectTarget member,
        ObjectOwnerCell owner, ReplacementPlan replacements)
    {
        var entries = replacements.Entries.Where(entry => member is ImageEffectTarget.Token token
            ? token.Target == entry.Family : entry.Family is null || !plan.ExcludedTokens.Contains(entry.Family.TokenId.Value)).ToArray();
        if (entries.Length == 0) return;
        var upstream = new ImageSceneRun(run.Request, run.Resources, null, run.SceneSurface, run.Plan);
        foreach (var part in ColorPartOrder)
        {
            if (part != MainPart(part)) continue;
            bool ruby = CapturePaint.IsRuby(part);
            var selected = entries.Where(entry => entry.TargetBounds.IsValid && Includes(entry.Source.Parts, part) && (entry.Source.Clusters.IsEmpty
                ? !ruby : entry.Source.Clusters.Any(c => (c.RubyId is not null) == ruby))).ToArray();
            if (selected.Length == 0) continue;
            var step = plan.Parts.FirstOrDefault(step => step.Member == member && step.Part == part);
            if (step is null && part is SceneColorPart.BaseGlow or SceneColorPart.RubyGlow)
                step = plan.Parts.FirstOrDefault(step => step.Member == plan.Target && step.Part == part);
            if (step is null) continue;
            bool wholeLine = selected.Any(entry => entry.Family is null);
            if (!plan.Parts.Any(candidate => (wholeLine || candidate.Member == step.Member)
                && MainPart(candidate.Part) == part && candidate.Kind != ObjectPartKind.KnownEmpty)) continue;
            owner.Value = selected[0].Owner;
            state.SetLayerBudget(checked(state.Layers.Count + 1));
            var destination = Intersect(selected.Select(entry => entry.TargetBounds).Aggregate(Union), state.Bounds);
            var surface = state.Own(RasterSceneSurface(run.Request, destination, state.Budget, ShaderSurfaceKind.Color,
                state.Resources, "TextReplacement", (canvas, _, _) =>
                {
                    foreach (var entry in selected)
                    {
                        run.Request.CancellationToken.ThrowIfCancellationRequested();
                        owner.Value = entry.Owner;
                        DrawTextSurfaceBatch(canvas, upstream, entry.Batch, part);
                    }
                }));
            state.Layers.Add(new(step.Order, [new(member, part)], surface, [], null, owner.Value));
        }
    }
}
