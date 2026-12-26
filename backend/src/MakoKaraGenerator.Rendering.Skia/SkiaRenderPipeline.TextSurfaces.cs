using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.V2;
using SkiaSharp;

namespace MakoKaraGenerator.Rendering.Skia;

public sealed partial class SkiaRenderPipeline
{
    // 复用生产部件计划及材质捕获。每个批次只捕获一次，不保留主画布快照和跨帧像素。
    private void DrawTextSurfaceBatch(SKCanvas canvas, ImageSceneRun run, TextSurfaceBatch batch, SceneColorPart? selected = null)
    {
        var source = batch.Source;
        if (batch.ItemCount == 0 || source.Bounds.Width <= 0 || source.Bounds.Height <= 0
            || !batch.Opacities.IsEmpty && batch.Opacities.All(static value => value == 0)) return;

        var request = run.Request;
        var prepared = request.PreparedFrame!;
        var family = source.Target switch
        {
            TextTarget.Family(var target) => target,
            TextTarget.Base(var target) => new TokenFamilyTarget(target.TokenId, target.BindingId),
            TextTarget.Cluster(var target) => new TokenFamilyTarget(target.TokenId, target.BindingId),
            TextTarget.Line => null,
            _ => throw new PreparedFrameException("InvalidTextSurface", "此目标不能独立捕获文字表面。"),
        };
        var binding = family?.BindingId ?? ((TextTarget.Line)source.Target).Value.BindingId;
        var item = run.Plan.Scene.Items.SingleOrDefault(item => item.Line?.BindingId == binding.Value)
            ?? throw new PreparedFrameException("InvalidTextSurface", "当前场景缺少文字表面的装载。");
        var script = prepared.OverlayOwners.SingleOrDefault(value => value.InstanceId == batch.InstanceId);
        ObjectOwnerCell owner = new(new(new PreparedMaterialOwner.Script(batch.InstanceId, script?.ArtifactHash ?? "text-surface")
            { PackageIdentity = script?.PackageIdentity }, "RenderOverlays", source.Target));
        var member = family is null ? null : new ImageEffectTarget.Token(family);
        var materials = run.Plan.Objects[item].Materials;
        if (member is not null) materials = [.. materials.Where(binding => binding.Target == member)];
        var plan = PlanObjectBase(run, item, [], materials, null, owner);
        if (member is not null)
            plan = plan with { TokenTargets = [member], ExcludedTokens = [member.Target.TokenId.Value] };

        var cluster = (source.Target as TextTarget.Cluster)?.Value;
        var mask = run.Resources.ReplacedUnits;
        run.Resources.ReplacedUnits = null;
        run.Resources.CapturingReplacement = selected.HasValue;
        run.Resources.CaptureCluster = cluster;
        try
        {
            var ink = ObjectInkRegion(request, item, run.Resources, family)
                ?? new GraphRect(source.Bounds.Left, source.Bounds.Top, source.Bounds.Right, source.Bounds.Bottom);
            double reach = plan.Materials.Select(material => GraphSampleReachPx(material.Program.Graph)).DefaultIfEmpty().Max();
            var region = ink.Expand(ObjectRegionMarginPx);
            plan = plan with
            {
                WorkBounds = AlignToOutputPixels(request, region.Expand(reach)), TargetRegion = region,
                HasGlow = source.Parts is TextSurfaceParts.Glow or TextSurfaceParts.All && HasOriginalGlow(request, item),
                Below = ObjectBelowSource.CompositionPrefix, Assembly = ObjectLayerAssembly.MergeAdjacentSourceLayers,
            };
            plan = PlanObjectParts(request, plan, owner);
            // 行光源默认是整行共享的。独立目标只用自己的发光字形和透明度重建该部件。
            plan = plan with
            {
                Parts = [.. plan.Parts.Where(Include).Select(step => member is not null && step.Member != member
                    ? step with { Member = member, GlowExclusions = null } : step)],
            };
            if (plan.Parts.IsEmpty) return;
            if (SkipKnownEmptyParts) plan = MarkKnownEmptyParts(request, plan);
            ExecuteObjectPlan(run, run.SceneSurface, plan, null, null, owner, (surface, opacity) =>
                _overlays.DrawTextCopies(canvas, request, batch, surface, opacity));
        }
        finally
        {
            run.Resources.CaptureCluster = null;
            run.Resources.ReplacedUnits = mask;
            run.Resources.CapturingReplacement = false;
        }

        bool Include(ObjectPartStep step)
        {
            if (selected is { } part && MainPart(step.Part) != part) return false;
            bool glow = step.Part is SceneColorPart.BaseGlow or SceneColorPart.RubyGlow;
            if (!glow && member is not null && step.Member != member) return false;
            bool ruby = CapturePaint.IsRuby(step.Part);
            if (source.Target is TextTarget.Base && ruby || cluster is not null && ruby != (cluster.RubyId is not null)) return false;
            bool fill = step.Part is SceneColorPart.BaseFill or SceneColorPart.RubyFill;
            return source.Parts switch
            {
                TextSurfaceParts.Fill => fill,
                TextSurfaceParts.Stroke => IsStrokePart(step.Part),
                TextSurfaceParts.FillAndStroke => fill || IsStrokePart(step.Part),
                TextSurfaceParts.Glow => glow,
                TextSurfaceParts.Shadow => step.Part is SceneColorPart.BaseShadow or SceneColorPart.RubyShadow,
                _ => true,
            };
        }
    }
}
