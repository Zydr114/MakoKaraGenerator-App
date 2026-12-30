using System.Collections.Immutable;
using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.Scripting;

public sealed partial class ResourceCatalog
{
    private ImmutableDictionary<string, GlyphSet>? _glyphSets;

    internal ResourceCatalog WithGlyphSets(ImmutableDictionary<string, GlyphSet> sets)
    {
        var result = (ResourceCatalog)MemberwiseClone();
        result._glyphSets = sets;
        return result;
    }

    /// <summary>取得本包声明的固定字形集。需要 resources.glyphSet。</summary>
    public GlyphSet GetGlyphSet(string id) => _glyphSets is null
        ? throw new EffectOutputException("UndeclaredCapability", "包未声明 resources.glyphSet。")
        : Require(_glyphSets, id, "glyphSet");
}
