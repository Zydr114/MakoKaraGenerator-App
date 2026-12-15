using System.Collections.Immutable;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Core.Projects;
using System.Text.Json;

namespace MakoKaraGenerator.Backend.Hosting;

public sealed partial class ProjectSession
{
    // Same canonical material/gradient/color mapping as the already-delivered style API.
    internal static LyricStyle ImportTemplateLibraryStyle(CanonicalStyleDto style, bool fullTemplate = false)
    {
        MaterialSpec Material(StyleMaterialDto material) => TemplateMaterial(material, fullTemplate);
        return new()
        {
            Typography = CoreTypography(style.Typography), Unsung = CoreAppearance(style.Unsung, Material), Sung = CoreSungAppearance(style.Sung, Material),
            Ruby = style.Ruby is { } ruby ? new() { RelativeScale = ruby.RelativeScale, GapPx = ruby.GapPx } : throw new JsonException("缺少注音排版。"),
            Wipe = style.Wipe is { } wipe ? new() { FeatherRatio = wipe.FeatherRatio, Highlight = CoreHighlight(wipe.Highlight) } : throw new JsonException("缺少扫字样式。"),
            VerticalCenterRatio = style.VerticalCenterRatio, HorizontalAlignment = (LyricHorizontalAlignment)style.HorizontalAlignment,
            Opacity = style.Opacity, Scale = style.Scale,
        };
    }
    private static MaterialSpec TemplateMaterial(StyleMaterialDto material, bool fullTemplate) =>
        !fullTemplate && material is PackageStyleMaterialDto ? throw new JsonException("静态模板不支持包材质。") : CoreMaterial(material);
    internal static CanonicalStyleDto ExportTemplateLibraryStyle(LyricStyle style, bool fullTemplate = false)
    {
        try { return ProjectCanonicalStyle(style, new ReadModelBudget()); }
        catch (ReadModelBudgetExceededException) { throw new TemplateLibraryResponseBudgetException(); }
    }
    /// <summary>模板与预设的属性清单：与 styles.patch 相同的属性路径，保持原顺序。</summary>
    internal static ImmutableArray<LyricStyleProperty> ImportTemplateProperties(IEnumerable<string> properties)
    {
        ImmutableArray<LyricStyleProperty> result = [.. properties.Select(CoreStyleProperty)];
        return result.Distinct().Count() == result.Length ? result : throw new JsonException("模板属性不能重复。");
    }
    /// <summary>导出模板属性清单为属性路径，保持模板保存的顺序。</summary>
    internal static string[] ExportTemplateProperties(IEnumerable<LyricStyleProperty> properties)
        => [.. properties.Select(LyricStylePropertyExtensions.ToJsonName)];
}
