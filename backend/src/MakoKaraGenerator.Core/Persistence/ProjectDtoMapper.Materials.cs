using MakoKaraGenerator.Core.StyleExpressions;
using System.Text.Json;
using MakoKaraGenerator.Core.Diagnostics;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Projects;
using static MakoKaraGenerator.Core.Effects.EffectPackageJson;

namespace MakoKaraGenerator.Core.Persistence;

// 材质判别编码只有一套读取规则；非法对象不能退回纯色后被重新保存。
internal static partial class ProjectDtoMapper
{
    private static JsonElement ToDto(FillSpec fill) => WriteMaterial(fill.Material);

    private static JsonElement WriteMaterial(MaterialSpec material) => material switch
    {
        MaterialSpec.ColorExpression { IsValid: true } expression => JsonSerializer.SerializeToElement(new { kind = "expression", expression = expression.Expression.Source }),
        MaterialSpec.Solid solid => JsonSerializer.SerializeToElement(new { kind = "solid", color = solid.Color.ToHex() }),
        MaterialSpec.Gradient gradient => JsonSerializer.SerializeToElement(new { kind = "gradient", gradient = ToDto(gradient.Value) }, ProjectJson.Options),
        MaterialSpec.PackageMaterial package => JsonSerializer.SerializeToElement(new
        {
            kind = "packageMaterial", packageId = package.PackageId, revision = package.Revision, exportId = package.ExportId,
            parameters = JsonSerializer.Deserialize<JsonElement>(package.Parameters.Json),
        }, ProjectJson.Options),
        _ => throw new ArgumentException("未知源材质。", nameof(material)),
    };

    private static MaterialSpec ReadMaterial(JsonElement value, string path, List<ProjectIssue> issues,
        bool allowUnsupportedGradients = false)
    {
        string kind = RequiredText(value, "kind", path);
        switch (kind)
        {
            case "expression":
                Keys(value, path, ["kind", "expression"], []);
                return new MaterialSpec.ColorExpression(ParseExpression(RequiredText(value, "expression", path),
                    StyleExpressionResultKind.Color, path + ".expression"));
            case "solid":
                Keys(value, path, ["kind", "color"], []);
                return new MaterialSpec.Solid(ReadMaterialColor(value.GetProperty("color"), path + ".color"));
            case "gradient":
                Keys(value, path, ["kind", "gradient"], []);
                JsonElement gradient = value.GetProperty("gradient");
                Keys(gradient, path + ".gradient", ["kind", "angleDegrees", "centerX", "centerY", "radiusX", "radiusY", "coordinateSpace", "colorSpace", "huePath"], ["stops", "stopsExpression"]);
                ReadMaterialEnum<GradientKind>(gradient, "kind", path + ".gradient");
                ReadMaterialEnum<GradientCoordinateSpace>(gradient, "coordinateSpace", path + ".gradient");
                ReadMaterialEnum<GradientColorSpace>(gradient, "colorSpace", path + ".gradient");
                ReadMaterialEnum<GradientHuePath>(gradient, "huePath", path + ".gradient");
                if (gradient.TryGetProperty("stops", out var staticStops))
                {
                    if (gradient.TryGetProperty("stopsExpression", out _)) throw Type(path + ".gradient.stopsExpression");
                    foreach (var stop in Array(staticStops, path + ".gradient.stops"))
                    {
                        Keys(stop, path + ".gradient.stops", ["offset", "color"], []);
                        _ = ReadMaterialColor(stop.GetProperty("color"), path + ".gradient.stops.color");
                        _ = Number(stop.GetProperty("offset"), path + ".gradient.stops.offset");
                    }
                }
                GradientSpecDto dto = JsonSerializer.Deserialize<GradientSpecDto>(gradient, ProjectJson.Options)!;
                if (dto.AngleDegrees is null || dto.CenterX is null || dto.CenterY is null || dto.RadiusX is null || dto.RadiusY is null)
                    throw Error("SourceMaterialInvalid", path, "渐变几何不能为空。");
                return new MaterialSpec.Gradient(MapGradientSpec(dto, path + ".gradient", issues, allowUnsupportedGradients)
                    ?? throw Error("SourceMaterialInvalid", path, "渐变描述无效，已取消读取。"));
            case "packageMaterial":
                Keys(value, path, ["kind", "packageId", "revision", "exportId", "parameters"], []);
                return new MaterialSpec.PackageMaterial(RequiredText(value, "packageId", path), RequiredText(value, "revision", path),
                    RequiredText(value, "exportId", path), EffectParameterOverrides.Parse(value.GetProperty("parameters").GetRawText()));
            default:
                throw Error("SourceMaterialKindUnknown", path + ".kind", "未知材质类型。");
        }
    }

    private static T ReadStyleObject<T>(JsonElement value, string path) where T : class
    {
        try { return value.Deserialize<T>(ProjectJson.Options) ?? throw Type(path); }
        catch (JsonException error) { throw Error("InvalidStyleValue", path, error.Message, error); }
    }

    private static StyleExpression ParseExpression(string source, StyleExpressionResultKind kind, string path) =>
        StyleExpression.TryParse(source, kind, out var expression, out var diagnostics)
            ? expression : throw Error("InvalidStyleExpression", path, diagnostics[0].Message);

    private static JsonElement WriteExpression(OptionalValue<StyleExpression?> expression) =>
        !expression.IsSet ? default : expression.Value is null ? JsonSerializer.SerializeToElement<string?>(null)
            : WriteExpression(expression.Value);

    private static JsonElement WriteExpression(StyleExpression? expression) =>
        expression switch
        {
            null => default,
            { ExpectedResult: StyleExpressionResultKind.Color } => JsonSerializer.SerializeToElement(expression.Source),
            _ => throw new ArgumentException("单色槽位只能保存 Color 表达式。"),
        };

    private static OptionalValue<StyleExpression?> ReadColorExpression(JsonElement element, string path) => element.ValueKind switch
    {
        JsonValueKind.Undefined => default,
        JsonValueKind.Null => OptionalValue.Set<StyleExpression?>(null),
        JsonValueKind.String => OptionalValue.Set<StyleExpression?>(ParseExpression(element.GetString()!, StyleExpressionResultKind.Color, path)),
        _ => throw Type(path),
    };

    private static void ReadMaterialEnum<T>(JsonElement value, string key, string path) where T : struct, Enum
    {
        if (!Enum.GetNames<T>().Contains(RequiredText(value, key, path), StringComparer.Ordinal)) throw Type(path + "." + key);
    }

    private static RgbaColor ReadMaterialColor(JsonElement value, string path)
    {
        string color = String(value, path);
        return color.Length == 9 && color[0] == '#' && RgbaColor.TryParse(color, out var result)
            ? result : throw Error("SourceMaterialColorInvalid", path, "源材质颜色必须为 #RRGGBBAA。");
    }

    private static JsonElement ToOptionalFillOverrideDto(OptionalValue<FillSpecOverride?> value)
        => !value.IsSet || value.Value is { Material.IsSet: false } ? default
            : WriteMaterial(value.Value?.Material.Value ?? throw new ArgumentException("填充覆盖不能为 null。"));

    private static OptionalValue<FillSpecOverride?> MapOptionalFillOverride(JsonElement value, string location, List<ProjectIssue> issues)
        => value.ValueKind == JsonValueKind.Undefined ? default
            : OptionalValue.Set<FillSpecOverride?>(new FillSpecOverride { Material = OptionalValue.Set<MaterialSpec?>(ReadMaterial(value, location, issues)) });
}
