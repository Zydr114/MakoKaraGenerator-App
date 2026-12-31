using System.Collections.Immutable;

namespace MakoKaraGenerator.Scripting.V2;

/// <summary>
/// SDK v2 能力名的唯一定义：清单顶层 <c>requires</c> 与导出 <c>outputs</c> 写这些名字，SDK 写入检查与宿主准入按它们比较（区分大小写）。
/// </summary>
/// <remarks>
/// Core 的清单解析不引用 SDK 程序集，另持一份同值集合（<c>EffectPackageProfiles.SupportedV2Capabilities</c>），由测试保证两者相同。
/// </remarks>
public static class CapabilityNames
{
    /// <summary>SDK 2.10 首批兼容增量的最低 API 要求。仅在包顶层 requires 中声明。</summary>
    public const string Api210R1 = "sdk.api.2.10.r1";
    /// <summary>取得字形图集的字符映射和图层。</summary>
    public const string GlyphSet = "resources.glyphSet";
    /// <summary>按固定包内字体文件和字面索引取得精确字体句柄。</summary>
    public const string FontHandle = "resources.fontHandle";
    /// <summary>在基础几何计算前声明歌词元素的字体族与字号。</summary>
    public const string TokenTypography = "token.typography";
    /// <summary>在原字位上逐帧替换独立底字字簇的字体族。</summary>
    public const string ClusterFont = "cluster.font";
    /// <summary>按独立字簇分别替换两态填充或描边，不改变演唱时间。</summary>
    public const string ClusterStyle = "cluster.style";
    /// <summary>查询当前装载的实际静态字体和字号。</summary>
    public const string TypographyRead = "typography.read";
    /// <summary>在独立字簇的原字位绘制自定义字形。</summary>
    public const string ClusterGlyph = "cluster.glyph";
    /// <summary>在自定义底字的前后附加图层。</summary>
    public const string ClusterGlyphLayers = "cluster.glyphLayers";
    /// <summary>元素族与底字的局部仿射。</summary>
    public const string TokenAffine = "token.affine";
    /// <summary>整行的局部仿射。</summary>
    public const string LineAffine = "line.affine";
    /// <summary>组的局部仿射。</summary>
    public const string GroupAffine = "group.affine";
    /// <summary>文字标记的局部仿射。</summary>
    public const string MarkAffine = "mark.affine";
    /// <summary>独立字簇的局部仿射。</summary>
    public const string ClusterAffine = "cluster.affine";
    /// <summary>元素族与底字的透明度系数。</summary>
    public const string TokenOpacity = "token.opacity";
    /// <summary>SDK 2.2 真实可独立字簇的透明度系数。</summary>
    public const string ClusterOpacity = "cluster.opacity";
    /// <summary>SDK 2.2 整行装载（含注音）的透明度系数。</summary>
    public const string LineOpacity = "line.opacity";
    /// <summary>组的隔离透明度系数。</summary>
    public const string GroupOpacity = "group.opacity";
    /// <summary>按态写填充。</summary>
    public const string StyleFill = "style.fill";
    /// <summary>按态写描边各层。</summary>
    public const string StyleStroke = "style.stroke";
    /// <summary>按态写阴影。</summary>
    public const string StyleShadow = "style.shadow";
    /// <summary>按态写外发光。</summary>
    public const string StyleGlow = "style.glow";
    /// <summary>写扫字样式（羽化与扫字线高亮）。</summary>
    public const string StyleWipe = "style.wipe";
    /// <summary>声明依赖包含未来源事件的固定事件索引；当前查询没有逐方法门禁。</summary>
    public const string TimelineIndex = "timeline.index";
    /// <summary>SDK 2.2 中按帧查询已订阅的展示、演唱及播放头事件。</summary>
    public const string TimelineEventsV2 = "timeline.events.v2";
    /// <summary>声明隐藏后的行退场寿命（清单顶层 <c>lineExit</c>）。</summary>
    public const string LineExit = "line.exit";
    /// <summary>元素族与底字的网格变形。</summary>
    public const string TokenWarp = "token.warp";
    /// <summary>独立字簇的网格变形。</summary>
    public const string ClusterWarp = "cluster.warp";
    /// <summary>文字标记的网格变形。</summary>
    public const string MarkWarp = "mark.warp";
    /// <summary>文字目标的图绑定。</summary>
    public const string ImageGraph = "image.graph";
    /// <summary>SDK 2.1 可串联的图绑定与逐级权重。</summary>
    public const string ImageGraphWeight = "image.graph.weight";
    /// <summary>SDK 2.1 可追加或交叉淡化独立发光贡献。</summary>
    public const string StyleGlowTransient = "style.glow.transient";
    /// <summary>SDK 2.1 可追加独立阴影贡献。</summary>
    public const string StyleShadowTransient = "style.shadow.transient";
    /// <summary>组目标的图绑定。</summary>
    public const string ImageGraphGroup = "image.graph.group";
    /// <summary>包材质节点的逐帧 uniform。</summary>
    public const string MaterialUniform = "material.uniform";
    /// <summary>沿演唱位置的连续粒子发射。</summary>
    public const string ParticlesContinuous = "particles.continuous";
    /// <summary>按源事件的突发粒子发射。</summary>
    public const string ParticlesBurst = "particles.burst";
    /// <summary>晚期圆点图元。</summary>
    public const string VisualsDots = "visuals.dots";
    /// <summary>晚期线段图元。</summary>
    public const string VisualsSegments = "visuals.segments";
    /// <summary>晚期拖尾图元。</summary>
    public const string VisualsTrails = "visuals.trails";
    /// <summary>晚期贴图图元（含 SVG 图集）。</summary>
    public const string VisualsSprites = "visuals.sprites";
    /// <summary>晚期矢量路径图元。</summary>
    public const string VisualsPaths = "visuals.paths";
    /// <summary>SVG 矢量资源。</summary>
    public const string SvgVector = "resources.svg.vector";
    /// <summary>SVG 图集资源。</summary>
    public const string SvgAtlas = "resources.svg.atlas";
    /// <summary>媒体特征查询。</summary>
    public const string MediaFeatures = "media.features";

