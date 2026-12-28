using System.Collections.Immutable;
using MakoKaraGenerator.Core.Effects;

namespace MakoKaraGenerator.Core.Projects;

/// <summary>独立字幕用未唱态作为静态文字外观，位置与缩放由场景参考框负责。</summary>
public static class TextBlockStyleSupport
{
    /// <summary>整块、行和片段允许的手动外观属性。</summary>
    public static bool IsSupported(LyricStyleProperty property) => property is
        >= LyricStyleProperty.FontFamilyName and <= LyricStyleProperty.LetterSpacingPx
        or LyricStyleProperty.UnsungFill or LyricStyleProperty.UnsungStrokes
        or >= LyricStyleProperty.UnsungShadow and <= LyricStyleProperty.UnsungShadowSpreadPx
        or >= LyricStyleProperty.UnsungGlow and <= LyricStyleProperty.UnsungGlowSpreadPx
        or LyricStyleProperty.Opacity;

    internal static LyricStyleOverride Project(LyricStyleOverride style)
        => new() { Typography = style.Typography, Unsung = style.Unsung, Opacity = style.Opacity };

    internal static bool SupportsOutput(EffectExportDefinition export)
        => export.Outputs.Any(output => output.Target == "group" || output.Kind == "Overlay");
}

/// <summary>独立字幕的初始外观。工程应用固定创建时的画布字号。</summary>
public static class TextBlockPresets
{
    /// <summary>对应编排页提供的初始结构。</summary>
    public static ImmutableArray<string> Keys { get; } = ["intro", "corner", "credits", "blank"];

    /// <summary>按画布高度建立内置模板快照。仅指定设计需要的属性，其余继续继承。</summary>
    public static StyleTemplate Create(string preset, int canvasHeight)
    {
        string name = preset switch
        {
            "intro" => "片头字幕",
            "corner" => "角标字幕",
            "credits" => "片尾署名",
            "blank" => "基础字幕",
            _ => throw new ArgumentOutOfRangeException(nameof(preset)),
        };
        var style = LyricStyle.Default with
        {
            FontSizePx = Math.Max(1, (float)Math.Round((preset == "corner" ? 32d : 42d) * canvasHeight / 1080, MidpointRounding.AwayFromZero)),
            UnsungColor = RgbaColor.White,
            Shadow = new() { Color = new(0, 0, 0, 255), Opacity = .5f, DistancePx = 2, BlurRadiusPx = 5 },
        };
        return StyleTemplate.Create("builtin:text-block-" + preset, name, StyleTemplateKind.Composite, style,
            [LyricStyleProperty.FontSizePx, LyricStyleProperty.UnsungFill, LyricStyleProperty.UnsungShadow]);
    }
}
