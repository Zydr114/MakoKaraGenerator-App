using System.Collections.Immutable;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Scripting;

namespace MakoKaraGenerator.Rendering;

/// <summary>按控制器执行顺序收集的单个歌词元素排版声明。作用域随真实片段和父链解算。</summary>
public readonly record struct TokenTypographyRule(
    TokenId Token, EffectBinding Binding, string? FamilyName, float? SizePx);

/// <summary>仅用于本次渲染的排版信息。保留编辑文档和真实歌词时间，覆盖不进入工程持久化。</summary>
public sealed class TokenTypographyProjection
{
    private readonly ILookup<string, TokenTypographyRule> _rules;

    private TokenTypographyProjection(IEnumerable<TokenTypographyRule> rules)
        => _rules = rules.ToLookup(static rule => rule.Token.Value, StringComparer.Ordinal);

    /// <summary>为独立效果会话生成排版视图，复用已经按真实字簇合并的字幕目录。</summary>
    public static ProjectSnapshot Bind(ProjectSnapshot snapshot, ImmutableArray<TokenTypographyRule> rules)
    {
        ArgumentNullException.ThrowIfNull(snapshot);
        if (rules.IsDefaultOrEmpty) return snapshot;
        var view = snapshot with { TokenTypography = new(rules) };
        TextPresentationCatalog.ShareMeasuredCatalog(snapshot, view);
        return view;
    }

    internal PresetStyleResolution Resolve(PresetStyleResolution basis, string? tokenId,
        string? clipId, ImmutableArray<string> path)
    {
        if (tokenId is null) return basis;
        var family = basis.Style.FontFamilyName;
        float size = basis.Style.FontSizePx;
        foreach (var rule in _rules[tokenId])
        {
            // 绑定允许的源 Token 已在声明阶段筛选。仅片段与节点还需判定本次实际装载。
            if (rule.Binding is EffectBinding.Clips clips && (clipId is null || !clips.Ids.Contains(new(clipId)))) continue;
            if (rule.Binding is EffectBinding.Node node && (path.IsEmpty ||
                (node.IncludeDescendants ? !path.Contains(node.Id.Value) : path[^1] != node.Id.Value))) continue;
            family = rule.FamilyName ?? family;
            size = rule.SizePx ?? size;
        }
        if (size == basis.Style.FontSizePx && family == basis.Style.FontFamilyName) return basis;
        var result = basis.Style with { FontFamilyName = family, FontSizePx = size };
        if (!result.Ruby.IsValidForFont(size))
            throw new PreparedFrameException("InvalidFontSize", "排版字号与注音比例的乘积无效。");
        return basis.WithStyle(result);
    }
}
