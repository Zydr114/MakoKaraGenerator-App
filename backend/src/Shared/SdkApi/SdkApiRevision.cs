using System.Collections.Frozen;
using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.Scripting.Compilation;

/// <summary>最低 API 与写入权限独立。新类型的全部成员属于该修订，既有类型按新增成员区分。</summary>
internal static partial class SdkApiRevision
{
    // 对照 App 的 sdk-v2-public-surface.additions.txt。该批次没有为既有成员增加同名重载。
    internal static readonly FrozenSet<string> R1 = new[]
    {
        "GeometryFollow", "GlyphAnchor", "GlyphColorMode", "GlyphStrokeCap", "SweepRegion",
        "ITokenTypographyEffect", "FontHandle", "BeatClock", "ClusterTypography", "GlyphFace", "GlyphLayer",
        "GlyphSet", "GlyphSetEntry", "GlyphShape", "SectionMap<T>", "TextWrite.FontFamily", "TextWrite.Glyph",
        "TypographyContext", "TypographyOutput", "GlyphStroke", "SingingEnvelope", "GlyphSetLayer", "LineAnimationWindow",
        "ResourceCatalog.GetFont", "ResourceCatalog.GetGlyphSet", "TextGeometryIndex.GetClusterText",
        "TextOutput.SetClusterFill", "TextOutput.SetClusterStrokes", "TextOutput.SetFont", "TextOutput.SetFontFamily",
        "TextOutput.SetGlyphFace", "TextOutput.SetGlyphShape",
        "VisualOutput.DrawAttachedAtlasSprite", "VisualOutput.DrawAttachedMesh2D", "VisualOutput.DrawAttachedPath",
        "VisualOutput.DrawAttachedSprite", "VisualOutput.DrawAttachedVector",
        "VisualOutput.DrawSweptAtlasSprite", "VisualOutput.DrawSweptMesh2D", "VisualOutput.DrawSweptPath",
        "VisualOutput.DrawSweptSprite", "VisualOutput.DrawSweptVector",
        "CapabilityNames.Api210R1", "CapabilityNames.ClusterFont", "CapabilityNames.ClusterGlyph",
        "CapabilityNames.ClusterGlyphLayers", "CapabilityNames.ClusterStyle", "CapabilityNames.FontHandle",
        "CapabilityNames.GlyphSet", "CapabilityNames.SweepMask", "CapabilityNames.TokenTypography",
        "CapabilityNames.TypographyRead", "CapabilityNames.VisualsAttachment",
        "SweepField.ProjectTo", "SweepField.RegionCoverage", "TextFrame.GetTypography",
        "VisualFrame.TryGetDrawnOutline", "VisualFrame.Sweep",
    }.ToFrozenSet(StringComparer.Ordinal);

    internal static string? Requirement(string owner, string member) =>
        R1.Contains(owner) || R1.Contains(owner + "." + member) ? CapabilityNames.Api210R1 : null;
}
