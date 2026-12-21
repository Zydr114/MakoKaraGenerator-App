# MKFX SDK v2 增强与优化计划

**状态　下一阶段主计划。** 继续开发 SDK v2.x，停止 SDK v3 整体换代。优先解决多包冲突和绘制跳变，再向作者开放真实字形、局部 UV、连续图参数与可组合变形。各模块可以独立开发、验证和发布，不要求一次交付全部能力。

**如何阅读**　本文列出拟新增、扩展和统一的接口，包含为说明组合方式而列出的已有操作。名称、签名、能力名和示例均为设计草图，不能据此判断当前版本可用性。编写现有包请查 [SDK v2 API 参考](../style-reference/script-sdk-v2.md)，定位实现请查 [v2 实现地图](../architecture/mkfx-sdk-v2.md) 与[公开接口快照](../../backend/tests/MakoKaraGenerator.Scripting.Tests/Snapshots/sdk-v2-public-surface.txt)。

| 想做什么 | 从这里开始 |
|---|---|
| 排下一批工作，确认哪些旧计划已取消 | [实施顺序](#delivery) · [范围调整](#scope) |
| 按字错峰、沿笔画发射、弯曲或翻转 | [文字与轮廓](#geometry) · [变换与投影](#transforms) · [扫字与时钟](#sweep) |
| 让纹理贴字、让光效平滑退出 | [UV 与 Shader 输入](#shader) · [组合与冲突](#composition) · [材质与图](#materials) |
| 画丝带、复用文字、制作音画联动 | [自由绘制](#visuals) · [音频信号](#audio) · [粒子](#particles) · [自定义素材](#assets) |
| 减少重复代码、制作拖尾和运动模糊 | [作者标准库](#library) · [时间采样](#sampling) |
| 评审兼容性和回归风险 | [交付检查](#checks) |

文中 **库** 表示可复用的纯函数、曲线或 SkSL 模块，**API** 表示公开接口与宿主查询、声明或写入，**渲染** 表示几何、表面、合成或设备实现。需要媒体分析、编译器、工程存储或前端配合的部分单独说明。

<a id="delivery"></a>

## 实施顺序与验收

保留 `Declare → Evaluate → EvaluateVisuals`、`controller / graph / material` 导出、稳定身份和按歌曲时间独立求值。布局继续负责几何排布与显隐。动画时钟、曲线和过渡由效果选择。宿主负责权限、归并、最终映射与绘制。纯图和材质无需增加 C# 入口。

### 首批最值得做的十项

下表按创作收益和现有问题列出优先项。P0–P8 按实施依赖分批，批次与产品版本、SDK 次版本及日期均无绑定。

| 顺位 | 优先项 | 直接检验的结果 |
|---|---|---|
| 1 | 统一绘制计划与共享辉光 | 加入恒等变换、只读捕获或改变分批，邻字光晕保持一致 |
| 2 | 临时辉光与效果权重 | 入场光、退场光、折光图分别归零，保留其他包当时的贡献 |
| 3 | 字簇独立透明度 | 同一词元内可隐藏一个字，邻字与独立注音不受误伤 |
| 4 | 真实字形轮廓 | 光点能沿带孔字形循迹，跨轮廓不连线 |
| 5 | Local UV | 字纹随字形运动，环境反射可独立锁定屏幕 |
| 6 | 动态 Graph 参数 | 300 个词元连续调参，第 257 个仍能循迹，无进度分档 |
| 7 | 可组合 Deformer | 两个包分别贡献波浪和弯曲，播放头与粒子仍贴合 |
| 8 | 扫字场与真实笔画交集 | 扫过 O 的中心时，只在上下墨迹段发射 |
| 9 | 动画、几何与 SkSL 标准库 | 不同样包复用错峰、路径和材质函数，随机跳转可复现 |
| 10 | 自由 Mesh 与 Ribbon | 一条动态丝带可沿字形轨迹连续贴图 |

### 建议批次

| 批次 | 工作范围 | 退出条件 |
|---|---|---|
| P0 | 先建参考帧，统一部件顺序、过滤范围与冲突规则，接入临时光和图权重 | [辉光基线](../architecture/mkfx-sdk-v2.md#glow-boundaries)能区分包停写与渲染分批。按第 5 节对照，零权重、恒等写入和省略贡献等价 |
| P1 | 装载与字簇索引、透明度、事件查询、动画与错峰库 | 多字词元、注音、连字、重装载和退场副本能独立定位，零长与压缩窗口结果确定 |
| P2 | 真实轮廓、Path2、扫字与墨迹交集 | 孔洞、停顿、从右到左排版、空白与无轮廓字形都有明确结果 |
| P3 | 局部 UV、连续图参数、SkSL 标准库 | 平移和旋转时纹理贴附，同一静态图由多目标独立调参。已有 Warp 做源坐标对照 |
| P4 | 变形链、最终几何映射、动态 Mesh 与 Ribbon | 叠加非线性变形时，源 UV、扫字、轮廓与锚点一致，越界和折叠可诊断 |
| P5 | SDF、梯度、浮点数据表面、临时材质层与新增图节点 | 玻璃字和金属字通过局部与屏幕采样对照，负数和超白值跨图保留 |
| P6 | 混合轨分析、信号、粒子来源、用户贴图与图集 | 频段和节拍可用合成信号验证，跳转不重复出生，替换图片后保存重开一致 |
| P7 | 2.5D、文字表面只读复用、历史几何与残影 | 正反面、侧立、近裁剪与透视 UV 正确，装饰捕获不改变原字，重装载不串影 |
| P8 | 分别评估本体替换、可持久化材质栈、快门运动模糊 | 各自用恒等碎片、半唱羽化与切镜快门样片评审收益和成本，再决定是否交付 |

**第一项工作**　从相邻的 `MM` 开始，保留整行参考、分区绘制、部件蒙版与最终预乘帧。先追踪哪些轮廓参与同一次过滤，再改分批。用独立测试把旧包的硬切与渲染器的非预期变化分开，避免用修改 `SetGlow` 语义来掩盖问题。

<a id="geometry"></a>

## 1. 文字与几何查询

### 1.1 共享索引与选择器（API）

| 拟议入口 | 返回内容 |
|---|---|
| `frame.Geometry.Get(target)`、`GetLineLoad(bindingId)` | 目标几何、装载时间和装载身份 |
| `ClustersInVisualOrder(line)`、`ClustersInSourceOrder(line)` | 按视觉序或源序排列的真实整形单元 |
| `GetFamilies(line)`、`GetRuby(family)`、`GetChildren(target)`、`GetParent(target)` | 字族、注音与父子关系 |
| `GetInkBounds(target)`、`GetAdvanceBounds(target)`、`GetBaseline(target)` | 墨迹、排版占用与基线 |

```csharp
var units = frame.Text.Select()
    .BaseOnly()
    .WhereSinger(singer)
    .WithInk()
    .IndependentOnly()
    .InVisualOrder();
```

支持按装载、角色、演唱者、合唱、演唱阶段、墨迹和可独立性筛选。每个采样时刻建立一次共享索引。按 `BindingId` 区分重装载，用 `DrawUnitId`、`RubyId` 区分实际绘制单元。共享连字保留所有词元归属与不可拆原因。选择器不授予额外写权限。

### 1.2 真实字形轮廓（API）

```csharp
if (frame.Shapes.TryGetOutline(cluster, out var outline))
{
    foreach (var contour in outline.Contours)
    {
        var mid = contour.SampleByLength(contour.Length * 0.5);
        // mid 提供局部位置、切线与法线
    }
}
```

- `outline.Bounds / Contours / FillRule / TotalLength` 保留实际字体、整形偏移、基线、方向与孔洞。`contour.Length / IsClosed / Segments` 描述独立轮廓。
- `outline.Contains(point)`、`DistanceTo(point)`、`NearestPoint(point)`、`Intersections(line)` 用于内部采样、边缘高光和笔画交点。
- `contour.Sample(t)`、`SampleByLength(distance)`、`GetTangent(t)`、`GetNormal(t)` 用于轮廓描边、流光与粒子循迹。

从[排版引擎](../../backend/src/MakoKaraGenerator.Rendering.Skia/SkiaTextLayoutEngine.cs)已选定的 glyph 生成只读数据。区分空白、位图或彩色字无可用轮廓、缺字及提取失败。原生路径由宿主管理。轮廓只描述边界，手写笔顺需要另备有序路径。

### 1.3 通用路径（库 + API）

`Path2Builder` 提供 `MoveTo`、`LineTo`、`QuadTo`、`CubicTo`、`ArcTo`、`Close`、`Build`。`Path2` 提供 `Length`、`Sample(t)`、`SampleByLength(distance)`、`Trim(start, end)`、`Offset(distance)`、`Reverse()`、`Flatten(tolerance)`、`Resample(count)`、`Transform(matrix)`。

弧长索引可预构。明确零长度、闭合点、细分误差和最大段数。独立轮廓之间不自动连线。文字沿路径变形、运动轨迹、粒子与丝带共用这套数据。

<a id="transforms"></a>

## 2. 变换与空间能力

### 2.1 补全可写目标（API + 渲染）

扩展 `output.MultiplyOpacity(cluster, value)` 和 `output.MultiplyOpacity(line, value)`。核对 `output.AppendTransform(target, transform)` 在字簇、基础字、字族、行、组和标记上的一致性。透明度为零时隐藏该单元的附属阴影和辉光，保留邻字贡献。组透明度在隔离合成后施加一次。

### 2.2 可组合变形（渲染）

```csharp
output.AppendDeformer(target, Deform.Wave(amplitude, frequency, phase));
output.AppendDeformer(target, Deform.Bend(curvature));
```

另提供 `Deform.Twist(angle)`、`Bulge(center, radius, strength)`、`Pinch(center, radius, strength)`、`Shear(x, y)`、`FollowPath(path)`、`CageGrid(grid)`、`Displace(field, strength)`。沿路径区分整字沿切线排布与连续弯曲。

保留 `SetWarp` 的同层整体替换、显式清空和未写继承。建议同层先解析旧 Warp，再按工程实例序和实例内写入序追加变形，最后施加仿射。合并计算细分、外扩和采样成本。可追踪的二维文字映射拒绝折叠，翻面与碎片交给投影或显式网格。

### 2.3 最终几何查询（API + 渲染）

`geometry.MapPoint(point)`、`MapVectorAt(point, vector)`、`MapNormalAt(point, normal)`、`TryMapBack(canvasPoint, out localPoint)`、`ProjectBounds(bounds)`、`GetLocalScale(point)`、`GetLocalRotation(point)`。

字簇经基础字、字族、行、父组到空间平面和相机，注音跳过基础字层。最终映射供 `EvaluateVisuals`、播放头、粒子与绘制共用。`Evaluate` 读取同一基础几何，不能读其他包尚未归并的写入。逆映射区分域外、裁剪、奇异和多解。像素滤镜不反向移动锚点。

### 2.4 2.5D 投影（渲染）

- `Transform3D.Translate(x,y,z)`、`RotateX/Y/Z(angle)`、`Scale(x,y,z)`、`Around(pivot, transform)` 与 `output.AppendTransform3D(target, transform)`。
- `Camera25D.Orthographic(...)`、`Camera25D.Perspective(fov, near, far)` 与 `output.SetCamera(group, camera)`。
- `geometry.Project(point)`、`IsFrontFacing`、`Depth`、`IsClipped` 提供投影与视锥状态，无法判断逐像素遮挡。

默认 Z=0 与画布对齐。先裁剪再做透视除法，UV 按透视校正，侧立允许零面积。仅在同一相机域按代表深度稳定排序，等深回到原绘制序。相交平面的逐像素遮挡超出此模型的能力。

<a id="shader"></a>

## 3. UV 与 Shader 输入

| 输入族 | 拟议 Shader API | 用途 |
|---|---|---|
| 画布与屏幕 | `mako.canvasPx`、`mako.screenUV` | 画布逻辑像素与归一化屏幕坐标 |
| 局部位置 | `mako.lineLocal`、`mako.tokenLocal`、`mako.glyphLocal` | 行、词元、字形源空间 |
| 归一化坐标 | `mako.localUV`、`mako.glyphUV`、`mako.lineUV` | 当前目标、单字、整行的纹理定位 |
| 变形前后 | `mako.originalPosition`、`mako.projectedPosition` | 表面附着、最终位置反射 |
| 覆盖与形状 | `mako.coverage`、`mako.fillCoverage`、`mako.strokeCoverage`、`mako.glyphDistance`、`mako.glyphGradient`、`mako.glyphNormal` | 区分几何覆盖、距离、梯度、法线 |
| 自动输入 | `mako.time`、`mako.fontSize`、`mako.targetSize`、`mako.inkBounds`、`mako.visualIndex`、`mako.clusterCount`、`mako.seed` | 纯材质直接消费宿主数据 |
| 时钟 | `mako.revealProgress`、`mako.exitProgress`、`mako.singingProgress` | 使用明确的实例窗口与演唱来源 |

```glsl
float grain = fbm(mako.glyphUV * 12.0);
float reflection = noise(mako.screenUV * 5.0);
```

**坐标（渲染）**　字纹随字形运动，环境反射可锁定屏幕。先在画布执行的图中提供局部输入，分别约定 UV 的参考框、原点、密度、零面积和域外采样。仿射可逆映射，非线性路径以源顶点 UV 插值，透视路径再做齐次校正。逐字数据在对象仍可区分的阶段绑定，重叠后已压平的像素不能随意猜测所属字形。

**字形数据（渲染）**　按需申请 `sampleGlyphDistance(uv)`、`sampleGlyphGradient(uv)`、`sampleGlyphNormal(uv)`、`sampleCoverage(uv)`。距离场建议字内负、字外正，单位为局部逻辑像素，声明精度和最大距离。梯度为零时回退平面法线。支持倒角、玻璃、金属、内外光、侵蚀与溶解。未使用的输入不分配数据纹理。

<a id="sweep"></a>

## 4. 扫字与演唱信息

### 4.1 扫字场与笔画交集（API + 渲染）

```csharp
var sweep = frame.Sweep.Get(target);
foreach (var span in sweep.GetInkSpans(cluster))
{
    var top = span.Start;
    var bottom = span.End;
    var center = span.Center;
}
```

| 查询 | 接口 |
|---|---|
| 当前前沿 | `sweep.Progress / Position / Tangent / Normal / Speed / Direction / Segment / InGap` |
| 任意局部点 | `sweep.Distance(point)`、`Coverage(point)`、`TryArrivalTime(point, out timeUs)`、`TryAge(point, out ageUs)` |
| GPU 对应输入 | `mako.sweepProgress`、`mako.sweepDistance`、`mako.sweepCoverage`、`mako.sweepAge`、`mako.sweepSpeed`、`mako.sweepDirection` |

CPU、Shader、粒子共享同一份有方向的分段演唱数据。到达时间取标准前沿首次经过的位置，年龄等于当前时刻减到达时间。停顿时局部推进速度为零，整个字仍可移动。处理 RTL、注音分段与无打轴状态，不把视觉回扫重复计为起唱事件。交集按填充规则处理相切、孔洞和重叠，用于沿笔画点燃、冷却、折射或喷射火花。

### 4.2 时间线事件（API）

`frame.Events.Previous(...)`、`Next(...)`、`Query(startUs, endUs)`、`Count(...)`、`Nth(...)`、`Ordinal(...)` 支持按演唱者、重复次数与源事件筛选。候选事件有 `LineRevealed`、`LineHidden`、`TokenStarted`、`TokenCompleted`、`RubyStarted`、`RubyCompleted`、`PlaybackHeadChanged`。

查询使用整数微秒与半开区间，事件按稳定身份排序。入场、演唱和退场可重叠。旧装载的 `ExitReplica` 沿用原身份，隐藏后只保留一份副本，各包按自己的时钟求值。重装载另取新身份，副本不产生新的起唱事件。

<a id="composition"></a>

## 5. 组合规则、冲突与绘制一致性

### 5.1 操作语义（API + 渲染）

| 操作 | 归并规则 |
|---|---|
| `Set` | 同一属性和作用域后写覆盖。保留 `SetGlow` 与 `SetWarp` 的旧语义 |
| `Append` | 按工程实例序、实例内写入序串联。先 A 后 B 的仿射为 B × A |
| `Multiply` | 透明度等因子累乘，零是有效值 |
| `Add` | 追加实例私有贡献，具体混合由对应部件定义 |
| `CrossFade` | 在当前下层与新贡献之间插值 |
| `Clear` | 显式清除有权操作的属性或槽。与未写及写入零值分开处理 |

所有写入都检查权限、有限值和累计预算，包括后来被覆盖的操作。对同域相机和本体替换，建议按工程顺序最后一个有效申请者生效，同时记录覆盖来源。普通附加装饰允许并存。

### 5.2 临时辉光与阴影（渲染）

```csharp
output.AddGlow(target, state, glow, weight);
output.CrossFadeGlow(target, state, glow, weight);
output.AddShadow(target, state, shadow, weight);
```

高级用法在 `Declare` 中为实例声明独立槽和最大外扩，在 `Evaluate` 中提交本次值。

```csharp
var slot = source.GlowSlot("entrance", maxBlurPx: 24, maxSpreadPx: 8);
// 求值时使用准备记录中保存的槽
output.Glow(target, state, data.Slot, value, weight);
```

槽按实例、声明槽、装载、真实绘制单元和态区分。建议支持 `GlowScope.PerCluster`、`PerFamily`、`Shared`。普通属性先形成基础辉光，其次按序处理交叉淡化，最后按序叠加临时光。权重 w 位于 [0,1]，B 为当前下层、L 为独立生成的光晕，均为线性预乘像素。

| 模式 | 结果 |
|---|---|
| 默认叠加 | `wL + (1 − wL.a)B` |
| 交叉淡化 | `(1 − w)B + wL` |
| 权重为零或该槽缺席 | 当前 B，保留此刻其他包的贡献 |

先生成两个光晕再混合像素，避免插值半径导致范围突变。旧包在非中性值停止 `SetGlow` 仍可能硬切，作者可迁移到临时槽。宿主不能从停写推断作者意图。

### 5.3 图串联与旁路（API + 渲染）

`output.AppendGraph(target, graph)`、`AppendGraph(target, graph, weight: 0.5)`、`SetGraphWeight(target, graph, weight)`。同一图可重复绑定时，权重按实例和绑定句柄定位。

对颜色图，以本级输入 I 与输出 G(I) 按 `(1 − w)I + wG(I)` 混合。取两路有效范围的并集，域外透明。零权重仅旁路本级，完整保留上游图、文字和局部光。旁路仍校验声明和权限。

### 5.4 统一内部绘制计划（渲染）

```text
v2 写入 → FrameEffectHost 归并 → PreparedRenderFrame
       → 单元与部件顺序、共享轮廓、捕获与过滤范围 → Skia 执行
```

以[对象级计划](../../backend/src/MakoKaraGenerator.Rendering.Skia/SkiaRenderPipeline.ObjectPlan.cs)为参考，将普通绘制、分区、Warp、材质、图与捕获的共同决策提前。后端可合批、分块和复用纹理，但这些选择不能改变以下语义。

1. 默认二维行先基础字后注音，同一角色按局部辉光、阴影、外至内各道描边、填充绘制。同部件按视觉序，避免后字阴影压住前字填充。
2. 同一行、角色、态和共享光源的轮廓映射到共同空间后聚合，再扩张、过滤、扣除内部。临时光单独计算。成员由声明与归属确定，不能由分批、是否写过变换或参数偶然相等决定。
3. 反推外扩和采样范围，分块带足滤镜边缘。只读捕获不改变原有颜色和顺序，透明单元不得在邻字光晕中挖洞。
4. 部分替换时保留部件顺序与共享光归属，不能把整行光复制给每个字。先验证恒等网格能重组原图，再开放相应范围。无法证明等价时保留参考路径或明确拒绝。

### 5.5 工坊诊断（API + 前端）

候选诊断包括 `PropertyOverride`、`WarpOverride`、`MaterialOverride`、`ReplacementConflict`、`CameraOverride`。展示包修订、实例、装载、单元、阶段、时刻、作用域、先后写入者、权重和实际有效值。

例如字簇“花”的基础蓝光被退场包 `SetGlow` 覆盖，入场包和演唱包各自的 `AddGlow` 仍然参与合成。工坊应能分别查看底光来源和两个槽。对平滑样例检查边界前后 1 µs 和边界本身，区分包主动硬切和相同输入下的渲染差异。

<a id="materials"></a>

## 6. 材质与图像处理

### 6.1 多层材质（API + 渲染）

```csharp
output.AddMaterialLayer(target, TextState.Sung, MaterialPart.Fill,
    material, BlendMode.Screen, opacity: 0.8);
```

用稳定层 ID 寻址 `output.SetLayerOpacity(...)`、`SetLayerBlendMode(...)`、`SetLayerUniform(...)`。候选混合模式为 `BlendMode.Normal`、`Add`、`Screen`、`Multiply`、`Overlay`、`SoftLight`。先实现实例私有的临时材质层。工程可编辑栈另行评估，覆盖未唱与已唱各自的填充、最多四道描边、层序与启停、模板继承和样式编辑器。

每态每部件先混材质，几何覆盖乘一次，再按扫字权重混合两态预乘结果。缺失一侧用透明零值。两态相同应与未扫字时一致，半唱边缘不加厚。发光贡献单独计算，避免通过累加 Alpha 模拟亮度。

### 6.2 静态图与连续参数（API + 渲染）

```csharp
// Declare 中固定图并取得类型化参数槽
var graph = source.Resources.Graph("distortion");
var strength = graph.Float("warp", "strength");
var phase = graph.Float("warp", "phase");

// Evaluate 中按目标写入当前值
var binding = output.BindGraph(target, data.Graph);
binding.Set(data.Strength, amount);
binding.Set(data.Phase, time);
```

补充 `graph.Float2(...)`、`Float3(...)`、`Float4(...)`、`Color(...)`、`Texture(...)`。准备记录只保留固定资源和参数槽，逐帧绑定不能逃逸。原[样包调查](mkfx-sdk-v3-plan.md#s2)中 `OutlineTraceFade` 最多预建 25,088 项，验收时用连续参数替代按词元和档位展开的查表。

### 6.3 图节点与数据表面（渲染）

| 分类 | 候选节点 |
|---|---|
| 发光与采样 | `Bloom`、`ExtractBrightness`、`Emission`、`Downsample`、`Upsample` |
| 模糊与镜头 | `DirectionalBlur`、`RadialBlur`、`ZoomBlur`、`ChromaticAberration`、`Vignette` |
| 位移与形态学 | `Displacement`、`VectorDisplacement`、`Dilate`、`Erode` |
| 色彩 | `ColorRamp`、`ColorMatrix`、`LUT3D` |
| 字形 | `DistanceField`、`Gradient`、`NormalFromHeight` |

`Texture<Color>` 使用线性预乘颜色，`Texture<Coverage>` 表示覆盖率。`Texture<Distance>`、`Texture<Normal>`、`Texture<Vector2>`、`Texture<Scalar>` 保留数值，不预乘或做颜色转换。候选格式包括 R8、R16F、RG16F、RGBA16F，按通道和设备能力选择。浮点中间层可独立于 HDR10 视频输出交付。

图节点声明分辨率、格式、采样边界、最大偏移和外扩。仅调度活动依赖，按最后一个消费者释放表面。透明输出隔离背景及其派生量，依赖背景的材质使用预先声明的替代分支，无法合成时预检报告原因。

<a id="visuals"></a>

## 7. 自由绘制与文字表面复用

### 7.1 扩展 VisualOutput（API + 渲染）

`output.DrawPath(...)`、`DrawMesh2D(...)`、`DrawRibbon(...)`、`DrawPolyline(...)`、`DrawSprite(...)`、`DrawInstances(...)` 用于动态光带、液体、闪电、碎片与程序化几何。`Vertex2` 包含 `Vector2 Position`、`Vector2 UV` 和 `ColorRgba Color`。网格使用索引三角形，丝带按弧长映射 UV，约定端帽、连接和急转弯行为。

候选 `VisualLayer` 包括 `BehindGroup`、`BehindLine`、`BehindText`、`BetweenStrokeAndFill`、`AboveText`、`AboveLine`、`AboveGroup`、`Foreground`。按绘制计划逐项开放，明确每个插入点所属的组、相机与裁剪范围。声明批次、绑定资源和最大顶点量，校验索引、有限值、退化与累计字节。

### 7.2 只读复用与本体替换（渲染）

```csharp
var surface = frame.TextSurfaces.Get(target, TextSurfaceParts.FillAndStroke);
output.DrawTextSurface(surface, transform);
output.DrawTextInstances(surface, instances);
output.DrawMesh2D(mesh, surface);
```

`TextSurfaceParts` 可选 `Fill`、`Stroke`、`Shadow`、`Glow`、`FillAndStroke`、`All`。表面引用当前采样的扫字、材质、局部外观和必要外扩，保留源 UV。排除下游替换、晚期装饰、父组图与屏幕 Bloom。可用于倒影、残影、多重曝光、RGB 分离、镜像、切片与碎裂。只能引用合法上游，脚本不能同步读取 GPU 像素。

```csharp
// Evaluate 中申请，宿主按真实绘制单元仲裁
output.RequestReplacement(target);

// EvaluateVisuals 中仅为获权范围提交
if (frame.Replacements.IsGranted(target))
    output.ReplaceWithMesh(target, mesh, surface);
```

捕获和装饰不抑制原字。部分交叠的申请先展开为真实单元，逐单元判断授权，未获权的包跳过且可查覆盖方。获权后漏交替换输出应拒绝该帧。只抑制成功接管的本体，未接管邻字与注音正常绘制。零位移切片须还原原部件顺序和光晕，不重复应用透明度。

<a id="audio"></a>

## 8. 音频与信号

| 能力 | 入口 | 配套工作 |
|---|---|---|
| 混合轨分析 | `frame.Audio.Mix.Band(20, 120)`、`Spectrum()`、`Rms()`、`Peak()`、`Waveform()`、`SpectralFlux()`、`SpectralCentroid()` | API 与媒体分析。支持 `FrequencyScale.Linear`、`Logarithmic`、`Mel` |
| 节奏轨 | `frame.Audio.Rhythm.Beats(...)`、`Onsets(...)`、`Bpm`、`Phase`、`Confidence` | 稳定事件 ID，保留强度与置信度 |
| GPU 输入 | `Audio.SpectrumTexture(...)`、`Audio.SpectrogramTexture(...)` | 渲染。当前频带向量与截至当前时刻的历史频谱，单位与 CPU 一致 |
| 组合信号 | `Signal<float>`、`Signal<Vector2>`、`Signal<ColorRgba>` | 库与 API。`Sample(timeUs)`、`Remap`、`Clamp`、`Mix`、`Delay`、`Smooth`、`AttackRelease`、`Integral` |

```csharp
var scale = audio.Mix.Band(40, 120)
    .Smooth(windowMs: 80)
    .Remap(0, 1, 1, 1.5);
```

在准备阶段合并分析需求，固定算法、窗长、时间基准和输入修订。递推包络与固定初值积分可离线生成索引，逐帧只读。区分有效静音、无源、等待、失败和越界。用正弦、扫频、脉冲和偏移片段验证 CPU、纹理与事件对齐。

<a id="particles"></a>

## 9. 粒子系统

| 方向 | 拟议接口 |
|---|---|
| 来源（API） | `EmitterSource.GlyphOutline(...)`、`GlyphInterior(...)`、`SweepInk(...)`、`Path(...)`、`Mesh(...)`、`AudioBeat(...)`、`AudioOnset(...)` |
| 空间与附着（API） | `ParticleSpace.Local / Canvas / Plane25D`，`Attachment.DetachAtBirth / FollowTarget / FollowPath` |
| 解析运动（库） | `Motion.Linear`、`Gravity`、`Drag`、`Spiral`、`Orbit`、`Spring`、`Radial`、`FollowPath`、`CurlNoise` |
| 拖尾与精灵（库 + API） | `Trail.Sample(...)`、`Fade(...)`、`Taper(...)`、`SpriteSheet.FrameAtAge(...)`、`FrameBySeed(...)` |

出生身份由实例、发射器、源或装载、事件或序号、粒子索引决定。字内采样遵守填充规则并限制尝试次数。脱离者以出生时最终锚点为原点，源消失后可继续存活。附着者使用当前映射，源消失时按声明结束或查询最后有效锚点。运动以出生条件和年龄直接求值，拖尾按绝对时间网格取样，不依赖上一帧。

<a id="assets"></a>

## 10. 用户自定义素材（API + 工程资产与前端）

`source.Parameters.Texture("texture")` 和 `source.Parameters.SpriteSheet("sprites")` 返回受控资源句柄。允许在效果参数面板替换填充纹理、粒子、图案、噪声和精灵动画。下面是两个参数的清单草图。

```json
[
  {
    "id": "texture",
    "type": "texture",
    "default": "assets/default.png"
  },
  {
    "id": "sprites",
    "type": "spriteSheet",
    "default": "assets/particles.png",
    "columns": 8,
    "rows": 8,
    "frames": 64
  }
]
```

首批支持含 Alpha 的单张静态图与规则 SpriteSheet，包内提供默认图。用户素材按 `assetId + revision` 进入工程、Worker 和缓存身份。校验尺寸、格式、图集切片、帧数和显存，脚本不可见本地路径。验收默认图、自定义图、保存重开、取消替换及超限失败。多文件序列和视频贴图另行评估。

<a id="library"></a>

## 11. 作者标准库

### 11.1 C# 工具（库）

| 模块 | 候选函数 |
|---|---|
| 时间窗口 | `Animation.Enter`、`Exit`、`Since`、`Progress`，`Window.Sample`、`Normalize`、`Fit` |
| 错峰 | `Stagger.Forward`、`Reverse`、`CenterOut`、`EdgesIn`、`Random`、`ByPosition` |
| 缓动 | `Ease.InQuad`、`OutCubic`、`InOutExpo`、`OutBack`、`Elastic`、`Bounce`、`CubicBezier`、`Spring` |
| 数学 | `MathEx.Lerp`、`InverseLerp`、`Remap`、`SmoothStep`、`SmootherStep`、`PingPong`、`Repeat`、`Pulse` |
| 程序化噪声 | `Noise.Value`、`Perlin`、`Simplex`、`Fbm`、`Curl`、`Voronoi`、`Loop` |
| 几何生成 | `Mesh.Grid`、`Circle`、`Ring`、`Ribbon`、`FromPath`，`Slice.Horizontal`、`Vertical`、`Grid`、`Radial` |

`Window.Sample(t)` 区分等待、活动、完成，并返回钳制进度。零时长按阶跃处理。n 个单元、单个时长 d、间隔 s 的错峰总长为 `d + max(0,n−1) × s`，空集无写入。可按窗口等比压缩 d 和 s，各边界由绝对起点推导。注音可跟随基础字、按位置错峰、独立计时或跟随注音演唱段。曲线允许过冲，写入透明度前按合法域约束。

```csharp
// 同一词元内逐字显现，临时光在窗口两端归零
var u = Animation.Enter(frame.TimeUs, load.RevealTimeUs,
    durationMs: 500, delayMs: unit.VisualIndex * 40);
output.MultiplyOpacity(unit.Target, Ease.OutCubic(u));
output.AddGlow(unit.Target, TextState.Both, data.Glow, weight: 4 * u * (1 - u));
```

### 11.2 SkSL 模块（库 + 编译器）

```glsl
#include <mako/math>
#include <mako/noise>
#include <mako/sdf>
#include <mako/color>
#include <mako/lighting>
#include <mako/easing>
#include <mako/uv>
```

统一提供 `fbm()`、`voronoi()`、`curlNoise()`、`sdCircle()`、`sdBox()`、`sdSegment()`、`smoothUnion()`、`normalFromHeight()`、`fresnel()`、`matcap()`、`rgbToOklch()`、`oklchToRgb()`、`colorRamp()`、`coverageToColor()`。构建时按需展开版本化模块，限制路径、循环和展开规模。保留源文件行映射，模块版本与展开结果进入编译缓存身份。

<a id="sampling"></a>

## 12. 时间采样与运动模糊

| 能力 | 拟议入口 | 语义 |
|---|---|---|
| 历史几何（API + 渲染） | `frame.Geometry.At(timeUs, target)`、`SampleHistory(target, count: 8, intervalUs: 16000)` | 按声明过的有限时刻补算文字几何 |
| 残影（库 + 渲染） | `output.DrawAfterimages(target, count: 6, intervalUs: 24000, decay: 0.75)` | 将当前文字表面映射到历史位置，按年龄衰减 |
| 快门（宿主渲染） | `MotionBlur.Enabled / ShutterAngle / SampleCount / SamplePattern` | 工程级独立子样本，在线性预乘空间累积后做一次输出变换 |

历史请求限晚期读取，不能再次展开残影、粒子、快门或完整画面。同一装载与单元才能匹配，切镜、重装载和拓扑失配处断开。快门窗口按硬切与工程边界裁剪并归一化，缺席对象贡献零。整帧共享采样与资源预算，例如 8 个子样本各查 6 个历史位置，去重前是 48 次几何请求，不能升级为 48 次完整渲染。

<a id="scope"></a>

## 13. 原 v3 计划的取舍

| 决定 | 范围 |
|---|---|
| 取消 | 新 v3 公开程序集、整套新入口、独立编译与执行链、一次性切换和移除 v2、统一拒绝旧包与旧工程 |
| 保留并优先实施 | 统一文字绘制计划、字簇和时钟语义、临时光与分区连续性、真实几何、UV、作者标准库及对应回归样例 |
| 按需演进 | Shader ABI、能力声明与 Worker 协商。暂缓全新包格式 v4，不把 SDK 次版本和包格式绑定 |
| 独立安排 | HDR10 媒体全链路、720p 预览性能、桌面与浏览器产品策略、用户素材资产系统。素材 API 见第 10 节 |
| 逐步加入 | 工坊诊断、用量追踪与性能报告。通用低层指令流仅作为内部优化候选 |
| 暂缓 | 新通用合成树、任意跨包对象处理链、真正共享深度的 3D、AI 感知、逐步状态模拟 |

如未来确需让一个包生成的碎片成为另一包能逐个选择、继续变形并分支复用的新对象，再单独评估场景模型。当前的属性冲突、文字 UV、轮廓和连续变形均可先在 v2 边界内解决。

**历史资料**　[原路线图](mkfx-sdk-roadmap.md)、[早期接口草案](mkfx-sdk-v3-design.md)、[原 v3 方案与验收样例](mkfx-sdk-v3-plan.md)、[原工作量估算](mkfx-sdk-v3-estimate.md)只供查阅。当时的切换要求、阶段编号、排期和封板条件均已撤销。现有接口和行为以可运行的 v2 与测试为准。

<a id="checks"></a>

## 14. 每个增强模块的交付检查

- **兼容与准入**　保留旧导出、旧调用方与原调用语义。新增能力按目标、阶段和资源显式声明，例如 `geometry.outline`、`cluster.opacity`、`geometry.deformer`、`material.localUV`。这些名称尚未注册。当前[包选择器](../../backend/src/MakoKaraGenerator.Core/Effects/EffectPackageProfiles.cs)只识别 SDK 2.0.x。引入新次版本时显式更新支持表、编译器、宿主、真实 Worker、DevKit 和快照，不直接放宽整个主版本。
- **能力与资源**　覆盖启用实例和样式、模板等源材质引用。缺失必需能力时明确拒绝，可选能力只走已验证的替代分支。保留纯度分析、帧句柄生命周期、资源预算和 Worker 隔离。失败或取消不发布半帧。
- **持久化与协议**　仅在实际改变持久化结构时递增工程 Schema 并保持严格检查。涉及 HTTP 合同时同步工具、冻结文件和前端协议，运行冻结与漂移检查。产品版本按发布流程单独决定。
- **回归与性能**　复用[文字分区](../../backend/tests/MakoKaraGenerator.Rendering.Tests/V2TextPartitionTests.cs)、[层序](../../backend/tests/MakoKaraGenerator.Rendering.Tests/TransformZOrderRenderingTests.cs)、[扫字羽化](../../backend/tests/MakoKaraGenerator.Rendering.Tests/WipeFeatherRenderingTests.cs)、[退场副本](../../backend/tests/MakoKaraGenerator.Rendering.Tests/V2ExitPackageTests.cs)、[Warp 像素](../../backend/tests/MakoKaraGenerator.Rendering.Tests/WarpPixelRenderingTests.cs)和[粒子边界](../../backend/tests/MakoKaraGenerator.Rendering.Tests/V2ParticleBoundaryTests.Sampling.cs)基线。按模块检查普通与透明输出、冷启动、重复、倒序、取消重试、分段导出及不同分辨率。记录采样次数、峰值表面、帧耗时和设备条件，区分通过与跳过。
- **组合镜头**　同一行挂独立入场、金属扫字与退场包。先验证错峰、局部 UV、注音和粒子锚点。具备替换能力后，再验证 10.000 s 开始碎散、10.800 s 隐藏、延寿 400 ms 的镜头。直接跳到 10.950 s 应得到 950 ms 的碎散年龄，材质取当前时刻，11.200 s 旧副本消失。新句与老句不争用同一装载身份。
