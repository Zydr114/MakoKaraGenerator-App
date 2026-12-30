using System.Collections.Immutable;
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.Rendering.Skia;

public sealed partial class SkiaRenderPipeline
{
    // 材质仍属于原元素族，计划只在需要不同材质的连续绘制单元之间分区。不能用矩形裁切，
    // 否则斜体、溢出的手绘字和旋转后的相邻字都会污染对方的材质或扫字遮罩。
    internal sealed record ClusterSlice(TokenFamilyTarget Family, bool Ruby, bool Stroke, PreparedClusterStyle? Style,
        ImmutableHashSet<(string? RubyId, int Unit)> Units)
    {
        internal bool Includes(SceneColorPart part) => Ruby == CapturePaint.IsRuby(part)
            && (Stroke ? IsStrokePart(part) : part is SceneColorPart.BaseFill or SceneColorPart.RubyFill);

        internal bool Selects(ObjectMaterialBinding binding)
        {
            if (binding.Cluster is { } leaf) return Style?.Target == leaf;
            if (Style is null) return true;
            // 字簇显式设置原生材质或清空描边时也要遮蔽该槽的父材质。
            var state = StrokeSlots.Sung((MaterialSlot)binding.Slot) ? Style.Update.Sung : Style.Update.Unsung;
            return Stroke ? state.Strokes is null : state.Fill is null;
        }

    }

    private static IEnumerable<TextRun> FilterClusterSlice(ClusterSlice slice, IEnumerable<TextRun> runs, string? rubyId)
    {
        foreach (var run in runs)
        {
            var units = run.Units.IsDefault ? Enumerable.Range(0, run.Ruby!.Shaped.DrawUnits.Length) : run.Units.AsEnumerable();
            var selected = units.Where(index => slice.Units.Contains((rubyId, index))).ToImmutableArray();
            if (!selected.IsEmpty) yield return run with { Units = selected };
        }
    }

    private static ImmutableArray<ClusterSlice> MaterialSlices(PreparedRenderFrame frame, ObjectRenderPlan plan,
        ImageEffectTarget member)
    {
        if (frame.ClusterStyles.IsEmpty || member is not ImageEffectTarget.Token token) return [];
        var family = token.Target;
        var styles = frame.GetClusterStyles(new(family.TokenId, family.BindingId));
        if (styles.IsEmpty) return [];
        var programs = plan.Materials.Where(m => m.Binding.Target == member).Select(m => m.Binding).ToArray();
        if (programs.Length == 0 && !frame.MaterialLayers.Any(layer => layer.Target == member)) return [];

        var slices = ImmutableArray.CreateBuilder<ClusterSlice>();
        var clusters = frame.FinalGeometry.First(item => item.WithRuby == family).Clusters;
        Add(false, false); Add(false, true); Add(true, false); Add(true, true);
        return slices.ToImmutable();

        void Add(bool ruby, bool stroke)
        {
            if (!styles.Any(style => (style.Target.RubyId is not null) == ruby && Updated(style))) return;
            if (!programs.Any(binding => PreparedMaterialSlots.IsStroke(binding.Slot) == stroke &&
                (binding.Cluster is { } leaf ? (leaf.RubyId is not null) == ruby : !ruby || binding.CaptureTarget is not SceneCaptureTarget.Base))
                && !frame.MaterialLayers.Any(layer => layer.Target == member && (layer.Write.Part != MaterialPart.Fill) == stroke)) return;

            var units = ImmutableHashSet.CreateBuilder<(string? RubyId, int Unit)>();
            foreach (var item in clusters)
            {
                var target = item.Target;
                if ((target.RubyId is not null) != ruby) continue;
                if (!frame.ClusterStyles.TryGetValue(target, out var style) || !Updated(style))
                {
                    units.Add((target.RubyId?.Value, target.UnitIndex));
                    continue;
                }
                Flush();
                slices.Add(new(family, ruby, stroke, style, [(target.RubyId?.Value, target.UnitIndex)]));
            }
            Flush();

            bool Updated(PreparedClusterStyle style) => stroke
                ? style.Update.Unsung.Strokes is not null || style.Update.Sung.Strokes is not null
                : style.Update.Unsung.Fill is not null || style.Update.Sung.Fill is not null;

            void Flush()
            {
                if (units.Count == 0) return;
                slices.Add(new(family, ruby, stroke, null, units.ToImmutable()));
                units.Clear();
            }
        }
    }
}
