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
    private readonly GlyphAtlasCropCache _glyphAtlas = new();

    private sealed class FontDrawings(PreparedRenderFrame frame)
    {
        internal readonly ILookup<string, KeyValuePair<TextClusterTarget, string>> Fonts =
            frame.ClusterFonts.ToLookup(item => item.Key.BindingId.Value, StringComparer.Ordinal);
        internal readonly ILookup<string, KeyValuePair<TextClusterTarget, GlyphFace>> Faces =
            frame.GlyphFaces.ToLookup(item => item.Key.BindingId.Value, StringComparer.Ordinal);
        internal readonly Dictionary<(string Binding, string Token), TokenGeometrySample> Families =
            frame.GlyphFaces.IsEmpty ? [] : frame.FinalGeometry.ToDictionary(t => (t.WithRuby.BindingId.Value, t.WithRuby.TokenId.Value));
        internal readonly Dictionary<string, LineLayout> Lines = new(StringComparer.Ordinal);
    }

    private LineLayout DrawingLayout(PreparedRenderFrame frame, string binding, LineLayout layout)
    {
        var cache = _fontDrawings.GetValue(frame, static owner => new(owner));
        if (!cache.Fonts.Contains(binding) && !cache.Faces.Contains(binding)) return layout;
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
            // 显式字形拥有本帧的字面，未指定时才使用替换字体。
            if (frame.GlyphFaces.ContainsKey(target)) continue;
            var drawing = _geometry.ResolveClusterFont(shaped, index, options[index], family);
            if (ReferenceEquals(units[index], drawing.Unit)) continue;
            units[index] = drawing.Unit;
            options[index] = drawing.Options;
            changed = true;
        }
        Dictionary<int, GlyphDrawing>? drawings = null;
        foreach (var (target, face) in cache.Faces[binding])
        {
            int index = target.UnitIndex;
            if ((uint)index >= (uint)units.Count)
                throw new PreparedFrameException("InvalidPreparedClusterTarget", "字形超出当前行的整形范围。");
            var slot = units[index];
            var token = cache.Families[(binding, target.TokenId.Value)];
            var sample = SweepSample.At(token.ProgressPath, token.SweepSegments, frame.TimeUs);
            var drawing = new GlyphDrawing(face, slot.X + .5 * slot.Advance, options[index].FontSizePx,
                effects: _imageEffects, device: _device, sweep: sample, atlas: _glyphAtlas);
            var box = drawing.Bounds;
            units[index] = slot with { Glyphs = [new(0, slot.X, 0,
                new((float)box.Left, (float)box.Top, (float)box.Right, (float)box.Bottom))] };
            (drawings ??= []).Add(index, drawing);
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
        if (drawings is not null) _geometry.LayoutEngine.RegisterGlyphs(visual, drawings);
        return cache.Lines[binding] = layout with
        {
            Run = layout.Run with { Shaped = visual }, UnitOptions = options.MoveToImmutable(),
        };
    }

    private static GeometrySample DrawingGeometry(PreparedRenderFrame frame, TextClusterGeometrySample cluster)
    {
        var geometry = cluster.Geometry;
        if (frame.GlyphFaces.TryGetValue(cluster.Target, out var face))
        {
            var drawing = new GlyphDrawing(face, geometry.AdvanceBounds.Center.X,
                cluster.Typography!.FontSizePx, geometry.Baseline.Y);
            return geometry with { InkBounds = drawing.Bounds, MappedInkVertices = default };
        }
        if (frame.ClusterFonts.IsEmpty || !frame.ClusterFonts.TryGetValue(cluster.Target, out string? family)
            || cluster.FontInkSource is null) return geometry;
        return geometry with
        {
            InkBounds = cluster.FontInkSource(cluster.Target.UnitIndex, family), MappedInkVertices = default,
        };
    }
}
