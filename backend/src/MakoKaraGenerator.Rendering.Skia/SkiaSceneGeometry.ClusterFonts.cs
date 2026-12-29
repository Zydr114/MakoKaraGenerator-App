using System.Collections.Immutable;
using MakoKaraGenerator.Text;

namespace MakoKaraGenerator.Rendering.Skia;

public sealed partial class SkiaSceneGeometry
{
    // 仅缓存原点处的字形，字位和基线取决于当次装载。逐帧换字体不挤占整行布局的缓存。
    private LayoutCache? _clusterFonts;

    internal readonly record struct ClusterDrawing(ShapedDrawUnit Unit, TextLayoutOptions Options);

    internal ClusterDrawing ResolveClusterFont(ShapedLine line, int index, TextLayoutOptions options, string family)
    {
        var slot = line.DrawUnits[index];
        if (family == options.FamilyName || family == slot.FamilyName) return new(slot, options);

        // 只取一个已经验证可独立绘制的完整字簇。源字距已经算入分配宽度，拆开的新字形之间不再加字距。
        var drawing = options with { FamilyName = family, LetterSpacingPx = 0 };
        string text = line.Text.Substring(slot.Utf16Start, slot.Utf16Length);
        var cache = _clusterFonts ??= new LayoutCache(512);
        var replacement = cache.GetOrAdd(LayoutKey.Create(text, drawing), _layoutEngine, text, drawing);
        if (replacement.HasMissingGlyphs || replacement.DrawUnits.IsEmpty) return new(slot, options);
        string actual = replacement.DrawUnits[0].FamilyName;
        if (actual == slot.FamilyName) return new(slot, options);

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
