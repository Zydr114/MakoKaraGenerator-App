using System.Collections.Immutable;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.Rendering;

/// <summary>由已验证包元数据投影唯一 SDK 资源目录；本函数不替代源码及 native 资源门禁。</summary>
public static class EffectPackageResourceCatalog
{
    /// <summary>完整投影图、材质、图片与 SVG 固定档位，不按文件名猜测资源类型。</summary>
    public static ResourceCatalog Create(EffectPackageDefinition definition)
    {
        ArgumentNullException.ThrowIfNull(definition);
        ResourceCatalog catalog = new(definition.Contents.PackageId, definition.Contents.Revision,
            [.. definition.Materials.Select(material => material.Id)],
            [.. definition.Graphs.Select(graph => graph.Id)], definition.ImagePaths,
            [.. definition.SvgResources.ById.Values.Where(resource => resource.Mode == SvgResourceMode.Vector).Select(resource => resource.Id)],
            definition.SvgResources.ById.Values.Where(resource => resource.Mode == SvgResourceMode.Atlas)
                .ToImmutableDictionary(resource => resource.Id, resource => resource.Variants.Select(variant => variant.Id).ToImmutableArray(), StringComparer.Ordinal));
        if (definition.Contents.Requires.Contains(CapabilityNames.FontHandle, StringComparer.Ordinal))
        {
            var fonts = ImmutableDictionary.CreateBuilder<string, (string Digest, int Count)>(StringComparer.Ordinal);
            foreach (var file in definition.Contents.Files.Where(static item => item.Role == "font"))
            {
                var bytes = file.Content.AsSpan();
                uint count = 1;
                if (bytes.StartsWith("ttcf"u8))
                {
                    count = bytes.Length < 12 ? 0 : System.Buffers.Binary.BinaryPrimitives.ReadUInt32BigEndian(bytes[8..]);
                    if (count == 0 || count > (bytes.Length - 12) / 4)
                        throw new EffectPackageException("PackageFontInvalid", file.Path, "固定字体集合索引无效。");
                }
                fonts.Add(file.Path, (file.Sha256, (int)count));
            }
            catalog = catalog.WithFonts(fonts.ToImmutable());
        }
        if (definition.Contents.Requires.Contains(CapabilityNames.GlyphSet, StringComparer.Ordinal))
        {
            var sets = ImmutableDictionary.CreateBuilder<string, GlyphSet>(StringComparer.Ordinal);
            foreach (var set in definition.Contents.GlyphSets)
            {
                var layers = set.Layers.ToImmutableDictionary(static item => item.Key,
                    item => catalog.GetImage(item.Value), StringComparer.Ordinal);
                var glyphs = ImmutableDictionary.CreateBuilder<string, GlyphSetEntry>(StringComparer.Ordinal);
                foreach (var glyph in set.Glyphs)
                {
                    double x = glyph.Cell % set.Columns, y = glyph.Cell / set.Columns;
                    Rect2 source = new(x / set.Columns, y / set.Rows, (x + 1) / set.Columns, (y + 1) / set.Rows);
                    glyphs.Add(glyph.Text, new(glyph.Text, layers, source, set.UnitsPerEm, glyph.Baseline,
                        set.Padding, glyph.OffsetX, glyph.OffsetY, glyph.Scale));
                }
                sets.Add(set.Id, new(new(definition.Contents.PackageId, definition.Contents.Revision, set.Id), glyphs.ToImmutable()));
            }
            catalog = catalog.WithGlyphSets(sets.ToImmutable());
        }
        if (!definition.Controllers.Any(controller => controller.Capabilities.Contains(CapabilityNames.GraphParamsDynamic)))
            return catalog;
        var metadata = ImmutableDictionary.CreateBuilder<string, ShaderMetadata>(StringComparer.Ordinal);
        foreach (var graph in definition.Graphs) Add(graph.Id, graph.GraphPath);
        foreach (var material in definition.Materials) Add(material.Id, material.GraphPath);
        return catalog.WithShaderDefinitions(metadata.ToImmutable());

        void Add(string exportId, string path)
        {
            var slots = ImmutableDictionary.CreateBuilder<(string Node, string Name), UniformValueKind>();
            var plan = definition.ImageGraphs[path].Plan;
            foreach (var shader in plan.Nodes.OfType<ImageGraphNode.RuntimeShader>())
            {
                foreach (var item in plan.Programs[shader.ProgramId].Uniforms)
                {
                    if (item.ArrayLength is not null || !shader.Uniforms.ContainsKey(item.Name)) continue;
                    UniformValueKind? kind = item.Kind switch
                    {
                        ShaderUniformKind.Float => UniformValueKind.Float,
                        ShaderUniformKind.Float2 => UniformValueKind.Float2,
                        ShaderUniformKind.Float3 => UniformValueKind.Float3,
                        ShaderUniformKind.Float4 => UniformValueKind.Float4,
                        ShaderUniformKind.Color => UniformValueKind.Color,
                        _ => null,
                    };
                    if (kind.HasValue) slots.Add((shader.Id, item.Name), kind.Value);
                }
                foreach (var child in shader.Children)
                    if (MaterialUniformValidation.IsTextureSlot(plan, shader, child.Key))
                        slots.Add((shader.Id, child.Key), UniformValueKind.Texture);
            }
            metadata.Add(exportId, new(ResolveParameters(definition, catalog, exportId), slots.ToImmutable()));
        }
    }

