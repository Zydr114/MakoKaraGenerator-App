using System.Globalization;

namespace MakoKaraGenerator.Rendering;

/// <summary>前奏单元在文字特效中的稳定源身份。</summary>
public static class LeadInSyntheticTokenId
{
    /// <summary>前奏单元使用的保留前缀。</summary>
    public const string Prefix = "__mako_leadin__/";

    /// <summary>以转义后的前奏身份和从零开始的单元序号构造源身份。</summary>
    public static string Create(string cueId, int unitIndex)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(cueId);
        ArgumentOutOfRangeException.ThrowIfNegative(unitIndex);
        return Prefix + Uri.EscapeDataString(cueId) + "/" + unitIndex.ToString(CultureInfo.InvariantCulture);
    }

    /// <summary>判断身份是否带有前奏保留前缀。</summary>
    public static bool IsSynthetic(string? tokenId) => tokenId?.StartsWith(Prefix, StringComparison.Ordinal) == true;

    /// <summary>解析规范身份，返回原始前奏身份与单元序号。</summary>
    public static bool TryParse(string? tokenId, out string cueId, out int unitIndex)
    {
        cueId = string.Empty;
        unitIndex = -1;
        if (tokenId is null || !IsSynthetic(tokenId)) return false;
        int separator = tokenId.IndexOf('/', Prefix.Length);
        if (separator <= Prefix.Length || !int.TryParse(tokenId.AsSpan(separator + 1), NumberStyles.None,
                CultureInfo.InvariantCulture, out int index)) return false;
        string decoded = Uri.UnescapeDataString(tokenId[Prefix.Length..separator]);
        if (string.IsNullOrWhiteSpace(decoded) || Create(decoded, index) != tokenId) return false;
        cueId = decoded;
        unitIndex = index;
        return true;
    }
}
