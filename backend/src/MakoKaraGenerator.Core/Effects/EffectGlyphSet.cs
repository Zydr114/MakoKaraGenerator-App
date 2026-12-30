using System.Collections.Immutable;
using System.Text.Json;
using static MakoKaraGenerator.Core.Effects.EffectPackageJson;

namespace MakoKaraGenerator.Core.Effects;

/// <summary>经过闭包校验的单个完整字簇条目。位移、基线均为设计单位。</summary>
public sealed record EffectGlyphCell(string Text, int Cell, double Baseline, double OffsetX, double OffsetY, double Scale);

/// <summary>包内字形集。所有图层使用同一行列网格。留边已包含在单元图片内。</summary>
public sealed record EffectGlyphSet(string Id, double UnitsPerEm, double Padding, int Columns, int Rows,
    ImmutableDictionary<string, string> Layers, ImmutableArray<EffectGlyphCell> Glyphs)
{
    /// <summary>只通过包级 requires 显式启用。</summary>
    public const string Capability = "resources.glyphSet";

    /// <summary>每张关联图片须能切分为整像素单元，防止采样进入相邻字面。</summary>
    public void ValidateGrid(string imagePath, int width, int height)
    {
        if (Layers.ContainsValue(imagePath) && (width < Columns || height < Rows || width % Columns != 0 || height % Rows != 0))
            throw Error("PackageGlyphSetGridInvalid", imagePath, "图集像素尺寸无法按字形集行列等分：" + Id);
    }

    internal static ImmutableArray<EffectGlyphSet> Read(List<EffectPackageFile> files, CancellationToken cancellationToken)
    {
        var sets = ImmutableArray.CreateBuilder<EffectGlyphSet>();
        var ids = new HashSet<string>(StringComparer.Ordinal);
        var images = files.Where(static file => file.Role == "image").Select(static file => file.Path)
            .ToHashSet(StringComparer.Ordinal);
        int remainingBytes = 8 * 1024 * 1024, remainingGlyphs = 65536;
        foreach (var file in files.Where(static file => file.Role == "glyphSet"))
        {
            cancellationToken.ThrowIfCancellationRequested();
            string path = file.Path;
            if (sets.Count == 128 || file.Content.Length > remainingBytes)
                throw Error("PackageGlyphSetBudgetExceeded", path, "全包字形集最多 128 个，描述合计不得超过 8 MiB。");
            remainingBytes -= file.Content.Length;
            _ = file.ReadUtf8();
            using var document = ReadJson(file.Content.AsMemory(), path);
            var root = document.RootElement;
            Keys(root, path, ["id", "unitsPerEm", "atlas", "layers", "glyphs"], ["glyphSetVersion", "baseline"]);
            if (root.TryGetProperty("glyphSetVersion", out var version) && Whole(version, path + ".glyphSetVersion") != 1)
                throw Error("PackageGlyphSetVersionMismatch", path + ".glyphSetVersion", "字形集只支持版本 1。");
            string id = RequiredText(root, "id", path);
            ValidateName(id, path + ".id");
            if (!ids.Add(id)) throw Error("PackageGlyphSetDuplicate", path + ".id", "包内字形集身份重复。");
            double em = Number(root.GetProperty("unitsPerEm"), path + ".unitsPerEm");
            if (em is < 1 or > 65536) throw Range(path + ".unitsPerEm");
            double baseline = Optional(root, "baseline", path, em * .88, 4 * em);
            var atlas = root.GetProperty("atlas");
            Keys(atlas, path + ".atlas", ["columns", "rows"], ["padding"]);
            int columns = Integer(atlas, "columns", path + ".atlas", 1, 4096);
            int rows = Integer(atlas, "rows", path + ".atlas", 1, 4096);
            double padding = Optional(atlas, "padding", path + ".atlas", 0, em);
            if (padding < 0) throw Range(path + ".atlas.padding");

            var layers = ImmutableDictionary.CreateBuilder<string, string>(StringComparer.Ordinal);
            foreach (var item in Object(root, "layers", path))
            {
                string field = path + ".layers." + item.Name;
                ValidateName(item.Name, field);
                if (layers.Count == 16) throw Error("PackageGlyphSetBudgetExceeded", field, "每个字形集最多 16 层。");
                string image = String(item.Value, field);
                if (!images.Contains(image)) throw Error("PackageGlyphSetImageMissing", field, "图层须引用本包 role=image 文件。");
                if (!layers.TryAdd(item.Name, image)) throw Error("PackageJsonDuplicateKey", field, "图层名重复。");
            }
            if (layers.Count == 0) throw Error("PackageGlyphSetEmpty", path + ".layers", "字形集须包含至少一个图层。");

            var glyphs = ImmutableArray.CreateBuilder<EffectGlyphCell>();
            HashSet<string> labels = new(StringComparer.Ordinal);
            foreach (var entry in Object(root, "glyphs", path))
            {
                cancellationToken.ThrowIfCancellationRequested();
                if (--remainingGlyphs < 0) throw Error("PackageGlyphSetBudgetExceeded", path + ".glyphs", "全包最多 65536 个字形。");
                string text = entry.Name;
                string field = path + ".glyphs." + text;
                ValidateName(text, field);
                if (!labels.Add(text)) throw Error("PackageJsonDuplicateKey", field, "字形文本重复。");
                var value = entry.Value;
                Keys(value, field, ["cell"], ["baseline", "offsetX", "offsetY", "scale"]);
                double scale = Optional(value, "scale", field, 1, 16);
                if (scale < .001) throw Range(field + ".scale");
                glyphs.Add(new(text, Integer(value, "cell", field, 0, columns * rows - 1),
                    Optional(value, "baseline", field, baseline, 4 * em),
                    Optional(value, "offsetX", field, 0, 4 * em),
                    Optional(value, "offsetY", field, 0, 4 * em), scale));
            }
            if (glyphs.Count == 0) throw Error("PackageGlyphSetEmpty", path + ".glyphs", "字形集须包含至少一个字形。");
            sets.Add(new(id, em, padding, columns, rows, layers.ToImmutable(), glyphs.ToImmutable()));
        }
        return sets.ToImmutable();
    }

    private static JsonElement.ObjectEnumerator Object(JsonElement root, string key, string path) =>
        root.GetProperty(key).ValueKind == JsonValueKind.Object ? root.GetProperty(key).EnumerateObject() : throw Type(path + "." + key);

    private static void ValidateName(string name, string path)
    {
        if (string.IsNullOrWhiteSpace(name) || name.Length > 256 || name.Any(char.IsControl)) throw Range(path);
    }

    private static int Integer(JsonElement source, string key, string path, int min, int max)
    {
        long number = Whole(source.GetProperty(key), path + "." + key);
        return number >= min && number <= max ? (int)number : throw Range(path + "." + key);
    }

    private static double Optional(JsonElement source, string key, string path, double fallback, double limit)
    {
        if (!source.TryGetProperty(key, out var field)) return fallback;
        double number = Number(field, path + "." + key);
        return Math.Abs(number) <= limit ? number : throw Range(path + "." + key);
    }
}
