using System.Collections.Immutable;
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.V2;
using MakoKaraGenerator.Text;

namespace MakoKaraGenerator.Rendering.Skia;

public sealed partial class SkiaSceneGeometry
{
    // 仅缓存原点处的字形，字位和基线取决于当次装载。逐帧换字体不挤占整行布局的缓存。
    private LayoutCache? _clusterFonts;

    internal readonly record struct ClusterDrawing(ShapedDrawUnit Unit, TextLayoutOptions Options);

    private static ClusterTypography ReadTypography(TextLayoutOptions options, ShapedDrawUnit unit) =>
        new(FontHandle.IsKey(options.FamilyName) ? unit.FamilyName : options.FamilyName,
            unit.FamilyName, options.FontSizePx, options.FontWeight, options.IsBold, options.IsItalic);

    // 与原轮廓入口一样按行共享，不在准备帧内持有原生字体或设备。
    private sealed class ClusterFontSource(WeakReference<SkiaSceneGeometry> owner, LineLayout layout,
        double origin, double baseline)
    {
        // 历史粒子可在一次查询内多次采到同一字簇。按点数和族名数量同时限制每行缓存。
        private Dictionary<(int Index, string Family), GlyphOutlineResult>? _outlines;
        private int _remainingPoints = Path2Builder.MaximumSegments;

        internal GlyphOutlineResult Outline(int index, string family)
        {
            if (!owner.TryGetTarget(out var scene)) return default;
            lock (scene._synchronizationRoot)
            {
                if (scene._disposed) return default;
                if (_outlines is not null && _outlines.TryGetValue((index, family), out var cached)) return cached;
                var drawing = scene.ResolveClusterFont(layout.Shaped, index, layout.OptionsAt(index), family);
                var result = scene._layoutEngine.GetOutline(layout.Shaped, drawing.Options, drawing.Unit, origin, baseline);
                int points = result.Outline?.Contours.Sum(static contour => contour.Points.Length) ?? 1;
                if (_outlines is not { Count: >= 128 } && points <= _remainingPoints)
                {
                    (_outlines ??= []).Add((index, family), result);
                    _remainingPoints -= points;
                }
                return result;
            }
        }

        internal Rect2? Ink(int index, string family)
        {
            if (!owner.TryGetTarget(out var scene)) return null;
            lock (scene._synchronizationRoot)
            {
                if (scene._disposed) return null;
                var drawing = scene.ResolveClusterFont(layout.Shaped, index, layout.OptionsAt(index), family);
                return Union(null, drawing.Unit.Glyphs.Select(glyph => glyph.InkBounds is { } ink
                    ? (Rect2?)new Rect2(origin + ink.Left, baseline + ink.Top, origin + ink.Right, baseline + ink.Bottom)
                    : null));
            }
        }
    }

    internal ClusterDrawing ResolveClusterFont(ShapedLine line, int index, TextLayoutOptions options, string family)
    {
        var slot = line.DrawUnits[index];
        bool exact = FontHandle.IsKey(family);
        bool distinctFaces = exact || FontHandle.IsKey(options.FamilyName);
        if (family == options.FamilyName || (!distinctFaces && family == slot.FamilyName)) return new(slot, options);

        // 只取一个已经验证可独立绘制的完整字簇。源字距已经算入分配宽度，拆开的新字形之间不再加字距。
        var drawing = options with { FamilyName = family, LetterSpacingPx = 0 };
        string text = line.Text.Substring(slot.Utf16Start, slot.Utf16Length);
        var cache = _clusterFonts ??= new LayoutCache(512);
        var replacement = cache.GetOrAdd(LayoutKey.Create(text, drawing), _layoutEngine, text, drawing);
        if (replacement.HasMissingGlyphs || replacement.DrawUnits.IsEmpty) return new(slot, options);
        string actual = replacement.DrawUnits[0].FamilyName;
        if ((!distinctFaces && actual == slot.FamilyName)
            || (exact && replacement.Elements.Any(static unit => unit.IsFallback))) return new(slot, options);

        // 多个新字形（例如 ffi）仍占据一个稳定绘制单元。该单元只允许一个字体内部的 glyph ID。
        float dx = slot.X + (slot.Advance - replacement.Width) / 2;
        var glyphs = ImmutableArray.CreateBuilder<ShapedGlyph>();
        foreach (var unit in replacement.DrawUnits)
        {
            if (unit.FamilyName != actual) return new(slot, options);
            foreach (var glyph in unit.Glyphs)
                glyphs.Add(glyph with
                {
                    X = glyph.X + dx,
                    InkBounds = glyph.InkBounds is { } ink
                        ? ink with { Left = ink.Left + dx, Right = ink.Right + dx } : null,
                });
        }
        return new(slot with { FamilyName = actual, Glyphs = glyphs.ToImmutable() }, drawing);
    }
}
