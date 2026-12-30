# 文字几何、样式与退场

[SDK v2 首页](README.md) · [章节目录](script-sdk-v2.md) · [签名速查](08-api-signature-index.md)

选择字族、底字或字簇，修改变换、扫字、描边与材质，处理退场副本。

[7. 几何、注音与播放头](#7-几何注音与播放头) · [8. 文字变换与网格变形](#8-文字变换与网格变形) · [9. 填充、描边、阴影、辉光与扫字](#9-填充描边阴影辉光与扫字) · [10. 图绑定与材质参数](#10-图绑定与材质参数) · [11. 行退场](#11-行退场)

## 7. 几何、注音与播放头

### 7.1 字族与几何字段

`TokenGeometrySample` 包含 `BranchId`、`LineId`、`WithRuby`、`BaseOnly`、`BaseGeometry`、`FamilyGeometry`、`Ruby`、`Clusters` 和可空的 `ProgressPath`。

`Ruby` 中每项为 `RubyGeometrySample(RubyId, Geometry)`。`FamilyGeometry` 的墨迹范围联合基础字与注音，其 `AdvanceBounds` 和 `Baseline` 仍以基础字为准；基础字的进度路径从 `ProgressPath` 读取。

`GeometrySample` 的常用字段：

| 成员 | 含义 |
| --- | --- |
| `AdvanceBounds` | 用于排版和进度路径的局部字框 |
| `InkBounds?` | 字形本身的局部墨迹包围框；空白元素为 `null`；描边、阴影和辉光另按各自外扩计算 |
| `Baseline` | 局部基线位置 |
| `BaseWorldMatrix` | 基础或最终仿射中的世界矩阵 |
| `Mapping?` | 含 Warp 时的完整点映射 |
| `WorldInkCorners` | 画布中的墨迹边界点；Warp 后可有多个顶点 |
| `MappedInkVertices` | 可显式提供已映射的墨迹顶点；`default` 按原墨迹区域推导，显式空数组表示最终墨迹为空 |
| `CanTransformIndependently` | 当前单元可独立变换 |
| `DiagnosticCode?` | 该几何的具体说明 |
| `DrawUnits` | 关联绘制单元 |

`geometry.MapPoint(point)` 和 `MapVectorAt(point, vector)` 处理完整映射。字族的 `GeometryAt(point)` 会选择该位置对应的基础字簇映射；`TokenGeometrySample.MapPoint` / `MapVectorAt` 适合跟随局部字簇动画的定位。

基础世界矩阵已包含源父组、槽位、行和入场动画。取得画布位置时，将局部点通过当前几何映射一次。

### 7.2 字簇

`TextClusterGeometrySample` 提供 `Target`、`OwnerTokens`、`Utf16Start`、`Utf16Length`、`Geometry`。`Target` 包括 `TokenId`、`BindingId`、`DrawUnitId`、`UnitIndex` 和可空的 `RubyId`。`RubyId` 有值时属于注音，否则属于基础字。

字簇使用字体整形后的实际单元。`UnitIndex` 的编号范围为整行基础字或完整的一段注音；`OwnerTokens` 列出该单元关联的全部源元素，UTF-16 范围用于定位对应源文本，独立动画边界以实际字簇为准。独立动画先检查 `CanTransformIndependently`；共享连字可采用整行变换。基础字共享连字时，关联的注音字簇仍可按自身独立性参与动画。

#### SDK 2.10 字体与字号

在 `ConfigureTypography` 中用 `output.Set` 指定 Token 的静态排版。用 `frame.GetTypography(target)` 查询字簇的静态字号和实际字体。播放时可以用 `output.SetFontFamily(target, family)` 替换独立底字字簇的字体。字号、字位、基线和扫字路径保持不变，新墨迹可伸出原字位。晚期用 `VisualFrame.TryGetDrawnOutline` 获取实际绘制轮廓。完整控制器与权限声明见[歌词混排与动态换字体](guide-token-typography.md)。

#### SDK 2.10 独立字簇的字面与样式

用 `frame.Text.GetClusterText(target)` 对完整字簇查表。需要指定包内字体文件或图集时参见[字形资源](guide-glyph-resources.md)。`SetGlyphShape` 写一个字身，`SetGlyphFace` 可再带八个装饰层。用 [`SetClusterFill` 与 `SetClusterStrokes`](guide-cluster-style.md) 写入两态外观。它们都保留原来的扫字进度。详见[手绘字面](guide-custom-glyphs.md)、[扫字与附着](guide-sweep-attachment.md)和[笔画与时间工具](guide-glyph-helpers.md)。

#### SDK 2.2 几何索引与选择器

`frame.GeometryIndex` 和 `frame.Text` 指向同一只读视图，只在本次文字调用期间有效。每个采样时刻共享基础几何与排序结果，输出范围和退场进度仍按实例区分。`GetLineLoad(bindingId)` 查询装载，缺失时返回 `null`。`Get(target)`、`GetInkBounds`、`GetAdvanceBounds` 和 `GetBaseline` 返回目标的基础几何、墨迹框、排版框和基线起点。组几何使用原有 `GroupGeometry`。

按行查询可用 `GetFamilies`、`ClustersInSourceOrder` 和 `ClustersInVisualOrder`。用 `GetRuby`、`GetChildren` 与 `GetParent` 查询归属，跨词连字没有唯一父目标，完整归属见 `OwnerTokens`。

下面的 `Evaluate` 片段使用 `sdkVersion` 为 `2.10.0` 的清单，声明 `cluster.opacity`，输出为 `StyleModulation` 的 `cluster` 目标。

```csharp
foreach (var load in frame.LineLoads)
{
    var units = frame.Text.Select().InLoad(load.Line.BindingId)
        .BaseOnly().WithInk().IndependentOnly().InVisualOrder();
    for (int i = 0; i < units.Length; i++)
    {
        var t = Animation.Enter(frame.TimeUs, load.RevealTimeUs, durationMs: 500, delayMs: i * 40);
        output.MultiplyOpacity(units[i].Target, Ease.OutCubic(t));
    }
}
```

`RubyOnly()` 只选注音，`WhereSinger(id)`、`ChorusOnly()`、`WherePhase(phase)` 按所属词元筛选，阶段包括 `Missing`、`Pending`、`Current` 与 `Sung`。视觉序按行内的排版横坐标从左向右，同坐标保留源序。需要源序时改用 `InSourceOrder()`。查询不扩大写范围。

### 7.3 行、标记和组

`LineGeometrySample` 含 `BranchId`、`Target`、`BaseGeometry`、`ProgressPath`。`TextMarkGeometrySample` 含 `Target`、`Geometry`。`GroupGeometrySample` 含 `Target`、`ReferenceBounds`、`BaseWorldMatrix`、`WorldPivot`、`WorldInkCorners`。

### 7.4 最终播放头

晚期阶段从 `frame.FinalGeometry.Playback` 读取播放头：

```csharp
foreach (var cursor in frame.FinalGeometry.Playback.GetCursors(CursorAnchorMode.AdvanceCenter))
{
    Point2 position = cursor.Position;
    Vector2 direction = cursor.Direction;
}
```

`FinalSceneGeometry` 提供 `TimeUs`、`Tokens`、`Lines`、`Marks`、`Groups`、`Presentations`、`Playback`。这些几何已经合成所有文字效果，适合放置沿文字移动的星光或提示物。`Playback.IsAvailable` 为 `true` 时读取播放头；可用且当前无人演唱时，集合为空。

`PlaybackFrame.Cursors` 返回 `CursorGeometry`：`TrackId`、`Identity`、`TimeUs`、`Progress`、`Path`、`WorldMatrix`、`Mapping?`。调用 `At(mode)` 得到最终 `PlaybackCursor`。`CursorAnchorMode.Baseline` 取基线，`AdvanceCenter` 取字框中线。沿文字布置多个跟随图元时，先用最终 `TokenGeometrySample.ProgressPath.At(progress, mode)` 取得局部点，再用该 token 的 `MapPoint` 映射到画布；每个进度会选择对应的基础字簇映射。这些点都位于当前帧的文字几何上；历史轨迹可从粒子拖尾取得。

`PlaybackCursor` 有 `Position`、`Direction`、`Progress`、`TimeUs`、`AnchorMode`、`TrackId`、`Identity`，并提供 `LineId`、`BindingId`、`TokenId?`、`OccurrenceId?`、`ProgressSource` 快捷属性。并发演唱时保留多个播放头。

`CursorIdentity` 保存真实的 `BranchId`、`LineId`、`BindingId`、`TimeRange`、`ProgressSource`、`TokenId?`、`OccurrenceId?`。行进度播放头以行身份和行时间为依据。几何映射同时用于播放头方向、最终位置与粒子出生点。

## 8. 文字变换与网格变形

### 8.1 选择目标

`TextOutput` 的目标参数统一为 `TextTarget`。下列真实目标都可直接传入，由 SDK 完成转换。

| 目标 | 取得方式 | 可用操作 |
| --- | --- | --- |
| `TokenFamilyTarget` | `token.WithRuby` 或 `geometry.WithRuby` | 仿射、Warp、透明度、两态外观、扫字、图、材质参数 |
| `BaseTokenTarget` | `token.BaseOnly` 或 `geometry.BaseOnly` | 仿射、Warp、透明度、两态外观、扫字、材质参数 |
| `LineTarget` | `line.Target` 或 `load.Target` | 整行仿射、图 |
| `GroupTarget` | 当前可写的真实场景组目标 | 组仿射、组透明度、组图 |
| `TextMarkTarget` | `mark.Target` | 仿射、Warp、两态外观、图、材质参数 |
| `TextClusterTarget` | `cluster.Target` | 字簇仿射、字簇 Warp |

字族同时影响基础字与注音；Base 作用于基础字；字簇用于更细的独立动画。组的写范围由实例绑定及实际父树共同确定，适合在工程绑定或明确的节点绑定上使用。元素绑定授予该元素范围的输出。

### 8.2 仿射与透明度

```csharp
output.AppendTransform(target, Affine2.Translation(0, -20));
output.MultiplyOpacity(target, 0.8);
```

`AppendTransform(TextTarget target, Affine2 localMatrix)` 在目标局部坐标追加矩阵。先写 A、再写 B，结果按 `B * A` 合成。父子层级由宿主统一组合。

`MultiplyOpacity(TextTarget target, double factor)` 的因子位于 `[0,1]`，同一目标的多次写入累乘。字族和 Base 使用 `token.opacity`，组按整体图层合成透明度。SDK 2.2 的 `line.opacity` 作用于本次真实行装载的基础字和注音，`cluster.opacity` 只作用于指定整形单元。不可独立的共享连字不能逐簇修改，词元绑定也不能写整行。系数为 0 时该单元的阴影和辉光一起消失，邻字光晕不会被它挖空。

### 8.3 Warp

`SetWarp(TextTarget target, GridWarp? value)` 设置目标的局部网格；`null` 表示关闭该目标的网格。不写该属性时沿用已有结果。同一层先网格、再执行按序追加的 [SDK 2.5 变形链](guide-deformation-and-drawing.md)、最后应用仿射。

```csharp
var warp = new GridWarp(
    new Rect2(0, 0, 100, 100), 1, 1,
    [new Point2(0, 0), new Point2(100, 10),
     new Point2(0, 100), new Point2(100, 110)]);
output.SetWarp(target, warp);
```

此片段演示网格排列。实际使用时，`domain` 取目标原有局部坐标中的范围，并覆盖字框、基线、墨迹、描边/阴影/辉光外扩及子层变换后的区域。

`GridWarp(domain, columns, rows, destinationVertices)` 每轴 1～32 格，目标顶点按行从左到右排列，共 `(columns+1)*(rows+1)` 个。每格分为左上—右上—右下、左上—右下—左下两个三角形。网格保持正向、非退化且边界简单。构造后的 `Domain`、`SourceVertices` 是后续查询使用的规范坐标。

| 成员 | 用途 |
| --- | --- |
| `Domain`、`Columns`、`Rows` | 源域与网格规模 |
| `SourceVertices`、`DestinationVertices`、`TriangleIndices` | 完整网格 |
| `DestinationBounds`、`IsIdentity` | 目标外框与恒等判断 |
| `MapPoint(point)` | 映射域内点，包含外边界 |
| `MapVectorAt(point, vector)` | 取得指定位置的局部向量变化 |

基础字簇依次经过 Cluster、Base、Family 变换；注音字簇依次经过 Cluster、Family 变换，随后进入行和组的世界空间。最终像素、播放头与粒子锚点共享这条映射。

### 8.4 读取完整映射

`TextGeometryMapping` 按源到父的顺序保存 `Steps`。步骤可为 `new TextGeometryMapping.Affine(matrix)` 或 `new TextGeometryMapping.Grid(warp)`。空步骤数组对应 `TextGeometryMapping.Identity`。

`MapPoint` / `MapVectorAt` 读取完整结果。`MapRectangle(rectangle, budget = null)` 返回经网格分段后的边界顶点；`ProjectRectangle(rectangle, budget = null, cancellationToken = default)` 返回源顶点、目标顶点和三角索引组成的 `TextGeometryProjectionMesh`。结果的 `VertexCount` / `TriangleCount` 可用于自行绘制映射后的内容。`MaximumScale()` 查询映射中的最大缩放估计。

### 8.5 平面投影、倒影与历史轨迹

声明 `transform.25d`，在 Evaluate 对真实装载调用 `AppendTransform3D`、对组调用 `SetCamera`。相机域内按代表深度稳定排序，处于同一深度的平面保留原顺序。用最终几何的朝向与裁剪状态决定是否绘制装饰。

声明 `visuals.textSurface` 和 Overlay 输出。在 EvaluateVisuals 通过 `frame.TextSurfaces.Get(target)` 读取当前着色表面，使用 `DrawTextSurface` 生成倒影。另声明 `geometry.history` 和 `visuals.afterimages` 后，可在 Declare 调用 `DeclareHistory(5, 36_000)`，再用 `DrawAfterimages` 将当前表面投到过去的几何。显式切镜用 `DeclareCut(timeUs)`，边界时刻属于新镜头。详见[回澜示例](guide-projection-and-afterimages.md)。

## 9. 填充、描边、阴影、辉光与扫字

### 9.1 两态写入

`TextState` 为 `Unsung`、`Sung`、`Both`。提示标记对应未经过与已经过两态。`Both` 对两态各写一次；同一态、同一成员以后写值为准。

```csharp
output.SetFill(target, TextState.Both,
    MaterialValue.Solid(new ColorRgba(1, 0.7, 0.2, 1)));
output.SetStrokes(target, TextState.Both,
    new StrokeValue(3, MaterialValue.Solid(new ColorRgba(0, 0, 0, 1))));
output.SetShadow(target, TextState.Both,
    new ShadowValue(new ColorRgba(0, 0, 0, 1)));
output.SetGlow(target, TextState.Sung,
    new GlowValue(new ColorRgba(0.2, 0.6, 1, 1), blurRadiusPx: 10));
```

选择 `Unsung` 时，`Sung` 保留其源基线；要统一改变两态，选择 `Both`。

### 9.2 材质与描边

填充和描边的材质来自三个工厂：

| 工厂 | 用途 |
| --- | --- |
| `MaterialValue.Solid(color)` | 纯色；alpha 为 0 时为透明填充 |
| `MaterialValue.Gradient(gradient)` | 渐变 |
| `MaterialValue.PackageExport(handle, parameters)` | 本包材质导出及其完整参数 |

`SetStrokes(target, state, params StrokeValue[] strokes)` 整表替换一态的描边，顺序由内向外，0～4 层。`StrokeValue(widthPx, material, join = StrokeJoin.Round)` 的宽度为正逻辑像素，连接方式可选 `Miter`、`Round`、`Bevel`。每层可独立使用支持 stroke 区域的包材质。整表替换会清除该态各层之前的 uniform 覆盖。

把固定的 `StrokeValue` 放入准备结果。单层可直接写 `output.SetStrokes(target, TextState.Both, data.Edge)`。多个目标共用相同层时，在目标循环外准备一份数组。宿主会为同一帧连续使用的相同层引用复用不可变快照，仍按每个目标和状态验证、计费。

`output.SetStrokes(target, TextState.Both)` 设置空描边表。`SetShadow(..., null)` 和 `SetGlow(..., null)` 关闭对应效果。

SDK 2.1 起，`AddGlow` 和 `CrossFadeGlow` 使用 `style.glow.transient`，`AddShadow` 使用 `style.shadow.transient`。这些临时贡献按权重叠加或交叉淡化。目标为字族、基础字或文字标记。可在 `Declare` 期用 `source.GlowSlot(id, maxBlurPx, maxSpreadPx, scope)` 固定范围，再通过 `output.Glow` 写入。`GlowScope.PerCluster`、`PerFamily`、`Shared` 控制轮廓合并方式，写入目标权限保持不变。

### 9.3 阴影与辉光默认值

```text
ShadowValue(color, opacity = 1, angleDegrees = 45, distancePx = 4, blurRadiusPx = 8)
ShadowValue(color, opacity, angleDegrees, distancePx, blurRadiusPx, spreadPx, gradient = null)
GlowValue(color, opacity = 1, blurRadiusPx = 8, spreadPx = 0)
```

不透明度取 `[0,1]`，距离、模糊半径、扩展（`spreadPx`）为非负逻辑像素。阴影角度 0 指向右侧，90 指向下方；`blurRadiusPx` 为 0 时绘制硬边阴影，传入非空 `gradient` 时以渐变替代纯色着色。辉光从包含描边的轮廓向外扩展；模糊半径采用高斯 sigma。

### 9.4 渐变

```csharp
var gradient = new GradientValue(
    [new GradientStop(0, new ColorRgba(1, 0.2, 0.2, 1)),
     new GradientStop(1, new ColorRgba(0.2, 0.5, 1, 1))],
    angleDegrees: 90,
    coordinateSpace: GradientCoordinateSpace.Glyph);
output.SetFill(target, TextState.Both, MaterialValue.Gradient(gradient));
```

完整构造参数与默认值：

```text
GradientValue(stops, kind = Linear, angleDegrees = 0,
    coordinateSpace = Line, colorSpace = LinearRgb, huePath = Shorter,
    centerX = .5, centerY = .5, radiusX = .5, radiusY = .5)
```

`stops` 至少两项，首尾位置为 0 和 1，中间位置非递减。同位置双点可表达硬边。`kind` 为 `Linear` / `Radial`；径向中心位于 `[0,1]`，半径为正。

| 选项 | 可选值与含义 |
| --- | --- |
| 坐标空间 | `Canvas`：画布；`Line`：整行字体度量框；`Glyph`：每个真实字簇的字体度量框 |
| 插值空间 | 可采样和渲染 `LinearRgb`、`Hsv`、`Oklch` 渐变。OKLCH 插值按 `HuePath` 选择色相路径，并沿用无彩色端点的另一端色相。 |
| 色相方向 | `Shorter`、`Longer`、`Increasing`、`Decreasing` |
| 线性角度 | 画布顺时针方向，单位度 |

`GradientValue.Bands(colors, boundaries, ...)` 构造硬边分层渐变：n 色配 n−1 个严格递增、位于 `(0,1)` 的分界。它也接受种类、角度、坐标空间、径向中心和半径参数。

`GradientValue.HardStops(colors, ...)` 让每种颜色占等宽色带，并在每个分界放置两个同位置色标。三色的分界位置为 `1/3` 和 `2/3`。`GradientValue.SoftStops(colors, ...)` 把颜色等距放在 `[0,1]` 上，三色的色标位置为 `0`、`0.5`、`1`。两种方法对单色均生成 `0` 和 `1` 两个同色色标，空数组会抛出 `ArgumentException`。可选的几何、坐标和插值参数及默认值与渐变构造函数一致。

将 `ContentCatalog.GetPerformerColors(id)` 返回的颜色用于文字或装饰时，可用 `PerformerPalette` 取色。下列方法在颜色数组为空时均返回调用方提供的 `fallback`。

| 方法 | 取色规则 |
| --- | --- |
| `PrimaryOr(colors, fallback)` | 取标注顺序中的首色 |
| `Pick(colors, index, fallback)` | 按索引循环取色，`-1` 取末色 |
| `Sample(colors, t, fallback)` | 多色时将 `[0,1]` 等分为相邻颜色之间的 OKLCH 插值段，`t` 须为有限数值，越界时取最近端点。单色直接返回该色 |
| `Blend(colors, fallback)` | 取各色 OKLab 坐标和 alpha 的算术均值。单色直接返回该色 |

### 9.5 扫字

```csharp
output.SetWipe(target, new WipeValue(
    featherRatio: 0.15,
    highlight: new WipeHighlightValue(new ColorRgba(1, 1, 1, 1))));
```

`WipeValue(featherRatio = 0, highlight = null)` 的羽化比例为 `[0,2]` 倍字号。`WipeHighlightValue(color, widthRatio = .25, opacity = 1, blend = Screen)` 的宽度比例为 `(0,2]`，不透明度为 `[0,1]`，混合方式为 `Normal`、`Screen`、`Add`。`WipeValue.Hard` 表示硬边扫字。

扫字写入作用于字族或 Base，两态共享。高亮用于内置纯色与渐变部件。

### 9.6 读取外观基线

`frame.Baseline.Get(...)` 支持 `TokenId`、`TokenFamilyTarget`、`LineId`、`LineTarget`、`TextMarkTarget`，返回 `StyleView`。传 `GroupTarget` 返回 `GroupStyleView`，其字段为 `Opacity`。读取 Base 的源样式时使用对应的字族或 `TokenId`。

`StyleView` 包含 `Unsung`、`Sung`、`Opacity`、`Wipe`。每态的 `AppearanceView` 含 `Fill`、`Strokes`、`InnermostStroke?`、`Shadow?`、`Glow?`。

`Material(slot)` 读取指定填充或描边层的材质，层不存在时返回 `null`；`RequireSungSolidColor()` 适用于已知使用已唱纯色的效果。可通过 `MaterialValue.SolidMaterial`、`GradientMaterial`、`PackageMaterial` 模式匹配读取材质内容。

`AppearanceUpdate` / `StyleUpdate` 可用于在自己的只读值中组织外观修改：`Then` 按顺序组合，`StyleUpdate.Both` 设置两态，`Apply` 应用到基线，`ApplyMaterials` 应用材质部分。提交帧结果使用 `TextOutput` 的对应写入方法。

## 10. 图绑定与材质参数

### 10.1 在脚本中绑定图

```csharp
output.BindGraph(target, new GraphBindingValue(
    frame.Resources.GetGraph("glitch"),
    ParameterValues.Empty,
    GraphUniformValues.Empty,
    GraphTransformValues.Empty));
```

此例适用于参数表为空的 `glitch` 图导出。完整构造器为 `GraphBindingValue(graph, parameters, uniforms, transforms)`；每次调用整体替换该目标的图描述。

`GraphUniformValues` 接受以 `(nodeId, name)` 为键的 `UniformValue` 集合；`GraphTransformValues` 接受以 Transform 节点 ID 为键的 `GraphTransformValue(matrix, outputBounds)` 集合。输出框使用图自身的坐标空间。

字族、行、标记使用 `image.graph`；组同时使用 `image.graph` 和 `image.graph.group`，并由工程或明确的节点绑定授予组范围。controller 与被引用图导出都声明对应的 `ImageGraph` 目标。当前脚本图使用 `ColorOnly`，其变换改变图像外观，文字几何与播放头继续由文字变换控制。

SDK 2.1 起可额外声明 `image.graph.weight` 并调用 `var handle = output.AppendGraph(target, graph, weight)` 追加阶段，用 `output.SetGraphWeight(handle, weight)` 更新权重，范围为 [0, 1]。句柄只在当前调用中有效。

### 10.2 逐帧覆盖材质 uniform

```text
SetMaterialUniform(target, slot, material, nodeId, name, value)
```

例如对已配置的 `ink` 材质、`paint` 节点写入强度：

```csharp
output.SetMaterialUniform(target, MaterialSlot.SungFill,
    frame.Resources.GetMaterial("ink"), "paint", "amount", UniformValue.Float(0.8));
```

`MaterialSlot` 的填充槽为 `UnsungFill`、`SungFill`。第 1 层（最内层）沿用 `UnsungStroke`、`SungStroke`。第 2～4 层依次使用 `UnsungStroke2`、`UnsungStroke3`、`UnsungStroke4` 和 `SungStroke2`、`SungStroke3`、`SungStroke4`。目标可为字族、Base 或标记。

材质句柄、节点名、uniform 名、值类型和数组长度与实际材质定义对应。同名 uniform 后写覆盖；完整填充或描边材质替换会重建该槽的覆盖范围。覆盖属于当前帧。

### 10.3 `UniformValue`

| 工厂 | 参数 |
| --- | --- |
| `Float` | 一个有限 `double` |
| `Float2` / `Float3` / `Float4` | 2 / 3 / 4 个原始数据分量 |
| `Int` | 一个 `int` |
| `Color` | `ColorRgba`，带颜色语义 |
| `Matrix3x3` | `m11,m12,m13,m21,m22,m23,m31,m32,m33`，按行给出 |
| `Array` | 非空、同类型的 `UniformValue` 集合 |

`Color` 与 `Float4` 分别匹配颜色声明和原始向量声明。数组与单值分别匹配各自的声明，长度为 1 的数组也保留数组类型。公开读取成员为 `Kind`、`ArrayLength?`、`Numbers`、`Integers`。

## 11. 行退场

在包中设置 `lineExit.durationUs`，并在非零寿命时声明 `line.exit`。行隐藏后，宿主在 `[hide, hide + duration)` 保留退出副本；寿命范围为 0～3,000,000 微秒。

`frame.LineLoads` 的每个 `TextLineLoad` 包含 `Line`、`Target`、`Phase`、`RevealTimeUs`（2.2 起）、`HideTimeUs?`、`ExitDurationUs`、`ExitProgress`。

| `Phase` | 几何与时钟 |
| --- | --- |
| `Active` | 正常场景装载，使用源布局 |
| `ExitReplica` | 取隐藏前最后一微秒的布局、父链和外观基线，使用本实例的退出进度 |

退出进度位于 `[0,1]`。多个效果使用不同寿命时，各实例按自己的寿命读进度；其他实例继续保留副本期间，已结束的实例读到 1。新句按正常布局进入，旧句同时完成退场。

退出副本沿用原装载的 `BindingId`，源演唱进度仍按当前时刻读取。同源行重新出现时会有新的装载身份。按 `BindingId` 匹配 token 与行装载，可以分别处理旧副本和新装载。

下面片段放入文字阶段，可让退出行中的字族淡出：

```csharp
foreach (var load in frame.LineLoads)
{
    if (load.Phase != TextLinePhase.ExitReplica) continue;
    foreach (var geometry in frame.Geometry)
        if (geometry.WithRuby.BindingId == load.Line.BindingId &&
            geometry.BaseGeometry.CanTransformIndependently)
            output.MultiplyOpacity(geometry.WithRuby, 1 - load.ExitProgress);
}
```

这个写法使用 `line.exit` 和 `token.opacity`，并声明对应的字族 `StyleModulation` 输出。退场几何进入文字与晚期阶段；源索引保留源场景的正常装载与演唱语义。
