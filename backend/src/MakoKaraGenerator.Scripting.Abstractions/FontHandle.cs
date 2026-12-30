using System.Collections.Immutable;
using System.Globalization;

namespace MakoKaraGenerator.Scripting;

/// <summary>固定包内一个字体文件的指定字面。只保存逻辑身份，不持有原生对象。</summary>
public sealed record FontHandle
{
    // 只有宿主能签发此临时选择键。普通族名写入不接受控制字符，绝不按文件名或同名字体猜测。
    private static readonly System.Buffers.SearchValues<char> Digits = System.Buffers.SearchValues.Create("0123456789abcdef");
    private const string Prefix = "\u001Fmkfx-font:";
    internal FontHandle(ResourceIdentity identity, int faceIndex, string digest)
    {
        Identity = identity;
        FaceIndex = faceIndex;
        Key = KeyFor(digest, faceIndex);
    }

    /// <summary>包、修订与清单中 role=font 的逻辑路径。</summary>
    public ResourceIdentity Identity { get; }
    /// <summary>字体集合中从零开始的字面索引，单字体文件使用零。</summary>
    public int FaceIndex { get; }
    internal string Key { get; }
    internal static string KeyFor(string digest, int index) => Prefix + digest + ":" + index.ToString(CultureInfo.InvariantCulture);
    internal static bool IsKey(string? value) => value is not null && value.StartsWith(Prefix, StringComparison.Ordinal)
        && value.Length >= Prefix.Length + 66 && value[Prefix.Length + 64] == ':'
        && !value.AsSpan(Prefix.Length, 64).ContainsAnyExcept(Digits)
        && int.TryParse(value.AsSpan(Prefix.Length + 65), NumberStyles.None, CultureInfo.InvariantCulture, out _);
}

public sealed partial class ResourceCatalog
{
    private ImmutableDictionary<string, (string Digest, int Count)>? _fonts;

    internal ResourceCatalog WithFonts(ImmutableDictionary<string, (string Digest, int Count)> fonts)
    {
        var result = (ResourceCatalog)MemberwiseClone();
        result._fonts = fonts;
        return result;
    }

    /// <summary>按清单逻辑路径与集合索引取得本包固定字面。需要 resources.fontHandle。</summary>
    public FontHandle GetFont(string assetId, int faceIndex = 0)
    {
        if (_fonts is null) throw new EffectOutputException("UndeclaredCapability", "包未声明 resources.fontHandle。");
        var font = Require(_fonts, assetId, "font");
        if ((uint)faceIndex >= (uint)font.Count) throw new ArgumentOutOfRangeException(nameof(faceIndex));
        return new(new(PackageId!, Revision!, assetId), faceIndex, font.Digest);
    }

    internal string ResolveFont(FontHandle font)
    {
        ArgumentNullException.ThrowIfNull(font);
        if (_fonts is null) throw new EffectOutputException("UndeclaredCapability", "包未声明 resources.fontHandle。");
        if (!_fonts.TryGetValue(font.Identity.ExportId, out var entry)
            || font.Identity.PackageId != PackageId || font.Identity.Revision != Revision
            || (uint)font.FaceIndex >= (uint)entry.Count || font.Key != FontHandle.KeyFor(entry.Digest, font.FaceIndex))
            throw new EffectOutputException("InvalidFontResource", "字体句柄不属于本实例的固定包修订。");
        return font.Key;
    }
}
