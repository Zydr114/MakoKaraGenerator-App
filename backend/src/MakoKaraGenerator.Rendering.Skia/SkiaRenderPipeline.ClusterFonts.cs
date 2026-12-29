using System.Collections.Immutable;
using System.Runtime.CompilerServices;
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.V2;
using MakoKaraGenerator.Text;
using static MakoKaraGenerator.Rendering.Skia.SkiaSceneGeometry;

namespace MakoKaraGenerator.Rendering.Skia;

public sealed partial class SkiaRenderPipeline
{
    // 一个准备帧可能重复捕获同一行的不同部件。只对该帧缓存绘制副本，不让整形结果跨字体引擎。
    private readonly ConditionalWeakTable<PreparedRenderFrame, FontDrawings> _fontDrawings = new();

    private sealed class FontDrawings(PreparedRenderFrame frame)
    {
        internal readonly ILookup<string, KeyValuePair<TextClusterTarget, string>> Fonts =
            frame.ClusterFonts.ToLookup(item => item.Key.BindingId.Value, StringComparer.Ordinal);
        internal readonly Dictionary<string, LineLayout> Lines = new(StringComparer.Ordinal);
    }

    private LineLayout DrawingLayout(PreparedRenderFrame frame, string binding, LineLayout layout)
    {
        var cache = _fontDrawings.GetValue(frame, static owner => new(owner));
        if (!cache.Fonts.Contains(binding)) return layout;
        if (cache.Lines.TryGetValue(binding, out var existing)) return existing;

        var shaped = layout.Shaped;
        var units = shaped.DrawUnits.ToBuilder();
        var options = ImmutableArray.CreateBuilder<TextLayoutOptions>(units.Count);
        for (int i = 0; i < units.Count; i++) options.Add(layout.OptionsAt(i));
        bool changed = false;
        foreach (var (target, family) in cache.Fonts[binding])
        {
            int index = target.UnitIndex;
            if ((uint)index >= (uint)units.Count)
                throw new PreparedFrameException("InvalidPreparedClusterTarget", "替换字簇超出当前行的整形范围。");
            var drawing = _geometry.ResolveClusterFont(shaped, index, options[index], family);
            if (ReferenceEquals(units[index], drawing.Unit)) continue;
            units[index] = drawing.Unit;
            options[index] = drawing.Options;
            changed = true;
        }
        if (!changed) return cache.Lines[binding] = layout;

        TextInkBounds? ink = null;
        foreach (var unit in units)
        foreach (var glyph in unit.Glyphs)
        {
            if (glyph.InkBounds is not { } box) continue;
            ink = ink is { } prior ? new(Math.Min(prior.Left, box.Left), Math.Min(prior.Top, box.Top),
                Math.Max(prior.Right, box.Right), Math.Max(prior.Bottom, box.Bottom)) : box;
        }
        var visual = new ShapedLine(shaped.Text, shaped.Elements, shaped.Width, shaped.MappingIsExact,
            shaped.MissingGlyphCount, ink, units.MoveToImmutable());
        return cache.Lines[binding] = layout with
        {
            Run = layout.Run with { Shaped = visual }, UnitOptions = options.MoveToImmutable(),
        };
    }

    private static GeometrySample DrawingGeometry(PreparedRenderFrame frame, TextClusterGeometrySample cluster)
    {
        var geometry = cluster.Geometry;
        if (frame.ClusterFonts.IsEmpty || !frame.ClusterFonts.TryGetValue(cluster.Target, out string? family)
            || cluster.FontInkSource is null) return geometry;
        return geometry with
        {
            InkBounds = cluster.FontInkSource(cluster.Target.UnitIndex, family), MappedInkVertices = default,
        };
    }
}