    /// <summary>按导出声明构造完整 SDK 参数，动态槽默认值与静态绑定执行同一套投影。</summary>
    public static ParameterValues ResolveParameters(EffectPackageDefinition definition, ResourceCatalog resources,
        string exportId, ReadOnlyMemory<byte> overrides = default, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(definition);
        ArgumentNullException.ThrowIfNull(resources);
        var resolved = definition.ResolveParameters(exportId, overrides, cancellationToken);
        ParameterValues values = new(resolved.Select(pair => KeyValuePair.Create(pair.Key, ToSdk(pair.Value, resources))));
        values.ValidateResources(resources);
        return values;
    }

    private static ParameterValue ToSdk(EffectParameterValue value, ResourceCatalog resources) => value switch
    {
        EffectParameterValue.Number number => new ParameterValue.Number(number.Value),
        EffectParameterValue.Whole integer => new ParameterValue.Whole(integer.Value),
        EffectParameterValue.Toggle boolean => new ParameterValue.Toggle(boolean.Value),
        EffectParameterValue.Duration duration => new ParameterValue.Duration(duration.Value),
        EffectParameterValue.Choice choice => new ParameterValue.Choice(choice.Value),
        EffectParameterValue.Text text => new ParameterValue.Text(text.Value),
        EffectParameterValue.Color color => new ParameterValue.Color(new(color.R, color.G, color.B, color.A)),
        EffectParameterValue.Asset asset => new ParameterValue.Asset(resources.GetImage(asset.Path)),
        EffectParameterValue.Curve curve => new ParameterValue.Curve(curve.Value.Kind switch
        {
            "easing" => new CurveValue.Easing(curve.Value.Easing switch
            { "linear" => EasingKind.Linear, "easeOut" => EasingKind.EaseOut, "easeInOut" => EasingKind.EaseInOut, _ => throw new InvalidOperationException() }),
            "cubicBezier" => new CurveValue.CubicBezier(new(curve.Value.Points[0].X, curve.Value.Points[0].Y), new(curve.Value.Points[1].X, curve.Value.Points[1].Y)),
            "controlPoints" => new CurveValue.ControlPoints([.. curve.Value.Points.Select(point => new Point2(point.X, point.Y))]),
            _ => throw new InvalidOperationException(),
        }),
        _ => throw new InvalidOperationException("未知参数投影。"),
    };
}
