using System.Collections.Immutable;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Projects;
using SkiaSharp;
using Fx = MakoKaraGenerator.Scripting;
using static MakoKaraGenerator.Rendering.Skia.SkiaSceneGeometry;

namespace MakoKaraGenerator.Rendering.Skia;

internal sealed record CapturePaint(GraphInputSource Source, SceneCaptureRecipe Recipe, string? TokenId,
    ImageSurfaceBudgetFrame? Budget = null, long PixelBytes = 0, SceneColorPart? Part = null, HashSet<string>? ExcludedTokens = null,
    EffectMaterialFallback? MaterialFallback = null, bool? RequestedSungPass = null, bool MaterialOperation = false,
    CaptureDrawProbe? Probe = null, WipeBandProbe? WipeBand = null, bool InnermostStroke = false)
{
    // InnermostStroke：描边按两态拆侧时的一侧，只取本态最内层一圈（外圈另由外圈描边部件画出）；
    // 覆盖捕获时只画这一圈、不画字形。与之对应的材质一侧本就只取最内层（MaterialOperation）。
    /// <summary>即将在未被剪空的画布上发起部件绘制时记录；未记录即可证明捕获面仍是初始透明。</summary>
    public void MarkDrawn(SKCanvas canvas) { if (Probe is { } probe && !canvas.IsClipEmpty) probe.Drew = true; }
    public bool IsCoverage => Source != GraphInputSource.TargetColor;
    public bool SungOnly => Source == GraphInputSource.SungCoverage;
    public bool SuppressCommonOpacity => Part.HasValue;
    public bool ShadowOnly => Part is SceneColorPart.BaseShadow or SceneColorPart.RubyShadow;
    public bool GlowOnly => Part is SceneColorPart.BaseGlow or SceneColorPart.RubyGlow;
    public bool StrokeOnly => Part is SceneColorPart.BaseStroke or SceneColorPart.RubyStroke || OuterStrokeOnly;
    /// <summary>外圈描边部件：只画第 2 层起的各圈（D-P3-9）。</summary>
    public bool OuterStrokeOnly => Part is SceneColorPart.BaseOuterStroke or SceneColorPart.RubyOuterStroke;
    internal static bool IsRuby(SceneColorPart part) => part is SceneColorPart.RubyStroke or SceneColorPart.RubyOuterStroke
        or SceneColorPart.RubyShadow or SceneColorPart.RubyFill or SceneColorPart.RubyGlow;
    public bool IncludesGlyph(bool ruby) => (!ruby || Recipe.IncludeRuby) && (Part is null || ruby == IsRuby(Part.Value));
    public ImageSurfaceReservation? Layer(string operation) => Budget?.Reserve(1, PixelBytes, operation);
    public LyricStyle Style(LyricStyle source)
    {
        if (!IsCoverage && MaterialFallback is not null)
        {
            var materialFill = MaterialFallback switch
            {
                EffectMaterialFallback.Solid solid => new FillSpec { Color = solid.Color },
                EffectMaterialFallback.Gradient gradient => new FillSpec { Color = gradient.Value.Stops[0].Color, Gradient = gradient.Value },
                _ => throw new PreparedFrameException("InvalidMaterialFallback", "材质基础外观必须是明确纯色或完整渐变。"),
            };
            return source with { UnsungFill = materialFill, SungFill = materialFill, Opacity = 1, Shadow = null, Glow = null,
                Stroke = Recipe.IncludeStroke && source.Stroke is { } outline ? outline with { Material = materialFill.Material } : null };
        }
        if (!IsCoverage) return source with { Unsung = source.Unsung with { Strokes = !Recipe.IncludeStroke ? StrokeLayers.Empty
                : InnermostStroke ? StrokeLayers.FromStroke(source.Unsung.Strokes.Innermost) : source.Unsung.Strokes,
            Shadow = Recipe.IncludeShadow ? source.Shadow : null, Glow = Recipe.IncludeGlow ? source.Glow : null } };
        bool stroke = InnermostStroke || Source == GraphInputSource.StrokeCoverage
            || Source == GraphInputSource.TargetRegionCoverage && Recipe.Region is SceneCaptureRegion.Stroke or SceneCaptureRegion.FillAndStroke;
        bool fill = !InnermostStroke && Source != GraphInputSource.StrokeCoverage
            && (Source != GraphInputSource.TargetRegionCoverage || Recipe.Region != SceneCaptureRegion.Stroke);
        var color = fill ? RgbaColor.White : new RgbaColor(0, 0, 0, 0);
        // 描边覆盖是全部描边圈的并集（D-P3-9）；描边材质的区域只是最内层一圈。
        var white = new MaterialSpec.Solid(RgbaColor.White);
        var strokes = !stroke ? StrokeLayers.Empty
            : InnermostStroke || MaterialOperation && Part is SceneColorPart.BaseStroke or SceneColorPart.RubyStroke
                ? StrokeLayers.FromStroke(source.Unsung.Strokes.Innermost is { IsValid: true, WidthPx: > 0 } spec ? spec with { Material = white } : null)
                : StrokeLayers.From(source.Unsung.Strokes.Where(static layer => layer.IsValid && layer.WidthPx > 0).Select(layer => layer with { Material = white }));
        return source with { SungFill = new() { Color = color }, Opacity = 1,
            Unsung = source.Unsung with { Fill = new() { Color = color }, Strokes = strokes, Shadow = null, Glow = null } };
    }
}
// 记录同一捕获的全部 with 副本（含网格源面）是否真正发起过绘制；保守：任何可能着色的绘制都记为已绘制。
internal sealed class CaptureDrawProbe { public bool Drew { get; set; } }
// 拆侧捕获（RequestedSungPass）是否按过渡带画了本侧：两侧在带内重叠，执行器据此把两侧按 m 合并（P3 设计 §10.2）。
internal sealed class WipeBandProbe { public bool Seen { get; set; } }
