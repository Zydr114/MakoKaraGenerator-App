using System.Collections.Immutable;
using MakoKaraGenerator.Core.Lyrics;

namespace MakoKaraGenerator.Core.Projects;

/// <summary>工程中的演唱者身份、显示名与分色。</summary>
public sealed record PerformerDefinition
{
    /// <summary>歌词标注引用的稳定标识。</summary>
    public required string Id { get; init; }
    /// <summary>显示名。</summary>
    public required string Name { get; init; }
    /// <summary>样式表达式使用的颜色。</summary>
    public RgbaColor Color { get; init; }
    /// <summary>身份与显示名均非空白。</summary>
    public bool IsValid => !string.IsNullOrWhiteSpace(Id) && !string.IsNullOrWhiteSpace(Name);

    /// <summary>创建演唱者，去除显示名两端的空白。</summary>
    public static PerformerDefinition Create(string id, string name, RgbaColor color)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(id);
        ArgumentException.ThrowIfNullOrWhiteSpace(name);
        return new() { Id = id, Name = name.Trim(), Color = color };
    }
}

/// <summary>按歌词层级继承演唱者，并按标注顺序解析分色。</summary>
public static class PerformerColorResolver
{
    /// <summary>显式空列表阻断继承。</summary>
    public static ImmutableArray<string> ResolvePerformerIds(LyricBranch branch, LyricLine? line = null, LyricToken? token = null)
        => token?.PerformerIds ?? line?.PerformerIds ?? branch.PerformerIds ?? [];

    /// <summary>忽略已经失效的引用。</summary>
    public static ImmutableArray<RgbaColor> ResolvePerformerColors(IReadOnlyDictionary<string, RgbaColor> performers, ImmutableArray<string> ids)
    {
        if (ids.IsDefaultOrEmpty) return [];
        var colors = ImmutableArray.CreateBuilder<RgbaColor>(ids.Length);
        foreach (var id in ids)
            if (!string.IsNullOrWhiteSpace(id) && performers.TryGetValue(id, out var color)) colors.Add(color);
        return colors.DrainToImmutable();
    }
}
