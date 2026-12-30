# 类型与成员签名速查

[SDK v2 首页](README.md) · [章节目录](script-sdk-v2.md) · [示例与源码](#21-示例与源码索引)

按类型名定位构造器、方法、属性和枚举，查找官方示例与实现源码。

## 快速类型名索引

选择类型名可查看签名。一个类型在多个版本中扩展时，各组链接分别指向该组的成员。例如 `Mesh` 的[网格工厂](#mesh)和[留边切片](#mesh-1)分别列出。记录类型省略编译器自动生成的比较与复制成员。

| 分类 | 类型 |
| --- | --- |
| [20.1 入口与帧读写](#201-入口与帧读写) | [`BaseTokenStyle`](#basetokenstyle)、[`BaseTokenTransform`](#basetokentransform)、[`CapabilityNames`](#capabilitynames)、[`DeclareContext`](#declarecontext)、[`IPureKaraokeEffect`](#ipurekaraokeeffect)、[`IPureKaraokeEffect<TPrepared>`](#ipurekaraokeeffecttprepared)、[`IPureVisualEffect`](#ipurevisualeffect)、[`IPureVisualEffect<TPrepared>`](#ipurevisualeffecttprepared)、[`PreparedEffect`](#preparedeffect)、[`TextClusterTransform`](#textclustertransform)、[`TextFrame`](#textframe)、[`TextOutput`](#textoutput)、[`TextOutputSnapshot`](#textoutputsnapshot)、[`TextState`](#textstate)、[`TextTarget`](#texttarget)、[`TextTarget.Base`](#texttargetbase)、[`TextTarget.Cluster`](#texttargetcluster)、[`TextTarget.Family`](#texttargetfamily)、[`TextTarget.Group`](#texttargetgroup)、[`TextTarget.Line`](#texttargetline)、[`TextTarget.Mark`](#texttargetmark)、[`TextWrite`](#textwrite)、[`TextWrite.Fill`](#textwritefill)、[`TextWrite.Glow`](#textwriteglow)、[`TextWrite.GraphBinding`](#textwritegraphbinding)、[`TextWrite.MaterialUniform`](#textwritematerialuniform)、[`TextWrite.Opacity`](#textwriteopacity)、[`TextWrite.Shadow`](#textwriteshadow)、[`TextWrite.Strokes`](#textwritestrokes)、[`TextWrite.Transform`](#textwritetransform)、[`TextWrite.Warp`](#textwritewarp)、[`TextWrite.Wipe`](#textwritewipe)、[`VisualFrame`](#visualframe)、[`VisualOutput`](#visualoutput) |
| [20.2 参数、曲线与随机](#202-参数曲线与随机) | [`CurveValue`](#curvevalue)、[`CurveValue.ControlPoints`](#curvevaluecontrolpoints)、[`CurveValue.CubicBezier`](#curvevaluecubicbezier)、[`CurveValue.Easing`](#curvevalueeasing)、[`DeterministicRandom`](#deterministicrandom)、[`EasingKind`](#easingkind)、[`ParameterValue`](#parametervalue)、[`ParameterValue.Asset`](#parametervalueasset)、[`ParameterValue.Choice`](#parametervaluechoice)、[`ParameterValue.Color`](#parametervaluecolor)、[`ParameterValue.Curve`](#parametervaluecurve)、[`ParameterValue.Duration`](#parametervalueduration)、[`ParameterValue.Number`](#parametervaluenumber)、[`ParameterValue.Text`](#parametervaluetext)、[`ParameterValue.Toggle`](#parametervaluetoggle)、[`ParameterValue.Whole`](#parametervaluewhole)、[`ParameterValues`](#parametervalues) |
| [20.3 源歌词、场景、绑定与身份](#203-源歌词场景绑定与身份) | [`BindingId`](#bindingid)、[`BranchId`](#branchid)、[`ClipId`](#clipid)、[`ContentCatalog`](#contentcatalog)、[`CueId`](#cueid)、[`CursorTrackId`](#cursortrackid)、[`DisplayPhase`](#displayphase)、[`DrawUnitId`](#drawunitid)、[`EffectBinding`](#effectbinding)、[`EffectBinding.Branch`](#effectbindingbranch)、[`EffectBinding.Clips`](#effectbindingclips)、[`EffectBinding.Lines`](#effectbindinglines)、[`EffectBinding.Node`](#effectbindingnode)、[`EffectBinding.Project`](#effectbindingproject)、[`EffectBinding.Tokens`](#effectbindingtokens)、[`EffectInstanceId`](#effectinstanceid)、[`EmitterId`](#emitterid)、[`EventId`](#eventid)、[`FrameGroup`](#framegroup)、[`FrameLine`](#frameline)、[`FrameMark`](#framemark)、[`FramePresentations`](#framepresentations)、[`FrameToken`](#frametoken)、[`LineId`](#lineid)、[`NodeId`](#nodeid)、[`NodeLayoutKind`](#nodelayoutkind)、[`OccurrenceId`](#occurrenceid)、[`OutputId`](#outputid)、[`PerformerId`](#performerid)、[`ProgramId`](#programid)、[`RubyId`](#rubyid)、[`SceneCatalog`](#scenecatalog)、[`SceneNodeKind`](#scenenodekind)、[`SourceBranch`](#sourcebranch)、[`SourceClip`](#sourceclip)、[`SourceCue`](#sourcecue)、[`SourceLine`](#sourceline)、[`SourceNode`](#sourcenode)、[`SourcePerformer`](#sourceperformer)、[`SourceProgram`](#sourceprogram)、[`SourceRuby`](#sourceruby)、[`SourceRubySegment`](#sourcerubysegment)、[`SourceTimingStatus`](#sourcetimingstatus)、[`SourceToken`](#sourcetoken)、[`TokenId`](#tokenid) |
| [20.4 几何、映射与播放头](#204-几何映射与播放头) | [`Affine2`](#affine2)、[`BaseSceneGeometry`](#basescenegeometry)、[`BaseTokenTarget`](#basetokentarget)、[`CursorAnchorMode`](#cursoranchormode)、[`CursorGeometry`](#cursorgeometry)、[`CursorIdentity`](#cursoridentity)、[`FinalSceneGeometry`](#finalscenegeometry)、[`GeometrySample`](#geometrysample)、[`GridWarp`](#gridwarp)、[`GroupGeometrySample`](#groupgeometrysample)、[`GroupTarget`](#grouptarget)、[`LineGeometrySample`](#linegeometrysample)、[`LineTarget`](#linetarget)、[`PerformanceSample`](#performancesample)、[`PlaybackCursor`](#playbackcursor)、[`PlaybackFrame`](#playbackframe)、[`Point2`](#point2)、[`ProgressSource`](#progresssource)、[`Rect2`](#rect2)、[`RubyGeometrySample`](#rubygeometrysample)、[`TextGeometryMapping`](#textgeometrymapping)、[`TextGeometryMapping.Affine`](#textgeometrymappingaffine)、[`TextGeometryMapping.Grid`](#textgeometrymappinggrid)、[`TextGeometryMapping.Step`](#textgeometrymappingstep)、[`TextGeometryProjectionBudget`](#textgeometryprojectionbudget)、[`TextGeometryProjectionMesh`](#textgeometryprojectionmesh)、[`TextMarkGeometrySample`](#textmarkgeometrysample)、[`TextMarkTarget`](#textmarktarget)、[`TextProgressPath`](#textprogresspath)、[`TimeRange`](#timerange)、[`TokenFamilyTarget`](#tokenfamilytarget)、[`TokenGeometrySample`](#tokengeometrysample)、[`TextClusterGeometrySample`](#textclustergeometrysample)、[`TextClusterTarget`](#textclustertarget)、[`Vector2`](#vector2) |
| [20.5 外观与渐变](#205-外观与渐变) | [`AppearanceUpdate`](#appearanceupdate)、[`AppearanceView`](#appearanceview)、[`BaselineStyles`](#baselinestyles)、[`ColorRgba`](#colorrgba)、[`GlowUpdate`](#glowupdate)、[`GlowValue`](#glowvalue)、[`GradientColorSpace`](#gradientcolorspace)、[`GradientCoordinateSpace`](#gradientcoordinatespace)、[`GradientHuePath`](#gradienthuepath)、[`GradientKind`](#gradientkind)、[`GradientStop`](#gradientstop)、[`GradientValue`](#gradientvalue)、[`GroupStyleView`](#groupstyleview)、[`PerformerPalette`](#performerpalette)、[`ShadowUpdate`](#shadowupdate)、[`ShadowValue`](#shadowvalue)、[`StrokeJoin`](#strokejoin)、[`StrokeValue`](#strokevalue)、[`StrokesUpdate`](#strokesupdate)、[`StyleUpdate`](#styleupdate)、[`StyleView`](#styleview)、[`TransitionMode`](#transitionmode)、[`TextLineLoad`](#textlineload)、[`TextLinePhase`](#textlinephase)、[`WipeHighlightBlend`](#wipehighlightblend)、[`WipeHighlightValue`](#wipehighlightvalue)、[`WipeValue`](#wipevalue) |
| [20.6 时间线与源查询](#206-时间线与源查询) | [`CursorTransitionEvent`](#cursortransitionevent)、[`CursorTransitionReason`](#cursortransitionreason)、[`EventSourceOrder`](#eventsourceorder)、[`ReplayReason`](#replayreason)、[`SourceFilter`](#sourcefilter)、[`SourceFilter.Branch`](#sourcefilterbranch)、[`SourceFilter.Lines`](#sourcefilterlines)、[`SourceFilter.Project`](#sourcefilterproject)、[`SourceFilter.Tokens`](#sourcefiltertokens)、[`TimelineEvent`](#timelineevent)、[`TimelineEventKind`](#timelineeventkind)、[`SourceCursorIndex`](#sourcecursorindex)、[`SourceCursorSegment`](#sourcecursorsegment)、[`SourceIndexes`](#sourceindexes)、[`SourceLayoutIndex`](#sourcelayoutindex)、[`SourcePresentationIndex`](#sourcepresentationindex)、[`SourcePresentationLoad`](#sourcepresentationload)、[`SourcePresentationSample`](#sourcepresentationsample)、[`TimelineIndex`](#timelineindex)、[`TimelineIndexBudget`](#timelineindexbudget)、[`TimelineScope`](#timelinescope)、[`TimelineScope.Binding`](#timelinescopebinding)、[`TimelineScope.Branch`](#timelinescopebranch)、[`TimelineScope.Cue`](#timelinescopecue)、[`TimelineScope.Line`](#timelinescopeline)、[`TimelineScope.Node`](#timelinescopenode)、[`TimelineScope.Occurrence`](#timelinescopeoccurrence)、[`TimelineScope.Project`](#timelinescopeproject)、[`TimelineScope.Token`](#timelinescopetoken)、[`TimelineSelector`](#timelineselector) |
| [20.7 粒子计划与粒子值](#207-粒子计划与粒子值) | [`BurstAnchor`](#burstanchor)、[`BurstAnchor.BindingCursors`](#burstanchorbindingcursors)、[`BurstAnchor.SourceLine`](#burstanchorsourceline)、[`BurstAnchor.SourceToken`](#burstanchorsourcetoken)、[`BurstAnchor.TextMark`](#burstanchortextmark)、[`ParticleAgeCurve`](#particleagecurve)、[`ParticleDescription`](#particledescription)、[`ParticleMotion`](#particlemotion)、[`ParticleRenderMode`](#particlerendermode)、[`ParticleSource`](#particlesource)、[`ParticleSource.Bridge`](#particlesourcebridge)、[`ParticleSource.Cursor`](#particlesourcecursor)、[`ParticleSource.Line`](#particlesourceline)、[`ParticleSource.TextMark`](#particlesourcetextmark)、[`ParticleSource.Token`](#particlesourcetoken)、[`ParticleTrailSample`](#particletrailsample)、[`BirthWindow`](#birthwindow)、[`BridgePolicy`](#bridgepolicy)、[`BurstEventRow`](#bursteventrow)、[`CursorEmissionPlan`](#cursoremissionplan)、[`EventBurstPlan`](#eventburstplan)、[`GeometrySamplingMode`](#geometrysamplingmode)、[`GeometrySamplingPolicy`](#geometrysamplingpolicy)、[`ParticleBirth`](#particlebirth)、[`ParticleBirthWindow`](#particlebirthwindow)、[`ParticleFrame`](#particleframe)、[`ParticleHead`](#particlehead)、[`ParticleHead.Bridge`](#particleheadbridge)、[`ParticleHead.Normal`](#particleheadnormal)、[`ParticleIdentity`](#particleidentity)、[`ParticleLimits`](#particlelimits)、[`ParticleOrigin`](#particleorigin)、[`ParticleOrigin.Burst`](#particleoriginburst)、[`ParticleOrigin.Continuous`](#particleorigincontinuous)、[`ParticleSchedule`](#particleschedule)、[`ParticleSpec`](#particlespec)、[`ParticleView`](#particleview)、[`RateSegment`](#ratesegment)、[`RateTrack`](#ratetrack) |
| [20.8 音频与媒体特征](#208-音频与媒体特征) | [`AudioAvailability`](#audioavailability)、[`AudioFeaturePoint`](#audiofeaturepoint)、[`AudioFeatureRange`](#audiofeaturerange)、[`AudioFeatureSample`](#audiofeaturesample)、[`AudioFeatureValues`](#audiofeaturevalues)、[`AudioFeatures`](#audiofeatures)、[`CanvasMediaFeatureValues`](#canvasmediafeaturevalues)、[`LinearPremulMean`](#linearpremulmean)、[`MediaCoordinateSpace`](#mediacoordinatespace)、[`MediaFeatureInputInfo`](#mediafeatureinputinfo)、[`MediaFeatureSample`](#mediafeaturesample)、[`MediaFeatures`](#mediafeatures)、[`MediaInputState`](#mediainputstate)、[`MediaQueryCatalog`](#mediaquerycatalog)、[`MediaQueryId`](#mediaqueryid)、[`MediaQueryProfile`](#mediaqueryprofile)、[`SourceMediaFeatureValues`](#sourcemediafeaturevalues) |
| [20.9 资源、图、uniform 与图元](#209-资源图uniform-与图元) | [`AtlasSprite`](#atlassprite)、[`Dot`](#dot)、[`GraphBindingValue`](#graphbindingvalue)、[`GraphHandle`](#graphhandle)、[`GraphTransformValue`](#graphtransformvalue)、[`GraphTransformValues`](#graphtransformvalues)、[`GraphUniformValues`](#graphuniformvalues)、[`ImageHandle`](#imagehandle)、[`MaterialEdit`](#materialedit)、[`MaterialEdit.ReplaceMaterial`](#materialeditreplacematerial)、[`MaterialEdit.Uniform`](#materialedituniform)、[`MaterialHandle`](#materialhandle)、[`MaterialSlot`](#materialslot)、[`MaterialValue`](#materialvalue)、[`MaterialValue.GradientMaterial`](#materialvaluegradientmaterial)、[`MaterialValue.PackageMaterial`](#materialvaluepackagematerial)、[`MaterialValue.SolidMaterial`](#materialvaluesolidmaterial)、[`OutputMode`](#outputmode)、[`OverlayLayer`](#overlaylayer)、[`ResourceCatalog`](#resourcecatalog)、[`ResourceIdentity`](#resourceidentity)、[`Segment`](#segment)、[`Sprite`](#sprite)、[`SpriteHandle`](#spritehandle)、[`Trail`](#trail)、[`TrailPoint`](#trailpoint)、[`UniformValue`](#uniformvalue)、[`UniformValueKind`](#uniformvaluekind)、[`VisualOutputDeclaration`](#visualoutputdeclaration)、[`VisualPrimitiveKind`](#visualprimitivekind)、[`VisualResourceKind`](#visualresourcekind)、[`VectorHandle`](#vectorhandle)、[`VectorVisual`](#vectorvisual) |
| [20.10 曲线便捷方法与事件载荷补充](#2010-曲线便捷方法与事件载荷补充) |  |
| [20.11 作者动画库](#2011-作者动画库) | [`Animation`](#animation)、[`Ease`](#ease)、[`MathEx`](#mathex)、[`Noise`](#noise)、[`Stagger`](#stagger)、[`Window`](#window)、[`WindowPhase`](#windowphase)、[`WindowSample`](#windowsample) |
| [20.12 文字、光效与图绑定](#2012-文字光效与图绑定) | [`GlowScope`](#glowscope)、[`GlowSlot`](#glowslot)、[`GraphBindingHandle`](#graphbindinghandle)、[`TextGeometryIndex`](#textgeometryindex)、[`TextSelector`](#textselector)、[`TextSingingPhase`](#textsingingphase)、[`TextWrite.TransientGlow`](#textwritetransientglow)、[`TextWrite.TransientShadow`](#textwritetransientshadow) |
| [20.13 时间线事件](#2013-时间线事件) | [`FrameEvent`](#frameevent)、[`FrameEventFilter`](#frameeventfilter)、[`FrameEventKind`](#frameeventkind)、[`FrameEvents`](#frameevents) |
| [20.14 SDK 2.3 新类型](#2014-sdk-23-新类型) | [`Contour`](#contour)、[`FrameShapes`](#frameshapes)、[`GlyphOutline`](#glyphoutline)、[`GlyphOutlineStatus`](#glyphoutlinestatus)、[`InkSpan`](#inkspan)、[`Path2`](#path2)、[`Path2Builder`](#path2builder)、[`PathFillRule`](#pathfillrule)、[`PathSample`](#pathsample)、[`PathSegment`](#pathsegment)、[`SweepField`](#sweepfield)、[`SweepIndex`](#sweepindex)、[`SweepSegment`](#sweepsegment) |
| [20.15 SDK 2.4 新类型](#2015-sdk-24-新类型) | [`ColorSlot`](#colorslot)、[`Float2Slot`](#float2slot)、[`Float3Slot`](#float3slot)、[`Float4Slot`](#float4slot)、[`FloatSlot`](#floatslot)、[`GraphResource`](#graphresource)、[`MaterialResource`](#materialresource)、[`ShaderBindingHandle`](#shaderbindinghandle)、[`ShaderResource`](#shaderresource)、[`ShaderSlot`](#shaderslot)、[`TextureSlot`](#textureslot) |
| [20.16 SDK 2.5 新类型](#2016-sdk-25-新类型) | [`TextGeometryMapping.Deformer`](#textgeometrymappingdeformer)、[`CurlField`](#curlfield)、[`Deform`](#deform)、[`Mesh`](#mesh)、[`Mesh2D`](#mesh2d)、[`PathDeformationMode`](#pathdeformationmode)、[`Slice`](#slice)、[`TextWrite.Deform`](#textwritedeform)、[`Vertex2`](#vertex2)、[`VisualLayer`](#visuallayer) |
| [20.17 SDK 2.6 新类型](#2017-sdk-26-新类型) | [`BlendMode`](#blendmode)、[`MaterialLayerHandle`](#materiallayerhandle)、[`MaterialPart`](#materialpart)、[`TextWrite.MaterialLayer`](#textwritemateriallayer) |
| [20.18 SDK 2.7 新类型及扩展成员](#2018-sdk-27-新类型及扩展成员) | [`AudioFeatures`](#audiofeatures-1)、[`ParticleSource.Canvas`](#particlesourcecanvas)、[`ParticleSource.Shape`](#particlesourceshape)、[`Trail`](#trail-1)、[`Attachment`](#attachment)、[`AudioMix`](#audiomix)、[`AudioRhythm`](#audiorhythm)、[`AudioRhythmEvent`](#audiorhythmevent)、[`AudioSpectrumSample`](#audiospectrumsample)、[`CapabilityNames`](#capabilitynames-1)、[`CursorEmissionPlan`](#cursoremissionplan-1)、[`EmitterSource`](#emittersource)、[`EmitterSourceKind`](#emittersourcekind)、[`FrequencyScale`](#frequencyscale)、[`Motion`](#motion)、[`ParticleHead.Fixed`](#particleheadfixed)、[`ParticleSchedule`](#particleschedule-1)、[`ParticleSpace`](#particlespace)、[`RhythmEmissionPlan`](#rhythmemissionplan)、[`Signal<T>`](#signalt)、[`SpriteSheet`](#spritesheet) |
| [20.19 SDK 2.8 新类型及扩展成员](#2019-sdk-28-新类型及扩展成员) | [`GeometrySample`](#geometrysample-1)、[`Camera25D`](#camera25d)、[`CapabilityNames`](#capabilitynames-2)、[`DeclareContext`](#declarecontext-1)、[`GeometryHistory`](#geometryhistory)、[`ProjectedPoint25D`](#projectedpoint25d)、[`TextOutput`](#textoutput-1)、[`TextSurface`](#textsurface)、[`TextSurfaceParts`](#textsurfaceparts)、[`TextSurfaces`](#textsurfaces)、[`TextWrite.Camera`](#textwritecamera)、[`TextWrite.Transform3D`](#textwritetransform3d)、[`Transform3D`](#transform3d)、[`VisualFrame`](#visualframe-1)、[`VisualOutput`](#visualoutput-1)、[`VisualPrimitiveKind`](#visualprimitivekind-1) |
| [20.20 SDK 2.9 新类型及扩展成员](#2020-sdk-29-新类型及扩展成员) | [`CapabilityNames`](#capabilitynames-3)、[`Replacements`](#replacements)、[`TextOutput`](#textoutput-2)、[`TextWrite.Replacement`](#textwritereplacement)、[`VisualFrame`](#visualframe-2)、[`VisualOutput`](#visualoutput-2) |
| [20.21 SDK 2.10 扩展成员](#2021-sdk-210-扩展成员) | [`Mesh`](#mesh-1)、[`ITokenTypographyEffect`](#itokentypographyeffect)、[`TypographyContext`](#typographycontext)、[`TypographyOutput`](#typographyoutput)、[`ClusterTypography`](#clustertypography)、[`TextFrame`](#textframe-1)、[`TextOutput`](#textoutput-3)、[`TextWrite.FontFamily`](#textwritefontfamily)、[`VisualFrame`](#visualframe-3)、[`CapabilityNames`](#capabilitynames-4) |

## 20. 完整类型与成员速查

以下列出公开类型的构造器、方法、属性、常量与枚举值。通用值类型位于 `MakoKaraGenerator.Scripting`，纯求值入口及帧输出位于 `MakoKaraGenerator.Scripting.V2`；脚本通常同时引用这两个命名空间。

`ctor` 表示构造器；`get` 表示可读，`init` 表示可在构造或 `with` 时初始化。记录类型可用 C# 的值比较与 `with` 复制。成员签名使用 C# 基础类型别名，`ImmutableArray` 来自 `System.Collections.Immutable`，`CancellationToken` 来自 `System.Threading`。父类成员随继承可用，参数默认值在签名中标明。`required` 属性在自行构造时一并初始化；帧、几何和查询结果通常直接使用宿主提供的实例。

### 20.1 入口与帧读写

#### BaseTokenStyle

```text
sealed class BaseTokenStyle
  ctor (BaseTokenTarget Target, StyleUpdate Update)
  property BaseTokenTarget Target { get; init; }
  property StyleUpdate Update { get; init; }
```

#### BaseTokenTransform

```text
sealed class BaseTokenTransform
  ctor (BaseTokenTarget Target, Affine2 LocalMatrix)
  property Affine2 LocalMatrix { get; init; }
  property BaseTokenTarget Target { get; init; }
```

#### CapabilityNames

```text
static class CapabilityNames
  field const string GraphNodesV2 = "graph.nodes.v2"
  field const string GraphSurfaceFloat = "graph.surface.float"
  field const string MaterialGlyphSdf = "material.glyphSdf"
  field const string MaterialLayerTransient = "material.layer.transient"
  field const string GeometryDeformer = "geometry.deformer"
  field const string VisualsDynamicPath = "visuals.dynamicPath"
  field const string VisualsInstances = "visuals.instances"
  field const string VisualsLayersExtended = "visuals.layers.extended"
  field const string VisualsMesh2D = "visuals.mesh2d"
  field const string VisualsPolyline = "visuals.polyline"
  field const string VisualsRibbon = "visuals.ribbon"
  field const string GraphParamsDynamic = "graph.params.dynamic"
  field const string GraphSpaceLocal = "graph.space.local"
  field const string MaterialLocalUV = "material.localUV"
  field const string ShaderStdlibV1 = "shader.stdlib.v1"
  field const string GeometryOutline = "geometry.outline"
  field const string SweepInk = "sweep.ink"
  field const string ClusterAffine = "cluster.affine"
  field const string ClusterOpacity = "cluster.opacity"
  field const string ClusterWarp = "cluster.warp"
  field const string GroupAffine = "group.affine"
  field const string GroupOpacity = "group.opacity"
  field const string ImageGraph = "image.graph"
  field const string ImageGraphGroup = "image.graph.group"
  field const string ImageGraphWeight = "image.graph.weight"
  field const string LineAffine = "line.affine"
  field const string LineExit = "line.exit"
  field const string LineOpacity = "line.opacity"
  field const string MarkAffine = "mark.affine"
  field const string MarkWarp = "mark.warp"
  field const string MaterialUniform = "material.uniform"
  field const string MediaFeatures = "media.features"
  field const string ParticlesBurst = "particles.burst"
  field const string ParticlesContinuous = "particles.continuous"
  field const string StyleFill = "style.fill"
  field const string StyleGlow = "style.glow"
  field const string StyleGlowTransient = "style.glow.transient"
  field const string StyleShadow = "style.shadow"
  field const string StyleShadowTransient = "style.shadow.transient"
  field const string StyleStroke = "style.stroke"
  field const string StyleWipe = "style.wipe"
  field const string SvgAtlas = "resources.svg.atlas"
  field const string SvgVector = "resources.svg.vector"
  field const string TimelineEventsV2 = "timeline.events.v2"
  field const string TimelineIndex = "timeline.index"
  field const string TokenAffine = "token.affine"
  field const string TokenOpacity = "token.opacity"
  field const string TokenWarp = "token.warp"
  field const string VisualsDots = "visuals.dots"
  field const string VisualsPaths = "visuals.paths"
  field const string VisualsSegments = "visuals.segments"
  field const string VisualsSprites = "visuals.sprites"
  field const string VisualsTrails = "visuals.trails"
  property static ImmutableArray<string> All { get; }
```

#### DeclareContext

```text
sealed class DeclareContext
  method GlowSlot GlowSlot(string id, double maxBlurPx, double maxSpreadPx)
  method GlowSlot GlowSlot(string id, double maxBlurPx, double maxSpreadPx, GlowScope scope)
  method bool HasCapability(string capability)
  property AudioFeatures Audio { get; }
  property ContentCatalog Content { get; }
  property DeterministicRandom Random { get; }
  property EffectInstanceId InstanceId { get; }
  property ParameterValues Parameters { get; }
  property ResourceCatalog Resources { get; }
  property SceneCatalog Scene { get; }
  property MediaQueryCatalog Media { get; }
  property SourceIndexes Indexes { get; }
  property TimelineIndex Timeline { get; }
  property Vector2 CanvasSize { get; }
  property long? ProjectDurationUs { get; }
  property ulong Seed { get; }
```

#### IPureKaraokeEffect

```text
interface IPureKaraokeEffect
  method abstract PreparedEffect Declare(DeclareContext source)
  method abstract void Evaluate(in TextFrame frame, PreparedEffect data, TextOutput output)
```

#### `IPureKaraokeEffect<TPrepared>`

```text
interface IPureKaraokeEffect<TPrepared> : IPureKaraokeEffect
  method abstract void Evaluate(in TextFrame frame, TPrepared data, TextOutput output)
  method abstract TPrepared Declare(DeclareContext source)
```

#### IPureVisualEffect

```text
interface IPureVisualEffect
  method abstract void EvaluateVisuals(in VisualFrame frame, PreparedEffect data, VisualOutput output)
```

#### `IPureVisualEffect<TPrepared>`

```text
interface IPureVisualEffect<TPrepared> : IPureKaraokeEffect, IPureKaraokeEffect<TPrepared>, IPureVisualEffect
  method abstract void EvaluateVisuals(in VisualFrame frame, TPrepared data, VisualOutput output)
```

#### PreparedEffect

```text
abstract class PreparedEffect
  property GeometrySamplingPolicy GeometrySampling { get; init; }
  property ParticleSchedule Particles { get; init; }
  property ImmutableArray<VisualOutputDeclaration> VisualOutputs { get; init; }
  property static PreparedEffect Empty { get; }
```

#### TextClusterTransform

```text
sealed class TextClusterTransform
  ctor (TextClusterTarget Target, Affine2 LocalMatrix)
  property Affine2 LocalMatrix { get; init; }
  property TextClusterTarget Target { get; init; }
```

#### TextFrame

```text
struct TextFrame
  property FrameShapes Shapes { get; }
  property SweepIndex Sweep { get; }
  property AudioFeatures Audio { get; }
  property BaselineStyles Baseline { get; }
  property ContentCatalog Content { get; }
  property DeterministicRandom Random { get; }
  property EffectBinding Binding { get; }
  property FramePresentations Presentations { get; }
  property OutputMode OutputMode { get; }
  property ParameterValues Parameters { get; }
  property ResourceCatalog Resources { get; }
  property DeclareContext Source { get; }
  property FrameEvents Events { get; }
  property MediaFeatures Media { get; }
  property SourceIndexes Indexes { get; }
  property TextGeometryIndex GeometryIndex { get; }
  property TextGeometryIndex Text { get; }
  property TimelineIndex Timeline { get; }
  property Vector2 CanvasSize { get; }
  property ImmutableArray<GroupGeometrySample> GroupGeometry { get; }
  property ImmutableArray<LineGeometrySample> LineGeometry { get; }
  property ImmutableArray<TextMarkGeometrySample> MarkGeometry { get; }
  property ImmutableArray<TokenGeometrySample> Geometry { get; }
  property ImmutableArray<TextClusterGeometrySample> Clusters { get; }
  property ImmutableArray<TextLineLoad> LineLoads { get; }
  property long TimeUs { get; }
  property long? ProjectDurationUs { get; }
```

#### TextOutput

```text
sealed class TextOutput
  method MaterialLayerHandle AddMaterialLayer(TextTarget target, TextState state, MaterialPart part, MaterialValue material, BlendMode blendMode = 0, double opacity = 1)
  method MaterialLayerHandle AddMaterialLayer(TextTarget target, TextState state, MaterialPart part, MaterialResource material, BlendMode blendMode = 0, double opacity = 1)
  method void SetLayerBlendMode(MaterialLayerHandle layer, BlendMode blendMode)
  method void SetLayerOpacity(MaterialLayerHandle layer, double opacity)
  method void SetLayerUniform(MaterialLayerHandle layer, string nodeId, string name, UniformValue value)
  method void AppendDeformer(TextTarget target, TextGeometryMapping.Deformer value)
  method ShaderBindingHandle AppendGraph(TextTarget target, GraphResource graph, double weight = 1)
  method ShaderBindingHandle BindMaterial(TextTarget target, MaterialSlot slot, MaterialResource material)
  method void SetGraphWeight(ShaderBindingHandle binding, double weight)
  method GraphBindingHandle AppendGraph(TextTarget target, GraphBindingValue graph, double weight = 1)
  method GraphBindingHandle AppendGraph(TextTarget target, GraphHandle graph, double weight = 1)
  method void AddGlow(TextTarget target, TextState state, GlowValue glow, double weight = 1)
  method void AddShadow(TextTarget target, TextState state, ShadowValue shadow, double weight = 1)
  method void AppendTransform(TextTarget target, Affine2 localMatrix)
  method void BindGraph(TextTarget target, GraphBindingValue binding)
  method void CrossFadeGlow(TextTarget target, TextState state, GlowValue glow, double weight)
  method void Glow(TextTarget target, TextState state, GlowSlot slot, GlowValue value, double weight = 1)
  method void MultiplyOpacity(TextTarget target, double factor)
  method void SetFill(TextTarget target, TextState state, MaterialValue material)
  method void SetGlow(TextTarget target, TextState state, GlowValue? value)
  method void SetGraphWeight(GraphBindingHandle binding, double weight)
  method void SetGraphWeight(TextTarget target, GraphHandle graph, double weight)
  method void SetMaterialUniform(TextTarget target, MaterialSlot slot, MaterialHandle material, string nodeId, string name, UniformValue value)
  method void SetShadow(TextTarget target, TextState state, ShadowValue? value)
  method void SetStrokes(TextTarget target, TextState state, params StrokeValue[] strokes)
  method void SetWarp(TextTarget target, GridWarp? value)
  method void SetWipe(TextTarget target, WipeValue wipe)
```

#### TextOutputSnapshot

```text
sealed class TextOutputSnapshot
  property ImmutableArray<TextWrite> Writes { get; }
  property static TextOutputSnapshot Empty { get; }
```

#### TextState

```text
enum TextState
  value Both = 2
  value Sung = 1
  value Unsung = 0
```

#### TextTarget

```text
abstract class TextTarget
  method static TextTarget op_Implicit(BaseTokenTarget value)
  method static TextTarget op_Implicit(GroupTarget value)
  method static TextTarget op_Implicit(LineTarget value)
  method static TextTarget op_Implicit(TextMarkTarget value)
  method static TextTarget op_Implicit(TokenFamilyTarget value)
  method static TextTarget op_Implicit(TextClusterTarget value)
```

#### TextTarget.Base

```text
sealed class TextTarget.Base : TextTarget
  ctor (BaseTokenTarget Value)
  property BaseTokenTarget Value { get; init; }
```

#### TextTarget.Cluster

```text
sealed class TextTarget.Cluster : TextTarget
  ctor (TextClusterTarget Value)
  property TextClusterTarget Value { get; init; }
```

#### TextTarget.Family

```text
sealed class TextTarget.Family : TextTarget
  ctor (TokenFamilyTarget Value)
  property TokenFamilyTarget Value { get; init; }
```

#### TextTarget.Group

```text
sealed class TextTarget.Group : TextTarget
  ctor (GroupTarget Value)
  property GroupTarget Value { get; init; }
```

#### TextTarget.Line

```text
sealed class TextTarget.Line : TextTarget
  ctor (LineTarget Value)
  property LineTarget Value { get; init; }
```

#### TextTarget.Mark

```text
sealed class TextTarget.Mark : TextTarget
  ctor (TextMarkTarget Value)
  property TextMarkTarget Value { get; init; }
```

#### TextWrite

```text
abstract class TextWrite
  property TextTarget Target { get; }
```

#### TextWrite.Fill

```text
sealed class TextWrite.Fill : TextWrite
  property MaterialValue Material { get; }
  property TextState State { get; }
```

#### TextWrite.Glow

```text
sealed class TextWrite.Glow : TextWrite
  property GlowValue? Value { get; }
  property TextState State { get; }
```

#### TextWrite.GraphBinding

```text
sealed class TextWrite.GraphBinding : TextWrite
  property GraphBindingValue Value { get; }
```

#### TextWrite.MaterialUniform

```text
sealed class TextWrite.MaterialUniform : TextWrite
  property MaterialHandle Material { get; }
  property MaterialSlot Slot { get; }
  property UniformValue Value { get; }
  property string Name { get; }
  property string NodeId { get; }
```

#### TextWrite.Opacity

```text
sealed class TextWrite.Opacity : TextWrite
  property double Factor { get; }
```

#### TextWrite.Shadow

```text
sealed class TextWrite.Shadow : TextWrite
  property ShadowValue? Value { get; }
  property TextState State { get; }
```

#### TextWrite.Strokes

```text
sealed class TextWrite.Strokes : TextWrite
  property TextState State { get; }
  property ImmutableArray<StrokeValue> Layers { get; }
```

#### TextWrite.Transform

```text
sealed class TextWrite.Transform : TextWrite
  property Affine2 LocalMatrix { get; }
```

#### TextWrite.Warp

```text
sealed class TextWrite.Warp : TextWrite
  property GridWarp? Value { get; }
```

#### TextWrite.Wipe

```text
sealed class TextWrite.Wipe : TextWrite
  property WipeValue Value { get; }
```

#### VisualFrame

```text
struct VisualFrame
  property AudioFeatures Audio { get; }
  property ContentCatalog Content { get; }
  property DeterministicRandom Random { get; }
  property EffectBinding Binding { get; }
  property FinalSceneGeometry FinalGeometry { get; }
  property OutputMode OutputMode { get; }
  property ParameterValues Parameters { get; }
  property ResourceCatalog Resources { get; }
  property DeclareContext Source { get; }
  property FrameEvents Events { get; }
  property MediaFeatures Media { get; }
  property ParticleFrame Particles { get; }
  property SourceIndexes Indexes { get; }
  property TimelineIndex Timeline { get; }
  property Vector2 CanvasSize { get; }
  property long TimeUs { get; }
  property long? ProjectDurationUs { get; }
```

#### VisualOutput

```text
sealed class VisualOutput
  method void DrawInstances(OutputId id, Mesh2D mesh, ImmutableArray<Affine2> transforms, TextTarget? target = null)
  method void DrawMesh2D(OutputId id, Mesh2D mesh, TextTarget? target = null)
  method void DrawPath(OutputId id, Path2 path, ColorRgba color, PathFillRule fillRule = 0, TextTarget? target = null)
  method void DrawPolyline(OutputId id, ImmutableArray<Point2> points, double width, ColorRgba color, TextTarget? target = null)
  method void DrawRibbon(OutputId id, ImmutableArray<Point2> points, double width, ColorRgba color, TextTarget? target = null)
  method void DrawSprite(OutputId id, Sprite sprite, OverlayLayer layer)
  method void DrawAtlasSprites(OutputId id, ImmutableArray<AtlasSprite> items, OverlayLayer layer)
  method void DrawDots(OutputId id, ImmutableArray<Dot> items, OverlayLayer layer)
  method void DrawPaths(OutputId id, ImmutableArray<VectorVisual> items, OverlayLayer layer)
  method void DrawSegments(OutputId id, ImmutableArray<Segment> items, OverlayLayer layer)
  method void DrawSprites(OutputId id, ImmutableArray<Sprite> items, OverlayLayer layer)
  method void DrawTrails(OutputId id, ImmutableArray<Trail> items, OverlayLayer layer)
```

### 20.2 参数、曲线与随机

#### CurveValue

```text
abstract class CurveValue
  method double Evaluate(double progress)
```

#### CurveValue.ControlPoints

```text
sealed class CurveValue.ControlPoints : CurveValue
  ctor (ImmutableArray<Point2> points)
  property ImmutableArray<Point2> Points { get; }
```

#### CurveValue.CubicBezier

```text
sealed class CurveValue.CubicBezier : CurveValue
  ctor (Point2 first, Point2 second)
  property Point2 First { get; }
  property Point2 Second { get; }
```

#### CurveValue.Easing

```text
sealed class CurveValue.Easing : CurveValue
  ctor (EasingKind kind)
  property EasingKind Kind { get; }
```

#### DeterministicRandom

```text
sealed class DeterministicRandom
  ctor (ulong seed, EffectInstanceId instance)
  method double GetUnitDouble(string streamKey, ulong index)
  method uint GetUInt32(string streamKey, ulong index)
  property static string Algorithm { get; }
```

#### EasingKind

```text
enum EasingKind
  value EaseInOut = 2
  value EaseOut = 1
  value Linear = 0
```

#### ParameterValue

```text
abstract class ParameterValue
```

#### ParameterValue.Asset

```text
sealed class ParameterValue.Asset : ParameterValue
  ctor (ImageHandle value)
  property ImageHandle Value { get; }
```

#### ParameterValue.Choice

```text
sealed class ParameterValue.Choice : ParameterValue
  ctor (string value)
  property string Value { get; }
```

#### ParameterValue.Color

```text
sealed class ParameterValue.Color : ParameterValue
  ctor (ColorRgba value)
  property ColorRgba Value { get; }
```

#### ParameterValue.Curve

```text
sealed class ParameterValue.Curve : ParameterValue
  ctor (CurveValue value)
  property CurveValue Value { get; }
```

#### ParameterValue.Duration

```text
sealed class ParameterValue.Duration : ParameterValue
  ctor (long value)
  property long Value { get; }
```

#### ParameterValue.Number

```text
sealed class ParameterValue.Number : ParameterValue
  ctor (double value)
  property double Value { get; }
```

#### ParameterValue.Text

```text
sealed class ParameterValue.Text : ParameterValue
  ctor (string value)
  property string Value { get; }
```

#### ParameterValue.Toggle

```text
sealed class ParameterValue.Toggle : ParameterValue
  ctor (bool Value)
  property bool Value { get; init; }
```

#### ParameterValue.Whole

```text
sealed class ParameterValue.Whole : ParameterValue
  ctor (long Value)
  property long Value { get; init; }
```

#### ParameterValues

```text
sealed class ParameterValues
  ctor (IEnumerable<KeyValuePair<string, ParameterValue>> values)
  method ColorRgba GetColor(string id)
  method CurveValue GetCurve(string id)
  method ImageHandle GetAsset(string id)
  method bool GetBoolean(string id)
  method double GetNumber(string id)
  method long GetDuration(string id)
  method long GetInteger(string id)
  method string GetEnum(string id)
  method string GetText(string id)
  method void ValidateResources(ResourceCatalog resources)
  property ImmutableArray<string> Ids { get; }
  property static ParameterValues Empty { get; }
```

### 20.3 源歌词、场景、绑定与身份

#### BindingId

```text
struct BindingId
  ctor (string value)
  property bool IsValid { get; }
  property string Value { get; }
```

#### BranchId

```text
struct BranchId
  ctor (string value)
  property bool IsValid { get; }
  property string Value { get; }
```

#### ClipId

```text
struct ClipId
  ctor (string value)
  property bool IsValid { get; }
  property string Value { get; }
```

#### ContentCatalog

```text
sealed class ContentCatalog
  ctor (ImmutableArray<SourceBranch> branches, ImmutableArray<SourceLine> lines, ImmutableArray<SourceToken> tokens, ImmutableArray<SourceRuby> ruby)
  ctor (ImmutableArray<SourceBranch> branches, ImmutableArray<SourceLine> lines, ImmutableArray<SourceToken> tokens, ImmutableArray<SourceRuby> ruby, ImmutableArray<SourcePerformer> performers)
  method SourceBranch GetBranch(BranchId id)
  method SourceLine GetLine(LineId id)
  method SourcePerformer GetPerformer(PerformerId id)
  method bool TryGetPerformer(PerformerId id, out SourcePerformer? performer)
  method SourceRuby GetRuby(RubyId id)
  method SourceToken GetToken(TokenId id)
  method bool TryGetToken(TokenId id, out SourceToken? token)
  method ImmutableArray<PerformerId> GetPerformerIds(BranchId id)
  method ImmutableArray<PerformerId> GetPerformerIds(LineId id)
  method ImmutableArray<PerformerId> GetPerformerIds(TokenId id)
  method ImmutableArray<ColorRgba> GetPerformerColors(BranchId id)
  method ImmutableArray<ColorRgba> GetPerformerColors(LineId id)
  method ImmutableArray<ColorRgba> GetPerformerColors(TokenId id)
  method ImmutableArray<LineId> FindLinesByPerformer(PerformerId id)
  method ImmutableArray<TokenId> FindTokensByPerformer(PerformerId id)
  method bool HasPerformer(LineId lineId, PerformerId performerId)
  method bool HasPerformer(TokenId tokenId, PerformerId performerId)
  method bool SamePerformers(LineId a, LineId b)
  method bool SamePerformers(TokenId a, TokenId b)
  method ImmutableArray<SourceToken> FindTokens(string text, StringComparison comparison = StringComparison.Ordinal)
  property ImmutableArray<SourceBranch> Branches { get; }
  property ImmutableArray<SourceLine> Lines { get; }
  property ImmutableArray<SourcePerformer> Performers { get; }
  property ImmutableArray<SourceRuby> Ruby { get; }
  property ImmutableArray<SourceToken> Tokens { get; }
```

#### CueId

```text
struct CueId
  ctor (string value)
  property bool IsValid { get; }
  property string Value { get; }
```

#### CursorTrackId

```text
struct CursorTrackId
  ctor (string value)
  property bool IsValid { get; }
  property string Value { get; }
```

#### DisplayPhase

```text
enum DisplayPhase
  value Performing = 1
  value Preparing = 0
  value Retained = 2
```

#### DrawUnitId

```text
struct DrawUnitId
  ctor (string value)
  property bool IsValid { get; }
  property string Value { get; }
```

#### EffectBinding

```text
abstract class EffectBinding
```

#### EffectBinding.Branch

```text
sealed class EffectBinding.Branch : EffectBinding
  ctor (BranchId Id)
  property BranchId Id { get; init; }
```

#### EffectBinding.Clips

```text
sealed class EffectBinding.Clips : EffectBinding
  ctor (ImmutableArray<ClipId> Ids)
  property ImmutableArray<ClipId> Ids { get; init; }
```

#### EffectBinding.Lines

```text
sealed class EffectBinding.Lines : EffectBinding
  ctor (ImmutableArray<LineId> Ids)
  property ImmutableArray<LineId> Ids { get; init; }
```

#### EffectBinding.Node

```text
sealed class EffectBinding.Node : EffectBinding
  ctor (NodeId Id, bool IncludeDescendants)
  property NodeId Id { get; init; }
  property bool IncludeDescendants { get; init; }
```

#### EffectBinding.Project

```text
sealed class EffectBinding.Project : EffectBinding
  ctor ()
```

#### EffectBinding.Tokens

```text
sealed class EffectBinding.Tokens : EffectBinding
  ctor (ImmutableArray<TokenId> Ids)
  property ImmutableArray<TokenId> Ids { get; init; }
```

#### EffectInstanceId

```text
struct EffectInstanceId
  ctor (string value)
  property bool IsValid { get; }
  property string Value { get; }
```

#### EmitterId

```text
struct EmitterId
  ctor (string value)
  property bool IsValid { get; }
  property string Value { get; }
```

#### EventId

```text
struct EventId
  ctor (string value)
  property bool IsValid { get; }
  property string Value { get; }
```

#### FrameGroup

```text
sealed class FrameGroup
  ctor (GroupTarget Target, NodeId? ParentId, bool IsVisible, double AnimationOpacity)
  property GroupTarget Target { get; init; }
  property NodeId? ParentId { get; init; }
  property bool IsVisible { get; init; }
  property double AnimationOpacity { get; init; }
```

#### FrameLine

```text
sealed class FrameLine
  ctor (LineId LineId, BranchId BranchId, BindingId BindingId, NodeId NodeId, NodeId ParentId, ProgramId ProgramId, ClipId? ClipId, CueId? CueId, DisplayPhase DisplayPhase, double EnterProgress)
  property BindingId BindingId { get; init; }
  property BranchId BranchId { get; init; }
  property ClipId? ClipId { get; init; }
  property CueId? CueId { get; init; }
  property DisplayPhase DisplayPhase { get; init; }
  property LineId LineId { get; init; }
  property LineTarget Target { get; }
  property NodeId NodeId { get; init; }
  property NodeId ParentId { get; init; }
  property ProgramId ProgramId { get; init; }
  property double EnterProgress { get; init; }
```

#### FrameMark

```text
sealed class FrameMark
  ctor (TextMarkTarget Target, FrameLine TargetLine, NodeId ParentId, string Text, bool IsElapsed, double AnimationOpacity)
  property FrameLine TargetLine { get; init; }
  property NodeId ParentId { get; init; }
  property TextMarkTarget Target { get; init; }
  property bool IsElapsed { get; init; }
  property double AnimationOpacity { get; init; }
  property string Text { get; init; }
```

#### FramePresentations

```text
sealed class FramePresentations
  ctor ()
  property ImmutableArray<FrameGroup> Groups { get; init; }
  property ImmutableArray<FrameLine> LinesInBinding { get; init; }
  property ImmutableArray<FrameMark> MarksInBinding { get; init; }
  property ImmutableArray<FrameToken> TokensInBinding { get; init; }
```

#### FrameToken

```text
sealed class FrameToken
  ctor ()
  property required BaseTokenTarget BaseOnly { get; init; }
  property required BindingId BindingId { get; init; }
  property required BranchId BranchId { get; init; }
  property required LineId LineId { get; init; }
  property OccurrenceId? OccurrenceId { get; init; }
  property required PerformanceSample Performance { get; init; }
  property required TokenFamilyTarget WithRuby { get; init; }
  property required TokenId TokenId { get; init; }
  property required string SourceText { get; init; }
```

#### LineId

```text
struct LineId
  ctor (string value)
  property bool IsValid { get; }
  property string Value { get; }
```

#### NodeId

```text
struct NodeId
  ctor (string value)
  property bool IsValid { get; }
  property string Value { get; }
```

#### NodeLayoutKind

```text
enum NodeLayoutKind
  value FreeLine = 1
  value None = 0
  value Ruby = 4
  value SlotSequence = 2
  value TranslationFlow = 3
```

#### OccurrenceId

```text
struct OccurrenceId
  ctor (string value)
  property bool IsValid { get; }
  property string Value { get; }
```

#### OutputId

```text
struct OutputId
  ctor (string value)
  property bool IsValid { get; }
  property string Value { get; }
```

#### PerformerId

```text
struct PerformerId
  ctor (string value)
  property bool IsValid { get; }
  property string Value { get; }
```

#### ProgramId

```text
struct ProgramId
  ctor (string value)
  property bool IsValid { get; }
  property string Value { get; }
```

#### RubyId

```text
struct RubyId
  ctor (string value)
  property bool IsValid { get; }
  property string Value { get; }
```

#### SceneCatalog

```text
sealed class SceneCatalog
  ctor (ContentCatalog content, ImmutableArray<SourceNode> nodes, ImmutableArray<SourceProgram> programs, ImmutableArray<SourceClip> clips, ImmutableArray<SourceCue> cues)
  method SourceNode GetNode(NodeId id)
  property ImmutableArray<SourceClip> Clips { get; }
  property ImmutableArray<SourceCue> LeadIns { get; }
  property ImmutableArray<SourceNode> Nodes { get; }
  property ImmutableArray<SourceProgram> Programs { get; }
```

#### SceneNodeKind

```text
enum SceneNodeKind
  value Group = 0
  value Text = 1
```

#### SourceBranch

```text
sealed class SourceBranch
  ctor (BranchId Id, string Name, string Role, int SourceOrder, ImmutableArray<LineId> LineIds)
  property BranchId Id { get; init; }
  property bool HasExplicitPerformers { get; init; }
  property bool HasPerformers { get; }
  property bool IsChorus { get; }
  property ImmutableArray<ColorRgba> PerformerColors { get; init; }
  property ImmutableArray<LineId> LineIds { get; init; }
  property ImmutableArray<PerformerId> PerformerIds { get; init; }
  property int SourceOrder { get; init; }
  property string Name { get; init; }
  property string Role { get; init; }
```

#### SourceClip

```text
sealed class SourceClip
  ctor (ClipId Id, ProgramId ProgramId, NodeId ContainerId, ImmutableArray<LineId> LineIds, TimeRange TimeRange)
  property ClipId Id { get; init; }
  property NodeId ContainerId { get; init; }
  property ProgramId ProgramId { get; init; }
  property TimeRange TimeRange { get; init; }
  property ImmutableArray<LineId> LineIds { get; init; }
```

#### SourceCue

```text
sealed class SourceCue
  ctor (CueId Id, ProgramId ProgramId, LineId TargetLineId, NodeId ContainerId, bool Enabled, TimeRange? TimeRange)
  property CueId Id { get; init; }
  property LineId TargetLineId { get; init; }
  property NodeId ContainerId { get; init; }
  property ProgramId ProgramId { get; init; }
  property TimeRange? TimeRange { get; init; }
  property bool Enabled { get; init; }
```

#### SourceLine

```text
sealed class SourceLine
  ctor (LineId Id, BranchId BranchId, string Text, TimeRange? TimeRange, SourceTimingStatus TimingStatus, int SourceOrder, ImmutableArray<TokenId> TokenIds, ImmutableArray<RubyId> RubyIds)
  property BranchId BranchId { get; init; }
  property LineId Id { get; init; }
  property SourceTimingStatus TimingStatus { get; init; }
  property TimeRange? TimeRange { get; init; }
  property bool HasExplicitPerformers { get; init; }
  property bool HasPerformers { get; }
  property bool IsChorus { get; }
  property ImmutableArray<ColorRgba> PerformerColors { get; init; }
  property ImmutableArray<PerformerId> PerformerIds { get; init; }
  property ImmutableArray<RubyId> RubyIds { get; init; }
  property ImmutableArray<TokenId> TokenIds { get; init; }
  property int SourceOrder { get; init; }
  property string Text { get; init; }
```

#### SourceNode

```text
sealed class SourceNode
  ctor (NodeId Id, NodeId? ParentId, SceneNodeKind Kind, NodeLayoutKind Layout, Vector2 ReferenceRatio, BranchId? BranchId, LineId? LineId, RubyId? RubyId, int Order)
  property BranchId? BranchId { get; init; }
  property LineId? LineId { get; init; }
  property NodeId Id { get; init; }
  property NodeId? ParentId { get; init; }
  property NodeLayoutKind Layout { get; init; }
  property RubyId? RubyId { get; init; }
  property SceneNodeKind Kind { get; init; }
  property Vector2 ReferenceRatio { get; init; }
  property int Order { get; init; }
```

#### SourcePerformer

```text
sealed record SourcePerformer
  ctor (PerformerId Id, string Name, ColorRgba Color, int SourceOrder)
  property PerformerId Id { get; init; }
  property string Name { get; init; }
  property ColorRgba Color { get; init; }
  property int SourceOrder { get; init; }
```

#### SourceProgram

```text
sealed class SourceProgram
  ctor (ProgramId Id, BranchId BranchId, NodeId RootNodeId, NodeId DefaultNodeId)
  property BranchId BranchId { get; init; }
  property NodeId DefaultNodeId { get; init; }
  property NodeId RootNodeId { get; init; }
  property ProgramId Id { get; init; }
```

#### SourceRuby

```text
sealed class SourceRuby
  ctor (RubyId Id, LineId LineId, TokenId BaseTokenId, string Text, string? Language)
  property LineId LineId { get; init; }
  property RubyId Id { get; init; }
  property TokenId BaseTokenId { get; init; }
  property ImmutableArray<SourceRubySegment> Segments { get; init; }
  property string Text { get; init; }
  property string? Language { get; init; }
```

#### SourceRubySegment

```text
sealed class SourceRubySegment
  ctor (string Id, string Text, TimeRange? TimeRange, SourceTimingStatus TimingStatus)
  property SourceTimingStatus TimingStatus { get; init; }
  property TimeRange? TimeRange { get; init; }
  property string Id { get; init; }
  property string Text { get; init; }
```

#### SourceTimingStatus

```text
enum SourceTimingStatus
  value Confirmed = 4
  value Edited = 3
  value Estimated = 2
  value Imported = 1
  value Invalid = 5
  value Missing = 0
```

#### SourceToken

```text
sealed class SourceToken
  ctor (TokenId Id, BranchId BranchId, LineId LineId, string Text, TimeRange? TimeRange, SourceTimingStatus TimingStatus, int SourceOrder)
  property BranchId BranchId { get; init; }
  property LineId LineId { get; init; }
  property SourceTimingStatus TimingStatus { get; init; }
  property TimeRange? TimeRange { get; init; }
  property TokenId Id { get; init; }
  property bool HasExplicitPerformers { get; init; }
  property bool HasPerformers { get; }
  property bool IsChorus { get; }
  property ImmutableArray<ColorRgba> PerformerColors { get; init; }
  property ImmutableArray<PerformerId> PerformerIds { get; init; }
  property int SourceOrder { get; init; }
  property string Text { get; init; }
```

#### TokenId

```text
struct TokenId
  ctor (string value)
  property bool IsValid { get; }
  property string Value { get; }
```

### 20.4 几何、映射与播放头

#### Affine2

```text
struct Affine2
  ctor (double a, double b, double c, double d, double tx, double ty)
  method Affine2 Compose(Affine2 child)
  method Point2 Map(Point2 point)
  method bool TryInverse(out Affine2 inverse)
  method static Affine2 ScaleAt(double factor, Point2 pivot)
  method static Affine2 Translation(double x, double y)
  property double A { get; }
  property double B { get; }
  property double C { get; }
  property double D { get; }
  property double Tx { get; }
  property double Ty { get; }
  property static Affine2 Identity { get; }
```

#### BaseSceneGeometry

```text
sealed class BaseSceneGeometry
  ctor ()
  property ImmutableArray<FrameGroup> Groups { get; init; }
  property ImmutableArray<FrameLine> Lines { get; init; }
  property ImmutableArray<FrameMark> Marks { get; init; }
  property ImmutableArray<GroupGeometrySample> GroupGeometry { get; init; }
  property ImmutableArray<LineGeometrySample> LineGeometry { get; init; }
  property ImmutableArray<TextMarkGeometrySample> MarkGeometry { get; init; }
  property ImmutableArray<TokenGeometrySample> Tokens { get; init; }
  property required long TimeUs { get; init; }
```

#### BaseTokenTarget

```text
sealed class BaseTokenTarget
  ctor (TokenId TokenId, BindingId BindingId)
  property BindingId BindingId { get; init; }
  property TokenId TokenId { get; init; }
```

#### CursorAnchorMode

```text
enum CursorAnchorMode
  value AdvanceCenter = 1
  value Baseline = 0
```

#### CursorGeometry

```text
sealed class CursorGeometry
  ctor ()
  method PlaybackCursor At(CursorAnchorMode mode)
  property required Affine2 WorldMatrix { get; init; }
  property required CursorIdentity Identity { get; init; }
  property required CursorTrackId TrackId { get; init; }
  property TextGeometryMapping? Mapping { get; init; }
  property required TextProgressPath Path { get; init; }
  property required double Progress { get; init; }
  property required long TimeUs { get; init; }
```

#### CursorIdentity

```text
sealed class CursorIdentity
  ctor (BranchId branchId, LineId lineId, BindingId bindingId, TimeRange range, ProgressSource source, TokenId? tokenId = null, OccurrenceId? occurrenceId = null)
  property BindingId BindingId { get; }
  property BranchId BranchId { get; }
  property LineId LineId { get; }
  property OccurrenceId? OccurrenceId { get; }
  property ProgressSource ProgressSource { get; }
  property TimeRange TimeRange { get; }
  property TokenId? TokenId { get; }
```

#### FinalSceneGeometry

```text
sealed class FinalSceneGeometry
  ctor ()
  property required FramePresentations Presentations { get; init; }
  property PlaybackFrame Playback { get; init; }
  property ImmutableArray<GroupGeometrySample> Groups { get; init; }
  property ImmutableArray<LineGeometrySample> Lines { get; init; }
  property ImmutableArray<TextMarkGeometrySample> Marks { get; init; }
  property ImmutableArray<TokenGeometrySample> Tokens { get; init; }
  property required long TimeUs { get; init; }
```

#### GeometrySample

```text
sealed class GeometrySample
  method Rect2 ProjectBounds(Rect2 bounds)
  method Vector2 GetLocalScale(Point2 point)
  method Vector2 MapNormalAt(Point2 point, Vector2 normal)
  method bool TryMapBack(Point2 canvasPoint, out Point2 localPoint)
  method double GetLocalRotation(Point2 point)
  ctor ()
  method Point2 MapPoint(Point2 point)
  method Vector2 MapVectorAt(Point2 point, Vector2 vector)
  property required Affine2 BaseWorldMatrix { get; init; }
  property required Point2 Baseline { get; init; }
  property required Rect2 AdvanceBounds { get; init; }
  property Rect2? InkBounds { get; init; }
  property TextGeometryMapping? Mapping { get; init; }
  property bool CanTransformIndependently { get; init; }
  property ImmutableArray<DrawUnitId> DrawUnits { get; init; }
  property ImmutableArray<Point2> MappedInkVertices { get; init; }
  property ImmutableArray<Point2> WorldInkCorners { get; }
  property string? DiagnosticCode { get; init; }
```

#### GridWarp

```text
sealed class GridWarp
  ctor (Rect2 domain, int columns, int rows, ImmutableArray<Point2> destinationVertices)
  method Point2 MapPoint(Point2 point)
  method Vector2 MapVectorAt(Point2 point, Vector2 vector)
  property Rect2 DestinationBounds { get; }
  property Rect2 Domain { get; }
  property bool IsIdentity { get; }
  property ImmutableArray<Point2> DestinationVertices { get; }
  property ImmutableArray<Point2> SourceVertices { get; }
  property ImmutableArray<ushort> TriangleIndices { get; }
  property int Columns { get; }
  property int Rows { get; }
```

#### GroupGeometrySample

```text
sealed class GroupGeometrySample
  ctor ()
  property required Affine2 BaseWorldMatrix { get; init; }
  property required GroupTarget Target { get; init; }
  property required Point2 WorldPivot { get; init; }
  property required Rect2 ReferenceBounds { get; init; }
  property ImmutableArray<Point2> WorldInkCorners { get; init; }
```

#### GroupTarget

```text
sealed class GroupTarget
  ctor (NodeId NodeId)
  property NodeId NodeId { get; init; }
```

#### LineGeometrySample

```text
sealed class LineGeometrySample
  ctor ()
  property required BranchId BranchId { get; init; }
  property required GeometrySample BaseGeometry { get; init; }
  property required LineTarget Target { get; init; }
  property required TextProgressPath ProgressPath { get; init; }
```

#### LineTarget

```text
sealed class LineTarget
  ctor (LineId LineId, BindingId BindingId)
  property BindingId BindingId { get; init; }
  property LineId LineId { get; init; }
```

#### PerformanceSample

```text
sealed class PerformanceSample
  ctor (TimeRange? TimeRange, long? DurationUs, long? ElapsedUs, double? Progress, bool IsCurrent, bool IsSung, ProgressSource ProgressSource)
  property ProgressSource ProgressSource { get; init; }
  property TimeRange? TimeRange { get; init; }
  property bool IsCurrent { get; init; }
  property bool IsSung { get; init; }
  property double? Progress { get; init; }
  property long? DurationUs { get; init; }
  property long? ElapsedUs { get; init; }
```

#### PlaybackCursor

```text
sealed class PlaybackCursor
  ctor (CursorTrackId TrackId, CursorIdentity Identity, long TimeUs, double Progress, Point2 Position, Vector2 Direction, CursorAnchorMode AnchorMode)
  property BindingId BindingId { get; }
  property CursorAnchorMode AnchorMode { get; init; }
  property CursorIdentity Identity { get; init; }
  property CursorTrackId TrackId { get; init; }
  property LineId LineId { get; }
  property OccurrenceId? OccurrenceId { get; }
  property Point2 Position { get; init; }
  property ProgressSource ProgressSource { get; }
  property TokenId? TokenId { get; }
  property Vector2 Direction { get; init; }
  property double Progress { get; init; }
  property long TimeUs { get; init; }
```

#### PlaybackFrame

```text
sealed class PlaybackFrame
  ctor (ImmutableArray<CursorGeometry> cursors)
  method ImmutableArray<PlaybackCursor> GetCursors(CursorAnchorMode mode)
  property bool IsAvailable { get; }
  property ImmutableArray<CursorGeometry> Cursors { get; }
  property static PlaybackFrame Unavailable { get; }
```

#### Point2

```text
struct Point2
  ctor (double x, double y)
  property double X { get; }
  property double Y { get; }
```

#### ProgressSource

```text
enum ProgressSource
  value Line = 2
  value Missing = 3
  value RubySegment = 1
  value Token = 0
  value Unavailable = 4
```

#### Rect2

```text
struct Rect2
  ctor (double left, double top, double right, double bottom)
  property Point2 Center { get; }
  property double Bottom { get; }
  property double Height { get; }
  property double Left { get; }
  property double Right { get; }
  property double Top { get; }
  property double Width { get; }
```

#### RubyGeometrySample

```text
sealed class RubyGeometrySample
  ctor (RubyId RubyId, GeometrySample Geometry)
  property GeometrySample Geometry { get; init; }
  property RubyId RubyId { get; init; }
```

#### TextGeometryMapping

```text
sealed class TextGeometryMapping
  method bool TryMapBack(Point2 canvasPoint, out Point2 localPoint)
  ctor (ImmutableArray<TextGeometryMapping.Step> steps)
  method Point2 MapPoint(Point2 point)
  method TextGeometryProjectionMesh ProjectRectangle(Rect2 rectangle, TextGeometryProjectionBudget? budget = null, CancellationToken cancellationToken = default)
  method Vector2 MapVectorAt(Point2 point, Vector2 vector)
  method ImmutableArray<Point2> MapRectangle(Rect2 rectangle, TextGeometryProjectionBudget? budget = null)
  method double MaximumScale()
  property bool HasWarp { get; }
  property bool IsIdentity { get; }
  property ImmutableArray<TextGeometryMapping.Step> Steps { get; }
  property static TextGeometryMapping Identity { get; }
```

#### TextGeometryMapping.Affine

```text
sealed class TextGeometryMapping.Affine : TextGeometryMapping.Step
  ctor (Affine2 matrix)
  property Affine2 Matrix { get; }
```

#### TextGeometryMapping.Grid

```text
sealed class TextGeometryMapping.Grid : TextGeometryMapping.Step
  ctor (GridWarp warp)
  property GridWarp Warp { get; }
```

#### TextGeometryMapping.Step

```text
abstract class TextGeometryMapping.Step
```

#### TextGeometryProjectionBudget

```text
sealed class TextGeometryProjectionBudget
  ctor ()
  field const int MaximumVertices = 65536
  property int Vertices { get; }
```

#### TextGeometryProjectionMesh

```text
sealed class TextGeometryProjectionMesh
  ctor (ImmutableArray<Point2> sourceVertices, ImmutableArray<Point2> destinationVertices, ImmutableArray<ushort> triangleIndices)
  property ImmutableArray<Point2> DestinationVertices { get; }
  property ImmutableArray<Point2> SourceVertices { get; }
  property ImmutableArray<ushort> TriangleIndices { get; }
  property int TriangleCount { get; }
  property int VertexCount { get; }
```

#### TextMarkGeometrySample

```text
sealed class TextMarkGeometrySample
  ctor (TextMarkTarget Target, GeometrySample Geometry)
  property GeometrySample Geometry { get; init; }
  property TextMarkTarget Target { get; init; }
```

#### TextMarkTarget

```text
sealed class TextMarkTarget
  ctor (NodeId NodeId, CueId CueId, BindingId BindingId)
  property BindingId BindingId { get; init; }
  property CueId CueId { get; init; }
  property NodeId NodeId { get; init; }
```

#### TextProgressPath

```text
sealed class TextProgressPath
  ctor (float startX, float endX, double baselineY, double centerY)
  method Point2 At(double progress, CursorAnchorMode mode)
  method static float XAt(float startX, float endX, double progress)
  property double BaselineY { get; }
  property double CenterY { get; }
  property float EndX { get; }
  property float StartX { get; }
```

#### TimeRange

```text
struct TimeRange
  ctor (long startUs, long endUs)
  method bool Contains(long timeUs)
  property bool IsValid { get; }
  property long DurationUs { get; }
  property long EndUs { get; }
  property long StartUs { get; }
```

#### TokenFamilyTarget

```text
sealed class TokenFamilyTarget
  ctor (TokenId TokenId, BindingId BindingId)
  property BindingId BindingId { get; init; }
  property TokenId TokenId { get; init; }
```

#### TokenGeometrySample

```text
sealed class TokenGeometrySample
  ctor ()
  method GeometrySample GeometryAt(Point2 point)
  method Point2 MapPoint(Point2 point)
  method Vector2 MapVectorAt(Point2 point, Vector2 vector)
  property required BaseTokenTarget BaseOnly { get; init; }
  property required BranchId BranchId { get; init; }
  property required GeometrySample BaseGeometry { get; init; }
  property required GeometrySample FamilyGeometry { get; init; }
  property required LineId LineId { get; init; }
  property TextProgressPath? ProgressPath { get; init; }
  property required TokenFamilyTarget WithRuby { get; init; }
  property ImmutableArray<RubyGeometrySample> Ruby { get; init; }
  property ImmutableArray<TextClusterGeometrySample> Clusters { get; init; }
```

#### TextClusterGeometrySample

```text
sealed class TextClusterGeometrySample
  ctor (TextClusterTarget target, ImmutableArray<TokenId> ownerTokens, int utf16Start, int utf16Length, GeometrySample geometry)
  method TextClusterGeometrySample WithGeometry(GeometrySample geometry)
  property GeometrySample Geometry { get; }
  property TextClusterTarget Target { get; }
  property ImmutableArray<TokenId> OwnerTokens { get; }
  property int Utf16Length { get; }
  property int Utf16Start { get; }
```

#### TextClusterTarget

```text
sealed class TextClusterTarget
  ctor (TokenId tokenId, BindingId bindingId, DrawUnitId drawUnitId, int unitIndex, RubyId? rubyId = null)
  property BindingId BindingId { get; }
  property DrawUnitId DrawUnitId { get; }
  property RubyId? RubyId { get; }
  property TokenId TokenId { get; }
  property int UnitIndex { get; }
```

#### Vector2

```text
struct Vector2
  ctor (double x, double y)
  property double X { get; }
  property double Y { get; }
  property static Vector2 Zero { get; }
```

### 20.5 外观与渐变

#### AppearanceUpdate

```text
sealed class AppearanceUpdate
  ctor (MaterialValue? fill = null, StrokesUpdate? strokes = null, ShadowUpdate? shadow = null, GlowUpdate? glow = null)
  method AppearanceUpdate Then(AppearanceUpdate next)
  property GlowUpdate? Glow { get; }
  property MaterialValue? Fill { get; }
  property ShadowUpdate? Shadow { get; }
  property StrokesUpdate? Strokes { get; }
  property static AppearanceUpdate None { get; }
```

#### AppearanceView

```text
sealed class AppearanceView
  ctor (MaterialValue fill, ImmutableArray<StrokeValue> strokes = default, ShadowValue? shadow = null, GlowValue? glow = null)
  field const int MaxStrokes = 4
  property GlowValue? Glow { get; }
  property MaterialValue Fill { get; }
  property ShadowValue? Shadow { get; }
  property StrokeValue? InnermostStroke { get; }
  property ImmutableArray<StrokeValue> Strokes { get; }
```

#### BaselineStyles

```text
sealed class BaselineStyles
  ctor (IEnumerable<KeyValuePair<TokenId, StyleView>> tokens)
  ctor (IEnumerable<KeyValuePair<TokenId, StyleView>> tokens, IEnumerable<KeyValuePair<LineId, StyleView>> lines, IEnumerable<KeyValuePair<NodeId, StyleView>> marks, IEnumerable<KeyValuePair<NodeId, GroupStyleView>> groups)
  method BaselineStyles WithLoaded(IEnumerable<KeyValuePair<TokenFamilyTarget, StyleView>> tokens, IEnumerable<KeyValuePair<LineTarget, StyleView>> lines)
  method GroupStyleView Get(GroupTarget target)
  method StyleView Get(LineId id)
  method StyleView Get(LineTarget target)
  method StyleView Get(TextMarkTarget target)
  method StyleView Get(TokenFamilyTarget target)
  method StyleView Get(TokenId id)
  property static BaselineStyles Empty { get; }
```

#### ColorRgba

```text
struct ColorRgba
  ctor (double red, double green, double blue, double alpha)
  method ColorRgba AdjustChroma(double delta)
  method ColorRgba AdjustLightness(double delta)
  method ColorRgba ContrastColor(ColorRgba dark, ColorRgba light)
  method ColorRgba MultiplyRgb(double factor)
  method ColorRgba ScaleAlpha(double factor)
  method ColorRgba ShiftHue(double degrees)
  method ColorRgba WithAlpha(double alpha)
  method static ColorRgba Lerp(ColorRgba a, ColorRgba b, double t)
  method static ColorRgba MixOklch(ColorRgba a, ColorRgba b, double t)
  property static ColorRgba Black { get; }
  property static ColorRgba Transparent { get; }
  property static ColorRgba White { get; }
  property double Alpha { get; }
  property double Blue { get; }
  property double Green { get; }
  property double Red { get; }
```

#### GlowUpdate

```text
sealed class GlowUpdate
  ctor (GlowValue? Value)
  property GlowValue? Value { get; init; }
```

#### GlowValue

```text
sealed class GlowValue
  ctor (ColorRgba color, double opacity = 1, double blurRadiusPx = 8, double spreadPx = 0)
  property ColorRgba Color { get; }
  property double BlurRadiusPx { get; }
  property double Opacity { get; }
  property double SpreadPx { get; }
```

#### GradientColorSpace

```text
enum GradientColorSpace
  value Hsv = 1
  value LinearRgb = 0
  value Oklch = 2
```

#### GradientCoordinateSpace

```text
enum GradientCoordinateSpace
  value Canvas = 0
  value Glyph = 2
  value Line = 1
```

#### GradientHuePath

```text
enum GradientHuePath
  value Decreasing = 3
  value Increasing = 2
  value Longer = 1
  value Shorter = 0
```

#### GradientKind

```text
enum GradientKind
  value Linear = 0
  value Radial = 1
```

#### GradientStop

```text
struct GradientStop
  ctor (double offset, ColorRgba color)
  property ColorRgba Color { get; }
  property double Offset { get; }
```

#### GradientValue

```text
sealed class GradientValue
  ctor (ImmutableArray<GradientStop> stops, GradientKind kind = GradientKind.Linear, double angleDegrees = 0, GradientCoordinateSpace coordinateSpace = GradientCoordinateSpace.Line, GradientColorSpace colorSpace = GradientColorSpace.LinearRgb, GradientHuePath huePath = GradientHuePath.Shorter, double centerX = 0.5, double centerY = 0.5, double radiusX = 0.5, double radiusY = 0.5)
  method static GradientValue Bands(ImmutableArray<ColorRgba> colors, ImmutableArray<double> boundaries, GradientKind kind = GradientKind.Linear, double angleDegrees = 0, GradientCoordinateSpace coordinateSpace = GradientCoordinateSpace.Line, double centerX = 0.5, double centerY = 0.5, double radiusX = 0.5, double radiusY = 0.5)
  method static GradientValue HardStops(ImmutableArray<ColorRgba> colors, GradientKind kind = GradientKind.Linear, double angleDegrees = 0, GradientCoordinateSpace coordinateSpace = GradientCoordinateSpace.Line, GradientColorSpace colorSpace = GradientColorSpace.LinearRgb, GradientHuePath huePath = GradientHuePath.Shorter, double centerX = 0.5, double centerY = 0.5, double radiusX = 0.5, double radiusY = 0.5)
  method static GradientValue SoftStops(ImmutableArray<ColorRgba> colors, GradientKind kind = GradientKind.Linear, double angleDegrees = 0, GradientCoordinateSpace coordinateSpace = GradientCoordinateSpace.Line, GradientColorSpace colorSpace = GradientColorSpace.LinearRgb, GradientHuePath huePath = GradientHuePath.Shorter, double centerX = 0.5, double centerY = 0.5, double radiusX = 0.5, double radiusY = 0.5)
  property GradientColorSpace ColorSpace { get; }
  property GradientCoordinateSpace CoordinateSpace { get; }
  property GradientHuePath HuePath { get; }
  property GradientKind Kind { get; }
  property ImmutableArray<GradientStop> Stops { get; }
  property double AngleDegrees { get; }
  property double CenterX { get; }
  property double CenterY { get; }
  property double RadiusX { get; }
  property double RadiusY { get; }
```

#### GroupStyleView

```text
sealed class GroupStyleView
  ctor (double opacity)
  property double Opacity { get; }
```

#### PerformerPalette

```text
static class PerformerPalette
  method static ColorRgba PrimaryOr(ImmutableArray<ColorRgba> colors, ColorRgba fallback)
  method static ColorRgba Pick(ImmutableArray<ColorRgba> colors, int index, ColorRgba fallback)
  method static ColorRgba Sample(ImmutableArray<ColorRgba> colors, double t, ColorRgba fallback)
  method static ColorRgba Blend(ImmutableArray<ColorRgba> colors, ColorRgba fallback)
```

#### ShadowUpdate

```text
sealed class ShadowUpdate
  ctor (ShadowValue? Value)
  property ShadowValue? Value { get; init; }
```

#### ShadowValue

```text
sealed class ShadowValue
  ctor (ColorRgba color, double opacity = 1, double angleDegrees = 45, double distancePx = 4, double blurRadiusPx = 8)
  ctor (ColorRgba color, double opacity, double angleDegrees, double distancePx, double blurRadiusPx, double spreadPx, GradientValue? gradient = null)
  property ColorRgba Color { get; }
  property GradientValue? Gradient { get; }
  property double AngleDegrees { get; }
  property double BlurRadiusPx { get; }
  property double DistancePx { get; }
  property double Opacity { get; }
  property double SpreadPx { get; }
```

#### StrokeJoin

```text
enum StrokeJoin
  value Bevel = 2
  value Miter = 0
  value Round = 1
```

#### StrokeValue

```text
sealed class StrokeValue
  ctor (double widthPx, MaterialValue material, StrokeJoin join = StrokeJoin.Round)
  property MaterialValue Material { get; }
  property StrokeJoin Join { get; }
  property double WidthPx { get; }
```

#### StrokesUpdate

```text
sealed class StrokesUpdate
  ctor (ImmutableArray<StrokeValue> layers)
  property ImmutableArray<StrokeValue> Layers { get; }
```

#### StyleUpdate

```text
sealed class StyleUpdate
  ctor (AppearanceUpdate? unsung = null, AppearanceUpdate? sung = null, double opacityFactor = 1, WipeValue? wipe = null)
  method StyleUpdate Then(StyleUpdate next)
  method StyleView Apply(StyleView baseline)
  method StyleView ApplyMaterials(StyleView baseline)
  method static StyleUpdate Both(AppearanceUpdate appearance)
  property AppearanceUpdate Sung { get; }
  property AppearanceUpdate Unsung { get; }
  property WipeValue? Wipe { get; }
  property ImmutableArray<MaterialEdit> MaterialEdits { get; }
  property double OpacityFactor { get; }
```

#### StyleView

```text
sealed class StyleView
  ctor (AppearanceView unsung, AppearanceView sung, double opacity, WipeValue? wipe = null)
  method ColorRgba RequireSungSolidColor()
  method MaterialValue? Material(MaterialSlot slot)
  property AppearanceView Sung { get; }
  property AppearanceView Unsung { get; }
  property WipeValue Wipe { get; }
  property double Opacity { get; }
```

#### TransitionMode

```text
enum TransitionMode
  value Bridge = 1
  value Jump = 0
```

#### TextLineLoad

```text
sealed class TextLineLoad
  ctor (FrameLine line, TextLinePhase phase = TextLinePhase.Active, long? hideTimeUs = null, long exitDurationUs = 0, double exitProgress = 0)
  ctor (FrameLine line, TextLinePhase phase, long? hideTimeUs, long exitDurationUs, double exitProgress, long revealTimeUs)
  property FrameLine Line { get; }
  property LineTarget Target { get; }
  property TextLinePhase Phase { get; }
  property double ExitProgress { get; }
  property long ExitDurationUs { get; }
  property long RevealTimeUs { get; }
  property long? HideTimeUs { get; }
```

#### TextLinePhase

```text
enum TextLinePhase
  value Active = 0
  value ExitReplica = 1
```

#### WipeHighlightBlend

```text
enum WipeHighlightBlend
  value Add = 2
  value Normal = 0
  value Screen = 1
```

#### WipeHighlightValue

```text
sealed class WipeHighlightValue
  ctor (ColorRgba color, double widthRatio = 0.25, double opacity = 1, WipeHighlightBlend blend = WipeHighlightBlend.Screen)
  field const double MaxWidthRatio = 2
  property ColorRgba Color { get; }
  property WipeHighlightBlend Blend { get; }
  property double Opacity { get; }
  property double WidthRatio { get; }
```

#### WipeValue

```text
sealed class WipeValue
  ctor (double featherRatio = 0, WipeHighlightValue? highlight = null)
  field const double MaxFeatherRatio = 2
  property WipeHighlightValue? Highlight { get; }
  property double FeatherRatio { get; }
  property static WipeValue Hard { get; }
```

### 20.6 时间线与源查询

#### CursorTransitionEvent

```text
sealed class CursorTransitionEvent : TimelineEvent
  ctor (CursorTrackId trackId, CursorIdentity from, CursorIdentity to, long timeUs, CursorTransitionReason transitionReason, EventSourceOrder order, ReplayReason reason)
  property CursorIdentity From { get; }
  property CursorIdentity To { get; }
  property CursorTrackId TrackId { get; }
  property CursorTransitionReason TransitionReason { get; }
  property long GapUs { get; }
```

#### CursorTransitionReason

```text
enum CursorTransitionReason
  value BindingChange = 2
  value LineChange = 1
  value TokenChange = 0
```

#### EventSourceOrder

```text
struct EventSourceOrder
  ctor (int branch, int line = -1, int token = -1)
  property int Branch { get; }
  property int Line { get; }
  property int Token { get; }
  property static EventSourceOrder Global { get; }
```

#### ReplayReason

```text
enum ReplayReason
  value AnchorQuery = 5
  value Export = 4
  value Initial = 0
  value InputsChanged = 3
  value Loop = 2
  value Seek = 1
```

#### SourceFilter

```text
abstract class SourceFilter
```

#### SourceFilter.Branch

```text
sealed class SourceFilter.Branch : SourceFilter
  ctor (BranchId id)
  property BranchId Id { get; }
```

#### SourceFilter.Lines

```text
sealed class SourceFilter.Lines : SourceFilter
  ctor (ImmutableArray<LineId> ids)
  property ImmutableArray<LineId> Ids { get; }
```

#### SourceFilter.Project

```text
sealed class SourceFilter.Project : SourceFilter
  ctor ()
```

#### SourceFilter.Tokens

```text
sealed class SourceFilter.Tokens : SourceFilter
  ctor (ImmutableArray<TokenId> ids)
  property ImmutableArray<TokenId> Ids { get; }
```

#### TimelineEvent

```text
abstract class TimelineEvent
  method TimelineEvent WithReplayReason(ReplayReason reason)
  property EventId EventId { get; }
  property EventSourceOrder SourceOrder { get; }
  property ReplayReason ReplayReason { get; }
  property TimelineEventKind Kind { get; }
  property int BoundaryPriority { get; }
  property long TimeUs { get; }
  property static IComparer<TimelineEvent> Comparer { get; }
```

#### TimelineEventKind

```text
enum TimelineEventKind
  value AudioFeatureTick = 12
  value BindingEntered = 4
  value BindingLeft = 5
  value CursorTransition = 11
  value ElementHidden = 7
  value ElementVisible = 6
  value LeadInCompleted = 10
  value LeadInStarted = 8
  value LeadInStepChanged = 9
  value LinePerformanceCompleted = 3
  value LinePerformanceStarted = 2
  value TokenCompleted = 1
  value TokenStarted = 0
```

#### SourceCursorIndex

```text
sealed class SourceCursorIndex
  method ImmutableArray<PlaybackCursor> GetBaseAt(long timeUs, SourceFilter filter, CursorAnchorMode anchorMode)
  method ImmutableArray<SourceCursorSegment> GetSegments(CursorTrackId trackId, TimeRange range)
```

#### SourceCursorSegment

```text
sealed class SourceCursorSegment
  ctor (CursorTrackId trackId, CursorIdentity identity, TimeRange activeRange)
  property CursorIdentity Identity { get; }
  property CursorTrackId TrackId { get; }
  property TimeRange ActiveRange { get; }
```

#### SourceIndexes

```text
sealed class SourceIndexes
  property SourceCursorIndex Cursors { get; }
  property SourceLayoutIndex Layout { get; }
  property SourcePresentationIndex Presentations { get; }
  property TimelineIndex Timeline { get; }
```

#### SourceLayoutIndex

```text
sealed class SourceLayoutIndex
  method BaseSceneGeometry GetBaseAt(long timeUs, SourceFilter filter)
```

#### SourcePresentationIndex

```text
sealed class SourcePresentationIndex
  method SourcePresentationLoad? Get(BindingId bindingId)
  method ImmutableArray<SourcePresentationLoad> GetRange(TimeRange range, SourceFilter filter)
  method ImmutableArray<SourcePresentationSample> GetAt(long timeUs, SourceFilter filter)
```

#### SourcePresentationLoad

```text
sealed class SourcePresentationLoad
  ctor (FrameLine binding, long revealTimeUs, long? hideTimeUs, int loadOrdinal, TimeRange? preparationRange = null, TimeRange? layoutExitRange = null)
  method bool Contains(long timeUs)
  property FrameLine Binding { get; }
  property TimeRange? LayoutExitRange { get; }
  property TimeRange? PreparationRange { get; }
  property int LoadOrdinal { get; }
  property long RevealTimeUs { get; }
  property long? HideTimeUs { get; }
```

#### SourcePresentationSample

```text
sealed class SourcePresentationSample
  ctor (SourcePresentationLoad Load, long TimeUs, DisplayPhase DisplayPhase, double LayoutExitProgress)
  property DisplayPhase DisplayPhase { get; init; }
  property SourcePresentationLoad Load { get; init; }
  property double LayoutExitProgress { get; init; }
  property long TimeUs { get; init; }
```

#### TimelineIndex

```text
sealed class TimelineIndex
  ctor (IEnumerable<TimelineEvent> events, TimelineIndexBudget? budget = null, CancellationToken cancellationToken = default)
  method TimelineEvent? Last(TimelineSelector selector, long timeUs)
  method TimelineEvent? Next(TimelineSelector selector, long timeUs)
  method TimelineEvent? Nth(TimelineSelector selector, int zeroBasedIndex)
  method ImmutableArray<TimelineEvent> GetRange(TimelineSelector selector, TimeRange range)
  method int Count(TimelineSelector selector)
  method int Count(TimelineSelector selector, TimeRange range)
  method int Count(TimelineSelector selector, long timeUs)
  method int? Ordinal(TimelineSelector selector, EventId eventId)
  method int? Ordinal(TimelineSelector selector, OccurrenceId occurrenceId)
  property ImmutableArray<TimelineEvent> Events { get; }
  property static TimelineIndex Empty { get; }
```

#### TimelineIndexBudget

```text
sealed class TimelineIndexBudget
  ctor ()
  property int MaximumEvents { get; init; }
  property int MaximumKeys { get; init; }
  property int MaximumReferences { get; init; }
```

#### TimelineScope

```text
abstract class TimelineScope
```

#### TimelineScope.Binding

```text
sealed class TimelineScope.Binding : TimelineScope
  ctor (BindingId Id)
  property BindingId Id { get; init; }
```

#### TimelineScope.Branch

```text
sealed class TimelineScope.Branch : TimelineScope
  ctor (BranchId Id)
  property BranchId Id { get; init; }
```

#### TimelineScope.Cue

```text
sealed class TimelineScope.Cue : TimelineScope
  ctor (CueId Id)
  property CueId Id { get; init; }
```

#### TimelineScope.Line

```text
sealed class TimelineScope.Line : TimelineScope
  ctor (LineId Id)
  property LineId Id { get; init; }
```

#### TimelineScope.Node

```text
sealed class TimelineScope.Node : TimelineScope
  ctor (NodeId Id)
  property NodeId Id { get; init; }
```

#### TimelineScope.Occurrence

```text
sealed class TimelineScope.Occurrence : TimelineScope
  ctor (OccurrenceId Id)
  property OccurrenceId Id { get; init; }
```

#### TimelineScope.Project

```text
sealed class TimelineScope.Project : TimelineScope
  ctor ()
```

#### TimelineScope.Token

```text
sealed class TimelineScope.Token : TimelineScope
  ctor (TokenId Id)
  property TokenId Id { get; init; }
```

#### TimelineSelector

```text
sealed class TimelineSelector
  ctor (TimelineEventKind kind, TimelineScope? scope = null, string? sourceText = null)
  property TimelineEventKind Kind { get; }
  property TimelineScope Scope { get; }
  property string? SourceText { get; }
```

### 20.7 粒子计划与粒子值

#### BurstAnchor

```text
abstract class BurstAnchor
```

#### BurstAnchor.BindingCursors

```text
sealed class BurstAnchor.BindingCursors : BurstAnchor
  ctor (CursorAnchorMode Mode)
  property CursorAnchorMode Mode { get; init; }
```

#### BurstAnchor.SourceLine

```text
sealed class BurstAnchor.SourceLine : BurstAnchor
  ctor (LineId Id)
  property LineId Id { get; init; }
```

#### BurstAnchor.SourceToken

```text
sealed class BurstAnchor.SourceToken : BurstAnchor
  ctor (TokenId Id)
  property TokenId Id { get; init; }
```

#### BurstAnchor.TextMark

```text
sealed class BurstAnchor.TextMark : BurstAnchor
  ctor (NodeId Id)
  property NodeId Id { get; init; }
```

#### ParticleAgeCurve

```text
sealed class ParticleAgeCurve
  ctor (double start, double end, CurveValue curve)
  method double Evaluate(double age)
  property CurveValue Curve { get; }
  property double End { get; }
  property double Start { get; }
  property static ParticleAgeCurve ConstantOne { get; }
```

#### ParticleDescription

```text
abstract class ParticleDescription
  method virtual void Validate()
  property required ColorRgba Color { get; init; }
  property OverlayLayer Layer { get; init; }
  property ParticleMotion Motion { get; init; }
  property ParticleRenderMode Rendering { get; init; }
  property Vector2 Velocity { get; init; }
  property required double SizePx { get; init; }
  property double SpreadPx { get; init; }
  property required long LifetimeUs { get; init; }
  property long TrailDurationUs { get; init; }
  property required string SeedStreamKey { get; init; }
```

#### ParticleMotion

```text
sealed class ParticleMotion
  ctor ()
  property ParticleAgeCurve Opacity { get; init; }
  property ParticleAgeCurve Size { get; init; }
  property Vector2 Acceleration { get; init; }
  property static ParticleMotion ConstantVelocity { get; }
```

#### ParticleRenderMode

```text
enum ParticleRenderMode
  value Custom = 1
  value Dots = 0
```

#### ParticleSource

```text
abstract class ParticleSource
  property CursorTrackId? TrackId { get; }
  property abstract BindingId BindingId { get; }
```

#### ParticleSource.Bridge

```text
sealed class ParticleSource.Bridge : ParticleSource
  ctor (CursorTransitionEvent transition, TimeRange flightRange)
  property CursorIdentity From { get; }
  property CursorIdentity To { get; }
  property CursorTrackId Track { get; }
  property EventId TransitionId { get; }
  property TimeRange FlightRange { get; }
  property virtual BindingId BindingId { get; }
```

#### ParticleSource.Cursor

```text
sealed class ParticleSource.Cursor : ParticleSource
  ctor (CursorTrackId trackId, CursorIdentity identity)
  property CursorIdentity Identity { get; }
  property CursorTrackId Track { get; }
  property virtual BindingId BindingId { get; }
```

#### ParticleSource.Line

```text
sealed class ParticleSource.Line : ParticleSource
  ctor (LineTarget target)
  property LineTarget Target { get; }
  property virtual BindingId BindingId { get; }
```

#### ParticleSource.TextMark

```text
sealed class ParticleSource.TextMark : ParticleSource
  ctor (TextMarkTarget target)
  property TextMarkTarget Target { get; }
  property virtual BindingId BindingId { get; }
```

#### ParticleSource.Token

```text
sealed class ParticleSource.Token : ParticleSource
  ctor (TokenFamilyTarget target)
  property TokenFamilyTarget Target { get; }
  property virtual BindingId BindingId { get; }
```

#### ParticleTrailSample

```text
struct ParticleTrailSample
  ctor (long TimeUs, Point2 Position)
  property Point2 Position { get; init; }
  property long TimeUs { get; init; }
```

#### BirthWindow

```text
struct BirthWindow
  ctor (long startInclusiveUs, long endInclusiveUs)
  method bool Contains(long timeUs)
  property long EndInclusiveUs { get; }
  property long StartInclusiveUs { get; }
```

#### BridgePolicy

```text
sealed class BridgePolicy
  ctor (TransitionMode Mode, long DurationUs, long GapLimitUs, CurveValue Curve)
  property CurveValue Curve { get; init; }
  property TransitionMode Mode { get; init; }
  property long DurationUs { get; init; }
  property long GapLimitUs { get; init; }
  property static BridgePolicy Jump { get; }
```

#### BurstEventRow

```text
sealed class BurstEventRow
  ctor (EventId EventId, int Count, BurstAnchor Anchor, ParticleSpec Particle)
  property BurstAnchor Anchor { get; init; }
  property EventId EventId { get; init; }
  property ParticleSpec Particle { get; init; }
  property int Count { get; init; }
```

#### CursorEmissionPlan

```text
sealed class CursorEmissionPlan
  ctor (EmitterId Id, RateTrack Rate, ParticleSpec Particle, CursorAnchorMode AnchorMode, BridgePolicy Bridge)
  property CursorAnchorMode AnchorMode { get; init; }
  property EmitterId Id { get; init; }
  property BridgePolicy Bridge { get; init; }
  property ParticleSpec Particle { get; init; }
  property RateTrack Rate { get; init; }
```

#### EventBurstPlan

```text
sealed class EventBurstPlan
  ctor (EmitterId Id, TimelineSelector Selector, ImmutableArray<BurstEventRow> Rows)
  property EmitterId Id { get; init; }
  property TimelineSelector Selector { get; init; }
  property ImmutableArray<BurstEventRow> Rows { get; init; }
```

#### GeometrySamplingMode

```text
enum GeometrySamplingMode
  value Continuous120Hz = 1
  value Exact = 0
```

#### GeometrySamplingPolicy

```text
sealed class GeometrySamplingPolicy
  ctor (GeometrySamplingMode Mode, ImmutableArray<TimeRange> ContinuousRanges, ImmutableArray<long> DiscontinuitiesUs)
  property GeometrySamplingMode Mode { get; init; }
  property ImmutableArray<TimeRange> ContinuousRanges { get; init; }
  property ImmutableArray<long> DiscontinuitiesUs { get; init; }
  property static GeometrySamplingPolicy Exact { get; }
```

#### ParticleBirth

```text
sealed class ParticleBirth
  ctor (ParticleIdentity Id, ParticleSource Source, EventId? EventId, long BirthUs, long DeathUs, Point2 BirthPosition, Vector2 InitialVelocity, ParticleSpec Spec)
  property EventId? EventId { get; init; }
  property ParticleSource Source { get; init; }
  property Point2 BirthPosition { get; init; }
  property ParticleIdentity Id { get; init; }
  property ParticleSpec Spec { get; init; }
  property Vector2 InitialVelocity { get; init; }
  property long BirthUs { get; init; }
  property long DeathUs { get; init; }
```

#### ParticleBirthWindow

```text
sealed class ParticleBirthWindow
  ctor (BirthWindow Window, ImmutableArray<ParticleBirth> Births)
  property BirthWindow Window { get; init; }
  property ImmutableArray<ParticleBirth> Births { get; init; }
```

#### ParticleFrame

```text
sealed class ParticleFrame
  method ImmutableArray<ParticleTrailSample> GetTrail(ParticleIdentity id)
  property ParticleBirthWindow Births { get; }
  property ImmutableArray<ParticleView> Alive { get; }
```

#### ParticleHead

```text
abstract class ParticleHead
```

#### ParticleHead.Bridge

```text
sealed class ParticleHead.Bridge : ParticleHead
  ctor (ParticleSource.Bridge Source)
  property ParticleSource.Bridge Source { get; init; }
```

#### ParticleHead.Normal

```text
sealed class ParticleHead.Normal : ParticleHead
  ctor (CursorTrackId Track, BindingId Binding)
  property BindingId Binding { get; init; }
  property CursorTrackId Track { get; init; }
```

#### ParticleIdentity

```text
sealed class ParticleIdentity
  ctor (EffectInstanceId InstanceId, EmitterId EmitterId, ParticleOrigin Origin)
  property EffectInstanceId InstanceId { get; init; }
  property EmitterId EmitterId { get; init; }
  property ParticleOrigin Origin { get; init; }
```

#### ParticleLimits

```text
static class ParticleLimits
  field const int MaximumAlive = 20000
  field const int MaximumAnchorTimes = 4096
  field const int MaximumBirths = 50000
  field const int MaximumBurstRows = 50000
  field const int MaximumEmitters = 32
  field const int MaximumFutureEndpoints = 1024
  field const int MaximumIntegerBits = 4096
  field const int MaximumInversionOperations = 4000000
  field const int MaximumMemoEntries = 2048
  field const int MaximumRateElements = 4096
  field const int MaximumSourceIntervals = 200000
  field const int MaximumTextCalls = 32768
  field const int MaximumTrailNodes = 200000
  field const long MaximumAnchorWallMilliseconds = 15000
  field const long MaximumFrameBytes = 67108864
  field const long MaximumLifetimeUs = 5000000
  field const long MaximumMemoBytes = 67108864
  field const long MaximumPrepareBytes = 268435456
```

#### ParticleOrigin

```text
abstract class ParticleOrigin
```

#### ParticleOrigin.Burst

```text
sealed class ParticleOrigin.Burst : ParticleOrigin
  ctor (EventId EventId, int PlanOrdinal, ParticleSource Anchor, int ParticleOrdinal)
  property EventId EventId { get; init; }
  property ParticleSource Anchor { get; init; }
  property int ParticleOrdinal { get; init; }
  property int PlanOrdinal { get; init; }
```

#### ParticleOrigin.Continuous

```text
sealed class ParticleOrigin.Continuous : ParticleOrigin
  ctor (ParticleHead Head, long EpisodeStartUs, ulong SequenceStartingAt1)
  property ParticleHead Head { get; init; }
  property long EpisodeStartUs { get; init; }
  property ulong SequenceStartingAt1 { get; init; }
```

#### ParticleSchedule

```text
sealed class ParticleSchedule
  ctor (ImmutableArray<CursorEmissionPlan> Continuous, ImmutableArray<EventBurstPlan> Bursts)
  property ImmutableArray<CursorEmissionPlan> Continuous { get; init; }
  property ImmutableArray<EventBurstPlan> Bursts { get; init; }
  property static ParticleSchedule Empty { get; }
```

#### ParticleSpec

```text
sealed class ParticleSpec : ParticleDescription
  ctor ()
  method virtual void Validate()
```

#### ParticleView

```text
sealed class ParticleView
  ctor (ParticleBirth Birth, Point2 Position, double SizePx, ColorRgba Color)
  property ColorRgba Color { get; init; }
  property OverlayLayer Layer { get; }
  property ParticleRenderMode Rendering { get; }
  property ParticleSource Source { get; }
  property Point2 Position { get; init; }
  property ParticleBirth Birth { get; init; }
  property ParticleIdentity Id { get; }
  property double SizePx { get; init; }
  property long BirthUs { get; }
  property long DeathUs { get; }
```

#### RateSegment

```text
sealed class RateSegment
  ctor (TimeRange Range, double StartPerSecond, double EndPerSecond)
  property TimeRange Range { get; init; }
  property double EndPerSecond { get; init; }
  property double StartPerSecond { get; init; }
```

#### RateTrack

```text
sealed class RateTrack
  ctor (ImmutableArray<RateSegment> Segments, ImmutableArray<TimeRange> EnabledRanges)
  property ImmutableArray<TimeRange> EnabledRanges { get; init; }
  property ImmutableArray<RateSegment> Segments { get; init; }
```

### 20.8 音频与媒体特征

#### AudioAvailability

```text
enum AudioAvailability
  value AnalysisFailed = 2
  value Available = 3
  value NoAudio = 0
  value NotAnalyzed = 1
  value OutsideRange = 4
```

#### AudioFeaturePoint

```text
sealed class AudioFeaturePoint
  ctor (long timeUs, AudioFeatureValues values)
  property AudioFeatureValues Values { get; }
  property long TimeUs { get; }
```

#### AudioFeatureRange

```text
sealed class AudioFeatureRange
  ctor (TimeRange RequestedRange, TimeRange? AvailableRange, AudioAvailability Availability, ImmutableArray<AudioFeaturePoint> Points, string? DiagnosticCode)
  property AudioAvailability Availability { get; init; }
  property TimeRange RequestedRange { get; init; }
  property TimeRange? AvailableRange { get; init; }
  property ImmutableArray<AudioFeaturePoint> Points { get; init; }
  property string? DiagnosticCode { get; init; }
```

#### AudioFeatureSample

```text
sealed class AudioFeatureSample
  ctor (long TimeUs, AudioAvailability Availability, AudioFeatureValues? Values, string? DiagnosticCode)
  property AudioAvailability Availability { get; init; }
  property AudioFeatureValues? Values { get; init; }
  property long TimeUs { get; init; }
  property string? DiagnosticCode { get; init; }
```

#### AudioFeatureValues

```text
struct AudioFeatureValues
  ctor (double bassLevel, double pulse, double? beatPhase, double beatConfidence)
  property double BassLevel { get; }
  property double BeatConfidence { get; }
  property double Pulse { get; }
  property double? BeatPhase { get; }
```

#### AudioFeatures

```text
sealed class AudioFeatures
  ctor (string revision, long durationUs, ImmutableArray<AudioFeaturePoint> points)
  method AudioFeatureRange GetRange(TimeRange range)
  method AudioFeatureSample GetAt(long timeUs)
  method static AudioFeatures Unavailable(AudioAvailability availability, string diagnosticCode)
  property AudioAvailability Availability { get; }
  property long? DurationUs { get; }
  property string? Revision { get; }
  property static AudioFeatures NotAnalyzed { get; }
```

#### CanvasMediaFeatureValues

```text
sealed class CanvasMediaFeatureValues
  property LinearPremulMean Mean { get; }
  property bool IsOpaque { get; }
  property double MeanPremulY { get; }
  property double MeanSquaredPremulY { get; }
  property double PremulYVariance { get; }
```

#### LinearPremulMean

```text
struct LinearPremulMean
  ctor (double r, double g, double b, double alpha)
  property double Alpha { get; }
  property double B { get; }
  property double G { get; }
  property double R { get; }
```

#### MediaCoordinateSpace

```text
enum MediaCoordinateSpace
  value CanvasPixels = 1
  value SourceNormalized = 0
```

#### MediaFeatureInputInfo

```text
sealed class MediaFeatureInputInfo
  property MediaInputState State { get; }
  property string InputRevision { get; }
  property string MappingKey { get; }
  property string ProfileDigest { get; }
  property string? ArtifactHash { get; }
  property string? DiagnosticCode { get; }
  property string? NoMediaReason { get; }
  property string? SourceKey { get; }
```

#### MediaFeatureSample

```text
sealed class MediaFeatureSample
  property Rect2 Rect { get; }
  property CanvasMediaFeatureValues? CanvasValues { get; }
  property MediaFeatureInputInfo Input { get; }
  property MediaQueryProfile Query { get; }
  property SourceMediaFeatureValues? SourceValues { get; }
  property long ProjectTimeUs { get; }
```

#### MediaFeatures

```text
sealed class MediaFeatures
  method MediaFeatureSample Sample(MediaQueryId query, Rect2 rect, long projectTimeUs)
  property MediaQueryCatalog Catalog { get; }
```

#### MediaInputState

```text
enum MediaInputState
  value Available = 2
  value NoMedia = 0
  value Pending = 1
  value Unavailable = 3
```

#### MediaQueryCatalog

```text
sealed class MediaQueryCatalog
  method MediaQueryId GetId(string declaredId)
  property MediaFeatureInputInfo? Input { get; }
  property ImmutableArray<MediaQueryProfile> Profiles { get; }
```

#### MediaQueryId

```text
struct MediaQueryId
  property string? Value { get; }
```

#### MediaQueryProfile

```text
sealed class MediaQueryProfile
  property MediaCoordinateSpace Space { get; }
  property MediaQueryId Id { get; }
  property long WindowUs { get; }
```

#### SourceMediaFeatureValues

```text
sealed class SourceMediaFeatureValues
  property LinearPremulMean Mean { get; }
  property double MeanAlphaTimesPremulY { get; }
  property double MeanPremulY { get; }
  property double MeanSquaredAlpha { get; }
  property double MeanSquaredPremulY { get; }
  property double PremulYVariance { get; }
```

### 20.9 资源、图、uniform 与图元

#### AtlasSprite

```text
struct AtlasSprite
  ctor (SpriteHandle sprite, Affine2 unitToWorld, ColorRgba tint)
  property Affine2 UnitToWorld { get; }
  property ColorRgba Tint { get; }
  property SpriteHandle Sprite { get; }
  property bool IsValid { get; }
```

#### Dot

```text
struct Dot
  ctor (Point2 position, double radius, ColorRgba color)
  property ColorRgba Color { get; }
  property Point2 Position { get; }
  property bool IsValid { get; }
  property double Radius { get; }
```

#### GraphBindingValue

```text
sealed class GraphBindingValue
  ctor (GraphHandle graph, ParameterValues parameters, GraphUniformValues uniforms, GraphTransformValues transforms)
  property GraphHandle Graph { get; }
  property GraphTransformValues Transforms { get; }
  property GraphUniformValues Uniforms { get; }
  property ParameterValues Parameters { get; }
```

#### GraphHandle

```text
sealed class GraphHandle
  property ResourceIdentity Identity { get; }
```

#### GraphTransformValue

```text
sealed class GraphTransformValue
  ctor (Affine2 matrix, Rect2 outputBounds)
  property Affine2 Matrix { get; }
  property Rect2 OutputBounds { get; }
```

#### GraphTransformValues

```text
sealed class GraphTransformValues
  ctor (IEnumerable<KeyValuePair<string, GraphTransformValue>> values)
  property ImmutableDictionary<string, GraphTransformValue> Values { get; }
  property static GraphTransformValues Empty { get; }
```

#### GraphUniformValues

```text
sealed class GraphUniformValues
  ctor (IEnumerable<KeyValuePair<ValueTuple<string, string>, UniformValue>> values)
  property ImmutableDictionary<ValueTuple<string, string>, UniformValue> Values { get; }
  property static GraphUniformValues Empty { get; }
```

#### ImageHandle

```text
sealed class ImageHandle
  property ResourceIdentity Identity { get; }
```

#### MaterialEdit

```text
abstract class MaterialEdit
```

#### MaterialEdit.ReplaceMaterial

```text
sealed class MaterialEdit.ReplaceMaterial : MaterialEdit
  ctor (MaterialSlot Slot, MaterialValue? Material)
  property MaterialSlot Slot { get; init; }
  property MaterialValue? Material { get; init; }
```

#### MaterialEdit.Uniform

```text
sealed class MaterialEdit.Uniform : MaterialEdit
  ctor (MaterialSlot Slot, MaterialHandle Handle, string NodeId, string Name, UniformValue Value)
  property MaterialHandle Handle { get; init; }
  property MaterialSlot Slot { get; init; }
  property UniformValue Value { get; init; }
  property string Name { get; init; }
  property string NodeId { get; init; }
```

#### MaterialHandle

```text
sealed class MaterialHandle
  property ResourceIdentity Identity { get; }
```

#### MaterialSlot

```text
enum MaterialSlot
  value SungFill = 1
  value SungStroke = 3
  value SungStroke2 = 5
  value SungStroke3 = 7
  value SungStroke4 = 9
  value UnsungFill = 0
  value UnsungStroke = 2
  value UnsungStroke2 = 4
  value UnsungStroke3 = 6
  value UnsungStroke4 = 8
```

#### MaterialValue

```text
abstract class MaterialValue
  method static MaterialValue Gradient(GradientValue gradient)
  method static MaterialValue PackageExport(MaterialHandle handle, ParameterValues parameters)
  method static MaterialValue Solid(ColorRgba color)
```

#### MaterialValue.GradientMaterial

```text
sealed class MaterialValue.GradientMaterial : MaterialValue
  property GradientValue Value { get; }
```

#### MaterialValue.PackageMaterial

```text
sealed class MaterialValue.PackageMaterial : MaterialValue
  property GraphUniformValues Uniforms { get; }
  property MaterialHandle Handle { get; }
  property ParameterValues Parameters { get; }
```

#### MaterialValue.SolidMaterial

```text
sealed class MaterialValue.SolidMaterial : MaterialValue
  property ColorRgba Color { get; }
```

#### OutputMode

```text
enum OutputMode
  value Opaque = 0
  value Transparent = 1
```

#### OverlayLayer

```text
enum OverlayLayer
  value AboveText = 1
  value BehindText = 0
```

#### ResourceCatalog

```text
sealed class ResourceCatalog
  method GraphResource Graph(string exportId, ParameterValues? parameters = null)
  method MaterialResource Material(string exportId, ParameterValues? parameters = null)
  ctor (string packageId, string revision, ImmutableArray<string> materials, ImmutableArray<string> graphs, ImmutableArray<string> images)
  ctor (string packageId, string revision, ImmutableArray<string> materials, ImmutableArray<string> graphs, ImmutableArray<string> images, ImmutableArray<string> vectors, ImmutableDictionary<string, ImmutableArray<string>> sprites)
  method GraphHandle GetGraph(string exportId)
  method ImageHandle GetImage(string assetId)
  method MaterialHandle GetMaterial(string exportId)
  method SpriteHandle GetSprite(string resourceId, string variantId)
  method VectorHandle GetVector(string resourceId)
  method bool Contains(GraphHandle handle)
  method bool Contains(ImageHandle handle)
  method bool Contains(MaterialHandle handle)
  method bool Contains(SpriteHandle handle)
  method bool Contains(VectorHandle handle)
  property string? PackageId { get; }
  property string? Revision { get; }
  property static ResourceCatalog Empty { get; }
```

#### ResourceIdentity

```text
sealed class ResourceIdentity
  ctor (string packageId, string revision, string exportId)
  property string ExportId { get; }
  property string PackageId { get; }
  property string Revision { get; }
```

#### Segment

```text
struct Segment
  ctor (Point2 start, Point2 end, double width, ColorRgba color)
  property ColorRgba Color { get; }
  property Point2 End { get; }
  property Point2 Start { get; }
  property bool IsValid { get; }
  property double Width { get; }
```

#### Sprite

```text
struct Sprite
  ctor (ImageHandle image, Affine2 unitToWorld, ColorRgba tint, Rect2? source = null)
  property Affine2 UnitToWorld { get; }
  property ColorRgba Tint { get; }
  property ImageHandle Image { get; }
  property Rect2 Source { get; }
  property bool IsValid { get; }
```

#### SpriteHandle

```text
sealed class SpriteHandle
  property ResourceIdentity Identity { get; }
  property string VariantId { get; }
```

#### Trail

```text
sealed class Trail
  ctor (ImmutableArray<TrailPoint> points)
  property ImmutableArray<TrailPoint> Points { get; }
```

#### TrailPoint

```text
struct TrailPoint
  ctor (Point2 position, double width, ColorRgba color)
  property ColorRgba Color { get; }
  property Point2 Position { get; }
  property bool IsValid { get; }
  property double Width { get; }
```

#### UniformValue

```text
sealed class UniformValue
  property ImageHandle? Image { get; }
  method static UniformValue Array(IEnumerable<UniformValue> values)
  method static UniformValue Color(ColorRgba value)
  method static UniformValue Float(double value)
  method static UniformValue Float2(double x, double y)
  method static UniformValue Float3(double x, double y, double z)
  method static UniformValue Float4(double x, double y, double z, double w)
  method static UniformValue Int(int value)
  method static UniformValue Matrix3x3(double m11, double m12, double m13, double m21, double m22, double m23, double m31, double m32, double m33)
  property UniformValueKind Kind { get; }
  property ImmutableArray<double> Numbers { get; }
  property ImmutableArray<int> Integers { get; }
  property int? ArrayLength { get; }
```

#### UniformValueKind

```text
enum UniformValueKind
  value Texture = 7
  value Color = 5
  value Float = 0
  value Float2 = 1
  value Float3 = 2
  value Float4 = 3
  value Int = 4
  value Matrix3x3 = 6
```

#### VisualOutputDeclaration

```text
sealed class VisualOutputDeclaration
  ctor (OutputId id, VisualPrimitiveKind primitive, VisualLayer layer, int maxVertices, ImageHandle? texture = null)
  property ImageHandle? Texture { get; }
  property VisualLayer? Placement { get; }
  property int MaxVertices { get; }
  ctor (OutputId Id, VisualPrimitiveKind Primitive, OverlayLayer Layer, VisualResourceKind Resource = VisualResourceKind.None)
  property OutputId Id { get; init; }
  property OverlayLayer Layer { get; init; }
  property VisualPrimitiveKind Primitive { get; init; }
  property VisualResourceKind Resource { get; init; }
```

#### VisualPrimitiveKind

```text
enum VisualPrimitiveKind
  value DynamicPath = 5
  value Instances = 9
  value Mesh2D = 6
  value Polyline = 8
  value Ribbon = 7
  value Dots = 0
  value Paths = 4
  value Segments = 1
  value Sprites = 3
  value Trails = 2
```

#### VisualResourceKind

```text
enum VisualResourceKind
  value None = 0
  value SvgAtlas = 2
  value SvgVector = 1
```

#### VectorHandle

```text
sealed class VectorHandle
  property ResourceIdentity Identity { get; }
```

#### VectorVisual

```text
struct VectorVisual
  ctor (VectorHandle vector, Affine2 unitToWorld, ColorRgba tint)
  property Affine2 UnitToWorld { get; }
  property ColorRgba Tint { get; }
  property VectorHandle Vector { get; }
  property bool IsValid { get; }
```

### 20.10 曲线便捷方法与事件载荷补充

`Curves` 提供以下便捷成员：

```text
static class Curves
  static CurveValue LinearCurve { get; }
  static CurveValue EaseOutCurve { get; }
  static CurveValue EaseInOutCurve { get; }
  static double EaseOut(double progress)
```

时间线的具体事件类型继承 `TimelineEvent`，可在查询后用模式匹配读取以下载荷：

```text
abstract record TokenPerformanceEvent : TimelineEvent
  SourceToken Source { get; }
  TokenId TokenId { get; }
  LineId LineId { get; }
  BranchId BranchId { get; }
  OccurrenceId OccurrenceId { get; }
sealed record TokenStarted : TokenPerformanceEvent
  ctor (SourceToken token, EventSourceOrder order, ReplayReason reason)
sealed record TokenCompleted : TokenPerformanceEvent
  ctor (SourceToken token, EventSourceOrder order, ReplayReason reason)

abstract record LinePerformanceEvent : TimelineEvent
  SourceLine Source { get; }
  LineId LineId { get; }
  BranchId BranchId { get; }
  TimeRange PerformanceRange { get; }
  ProgressSource ProgressSource { get; }
sealed record LinePerformanceStarted : LinePerformanceEvent
  ctor (SourceLine line, TimeRange range, ProgressSource source, EventSourceOrder order, ReplayReason reason)
sealed record LinePerformanceCompleted : LinePerformanceEvent
  ctor (SourceLine line, TimeRange range, ProgressSource source, EventSourceOrder order, ReplayReason reason)

abstract record BindingTimelineEvent : TimelineEvent
  FrameLine Binding { get; }
sealed record BindingEntered : BindingTimelineEvent
  ctor (FrameLine binding, long timeUs, EventSourceOrder order, ReplayReason reason)
sealed record BindingLeft : BindingTimelineEvent
  ctor (FrameLine binding, long timeUs, EventSourceOrder order, ReplayReason reason)

abstract record SceneElementIdentity
  NodeId NodeId { get; }
sealed record SceneElementIdentity.Lyric : SceneElementIdentity
  ctor (NodeId nodeId, FrameLine binding, RubyId? rubyId = null)
  FrameLine Binding { get; }
  RubyId? RubyId { get; }
sealed record SceneElementIdentity.Mark : SceneElementIdentity
  ctor (NodeId nodeId, CueId cueId, FrameLine target)
  CueId CueId { get; }
  FrameLine Target { get; }
sealed record SceneElementIdentity.Group : SceneElementIdentity
  ctor (NodeId nodeId, BranchId? branchId)
  BranchId? BranchId { get; }
abstract record ElementTimelineEvent : TimelineEvent
  SceneElementIdentity Element { get; }
sealed record ElementVisible : ElementTimelineEvent
  ctor (SceneElementIdentity element, long timeUs, EventSourceOrder order, ReplayReason reason)
sealed record ElementHidden : ElementTimelineEvent
  ctor (SceneElementIdentity element, long timeUs, EventSourceOrder order, ReplayReason reason)

sealed record LeadInEventTarget
  ctor (SourceCue cue, FrameLine target, int markCount)
  SourceCue Cue { get; }
  FrameLine Target { get; }
  int MarkCount { get; }
abstract record LeadInTimelineEvent : TimelineEvent
  LeadInEventTarget Target { get; }
  int ElapsedMarks { get; }
  CueId CueId { get; }
sealed record LeadInStarted : LeadInTimelineEvent
  ctor (LeadInEventTarget target, EventSourceOrder order, ReplayReason reason)
sealed record LeadInStepChanged : LeadInTimelineEvent
  ctor (LeadInEventTarget target, long timeUs, int elapsedMarks, EventSourceOrder order, ReplayReason reason)
sealed record LeadInCompleted : LeadInTimelineEvent
  ctor (LeadInEventTarget target, EventSourceOrder order, ReplayReason reason)

sealed record AudioFeatureTick : TimelineEvent
  ctor (string revision, AudioFeaturePoint point, ReplayReason reason)
  string AnalysisRevision { get; }
  AudioFeaturePoint Point { get; }
```

实例读取配置使用以下订阅值；它在实例建立时固定：

```text
SourceSubscription.BoundSources()
SourceSubscription.Project()
SourceSubscription.Branch(BranchId id)
```

### 20.11 作者动画库

#### Animation

```text
static class Animation
  method static double Enter(long timeUs, long revealTimeUs, double durationMs, double delayMs = 0)
  method static double Exit(long timeUs, long hideTimeUs, double durationMs, double delayMs = 0)
  method static double Progress(long timeUs, long startUs, long endUs)
  method static long Since(long timeUs, long startUs)
```

#### Ease

```text
static class Ease
  method static double Bounce(double progress)
  method static double CubicBezier(double progress, Point2 first, Point2 second)
  method static double Elastic(double progress)
  method static double InOutExpo(double progress)
  method static double InQuad(double progress)
  method static double OutBack(double progress)
  method static double OutCubic(double progress)
  method static double Spring(double progress, double frequency = 2, double damping = 6)
```

#### MathEx

```text
static class MathEx
  method static double InverseLerp(double start, double end, double value)
  method static double Lerp(double start, double end, double amount)
  method static double PingPong(double value, double length = 1)
  method static double Pulse(double value, double period = 1, double dutyCycle = 0.5)
  method static double Remap(double value, double fromStart, double fromEnd, double toStart, double toEnd)
  method static double Repeat(double value, double period = 1)
  method static double SmoothStep(double start, double end, double value)
  method static double SmootherStep(double start, double end, double value)
```

#### Noise

```text
static class Noise
  method static Vector2 Curl(double x, double y, uint seed = 0)
  method static double Fbm(double x, double y, int octaves = 4, uint seed = 0)
  method static double Loop(double phase, uint seed = 0)
  method static double Perlin(double x, double y, uint seed = 0)
  method static double Simplex(double x, double y, uint seed = 0)
  method static double Value(double x, double y, uint seed = 0)
  method static double Voronoi(double x, double y, uint seed = 0)
```

#### Stagger

```text
static class Stagger
  field const int MaximumCount = 100000
  method static ImmutableArray<int> ByPosition(ImmutableArray<double> positions)
  method static ImmutableArray<int> CenterOut(int count)
  method static ImmutableArray<int> EdgesIn(int count)
  method static ImmutableArray<int> Forward(int count)
  method static ImmutableArray<int> Random(int count, DeterministicRandom random, string streamKey)
  method static ImmutableArray<int> Reverse(int count)
```

#### Window

```text
struct Window
  ctor (long startUs, long durationUs)
  method WindowSample Sample(long timeUs)
  method ImmutableArray<Window> Fit(ImmutableArray<int> ranks, long durationUs, long intervalUs)
  method double Normalize(long timeUs)
  property long DurationUs { get; }
  property long EndUs { get; }
  property long StartUs { get; }
```

#### WindowPhase

```text
enum WindowPhase
  value Active = 1
  value Completed = 2
  value Waiting = 0
```

#### WindowSample

```text
struct WindowSample
  ctor (WindowPhase Phase, double Progress)
  property WindowPhase Phase { get; init; }
  property double Progress { get; init; }
```

### 20.12 文字、光效与图绑定

#### GlowScope

```text
enum GlowScope
  value PerCluster = 0
  value PerFamily = 1
  value Shared = 2
```

#### GlowSlot

```text
sealed class GlowSlot
  property GlowScope Scope { get; }
  property double MaxBlurPx { get; }
  property double MaxSpreadPx { get; }
  property string Id { get; }
```

#### GraphBindingHandle

```text
sealed class GraphBindingHandle
```

#### TextGeometryIndex

```text
sealed class TextGeometryIndex
  method GeometrySample? Get(TextTarget target)
  method Point2? GetBaseline(TextTarget target)
  method Rect2? GetAdvanceBounds(TextTarget target)
  method Rect2? GetInkBounds(TextTarget target)
  method TextLineLoad? GetLineLoad(BindingId bindingId)
  method TextSelector Select()
  method TextTarget? GetParent(TextTarget target)
  method ImmutableArray<RubyGeometrySample> GetRuby(TokenFamilyTarget family)
  method ImmutableArray<TokenGeometrySample> GetFamilies(LineTarget line)
  method ImmutableArray<TextClusterGeometrySample> ClustersInSourceOrder(LineTarget line)
  method ImmutableArray<TextClusterGeometrySample> ClustersInVisualOrder(LineTarget line)
  method ImmutableArray<TextTarget> GetChildren(TextTarget target)
```

#### TextSelector

```text
struct TextSelector
  method TextSelector BaseOnly()
  method TextSelector ChorusOnly()
  method TextSelector InLoad(BindingId bindingId)
  method TextSelector IndependentOnly()
  method TextSelector RubyOnly()
  method TextSelector WherePhase(TextSingingPhase phase)
  method TextSelector WhereSinger(PerformerId singer)
  method TextSelector WithInk()
  method ImmutableArray<TextClusterGeometrySample> InSourceOrder()
  method ImmutableArray<TextClusterGeometrySample> InVisualOrder()
```

#### TextSingingPhase

```text
enum TextSingingPhase
  value Current = 2
  value Missing = 0
  value Pending = 1
  value Sung = 3
```

#### TextWrite.TransientGlow

```text
sealed class TextWrite.TransientGlow : TextWrite
  property GlowValue Value { get; }
  property GlowScope Scope { get; }
  property TextState State { get; }
  property bool CrossFade { get; }
  property double Weight { get; }
  property string? SlotId { get; }
```

#### TextWrite.TransientShadow

```text
sealed class TextWrite.TransientShadow : TextWrite
  property ShadowValue Value { get; }
  property TextState State { get; }
  property double Weight { get; }
```

### 20.13 时间线事件

#### FrameEvent

```text
sealed class FrameEvent
  property BindingId? BindingId { get; }
  property BranchId BranchId { get; }
  property EventId EventId { get; }
  property LineId LineId { get; }
  property RubyId? RubyId { get; }
  property TimelineEvent? SourceEvent { get; }
  property TokenId? TokenId { get; }
  property FrameEventKind Kind { get; }
  property ImmutableArray<PerformerId> PerformerIds { get; }
  property long TimeUs { get; }
  property string SourceText { get; }
  property string? SegmentId { get; }
```

#### FrameEventFilter

```text
sealed class FrameEventFilter
  ctor (FrameEventKind? kind = null, PerformerId? performerId = null, string? sourceText = null, int? repeat = null, EventId? sourceEventId = null)
  property EventId? SourceEventId { get; }
  property PerformerId? PerformerId { get; }
  property FrameEventKind? Kind { get; }
  property int? Repeat { get; }
  property string? SourceText { get; }
```

#### FrameEventKind

```text
enum FrameEventKind
  value LineHidden = 1
  value LineRevealed = 0
  value PlaybackHeadChanged = 6
  value RubyCompleted = 5
  value RubyStarted = 4
  value TokenCompleted = 3
  value TokenStarted = 2
```

#### FrameEvents

```text
readonly ref struct FrameEvents
  method FrameEvent? Next(FrameEventFilter? filter = null, long? timeUs = null)
  method FrameEvent? Nth(FrameEventFilter? filter, int zeroBasedIndex)
  method FrameEvent? Previous(FrameEventFilter? filter = null, long? timeUs = null)
  method ImmutableArray<FrameEvent> Query(long startUs, long endUs, FrameEventFilter? filter = null)
  method int Count(FrameEventFilter? filter = null)
  method int Count(FrameEventFilter? filter, TimeRange range)
  method int? Ordinal(FrameEventFilter? filter, EventId eventId)
```

### 20.14 SDK 2.3 新类型

[示例与使用说明 · 字形轮廓与扫字](guide-glyph-outline-and-sweep.md)

已有类型的扩展成员可在对应类型下查看完整签名。

- [`CapabilityNames`](#capabilitynames) 新增 `GeometryOutline`、`SweepInk`
- [`TextFrame`](#textframe) 新增 `Shapes`、`Sweep`

#### Contour

```text
sealed class Contour
  method PathSample Sample(double t)
  method PathSample SampleByLength(double distance)
  method Vector2 GetNormal(double t)
  method Vector2 GetTangent(double t)
  property bool IsClosed { get; }
  property ImmutableArray<Point2> Points { get; }
  property ImmutableArray<PathSegment> Segments { get; }
  property double Length { get; }
```

#### FrameShapes

```text
readonly ref struct FrameShapes
  method GlyphOutlineStatus GetStatus(TextClusterTarget target)
  method bool TryGetOutline(TextClusterGeometrySample cluster, out GlyphOutline? outline)
  method bool TryGetOutline(TextClusterTarget target, out GlyphOutline? outline)
```

#### GlyphOutline

```text
sealed class GlyphOutline
  ctor (Path2 path, PathFillRule fillRule = PathFillRule.NonZero)
  method Point2 NearestPoint(Point2 point)
  method bool Contains(Point2 point)
  method ImmutableArray<Point2> Intersections(Point2 start, Point2 end)
  method ImmutableArray<Point2> Intersections(PathSegment line)
  method ImmutableArray<InkSpan> GetInkSpans(Point2 start, Point2 end)
  method ImmutableArray<InkSpan> GetInkSpans(double x)
  method double DistanceTo(Point2 point)
  property Rect2 Bounds { get; }
  property PathFillRule FillRule { get; }
  property ImmutableArray<Contour> Contours { get; }
  property double TotalLength { get; }
```

#### GlyphOutlineStatus

```text
enum GlyphOutlineStatus
  value Available = 1
  value ExtractionFailed = 5
  value MissingGlyph = 4
  value NoVectorOutline = 3
  value Unavailable = 0
  value Whitespace = 2
```

#### InkSpan

```text
struct InkSpan
  ctor (Point2 Start, Point2 End)
  property Point2 Center { get; }
  property Point2 End { get; init; }
  property Point2 Start { get; init; }
```

#### Path2

```text
sealed class Path2
  ctor (ImmutableArray<Contour> contours)
  method Path2 Flatten(double tolerance)
  method Path2 Offset(double distance)
  method Path2 Reverse()
  method Path2 Transform(Affine2 matrix)
  method Path2 Trim(double start, double end)
  method PathSample Sample(double t)
  method PathSample SampleByLength(double distance)
  method ImmutableArray<PathSample> Resample(int count)
  property ImmutableArray<Contour> Contours { get; }
  property double Length { get; }
```

#### Path2Builder

```text
sealed class Path2Builder
  ctor ()
  field const int MaximumSegments = 65536
  method Path2 Build(double tolerance = 0.05)
  method Path2Builder ArcTo(Point2 center, double sweepRadians)
  method Path2Builder Close()
  method Path2Builder ConicTo(Point2 control, Point2 end, double weight)
  method Path2Builder CubicTo(Point2 control1, Point2 control2, Point2 end)
  method Path2Builder LineTo(Point2 end)
  method Path2Builder MoveTo(Point2 point)
  method Path2Builder QuadTo(Point2 control, Point2 end)
```

#### PathFillRule

```text
enum PathFillRule
  value EvenOdd = 1
  value NonZero = 0
```

#### PathSample

```text
struct PathSample
  ctor (Point2 Position, Vector2 Tangent, Vector2 Normal)
  property Point2 Position { get; init; }
  property Vector2 Normal { get; init; }
  property Vector2 Tangent { get; init; }
```

#### PathSegment

```text
struct PathSegment
  ctor (Point2 Start, Point2 End)
  property Point2 End { get; init; }
  property Point2 Start { get; init; }
  property double Length { get; }
```

#### SweepField

```text
readonly ref struct SweepField
  method bool TryAge(Point2 point, out long ageUs)
  method bool TryArrivalTime(Point2 point, out long timeUs)
  method ImmutableArray<InkSpan> GetInkSpans(TextClusterGeometrySample cluster)
  method ImmutableArray<InkSpan> GetInkSpans(TextClusterTarget cluster)
  method double Coverage(Point2 point, double featherPx = 0)
  method double Distance(Point2 point)
  property Point2 Position { get; }
  property SweepSegment? Segment { get; }
  property Vector2 Normal { get; }
  property Vector2 Tangent { get; }
  property bool InGap { get; }
  property bool IsAvailable { get; }
  property double Progress { get; }
  property double Speed { get; }
  property int Direction { get; }
```

#### SweepIndex

```text
readonly ref struct SweepIndex
  method SweepField Get(TextTarget target)
```

#### SweepSegment

```text
struct SweepSegment
  ctor (TimeRange TimeRange, double StartProgress, double EndProgress)
  property TimeRange TimeRange { get; init; }
  property double EndProgress { get; init; }
  property double StartProgress { get; init; }
```

### 20.15 SDK 2.4 新类型

[示例与使用说明 · 局部纹理与连续参数](guide-local-textures-and-uniforms.md)

已有类型的扩展成员可在对应类型下查看完整签名。

- [`ResourceCatalog`](#resourcecatalog) 新增 `Graph`、`Material`
- [`UniformValue`](#uniformvalue) 新增 `Image`
- [`UniformValueKind`](#uniformvaluekind) 新增 `Texture`
- [`CapabilityNames`](#capabilitynames) 新增 `GraphParamsDynamic`、`GraphSpaceLocal`、`MaterialLocalUV`、`ShaderStdlibV1`
- [`TextOutput`](#textoutput) 新增 `AppendGraph`、`BindMaterial`、`SetGraphWeight`

#### ColorSlot

```text
sealed class ColorSlot
```

#### Float2Slot

```text
sealed class Float2Slot
```

#### Float3Slot

```text
sealed class Float3Slot
```

#### Float4Slot

```text
sealed class Float4Slot
```

#### FloatSlot

```text
sealed class FloatSlot
```

#### GraphResource

```text
sealed class GraphResource
  property GraphHandle Handle { get; }
```

#### MaterialResource

```text
sealed class MaterialResource
  property MaterialHandle Handle { get; }
  property MaterialValue Value { get; }
```

#### ShaderBindingHandle

```text
sealed class ShaderBindingHandle
  method void Set(ColorSlot slot, ColorRgba value)
  method void Set(Float2Slot slot, Vector2 value)
  method void Set(Float2Slot slot, double x, double y)
  method void Set(Float3Slot slot, double x, double y, double z)
  method void Set(Float4Slot slot, double x, double y, double z, double w)
  method void Set(FloatSlot slot, double value)
  method void Set(TextureSlot slot, ImageHandle image)
```

#### ShaderResource

```text
abstract class ShaderResource
  method ColorSlot Color(string nodeId, string name)
  method Float2Slot Float2(string nodeId, string name)
  method Float3Slot Float3(string nodeId, string name)
  method Float4Slot Float4(string nodeId, string name)
  method FloatSlot Float(string nodeId, string name)
  method TextureSlot Texture(string nodeId, string name)
  property ParameterValues Parameters { get; }
```

#### ShaderSlot

```text
abstract class ShaderSlot
  property string Name { get; }
  property string NodeId { get; }
```

#### TextureSlot

```text
sealed class TextureSlot
```

### 20.16 SDK 2.5 新类型

[示例与使用说明 · 变形链与自由绘制](guide-deformation-and-drawing.md)

已有类型的扩展成员可在对应类型下查看完整签名。

- [`GeometrySample`](#geometrysample) 新增 `ProjectBounds`、`GetLocalScale`、`MapNormalAt`、`TryMapBack`、`GetLocalRotation`
- [`TextGeometryMapping`](#textgeometrymapping) 新增 `TryMapBack`
- [`CapabilityNames`](#capabilitynames) 新增 `GeometryDeformer`、`VisualsDynamicPath`、`VisualsInstances`、`VisualsLayersExtended`、`VisualsMesh2D`、`VisualsPolyline`、`VisualsRibbon`
- [`TextOutput`](#textoutput) 新增 `AppendDeformer`
- [`VisualOutput`](#visualoutput) 新增 `DrawInstances`、`DrawMesh2D`、`DrawPath`、`DrawPolyline`、`DrawRibbon`、`DrawSprite`
- [`VisualOutputDeclaration`](#visualoutputdeclaration) 新增 `ctor`、`Texture`、`Placement`、`MaxVertices`
- [`VisualPrimitiveKind`](#visualprimitivekind) 新增 `DynamicPath`、`Instances`、`Mesh2D`、`Polyline`、`Ribbon`

#### TextGeometryMapping.Deformer

```text
sealed class TextGeometryMapping.Deformer
  property bool IsIdentity { get; }
```

#### CurlField

```text
sealed class CurlField
  method Vector2 Sample(Point2 point)
  property double Frequency { get; }
  property uint Seed { get; }
```

#### Deform

```text
static class Deform
  method static TextGeometryMapping.Deformer Bend(double curvature)
  method static TextGeometryMapping.Deformer Bulge(Point2 center, double radius, double strength)
  method static TextGeometryMapping.Deformer CageGrid(GridWarp grid)
  method static TextGeometryMapping.Deformer Displace(CurlField field, double strength)
  method static TextGeometryMapping.Deformer FollowPath(Path2 path, PathDeformationMode mode = 0, double progress = 0.5)
  method static TextGeometryMapping.Deformer Pinch(Point2 center, double radius, double strength)
  method static TextGeometryMapping.Deformer Shear(double x, double y)
  method static TextGeometryMapping.Deformer Twist(double angle)
  method static TextGeometryMapping.Deformer Wave(double amplitude, double frequency, double phase = 0)
  method static CurlField CurlField(double frequency, uint seed = 0)
```

#### Mesh

```text
static class Mesh
  method static Mesh2D Circle(Point2 center, double radius, int segments = 48, ColorRgba? color = null)
  method static Mesh2D FromPath(Path2 path, ColorRgba? color = null, PathFillRule fillRule = 0)
  method static Mesh2D Grid(Rect2 bounds, int columns, int rows, ColorRgba? color = null)
  method static Mesh2D Ribbon(ImmutableArray<Point2> points, double width, ColorRgba? color = null)
  method static Mesh2D Ring(Point2 center, double innerRadius, double outerRadius, int segments = 48, ColorRgba? color = null)
```

#### Mesh2D

```text
sealed class Mesh2D
  ctor (ImmutableArray<Vertex2> vertices, ImmutableArray<int> indices)
  field const int MaximumIndices = 393210
  field const int MaximumVertices = 65535
  property ImmutableArray<Vertex2> Vertices { get; }
  property ImmutableArray<int> Indices { get; }
```

#### PathDeformationMode

```text
enum PathDeformationMode
  value Continuous = 0
  value Rigid = 1
```

#### Slice

```text
static class Slice
  method static ImmutableArray<Rect2> Grid(Rect2 bounds, int columns, int rows)
  method static ImmutableArray<Rect2> Horizontal(Rect2 bounds, int count)
  method static ImmutableArray<Rect2> Vertical(Rect2 bounds, int count)
  method static ImmutableArray<Path2> Radial(Point2 center, double radius, int count, double startRadians = 0)
```

#### TextWrite.Deform

```text
sealed class TextWrite.Deform
  property TextGeometryMapping.Deformer Value { get; }
```

#### Vertex2

```text
struct Vertex2
  ctor (Vector2 Position, Vector2 UV, ColorRgba Color)
  property ColorRgba Color { get; init; }
  property Vector2 Position { get; init; }
  property Vector2 UV { get; init; }
```

#### VisualLayer

```text
enum VisualLayer
  value AboveGroup = 6
  value AboveLine = 5
  value AboveText = 4
  value BehindGroup = 0
  value BehindLine = 1
  value BehindText = 2
  value BetweenStrokeAndFill = 3
  value Foreground = 7
```

### 20.17 SDK 2.6 新类型

[示例与使用说明 · 临时材质层与字形光照](guide-material-layers-and-lighting.md)

已有类型的扩展成员可在对应类型下查看完整签名。

- [`CapabilityNames`](#capabilitynames) 新增 `GraphNodesV2`、`GraphSurfaceFloat`、`MaterialGlyphSdf`、`MaterialLayerTransient`
- [`TextOutput`](#textoutput) 新增 `AddMaterialLayer`、`SetLayerBlendMode`、`SetLayerOpacity`、`SetLayerUniform`

#### BlendMode

```text
enum BlendMode
  value Add = 1
  value Multiply = 3
  value Normal = 0
  value Overlay = 4
  value Screen = 2
  value SoftLight = 5
```

#### MaterialLayerHandle

```text
sealed class MaterialLayerHandle
  method void Set(ColorSlot slot, ColorRgba value)
  method void Set(Float2Slot slot, Vector2 value)
  method void Set(Float2Slot slot, double x, double y)
  method void Set(Float3Slot slot, double x, double y, double z)
  method void Set(Float4Slot slot, double x, double y, double z, double w)
  method void Set(FloatSlot slot, double value)
  method void Set(TextureSlot slot, ImageHandle image)
```

#### MaterialPart

```text
enum MaterialPart
  value Fill = 0
  value Stroke = 1
  value Stroke2 = 2
  value Stroke3 = 3
  value Stroke4 = 4
```

#### TextWrite.MaterialLayer

```text
sealed class TextWrite.MaterialLayer
  property MaterialValue Material { get; }
  property BlendMode BlendMode { get; }
  property MaterialPart Part { get; }
  property TextState State { get; }
  property double Opacity { get; }
  property int Id { get; }
```

### 20.18 SDK 2.7 新类型及扩展成员

[示例与使用说明 · 音画联动与粒子](guide-audio-reactive-particles.md)

#### AudioFeatures

```text
  property AudioMix Mix { get; }
  property AudioRhythm Rhythm { get; }
```

#### ParticleSource.Canvas

```text
  property Point2 Origin { get; }
  property EmitterSourceKind Kind { get; }
  property virtual BindingId BindingId { get; }
  property virtual System.Type EqualityContract { protected get; }
```

#### ParticleSource.Shape

```text
  property EmitterSourceKind Kind { get; }
  property TextClusterTarget Target { get; }
  property virtual BindingId BindingId { get; }
  property virtual System.Type EqualityContract { protected get; }
```

#### Trail

```text
  method static ColorRgba Fade(ColorRgba color, double progress)
  method static Point2 Sample(ImmutableArray<ParticleTrailSample> samples, long timeUs)
  method static double Taper(double width, double progress)
```

#### Attachment

```text
  value DetachAtBirth = 0
  value FollowPath = 2
  value FollowTarget = 1
```

#### AudioMix

```text
  method AudioAvailability AvailabilityAt(long timeUs)
  method AudioSpectrumSample Spectrum(long timeUs, FrequencyScale scale = 0, int binCount = 1025)
  method Signal<ColorRgba> Color(Signal<float> red, Signal<float> green, Signal<float> blue, Signal<float>? alpha = null)
  method Signal<Vector2> Vector(Signal<float> x, Signal<float> y)
  method Signal<float> Band(double lowHz, double highHz)
  method Signal<float> Peak()
  method Signal<float> Rms()
  method Signal<float> SpectralCentroid()
  method Signal<float> SpectralFlux()
  method Signal<float> Waveform()
  method float? Peak(long timeUs)
  method float? Rms(long timeUs)
  method float? SpectralCentroid(long timeUs)
  method float? SpectralFlux(long timeUs)
  method float? Waveform(long timeUs)
  property AudioAvailability Availability { get; }
  property long? DurationUs { get; }
```

#### AudioRhythm

```text
  method AudioAvailability AvailabilityAt(long timeUs)
  method ImmutableArray<AudioRhythmEvent> Beats()
  method ImmutableArray<AudioRhythmEvent> Beats(long startUs, long endUs)
  method ImmutableArray<AudioRhythmEvent> Onsets()
  method ImmutableArray<AudioRhythmEvent> Onsets(long startUs, long endUs)
  method double? Phase(long timeUs)
  method float Confidence(long timeUs)
  method float? Bpm(long timeUs)
  property AudioAvailability Availability { get; }
```

#### AudioRhythmEvent

```text
  ctor (EventId EventId, long TimeUs, float Strength, float Confidence)
  property EventId EventId { get; init; }
  property long TimeUs { get; init; }
  property float Confidence { get; init; }
  property float Strength { get; init; }
```

#### AudioSpectrumSample

```text
  ctor (long TimeUs, AudioAvailability Availability, FrequencyScale Scale, ImmutableArray<float> Bins)
  method double FrequencyHz(int bin)
  property AudioAvailability Availability { get; init; }
  property FrequencyScale Scale { get; init; }
  property ImmutableArray<float> Bins { get; init; }
  property long TimeUs { get; init; }
```

#### CapabilityNames

```text
  field const string AudioGpuTexture = audio.gpuTexture
  field const string AudioRhythm = audio.rhythm
  field const string AudioSpectrum = audio.spectrum
  field const string ParticlesAttachment = particles.attachment
  field const string ParticlesSourcesV2 = particles.sources.v2
```

#### CursorEmissionPlan

```text
  property Attachment Attachment { get; init; }
  property EmitterSource? Source { get; init; }
  property ParticleSpace Space { get; init; }
  property bool HoldLastAnchor { get; init; }
```

#### EmitterSource

```text
  method static EmitterSource AudioBeat(Point2 origin, int count = 1)
  method static EmitterSource AudioOnset(Point2 origin, int count = 1)
  method static EmitterSource GlyphInterior(TextClusterTarget? target = null)
  method static EmitterSource GlyphOutline(TextClusterTarget? target = null)
  method static EmitterSource Mesh(Mesh2D mesh, TextClusterTarget? target = null)
  method static EmitterSource Path(Path2 path, TextClusterTarget? target = null)
  method static EmitterSource SweepInk(TextClusterTarget? target = null)
  property EmitterSourceKind Kind { get; }
```

#### EmitterSourceKind

```text
  value AudioBeat = 0
  value AudioOnset = 1
  value GlyphInterior = 3
  value GlyphOutline = 2
  value Mesh = 6
  value Path = 5
  value SweepInk = 4
```

#### FrequencyScale

```text
  value Linear = 0
  value Logarithmic = 1
  value Mel = 2
```

#### Motion

```text
  method static Point2 CurlNoise(Point2 origin, double amplitude, double frequency, long ageUs, uint seed = 0)
  method static Point2 Drag(Point2 origin, Vector2 velocity, double dragPerSecond, long ageUs)
  method static Point2 FollowPath(Path2 path, double startDistance, double speed, long ageUs)
  method static Point2 Gravity(Point2 origin, Vector2 velocity, Vector2 acceleration, long ageUs)
  method static Point2 Linear(Point2 origin, Vector2 velocity, long ageUs)
  method static Point2 Orbit(Point2 center, double radius, double angle, double angularSpeed, long ageUs)
  method static Point2 Radial(Point2 center, double angle, double speed, long ageUs)
  method static Point2 Spiral(Point2 center, double radius, double angle, double angularSpeed, double radialSpeed, long ageUs)
  method static Point2 Spring(Point2 origin, Point2 target, double frequencyHz, double decayPerSecond, long ageUs)
```

#### ParticleHead.Fixed

```text
  ctor (ParticleSource Source)
  property ParticleSource Source { get; init; }
  property virtual System.Type EqualityContract { protected get; }
```

#### ParticleSchedule

```text
  property ImmutableArray<RhythmEmissionPlan> Rhythm { get; init; }
```

#### ParticleSpace

```text
  value Canvas = 0
  value Local = 1
  value Plane25D = 2
```

#### RhythmEmissionPlan

```text
  ctor (EmitterId Id, EmitterSource Source, ParticleSpec Particle)
  property EmitterId Id { get; init; }
  property EmitterSource Source { get; init; }
  property ParticleSpec Particle { get; init; }
```

#### `Signal<T>`

```text
  method AudioAvailability AvailabilityAt(long timeUs)
  method Signal<T> AttackRelease(double attackMs, double releaseMs)
  method Signal<T> Clamp(double min = 0, double max = 1)
  method Signal<T> Delay(double delayMs)
  method Signal<T> Integral()
  method Signal<T> Mix(Signal<T> other, double amount)
  method Signal<T> Remap(double inMin, double inMax, double outMin, double outMax)
  method Signal<T> Smooth(double windowMs)
  method T? Sample(long timeUs)
  property AudioAvailability Availability { get; }
```

#### SpriteSheet

```text
  method static int FrameAtAge(long ageUs, long frameDurationUs, int frameCount, bool loop = True)
  method static int FrameBySeed(uint seed, int frameCount)
```

### 20.19 SDK 2.8 新类型及扩展成员

[示例与使用说明 · 投影、文字表面与残影](guide-projection-and-afterimages.md)

#### GeometrySample

```text
  method ProjectedPoint25D Project(Point2 point)
  property bool IsClipped { get; }
  property bool IsFrontFacing { get; }
  property double Depth { get; }
```

#### Camera25D

```text
  method static Camera25D Orthographic()
  method static Camera25D Perspective(double fov, double near = 1, double far = 1000000)
```

#### CapabilityNames

```text
  field const string GeometryHistory = geometry.history
  field const string Transform25D = transform.25d
  field const string VisualsAfterimages = visuals.afterimages
  field const string VisualsTextSurface = visuals.textSurface
```

#### DeclareContext

```text
  method void DeclareCut(long timeUs)
  method void DeclareHistory(int count, long intervalUs)
```

#### GeometryHistory

```text
  method GeometrySample? At(long timeUs, TextTarget target)
  method ImmutableArray<GeometrySample> SampleHistory(TextTarget target, int count, long intervalUs)
```

#### ProjectedPoint25D

```text
  ctor (Point2 Position, double Depth, bool IsFrontFacing, bool IsClipped)
  property Point2 Position { get; init; }
  property bool IsClipped { get; init; }
  property bool IsFrontFacing { get; init; }
  property double Depth { get; init; }
```

#### TextOutput

```text
  method void AppendTransform3D(TextTarget target, Transform3D transform)
  method void SetCamera(GroupTarget group, Camera25D camera)
```

#### TextSurface

```text
  property Rect2 Bounds { get; }
  property TextSurfaceParts Parts { get; }
  property TextTarget Target { get; }
```

#### TextSurfaceParts

```text
  value All = 5
  value Fill = 0
  value FillAndStroke = 4
  value Glow = 3
  value Shadow = 2
  value Stroke = 1
```

#### TextSurfaces

```text
  method TextSurface Get(TextTarget target, TextSurfaceParts parts = 4)
```

#### TextWrite.Camera

```text
  property Camera25D Value { get; }
  property virtual System.Type EqualityContract { protected get; }
```

#### TextWrite.Transform3D

```text
  property Transform3D Value { get; }
  property virtual System.Type EqualityContract { protected get; }
```

#### Transform3D

```text
  method Transform3D Compose(Transform3D child)
  method static Transform3D Around(Point2 pivot, Transform3D transform)
  method static Transform3D RotateX(double angle)
  method static Transform3D RotateY(double angle)
  method static Transform3D RotateZ(double angle)
  method static Transform3D Scale(double x, double y, double z)
  method static Transform3D Translate(double x, double y, double z)
  property static Transform3D Identity { get; }
```

#### VisualFrame

```text
  property GeometryHistory Geometry { get; }
  property TextSurfaces TextSurfaces { get; }
```

#### VisualOutput

```text
  method void DrawAfterimages(OutputId id, TextSurface surface, int count = 6, long intervalUs = 24000, double decay = 0.75)
  method void DrawMesh2D(OutputId id, Mesh2D mesh, TextSurface surface)
  method void DrawTextInstances(OutputId id, TextSurface surface, ImmutableArray<Affine2> transforms)
  method void DrawTextSurface(OutputId id, TextSurface surface, Affine2 transform, double opacity = 1)
```

#### VisualPrimitiveKind

```text
  value TextSurface = 10
```

### 20.20 SDK 2.9 新类型及扩展成员

[示例与使用说明 · 文字替换、碎散与快门](guide-text-replacement-and-shutter.md)

#### CapabilityNames

```text
  field const string VisualsReplacement = visuals.replacement
```

#### Replacements

```text
  method bool IsGranted(TextTarget target)
  property ImmutableArray<TextTarget> GrantedTargets { get; }
```

#### TextOutput

```text
  method void RequestReplacement(TextTarget target)
```

#### TextWrite.Replacement

`RequestReplacement` 产生的写入记录，沿用 `TextWrite.Target`。构造由宿主控制。

#### VisualFrame

```text
  property Replacements Replacements { get; }
```

#### VisualOutput

```text
  method void ReplaceWithMesh(TextTarget target, Mesh2D mesh, TextSurface surface)
```

### 20.21 SDK 2.10 扩展成员

[留边切片](guide-padded-fragments.md) · [歌词混排与动态换字体](guide-token-typography.md)

#### Mesh

```text
  method static Mesh2D FragmentsPadded(Rect2 inkBounds, Rect2 sampleBounds, int columns, int rows, ImmutableArray<Affine2> transforms, ImmutableArray<double> opacities = default)
```

#### ITokenTypographyEffect

```text
  method void ConfigureTypography(TypographyContext source, TypographyOutput output)
```

#### TypographyContext

```text
  property ImmutableArray<SourceToken> Tokens { get; }
  property ParameterValues Parameters { get; }
  property ulong Seed { get; }
```

#### TypographyOutput

```text
  method void Set(TokenId tokenId, string? fontFamilyName = null, float? fontSizePx = null)
```

#### ClusterTypography

```text
  ctor (string? FontFamilyName, string ResolvedFamilyName, float FontSizePx, int FontWeight, bool IsBold, bool IsItalic)
  property string? FontFamilyName { get; init; }
  property string ResolvedFamilyName { get; init; }
  property float FontSizePx { get; init; }
  property int FontWeight { get; init; }
  property bool IsBold { get; init; }
  property bool IsItalic { get; init; }
```

#### TextFrame

```text
  method ClusterTypography? GetTypography(TextClusterTarget target)
```

#### TextOutput

```text
  method void SetFontFamily(TextClusterTarget target, string fontFamilyName)
```

#### TextWrite.FontFamily

```text
  property string FamilyName { get; }
```

#### VisualFrame

```text
  method bool TryGetDrawnOutline(TextClusterTarget target, out GlyphOutline? outline)
```

#### CapabilityNames

```text
  const string TokenTypography = "token.typography"
  const string TypographyRead = "typography.read"
  const string ClusterFont = "cluster.font"
```

### 20.22 SDK 2.10 字形与扫字扩展

[手绘字面](guide-custom-glyphs.md) · [字体与字形集](guide-glyph-resources.md) · [两态外观](guide-cluster-style.md) · [扫字与附着](guide-sweep-attachment.md) · [笔画与时钟](guide-glyph-helpers.md)

#### GeometryFollow

```text
  value Affine = 2
  value Full = 3
  value Position = 0
  value PositionRotation = 1
```

#### GlyphAnchor

```text
  value AdvanceCenter = 1
  value Baseline = 3
  value InkCenter = 2
  value Layout = 0
```

#### GlyphColorMode

```text
  value Mask = 0
  value Multiply = 1
  value Original = 2
```

#### GlyphStrokeCap

```text
  value Butt = 0
  value Round = 1
  value Square = 2
```

#### SweepRegion

```text
  value AheadOfFront = 5
  value BehindFront = 4
  value Front = 3
  value Full = 0
  value Sung = 1
  value Unsung = 2
```

#### FontHandle

```text
  property ResourceIdentity Identity { get; }
  property int FaceIndex { get; }
```

#### ResourceCatalog

```text
  method FontHandle GetFont(string assetId, int faceIndex = 0)
  method GlyphSet GetGlyphSet(string id)
```

#### BeatClock

```text
  ctor (double bpm, long originUs = 0)
  method double BeatAt(long timeUs)
  method double Phase(long timeUs, int beatsPerCycle = 1)
  property double BeatDurationUs { get; }
  property double Bpm { get; }
  property long OriginUs { get; }
```

#### GlyphFace

```text
  ctor (GlyphShape body, ImmutableArray<GlyphLayer> layers)
  property GlyphShape Body { get; }
  property ImmutableArray<GlyphLayer> Layers { get; }
```

#### GlyphLayer

```text
  method static GlyphLayer Above(GlyphShape shape, ColorRgba? tint = null, SweepRegion coverage = SweepRegion.Full, double widthPx = 2)
  method static GlyphLayer Behind(GlyphShape shape, ColorRgba? tint = null, SweepRegion coverage = SweepRegion.Full, double widthPx = 2)
  property ColorRgba Tint { get; }
  property GlyphShape Shape { get; }
  property SweepRegion Coverage { get; }
  property bool IsAbove { get; }
  property double WidthPx { get; }
```

#### GlyphSet

```text
  method GlyphSetEntry GetGlyph(string text)
  method bool TryGetGlyph(string text, out GlyphSetEntry? entry)
  property ImmutableArray<GlyphSetEntry> Entries { get; }
  property ResourceIdentity Identity { get; }
  property int Count { get; }
```

#### GlyphSetEntry

```text
  method GlyphSetLayer GetLayer(string name)
  method bool TryGetLayer(string name, out GlyphSetLayer layer)
  property Rect2 Source { get; }
  property double Baseline { get; }
  property double OffsetX { get; }
  property double OffsetY { get; }
  property double Padding { get; }
  property double Scale { get; }
  property double UnitsPerEm { get; }
  property string Text { get; }
```

#### GlyphShape

```text
  method static GlyphShape FromGlyphSet(GlyphSetEntry entry, string layer = "body", GlyphColorMode colorMode = GlyphColorMode.Mask)
  method static GlyphShape FromMask(ImageHandle image, Rect2? source = null, double unitsPerEm = 1, double? baseline = null, double offsetX = 0, double offsetY = 0, double scale = 1, Rect2? designBounds = null, GlyphColorMode colorMode = GlyphColorMode.Mask)
  method static GlyphShape FromPath(Path2 outline, double unitsPerEm = 1, double? baseline = null, double offsetX = 0, double offsetY = 0, double scale = 1, PathFillRule fillRule = PathFillRule.NonZero)
  property ImageHandle? Image { get; }
  property Rect2 DesignBounds { get; }
  property Rect2 Source { get; }
  property GlyphColorMode ColorMode { get; }
  property Path2? Path { get; }
  property PathFillRule FillRule { get; }
  property double Baseline { get; }
  property double OffsetX { get; }
  property double OffsetY { get; }
  property double Scale { get; }
  property double UnitsPerEm { get; }
```

#### SectionMap&lt;T&gt;

```text
  ctor (T? fallback, ImmutableArray<ValueTuple<long, T>> sections)
  method T? At(long timeUs, long originUs = 0)
  method T? ForLine(SourceLine line, long originUs = 0)
```

#### TextGeometryIndex

```text
  method string? GetClusterText(TextClusterTarget target)
```

#### TextOutput

```text
  method void SetClusterFill(TextClusterTarget target, TextState state, MaterialValue material)
  method void SetClusterStrokes(TextClusterTarget target, TextState state, params StrokeValue[] strokes)
  method void SetFont(TextClusterTarget target, FontHandle font)
  method void SetGlyphFace(TextClusterTarget target, GlyphFace face)
  method void SetGlyphShape(TextClusterTarget target, GlyphShape shape)
```

#### TextWrite.Glyph

```text
  property GlyphFace Face { get; }
  property virtual Type EqualityContract { protected get; }
```

#### TypographyContext

```text
  method FontHandle GetFont(string assetId, int faceIndex = 0)
```

#### TypographyOutput

```text
  method void SetFont(TokenId tokenId, FontHandle font, float? fontSizePx = null)
```

#### VisualOutput

```text
  method void DrawAttachedAtlasSprite(OutputId id, TextTarget target, AtlasSprite sprite, GlyphAnchor anchor = GlyphAnchor.AdvanceCenter, GeometryFollow follow = GeometryFollow.Full, bool inheritOpacity = true, Rect2? clip = null)
  method void DrawAttachedMesh2D(OutputId id, TextTarget target, Mesh2D mesh, GlyphAnchor anchor = GlyphAnchor.AdvanceCenter, GeometryFollow follow = GeometryFollow.Full, bool inheritOpacity = true, Rect2? clip = null)
  method void DrawAttachedPath(OutputId id, TextTarget target, Path2 path, ColorRgba color, GlyphAnchor anchor = GlyphAnchor.AdvanceCenter, GeometryFollow follow = GeometryFollow.Full, bool inheritOpacity = true, Rect2? clip = null, PathFillRule fillRule = PathFillRule.NonZero)
  method void DrawAttachedSprite(OutputId id, TextTarget target, Sprite sprite, GlyphAnchor anchor = GlyphAnchor.AdvanceCenter, GeometryFollow follow = GeometryFollow.Full, bool inheritOpacity = true, Rect2? clip = null)
  method void DrawAttachedVector(OutputId id, TextTarget target, VectorVisual vector, GlyphAnchor anchor = GlyphAnchor.AdvanceCenter, GeometryFollow follow = GeometryFollow.Full, bool inheritOpacity = true, Rect2? clip = null)
  method void DrawSweptAtlasSprite(OutputId id, AtlasSprite sprite, SweepField sweep, SweepRegion region, double widthPx = 2, double featherPx = 0)
  method void DrawSweptMesh2D(OutputId id, Mesh2D mesh, SweepField sweep, SweepRegion region, double widthPx = 2, double featherPx = 0)
  method void DrawSweptPath(OutputId id, Path2 path, ColorRgba color, SweepField sweep, SweepRegion region, double widthPx = 2, double featherPx = 0, PathFillRule fillRule = PathFillRule.NonZero)
  method void DrawSweptSprite(OutputId id, Sprite sprite, SweepField sweep, SweepRegion region, double widthPx = 2, double featherPx = 0)
  method void DrawSweptVector(OutputId id, VectorVisual vector, SweepField sweep, SweepRegion region, double widthPx = 2, double featherPx = 0)
```

#### CapabilityNames

```text
  const string ClusterGlyph = "cluster.glyph"
  const string ClusterGlyphLayers = "cluster.glyphLayers"
  const string ClusterStyle = "cluster.style"
  const string FontHandle = "resources.fontHandle"
  const string GlyphSet = "resources.glyphSet"
  const string SweepMask = "sweep.mask"
  const string VisualsAttachment = "visuals.attachment"
```

#### GlyphStroke

```text
  method static Path2 Expand(Path2 centerline, double width, GlyphStrokeCap cap = GlyphStrokeCap.Round, StrokeJoin join = StrokeJoin.Round, double miterLimit = 4, double tolerance = 0.05)
```

#### SingingEnvelope

```text
  method static double Pulse(PerformanceSample performance, long fullDurationUs = 160000)
```

#### GlyphSetLayer

```text
  property ImageHandle Image { get; }
  property Rect2 Source { get; }
```

#### LineAnimationWindow

```text
  method static LineAnimationWindow Fit(TextLineLoad load, SourceLine line, long enterUs, long exitUs, long attackUs = 0, long releaseUs = 0, long settleUs = 0, long minimumEnterUs = 0)
  property Window Enter { get; }
  property Window? Attack { get; }
  property Window? Exit { get; }
  property Window? Release { get; }
```

#### SweepField

```text
  method double ProjectTo(Rect2 bounds)
  method double RegionCoverage(Point2 point, SweepRegion region, double widthPx = 2, double featherPx = 0)
```

#### VisualFrame

```text
  property SweepIndex Sweep { get; }
```

## 21. 示例与源码索引

### 21.1 可直接参考的官方效果包与开发工具链

- **官方 MKFX 在线效果市场**：[mkfx.talium.site](https://mkfx.talium.site/)（源码与静态 API 仓库：[Zydr114/MakoKaraGenerator-OfficialMkfxSamples](https://github.com/Zydr114/MakoKaraGenerator-OfficialMkfxSamples)），支持在软件「样式库 → 在线市场」或通过 `makokara://` 深链一键安装。
- **独立开发者工具链与 AI Skill**：[Zydr114/MakoKaraGenerator-MkfxDevKit](https://github.com/Zydr114/MakoKaraGenerator-MkfxDevKit) 提供跨平台单文件无头 CLI `mkfx`（`doctor` / `init` / `check --compile --strict` / `verify --workshop` / `preview` / `pack` / `inspect`）及面向 AI Agent 的 `mkfx-v2-authoring` Skill。

官方市场仓库 `packages/` 下的核心参考效果包：

| 包目录 | 类型 | 编写参考 |
| --- | --- | --- |
| `ClusterScaleEmphasis` | controller | 真实字簇级逐字缩放强调，主字与注音彻底解耦、独立缓动与支点 |
| `TokenScaleEmphasis` | controller | 词元（Token）级逐词缩放，分段/整块注音独立缩放 |
| `NoteCursorDrift` | controller | 扫字线连续粒子发射、SVG 音符精灵与前后层级控制 |
| `SparkleCursorTrail` | controller | 扫字线字形高度内星芒轨迹、尾迹与闪烁控制 |
| `DirectionalFadeTransition` | controller | 原地与四向滑入滑出整行入退场、`line.exit` 续播 |
| `ClusterFlipTransition` | controller | 字簇级三轴投影 3D 翻转波浪出入场 |
| `WindParticleTransition` | hybrid | 控制器 + 粒子 + 图像图混合的风蚀聚散出入场 |
| `LiquidGlassMaterial` | material | 纯 SkSL 3D 凸面法线折射、RGB 色散与菲涅尔亮边材质 |
| `FrostedGlassMaterial` | material | 亚克力柔焦磨砂与微晶粒立体倒角材质 |
| `HalftoneDotsMaterial` | material | 解析抗锯齿波普半色调网点材质（透明安全） |
| `MetallicFoilMaterial` | hybrid | `media.features` 环境光感知 + 3D 烫金拉丝混合材质 |
| `HolographicPrismMaterial` | material | 物理薄膜干涉彩虹色散与斜向衍射光栅材质 |

### 21.2 维护与进阶阅读

核查类型定义和宿主行为时，可从下面的源码与合同进入。各专题的用法见[章节目录](script-sdk-v2.md)。

- [SDK 入口与准备数据](../../backend/src/MakoKaraGenerator.Scripting.Abstractions/V2/PureEffect.cs)
- [文字输出](../../backend/src/MakoKaraGenerator.Scripting.Abstractions/V2/TextOutput.cs)、[几何值与样式类型](../../backend/src/MakoKaraGenerator.Scripting.Abstractions)
- [固定源索引](../../backend/src/MakoKaraGenerator.Scripting.Abstractions/V2/SourceIndexes.cs)、[时间线](../../backend/src/MakoKaraGenerator.Scripting.Abstractions/V2/TimelineIndex.cs)
- [粒子计划](../../backend/src/MakoKaraGenerator.Scripting.Abstractions/V2/ParticleSchedule.cs)、[晚期绘制](../../backend/src/MakoKaraGenerator.Scripting.Abstractions/V2/VisualOutput.cs)
- [包与能力版本](../../backend/src/MakoKaraGenerator.Core/Effects/EffectPackageProfiles.cs)、[包参数格式](../../backend/src/MakoKaraGenerator.Core/Effects/EffectPackageParameterParser.cs)
- [图文件格式](../../backend/src/MakoKaraGenerator.Core/Effects/EffectPackageImageGraphs.cs)、[程序格式](../../backend/src/MakoKaraGenerator.Core/Effects/EffectPackageShaderPrograms.cs)、[SVG 格式](../../backend/src/MakoKaraGenerator.Core/Effects/EffectPackageSvgResources.Parser.cs)
- [媒体查询](../../backend/src/MakoKaraGenerator.Scripting.Abstractions/V2/MediaFeatures.cs)、[音频特征](../../backend/src/MakoKaraGenerator.Scripting.Abstractions/AudioFeatures.cs)
- [2.10 原始签名](../../backend/tests/MakoKaraGenerator.Scripting.Tests/Snapshots/sdk-v2-public-surface.txt)、[兼容扩展签名](../../backend/tests/MakoKaraGenerator.Scripting.Tests/Snapshots/sdk-v2-public-surface.additions.txt)、[排版入口与逐帧写入](../../backend/src/MakoKaraGenerator.Scripting.Abstractions/V2/Typography.cs)
- [冻结 HTTP API 清单](../../backend/web/api-index.md)与[行为合同](../../backend/web/api-contract.md)
