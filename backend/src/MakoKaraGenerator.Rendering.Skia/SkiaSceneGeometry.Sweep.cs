using System.Collections.Immutable;
using MakoKaraGenerator.Scripting;

namespace MakoKaraGenerator.Rendering.Skia;

public sealed partial class SkiaSceneGeometry
{
    private static ImmutableArray<TextProgressPath> RubySweepPaths(RubyLayout annotation, LineRenderGeometry geometry)
    {
        // 与 DrawRubyWipe 采用同一整形片段及单精度坐标，不重新按文字长度划分。
        float x = (float)geometry.OriginX + annotation.X;
        float y = (float)geometry.BaselineY + annotation.Baseline;
        var units = annotation.Shaped.DrawUnits;
        float center = units.IsEmpty ? y : y + (units.Min(unit => unit.Ascent) + units.Max(unit => unit.Descent)) / 2;
        if (annotation.Segments.Length == 1)
            return [new(x, x + annotation.Shaped.Width, y, center)];
        return [.. annotation.Segments.Select(piece => new TextProgressPath(x + piece.Left, x + piece.Right, y, center))];
    }
}