    /// <summary>SDK 2.3 的 geometry.outline 能力。</summary>
    public const string GeometryOutline = "geometry.outline";
    /// <summary>SDK 2.3 的 sweep.ink 能力。</summary>
    public const string SweepInk = "sweep.ink";

    /// <summary>SDK 2.4 的 material.localUV 能力。</summary>
    public const string MaterialLocalUV = "material.localUV";
    /// <summary>SDK 2.4 的 graph.space.local 能力。</summary>
    public const string GraphSpaceLocal = "graph.space.local";
    /// <summary>SDK 2.4 的 graph.params.dynamic 能力。</summary>
    public const string GraphParamsDynamic = "graph.params.dynamic";
    /// <summary>SDK 2.4 的 shader.stdlib.v1 能力。</summary>
    public const string ShaderStdlibV1 = "shader.stdlib.v1";

    /// <summary>SDK 2.5 的 geometry.deformer 能力。</summary>
    public const string GeometryDeformer = "geometry.deformer";
    /// <summary>SDK 2.5 的 visuals.dynamicPath 能力。</summary>
    public const string VisualsDynamicPath = "visuals.dynamicPath";
    /// <summary>SDK 2.5 的 visuals.mesh2d 能力。</summary>
    public const string VisualsMesh2D = "visuals.mesh2d";
    /// <summary>SDK 2.5 的 visuals.ribbon 能力。</summary>
    public const string VisualsRibbon = "visuals.ribbon";
    /// <summary>SDK 2.5 的 visuals.polyline 能力。</summary>
    public const string VisualsPolyline = "visuals.polyline";
    /// <summary>SDK 2.5 的 visuals.instances 能力。</summary>
    public const string VisualsInstances = "visuals.instances";
    /// <summary>SDK 2.5 的 visuals.layers.extended 能力。</summary>
    public const string VisualsLayersExtended = "visuals.layers.extended";

