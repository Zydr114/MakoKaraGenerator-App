using MakoKaraGenerator.Core.Projects;

namespace MakoKaraGenerator.MkfxCli.Preview;

internal static class PreviewLyricStyle
{
    private static readonly MaterialSpec White = new MaterialSpec.Solid(RgbaColor.White);
    private static readonly MaterialSpec Pink = new MaterialSpec.Gradient(GradientSpec.Create(
        [new(0, new(255, 100, 170)), new(1, new(180, 75, 200))],
        angleDegrees: 90, coordinateSpace: GradientCoordinateSpace.Glyph));

    // 先设置预览外观，再让效果包覆盖指定的填充或描边槽位。
    internal static Project Apply(Project baseline)
    {
        var style = baseline.LyricStyle;
        float inner = Math.Max(1f, style.FontSizePx * .035f);
        float outer = Math.Max(.75f, style.FontSizePx * .022f);
        var unsung = Outline(style.Unsung.Strokes, Pink, White);
        var sung = Outline(style.ResolveSung().Strokes, White, Pink);
        // 墨迹间距还要容纳正文和半字号注音的两圈描边。
        float stroke = Math.Max(unsung.TotalWidthPx, sung.TotalWidthPx);
        var preview = style with
        {
            Ruby = style.Ruby with { GapPx = 1.5 * stroke + Math.Max(1, style.FontSizePx * .04) },
            Unsung = style.Unsung with { Fill = new() { Material = White }, Strokes = unsung },
            Sung = style.Sung with { Fill = new() { Material = Pink }, Strokes = Followable.Set(sung) },
        };
        return baseline with { StyleOverride = LyricStyleOverride.FromStyle(preview) };

        // 描边从内向外排列，保留材质包需要的第三、第四层及其索引。
        StrokeLayers Outline(StrokeLayers layers, MaterialSpec inside, MaterialSpec outside) =>
        [
            new StrokeSpec { WidthPx = inner, Material = inside },
            new StrokeSpec { WidthPx = outer, Material = outside },
            .. layers.Skip(2),
        ];
    }
}
