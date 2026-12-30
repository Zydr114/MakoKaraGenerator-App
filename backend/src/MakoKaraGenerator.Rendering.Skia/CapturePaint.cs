using System.Collections.Immutable;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Projects;
using SkiaSharp;
using Fx = MakoKaraGenerator.Scripting;
using static MakoKaraGenerator.Rendering.Skia.SkiaSceneGeometry;

namespace MakoKaraGenerator.Rendering.Skia;

// 范围之外的内层仍参与累计宽度和内缘拐角计算。
internal readonly record struct StrokeRange(int First, int Last);

internal enum GlyphPass { All, Body, Behind, Above }

internal sealed record CapturePaint(GraphInputSource Source, SceneCaptureRecipe Recipe, string? TokenId,
    ImageSurfaceBudgetFrame? Budget = null, long PixelBytes = 0, SceneColorPart? Part = null, HashSet<string>? ExcludedTokens = null,
    EffectMaterialFallback? MaterialFallback = null, bool? RequestedSungPass = null, bool MaterialOperation = false,
    CaptureDrawProbe? Probe = null, WipeBandProbe? WipeBand = null, StrokeRange? Range = null, bool GlowEmissionOnly = false)
{
    // 原始几何蒙版不受外观影响。仅在材质验证后使用独立的加权覆盖。
    internal bool WeightClusters { get; init; }
    internal GlyphPass Glyphs { get; init; }
    internal bool RawGeometry => IsCoverage || MaterialFallback is not null;
    internal int FirstStroke => Range?.First ?? (OuterStrokeOnly ? 1 : 0);
    internal int LastStroke(int count) => Math.Min(count - 1, Range?.Last ?? int.MaxValue);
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
            var layers = source.Unsung.Strokes;
            if (!Recipe.IncludeStroke || layers.Count <= FirstStroke) layers = StrokeLayers.Empty;
            else layers = StrokeLayers.From(layers.AsImmutableArray().SetItem(FirstStroke,
                layers[FirstStroke] with { Material = materialFill.Material }));
            return source with { SungFill = materialFill, Opacity = 1,
                Unsung = source.Unsung with { Fill = materialFill, Shadow = null, Glow = null, Strokes = layers } };
        }
        if (!IsCoverage) return source with { Unsung = source.Unsung with { Strokes = Recipe.IncludeStroke ? source.Unsung.Strokes : StrokeLayers.Empty,
            Shadow = Recipe.IncludeShadow ? source.Shadow : null, Glow = Recipe.IncludeGlow ? source.Glow : null } };
        bool stroke = Range.HasValue || Source == GraphInputSource.StrokeCoverage
            || Source == GraphInputSource.TargetRegionCoverage && Recipe.Region is SceneCaptureRegion.Stroke or SceneCaptureRegion.FillAndStroke;
        bool fill = !Range.HasValue && Source != GraphInputSource.StrokeCoverage
            && (Source != GraphInputSource.TargetRegionCoverage || Recipe.Region != SceneCaptureRegion.Stroke);
        var color = fill ? RgbaColor.White : new RgbaColor(0, 0, 0, 0);
        var white = new MaterialSpec.Solid(RgbaColor.White);
        var strokes = !stroke ? StrokeLayers.Empty
            : StrokeLayers.From(source.Unsung.Strokes.Select(layer => layer with { Material = white }));
        return source with { SungFill = new() { Color = color }, Opacity = 1,
            Unsung = source.Unsung with { Fill = new() { Color = color }, Strokes = strokes, Shadow = null, Glow = null } };
    }
}
// 记录同一捕获的全部 with 副本（含网格源面）是否真正发起过绘制；保守：任何可能着色的绘制都记为已绘制。
internal sealed class CaptureDrawProbe { public bool Drew { get; set; } }
// 拆侧捕获（RequestedSungPass）是否按过渡带画了本侧：两侧在带内重叠，执行器据此把两侧按 m 合并（P3 设计 §10.2）。
internal sealed class WipeBandProbe { public bool Seen { get; set; } }
