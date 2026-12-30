using System.Collections.Immutable;
using System.Diagnostics.CodeAnalysis;

namespace MakoKaraGenerator.Scripting.V2;

/// <summary>同一真实字簇的一个图层。归一化裁片已包含四边留白。</summary>
public readonly record struct GlyphSetLayer
{
    internal GlyphSetLayer(ImageHandle image, Rect2 source) { Image = image; Source = source; }

    /// <summary>所属固定包内的图集。</summary>
    public ImageHandle Image { get; }
    /// <summary>相对于整张图集的 [0,1]² 裁片。</summary>
    public Rect2 Source { get; }
}

/// <summary>完整字簇的绘制参数，设计单位以字身左上为原点，向右和向下为正。</summary>
public sealed class GlyphSetEntry
{
    // 所有条目共享同一份图层表，避免字形数 × 图层数的投影开销。
    private readonly ImmutableDictionary<string, ImageHandle> _layers;
    internal GlyphSetEntry(string text, ImmutableDictionary<string, ImageHandle> layers, Rect2 source,
        double unitsPerEm, double baseline, double padding, double offsetX, double offsetY, double scale)
    {
        Text = text; _layers = layers; Source = source;
        UnitsPerEm = unitsPerEm; Baseline = baseline; Padding = padding;
        OffsetX = offsetX; OffsetY = offsetY; Scale = scale;
    }

    /// <summary>按原样精确匹配的完整文本。</summary>
    public string Text { get; }
    /// <summary>不含留边的设计字身尺寸。</summary>
    public double UnitsPerEm { get; }
    /// <summary>字身顶边到基线的设计单位数。</summary>
    public double Baseline { get; }
    /// <summary>每边超出字身的设计单位数。</summary>
    public double Padding { get; }
    /// <summary>水平偏移，单位与字身相同。</summary>
    public double OffsetX { get; }
    /// <summary>垂直偏移，单位与字身相同。</summary>
    public double OffsetY { get; }
    /// <summary>字形相对字号的绘制倍率，不修改字位。</summary>
    public double Scale { get; }
    /// <summary>图层共用的归一化裁片。</summary>
    public Rect2 Source { get; }

    /// <summary>按名称读取裁片，缺失时抛出 KeyNotFoundException。</summary>
    public GlyphSetLayer GetLayer(string name) => TryGetLayer(name, out var layer)
        ? layer : throw new KeyNotFoundException("MissingResource: glyphLayer:" + name);

    /// <summary>查询可选图层。未声明时返回 false。</summary>
    public bool TryGetLayer(string name, out GlyphSetLayer layer)
    {
        ArgumentNullException.ThrowIfNull(name);
        if (_layers.TryGetValue(name, out var image)) { layer = new(image, Source); return true; }
        layer = default;
        return false;
    }
}

/// <summary>包内固定字形集。整字簇精确查找，未匹配时作者可以保留原字形。</summary>
public sealed class GlyphSet
{
    private readonly ImmutableDictionary<string, GlyphSetEntry> _glyphs;
    internal GlyphSet(ResourceIdentity identity, ImmutableArray<GlyphSetEntry> entries)
    {
        Identity = identity;
        Entries = entries;
        _glyphs = entries.ToImmutableDictionary(static entry => entry.Text, StringComparer.Ordinal);
    }

    /// <summary>包、修订与逻辑字形集 ID。</summary>
    public ResourceIdentity Identity { get; }
    /// <summary>按描述文件中的声明顺序枚举完整字簇，便于在 Declare 中一次预建字面。</summary>
    public ImmutableArray<GlyphSetEntry> Entries { get; }
    /// <summary>文本映射数。</summary>
    public int Count => _glyphs.Count;
    /// <summary>按完整序列精确查找，缺失时抛出 KeyNotFoundException。</summary>
    public GlyphSetEntry GetGlyph(string text) => TryGetGlyph(text, out var entry)
        ? entry : throw new KeyNotFoundException("MissingResource: glyph:" + text);

    /// <summary>按 ordinal 匹配，不做 Unicode 归一化、不拆分连字。</summary>
    public bool TryGetGlyph(string text, [NotNullWhen(true)] out GlyphSetEntry? entry)
        => _glyphs.TryGetValue(text, out entry);
}
