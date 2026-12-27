# 时间线、粒子与晚期绘制

[SDK v2 首页](README.md) · [章节目录](script-sdk-v2.md) · [签名速查](08-api-signature-index.md)

订阅装载事件，发射粒子，接管文字表面，绘制图片或 SVG。

[12. 时间线与源索引](#12-时间线与源索引) · [13. 粒子计划与粒子数据](#13-粒子计划与粒子数据) · [14. 晚期绘制](#14-晚期绘制) · [15. 图片与 SVG 资源](#15-图片与-svg-资源)

## 12. 时间线与源索引

同槽交接需要在订阅中看见接替装载。绑定决定写入范围，订阅决定可见事件。单行控制器可以订阅整段或工程，在 `Declare` 中用 `BindingEntered` 和 `BindingLeft` 按 `ParentId` 配对，按 `BindingId` 区分具体装载并限制旧句 `ExitReplica` 的持续时间。`Next` 查找严格晚于查询时刻的事件，边界重合时用当前时刻的查询或范围查询。交接时长由效果控制器决定。

30 fps、150°、3 个均匀样本下，4,200 ms 帧会采入约 4,195.37、4,200、4,204.63 ms。要避免两句同时曝光，可调整装载点或局部显隐。`DeclareCut` 需要 `geometry.history`，会同时截断全局快门和历史几何，限用于真正的全局硬切。

`source.Indexes` 与 `frame.Indexes` 包含 `Timeline`、`Presentations`、`Layout`、`Cursors`。`source.Timeline` / `frame.Timeline` 是同一个时间线索引。

### 12.0 SDK 2.2 事件查询

声明 `timeline.events.v2` 后可在 `TextFrame` 和 `VisualFrame` 上使用 `frame.Events`，保留原有 `frame.Timeline` 与粒子事件语义。事件来自固定源订阅，使用稳定身份排序。装载产生 `LineRevealed` 和 `LineHidden`，退场副本沿用同一装载的揭示时刻，重新装载会获得新的 `BindingId`。源演唱的 `TokenStarted`、`TokenCompleted` 不随重装载重复。每个有实际定时的注音分段产生 `RubyStarted`、`RubyCompleted`。`PlaybackHeadChanged` 表示已有光标的语义切换，拖动预览进度不会产生事件。

```csharp
var filter = new FrameEventFilter(FrameEventKind.TokenStarted);
var last = frame.Events.Previous(filter);
var next = frame.Events.Next(filter);
```

`Previous` 含当前微秒，`Next` 严格晚于它。可传入第二个参数指定绝对时刻。`Query(startUs, endUs, filter)` 与范围计数使用半开区间。`Count(filter)` 包含未来事件，`Nth(filter, index)` 从零开始，`Ordinal(filter, eventId)` 从一开始。筛选器还可指定演唱者、精确原文、重复序号和源事件身份。重复序号在种类、演唱者与原文匹配后从一开始计数，先于时间窗口应用。

### 12.1 读取范围

实例配置的读取范围可为绑定关联源、整个工程或某个分支，分别对应 `SourceSubscription.BoundSources`、`Project`、`Branch`。查询再用 `SourceFilter.Project`、`Branch(id)`、`Lines(ids)`、`Tokens(ids)` 筛选；实际结果取固定订阅与筛选的交集。

源目录提供完整固定内容，源索引提供订阅范围中的时间查询，输出绑定决定可写目标。行/元素筛选数组使用非空、有效且互不重复的源身份。

### 12.2 时间线选择器

`new TimelineSelector(kind, scope = null, sourceText = null)` 指定事件种类、范围和可选的源文本。默认范围为 `TimelineScope.Project`。

范围类型为 `Project`、`Branch(BranchId)`、`Line(LineId)`、`Token(TokenId)`、`Occurrence(OccurrenceId)`、`Binding(BindingId)`、`Node(NodeId)`、`Cue(CueId)`。

| 查询 | 返回规则 |
| --- | --- |
| `Events` | 固定、稳定排序的全部订阅事件 |
| `Last(selector, timeUs)` | 最后一个 `TimeUs <= timeUs` 的事件；没有时为 `null` |
| `Next(selector, timeUs)` | 第一个 `TimeUs > timeUs` 的事件；没有时为 `null` |
| `Count(selector)` | 包括未来事件的总数 |
| `Count(selector, timeUs)` | 截至该时刻，包含边界的数量 |
| `Count(selector, range)` | 半开区间内的数量 |
| `Nth(selector, zeroBasedIndex)` | 从 0 开始的第 n 项；下标为非负整数，达到总数后返回 `null` |
| `Ordinal(selector, eventId)` | 从 1 开始的事件序号；未命中时为 `null` |
| `Ordinal(selector, occurrenceId)` | 从 1 开始的真实演唱序号；未命中时为 `null` |
| `GetRange(selector, range)` | 半开范围内的有序事件 |

`sourceText` 用于逐字或整行演唱事件，按源文本做精确 ordinal 比较。例如，可统计相同歌词的重复演唱次数。

### 12.3 事件种类与载荷

所有 `TimelineEvent` 有 `Kind`、`TimeUs`、`EventId`、`SourceOrder`、`ReplayReason`、`BoundaryPriority`。索引中的事件以固定源身份去重，保存规范的 `ReplayReason.Initial` 视图。

| `TimelineEventKind` / 对应具体类型 | 可读取的载荷 |
| --- | --- |
| `TokenStarted`、`TokenCompleted` | `Source`、`TokenId`、`LineId`、`BranchId`、`OccurrenceId` |
| `LinePerformanceStarted`、`LinePerformanceCompleted` | `Source`、`LineId`、`BranchId`、`PerformanceRange`、`ProgressSource` |
| `BindingEntered`、`BindingLeft` | `Binding`，即真实 `FrameLine` |
| `ElementVisible`、`ElementHidden` | `Element`，即歌词、标记或组的场景身份 |
| `LeadInStarted`、`LeadInStepChanged`、`LeadInCompleted` | `Target`、`ElapsedMarks`、`CueId`；`Target` 有 `Cue`、`Target` 行装载、`MarkCount` |
| `CursorTransition`（类型 `CursorTransitionEvent`） | `TrackId`、`From`、`To`、`GapUs`、`TransitionReason` |
| `AudioFeatureTick` | `AnalysisRevision`、真实分析点 `Point` |

`SceneElementIdentity` 有 `NodeId`，其分支为 `Lyric`、`Mark`、`Group`。光标转换原因可为 `TokenChange`、`LineChange`、`BindingChange`。

同一微秒先完成/隐藏，再进入/准备/音频，再起唱，最后光标转换；各组内按源分支、行、元素顺序和事件身份排序。准备显示、重新装载、注音和退出副本分别保留展示语义，源起唱统计依据真实演唱事件。

### 12.4 源装载

```text
Presentations.Get(BindingId) → SourcePresentationLoad?
Presentations.GetAt(timeUs, filter) → ImmutableArray<SourcePresentationSample>
Presentations.GetRange(range, filter) → ImmutableArray<SourcePresentationLoad>
```

`SourcePresentationLoad` 有 `Binding`、`RevealTimeUs`、`HideTimeUs?`、`LoadOrdinal`（从 0 开始）、`PreparationRange?`、`LayoutExitRange?` 和 `Contains(timeUs)`。可见范围为 `[reveal, hide)`；尚无真实隐藏边界时 `HideTimeUs` 保持 `null`。

`SourcePresentationSample` 有 `Load`、`TimeUs`、`DisplayPhase`、`LayoutExitProgress`。这里的布局退出发生在隐藏前；[行退场副本](03-text-geometry-style-and-exit.md#11-行退场)的退出从隐藏后开始。

`GetRange` 返回与查询窗相交的完整装载。

### 12.5 基础布局与基础播放头

```text
Layout.GetBaseAt(timeUs, filter) → BaseSceneGeometry
Cursors.GetSegments(trackId, range) → ImmutableArray<SourceCursorSegment>
Cursors.GetBaseAt(timeUs, filter, anchorMode) → ImmutableArray<PlaybackCursor>
```

`BaseSceneGeometry` 有 `TimeUs`、`Lines`、`Tokens`、`Marks`、`Groups`、`LineGeometry`、`MarkGeometry`、`GroupGeometry`，来自该时刻的源基础布局。可用于提前查询未来的源位置。

`SourceCursorSegment` 有 `TrackId`、`Identity`、`ActiveRange`。有效范围为真实演唱区间与展示可见窗的交集，查询返回相交的完整区段；播放进度仍按 `Identity.TimeRange` 计算。

`GetBaseAt` 返回当前正在演唱的全部真实播放头。晚期阶段需要跟随文字效果时，使用 `FinalGeometry.Playback`。

装载、布局与播放头查询的时刻取非负微秒，范围使用有效的 `TimeRange`，筛选身份取自当前 `Content` 目录。有效轨道在查询范围内无区段时返回空数组。

装载、布局与播放头查询在当前阶段使用，受会话有效期和宿主取消控制。`TimelineIndex` 本身是独立的固定事件值。

## 13. 粒子计划与粒子数据

粒子在 `Declare` 中描述出生计划。宿主根据目标时刻解析位置、年龄外观和拖尾，适合任意时刻预览与导出。

### 13.1 连续发射完整例子

下面入口使用本包名为 `trail` 的连续发射器，按每秒 40 颗沿播放头发射圆点：

```csharp
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.V2;

public sealed record CursorDotsData : PreparedEffect;

public sealed class CursorDots : IPureKaraokeEffect<CursorDotsData>
{
    public CursorDotsData Declare(DeclareContext source)
    {
        var range = new TimeRange(0, source.ProjectDurationUs ?? 60_000_000);
        var particle = new ParticleSpec
        {
            LifetimeUs = 600_000,
            SizePx = 6,
            Color = new ColorRgba(1, 0.7, 0.2, 1),
            SeedStreamKey = "trail",
            SpreadPx = 2,
            Velocity = new Vector2(0, -20),
            Motion = new ParticleMotion
            {
                Opacity = new ParticleAgeCurve(1, 0, Curves.LinearCurve)
            }
        };
        return new CursorDotsData
        {
            Particles = new ParticleSchedule(
                [new CursorEmissionPlan(new EmitterId("trail"),
                    new RateTrack([new RateSegment(range, 40, 40)], [range]),
                    particle, CursorAnchorMode.AdvanceCenter, BridgePolicy.Jump)],
                [])
        };
    }

    public void Evaluate(in TextFrame frame, CursorDotsData data, TextOutput output) { }
}
```

清单中的对应部分如下；其余字段按快速开始填写，入口改为 `CursorDots`，参数表为空：

```json
{
  "requires": ["particles.continuous", "visuals.dots"],
  "emitters": [{"id":"trail","kind":"cursor","maxLifetimeUs":600000}],
  "outputs": [{"id":"trail","kind":"Overlay","target":"canvas","requires":["particles.continuous","visuals.dots"],"dependsOn":[]}]
}
```

其中 `requires`、`emitters` 位于清单根，`outputs` 位于 controller 导出内。此示例对未设成片时长的工程选择 60 秒发射窗；可改为适合效果的明确范围。

### 13.2 计划类型

| 类型 | 构造参数 |
| --- | --- |
| `ParticleSchedule` | `Continuous`、`Bursts` 两个不可变数组 |
| `CursorEmissionPlan` | `Id`、`Rate`、`Particle`、`AnchorMode`、`Bridge` |
| `RateTrack` | `Segments`、`EnabledRanges` |
| `RateSegment` | `Range`、`StartPerSecond`、`EndPerSecond` |
| `EventBurstPlan` | `Id`、`Selector`、`Rows` |
| `BurstEventRow` | `EventId`、`Count`、`Anchor`、`Particle` |

速率段与启用窗按开始时间排序、互不重叠，相接合法。速率是歌曲时间上的颗数/秒；起止速率不同则线性变化。启用窗内零速率保留累积余量，停用或真实播放头空档会重开累计。相接且属于同一轨道、同一装载的字可以连续发射。

首颗粒子在累积到 1 颗的首个整数微秒出生。每个计划的 `EmitterId` 与清单的发射器种类、最大寿命及同名画布输出对应。

### 13.3 Bridge 与事件爆发

`BridgePolicy.Jump` 表示播放头间直接切换。`new BridgePolicy(TransitionMode.Bridge, durationUs, gapLimitUs, curve)` 为真实后继之间的正时间空档加入飞行路径；空档位于 `gapLimitUs` 内时，在空档末段安排至多 `durationUs` 的飞行，各飞行独立累计粒子。

Burst 在准备阶段查询真实时间线事件，建立 `BurstEventRow`。`Count` 为非负整数。锚点可选：

| 锚点 | 位置 |
| --- | --- |
| `new BurstAnchor.SourceToken(tokenId)` | 对应真实字族的 Advance 中心 |
| `new BurstAnchor.SourceLine(lineId)` | 对应真实行的 Advance 中心 |
| `new BurstAnchor.TextMark(nodeId)` | 对应提示标记的 Advance 中心 |
| `new BurstAnchor.BindingCursors(mode)` | 绑定内全部当前播放头 |

一个计划内每个真实 `EventId` 使用一行；锚点按照该真实事件的时刻解析。同发射器各行使用一致的图层和绘制模式。

### 13.4 `ParticleSpec` 与默认值

| 成员 | 默认 / 必填 | 含义 |
| --- | --- | --- |
| `LifetimeUs` | 必填 | 正微秒，至多 5,000,000，位于发射器最大寿命内 |
| `SizePx` | 必填 | 正逻辑像素，表示直径 |
| `Color` | 必填 | sRGB RGBA |
| `SeedStreamKey` | 必填 | 随机分流名称 |
| `Velocity` | `(0,0)` | 世界空间 px/s |
| `SpreadPx` | `0` | 出生位置 X/Y 散布的半宽，非负 |
| `TrailDurationUs` | `0` | 拖尾时间；0 为关闭 |
| `Layer` | `AboveText` | 背景与文字之间的 `BehindText`，或文字上方的 `AboveText` |
| `Rendering` | `Dots` | 宿主圆点，或 `Custom` 自定义绘制 |
| `Motion` | `ParticleMotion.ConstantVelocity` | 加速度与年龄曲线 |

`ParticleMotion` 有 `Acceleration`（默认零，px/s²）、`Opacity` 和 `Size`（默认 `ParticleAgeCurve.ConstantOne`）。`ParticleAgeCurve(start, end, curve)` 接受 `[0,1]` 年龄，Opacity 是颜色 alpha 的乘数，Size 是直径乘数。年龄曲线按原值求值；编写时使最终不透明度位于 `[0,1]`，最终尺寸为非负数。

出生位置来自出生时刻的最终文字几何。此后的世界位置按出生位置、初速度和恒加速度计算：`p = birthPosition + velocity*s + acceleration*s*s/2`。

### 13.5 身份、出生窗与存活粒子

晚期的 `frame.Particles` 提供：

| 成员 | 内容 |
| --- | --- |
| `Alive` | 当前存活的 `ParticleView` 数组，满足 `BirthUs <= t < DeathUs` |
| `Births` | `ParticleBirthWindow`；含 `Window` 和完整 `Births` 数组 |
| `GetTrail(id)` | 当前实例、当前存活粒子的解析拖尾点 |

出生窗为闭区间 `[max(0,t−5_000_000), t]`，含窗内已死亡粒子的出生记录。文字离场后，已出生粒子继续存活至自己的 `DeathUs`。

`ParticleBirth` 保存 `Id`、`Source`、`EventId?`、`BirthUs`、`DeathUs`、`BirthPosition`、`InitialVelocity`、`Spec`。`ParticleView` 另提供当前 `Position`、`SizePx`、`Color`，以及便捷的出生/死亡时刻、图层、来源、绘制模式。

稳定身份为 `ParticleIdentity(InstanceId, EmitterId, Origin)`。连续来源保存 Head、episode 起点、从 1 开始的 `SequenceStartingAt1`；Burst 来源保存真实事件、计划序号、锚点、粒子序号。`ParticleSource` 可为 `Cursor`、`Bridge`、`Token`、`Line`、`TextMark`，共同提供真实 `BindingId`，播放头来源另带轨道。

`TrailDurationUs` 为 0 时，`GetTrail` 返回空数组。启用后的拖尾为 `ParticleTrailSample(TimeUs, Position)` 数组，包括裁剪起点、歌曲绝对 120 Hz 网格点和当前点。刚出生时可能只有一个点；绘制 `Trail` 时使用至少两个点。

### 13.6 最终锚点的采样策略

默认 `GeometrySamplingPolicy.Exact` 在所需时刻精确计算文字几何。效果在明确时间范围内连续时，可返回：

```csharp
new GeometrySamplingPolicy(
    GeometrySamplingMode.Continuous120Hz,
    [new TimeRange(0, 10_000_000)],
    [2_000_000, 5_000_000]);
```

`ContinuousRanges` 声明连续区间，`DiscontinuitiesUs` 列出不连续边界。宿主结合相关文字实例、源布局和字簇边界，选择满足全部连续性条件的采样；其余时刻精确求值。声明范围涵盖该实例实际输出的全部文字属性。

## 14. 晚期绘制

SDK 2.5 起还可以绘制动态路径、网格、实例、折线和丝带。参阅 [8 个插入点与 DrawProbe](guide-deformation-and-drawing.md)。

### 14.1 入口与帧

`IPureVisualEffect<TPrepared>` 的 `EvaluateVisuals` 使用文字阶段之后的最终几何和本实例粒子。

`VisualFrame` 有 `Source`、`TimeUs`、`Binding`、`OutputMode`、`FinalGeometry`、`Particles`、`Media`，以及快捷属性 `Content`、`Parameters`、`Audio`、`Resources`、`Random`、`Timeline`、`Indexes`、`CanvasSize`、`ProjectDurationUs`。

下面是完整的手动绘制入口，把一个圆点放在每个最终播放头上：

```csharp
using System.Collections.Immutable;
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.V2;

public sealed record CursorDecorationData : PreparedEffect;

public sealed class CursorDecoration : IPureVisualEffect<CursorDecorationData>
{
    public CursorDecorationData Declare(DeclareContext source)
        => new()
        {
            VisualOutputs = [new VisualOutputDeclaration(
                new OutputId("heads"), VisualPrimitiveKind.Dots, OverlayLayer.AboveText)]
        };

    public void Evaluate(in TextFrame frame, CursorDecorationData data, TextOutput output) { }

    public void EvaluateVisuals(in VisualFrame frame, CursorDecorationData data, VisualOutput output)
    {
        if (!frame.FinalGeometry.Playback.IsAvailable) return;
        var dots = ImmutableArray.CreateBuilder<Dot>();
        foreach (var cursor in frame.FinalGeometry.Playback.GetCursors(CursorAnchorMode.AdvanceCenter))
            dots.Add(new Dot(cursor.Position, 4, new ColorRgba(1, 1, 1, 1)));
        output.DrawDots(new OutputId("heads"), dots.ToImmutable(), OverlayLayer.AboveText);
    }
}
```

对应清单使用 `requires: ["visuals.dots"]`，入口 `CursorDecoration`，并在该导出的 `outputs` 数组中加入：

```json
{"id":"heads","kind":"Overlay","target":"canvas","requires":["visuals.dots"],"dependsOn":[]}
```

### 14.2 图元与方法

方法统一形状为 `DrawX(OutputId id, ImmutableArray<T> items, OverlayLayer layer)`。

| 方法 / 数组元素 | 构造参数 | 能力 |
| --- | --- | --- |
| `DrawDots` / `Dot` | `position, radius, color` | `visuals.dots` |
| `DrawSegments` / `Segment` | `start, end, width, color` | `visuals.segments` |
| `DrawTrails` / `Trail` | `ImmutableArray<TrailPoint>`；每点 `position, width, color` | `visuals.trails` |
| `DrawSprites` / `Sprite` | `image, unitToWorld, tint, source = null` | `visuals.sprites` |
| `DrawPaths` / `VectorVisual` | `vector, unitToWorld, tint` | `visuals.paths`、`resources.svg.vector` |
| `DrawAtlasSprites` / `AtlasSprite` | `sprite, unitToWorld, tint` | `visuals.sprites`、`resources.svg.atlas` |

圆点半径为正，线段宽度为正且使用平端。拖尾至少两个点，每点宽度非负，可用零宽收尖。粒子的 `SizePx` 是直径，绘制 `Dot` 时常用 `SizePx / 2`。

图元坐标位于最终画布空间。图片、矢量和图集通过可逆 `unitToWorld` 仿射定位。图片的 `source` 为原图 `[0,1]²` 内的非空裁片，省略时为全图；裁片先映射为单位方形，再应用矩阵。SVG viewport 也按单位方形映射。白色 tint 保留资源原色。

### 14.3 声明与批次

`VisualOutputDeclaration(Id, Primitive, Layer, Resource = None)` 的组合如下：

| 绘制内容 | `Primitive` | `Resource` |
| --- | --- | --- |
| 圆点 / 线段 / 拖尾 | `Dots` / `Segments` / `Trails` | `None` |
| 图片精灵 | `Sprites` | `None` |
| SVG 矢量 | `Paths` | `SvgVector` |
| SVG 图集 | `Sprites` | `SvgAtlas` |

清单以相同 ID 声明 `Overlay` / `canvas` 输出和所需能力；准备声明与绘制调用还应匹配图元类型、图层和资源类型。每次晚期调用中，每个输出 ID 至多提交一个完整批次；先在局部集合汇总图元，再调用一次 `DrawX`。空数组是合法空批次。批次按输出 ID 的 ordinal 顺序排列，批次内部保留图元顺序。

发射器 ID 保留给其粒子输出。`Rendering = Custom` 时，手动绘制使用另一个具名输出，并在 `VisualOutputs` 中声明。

`BehindText` 位于背景之后、文字之前；`AboveText` 位于文字、注音和提示之后。

### 14.4 申请接管文字本体（SDK 2.9）

清单同时声明 `visuals.replacement` 和 `visuals.textSurface`，用匹配申请目标的 `VisualTransform` 输出。在 Evaluate 中调用 `output.RequestReplacement(target)`。目标可为整行、字族、底字或独立字簇。宿主按装载与真实绘制单元仲裁，后写覆盖并报告 `ReplacementConflict`。相同实例不能重复申请同一个单元。最多 256 次申请和 65,536 个展开单元。

在 EvaluateVisuals 中遍历 `frame.Replacements.GrantedTargets`。使用 `frame.TextSurfaces.Get(target, TextSurfaceParts.All)` 读取该目标的上游颜色。调用 `output.ReplaceWithMesh(target, mesh, surface)`，获权后必须完整提交。单纯接管本体不需要 Overlay 输出。只获部分单元时，`IsGranted` 对整行返回 false，可提交宿主给出的子目标。未接管的邻字及未选中的部件继续由原计划绘制。无法独立拆出的连字会明确报错。

`Mesh.FragmentsPadded(bounds, bounds, columns, rows, transforms)` 按行优先切成独立的四顶点片段，保留原表面 UV。每片一个画布坐标仿射矩阵，另可传逐片透明度。单行或单列可制作竖切与横切。完整恒等网格会沿用原字绘制，避免切片接缝。快门配置由工程控制，脚本只读取当前歌曲时间。详见[碎光与贯穿镜头](guide-text-replacement-and-shutter.md)。

### 14.5 让切片保留外扩样式（SDK 2.10）

`TextSurface.Bounds` 始终是最终画布上的墨迹框，`TextSurfaceParts.All` 选择部件。粗描边、阴影和辉光可以伸到框外。完整的单一仿射可保留外扩，但切片采用不同变换或透明度后，若采样框等于墨迹框，单位 UV 和目标三角形只能覆盖原框。

使用 `Mesh.FragmentsPadded(inkBounds, sampleBounds, columns, rows, transforms, opacities)` 同步外扩外围顶点和 UV。采样框须包含原墨迹框，内部切分点不变。留边按样式选择，超出实际捕获范围的部分采样透明。参见[严格模式示例与对照步骤](guide-padded-fragments.md)。

留边使 UV 超出 0 到 1 时，渲染器会实际采样纹理，即使各片变换均为恒等也不会沿用原字绘制。动画静止阶段要逐像素保留原字，可跳过接管申请。已经获权时，应提交覆盖单位 UV 的完整白色恒等网格，例如非空墨迹框上的 `Mesh.Grid(inkBounds, 1, 1)`。

## 15. 图片与 SVG 资源

### 15.1 资源目录

`source.Resources` 或 `frame.Resources` 提供以下方法：

| 方法 | 参数所指对象 |
| --- | --- |
| `GetImage(assetId)` | `role: image` 的包内图片路径 |
| `GetVector(resourceId)` | vector SVG 描述中的资源 ID |
| `GetSprite(resourceId, variantId)` | atlas SVG 的资源 ID 与尺寸档 ID |
| `GetGraph(exportId)` | graph 导出 ID |
| `GetMaterial(exportId)` | material 导出 ID |
| `Contains(handle)` | 检查以上各类句柄是否属于当前目录 |

图片参数也可通过 `Parameters.GetAsset(id)` 取得。句柄固定到包修订，可保存在准备数据中。目录的 `PackageId`、`Revision` 和句柄的 `Identity` 可用于识别资源来源；`SpriteHandle` 另有 `VariantId`。

### 15.2 SVG 矢量

在 `files` 中列出 SVG 为 `svg`，描述 JSON 为 `svgResource`。例如 `resources/star.json`：

```json
{
  "svgResourceVersion": 1,
  "id": "star",
  "source": "assets/star.svg",
  "profile": "mako-svg-static-1",
  "mode": "vector",
  "viewport": {"width": 100, "height": 100},
  "fonts": [],
  "images": []
}
```

SVG 可使用静态路径、基础形状、组、符号引用、渐变、直接形状裁切和所支持的静态滤镜。文字可在制作素材时转为路径。`fonts` 写 `[]`；图片通过同包 `image` 资源白名单或合规的内嵌 PNG/JPEG 使用。

`images` 列出 SVG 引用的包内图片路径。SVG 的尺寸与描述的 viewport 对应；每份 SVG 源文件均由描述文件覆盖。矢量资源声明能力 `resources.svg.vector`，通过 `GetVector("star")` 取得。

静态元素包括：`svg`、`g`、`defs`、`symbol`、`use`、`path`、`rect`、`circle`、`ellipse`、`line`、`polyline`、`polygon`、`linearGradient`、`radialGradient`、`stop`、`clipPath`、`image`、`filter`、`feGaussianBlur`、`feOffset`、`feColorMatrix`、`feMerge`、`feMergeNode`、`style`、`title`、`desc`、`metadata`。CSS 使用单个元素名、ID 或 class 选择器；滤镜显式给出有限区域和 units。

### 15.3 SVG 图集

将描述改为 `mode: "atlas"`，加入：

```json
{
  "atlas": {
    "variants": [
      {"id": "small", "width": 64, "height": 64},
      {"id": "large", "width": 128, "height": 128}
    ],
    "paddingPx": 2,
    "mipmaps": true
  }
}
```

`atlas` 是描述根的一个字段。使用 1～8 个尺寸档，padding 为 1～64 像素，包含双侧 padding 后每边至多 4096 像素。显式启用 mipmaps。图集资源声明 `resources.svg.atlas`，用 `GetSprite("star", "small")` 取得。

vector 描述保留基础字段；atlas 描述在相同基础字段上加入 `atlas`。资源 ID、尺寸档 ID 使用 1～128 个 ASCII 字母、数字及 `._-`，首字符为字母或数字。