    /// <summary>SDK 2.6 的 graph.surface.float 能力。</summary>
    public const string GraphSurfaceFloat = "graph.surface.float";
    /// <summary>SDK 2.6 的 material.glyphSdf 能力。</summary>
    public const string MaterialGlyphSdf = "material.glyphSdf";
    /// <summary>SDK 2.6 的 material.layer.transient 能力。</summary>
    public const string MaterialLayerTransient = "material.layer.transient";
    /// <summary>SDK 2.6 的 graph.nodes.v2 能力。</summary>
    public const string GraphNodesV2 = "graph.nodes.v2";

    /// <summary>SDK 2.7 的 audio.spectrum 能力。</summary>
    public const string AudioSpectrum = "audio.spectrum";
    /// <summary>SDK 2.7 的 audio.rhythm 能力。</summary>
    public const string AudioRhythm = "audio.rhythm";
    /// <summary>SDK 2.7 的 audio.gpuTexture 能力。</summary>
    public const string AudioGpuTexture = "audio.gpuTexture";
    /// <summary>SDK 2.7 的 particles.sources.v2 能力。</summary>
    public const string ParticlesSourcesV2 = "particles.sources.v2";
    /// <summary>SDK 2.7 的 particles.attachment 能力。</summary>
    public const string ParticlesAttachment = "particles.attachment";

    /// <summary>SDK 2.8 的 transform.25d 能力。</summary>
    public const string Transform25D = "transform.25d";
    /// <summary>SDK 2.8 的 visuals.textSurface 能力。</summary>
    public const string VisualsTextSurface = "visuals.textSurface";
    /// <summary>SDK 2.8 的 geometry.history 能力。</summary>
    public const string GeometryHistory = "geometry.history";
    /// <summary>SDK 2.8 的 visuals.afterimages 能力。</summary>
    public const string VisualsAfterimages = "visuals.afterimages";

    /// <summary>SDK 2.9 的 visuals.replacement 能力。</summary>
    public const string VisualsReplacement = "visuals.replacement";

    /// <summary>给固定包画布图元应用源空间演唱遮罩。</summary>
    public const string SweepMask = "sweep.mask";
    /// <summary>将画布图元附着于最终文字映射。</summary>
    public const string VisualsAttachment = "visuals.attachment";

    /// <summary>全部能力名，按上面的声明顺序。</summary>
    public static ImmutableArray<string> All { get; } =
    [
        Api210R1, TokenTypography, ClusterFont, TypographyRead, FontHandle, GlyphSet,
        TokenAffine, LineAffine, GroupAffine, MarkAffine, ClusterAffine, TokenOpacity, ClusterOpacity, LineOpacity, GroupOpacity,
        StyleFill, StyleStroke, StyleShadow, StyleGlow, StyleGlowTransient, StyleShadowTransient, StyleWipe, TimelineIndex, TimelineEventsV2, LineExit,
        TokenWarp, ClusterWarp, MarkWarp, ImageGraph, ImageGraphWeight, ImageGraphGroup, MaterialUniform,
        ParticlesContinuous, ParticlesBurst, VisualsDots, VisualsSegments, VisualsTrails, VisualsSprites, VisualsPaths,
        SvgVector, SvgAtlas, MediaFeatures,
        GeometryOutline, SweepInk, ClusterGlyph, ClusterGlyphLayers,
        MaterialLocalUV, GraphSpaceLocal, GraphParamsDynamic, ShaderStdlibV1,
        GeometryDeformer, VisualsDynamicPath, VisualsMesh2D, VisualsRibbon, VisualsPolyline, VisualsInstances, VisualsLayersExtended,
        GraphSurfaceFloat, MaterialGlyphSdf, MaterialLayerTransient, GraphNodesV2,
        AudioSpectrum, AudioRhythm, AudioGpuTexture, ParticlesSourcesV2, ParticlesAttachment,
        Transform25D, VisualsTextSurface, GeometryHistory, VisualsAfterimages,
        VisualsReplacement, SweepMask, VisualsAttachment, ClusterStyle,
    ];
}
