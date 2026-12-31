# MKFX SDK v2 实现地图

**适用基线**　SDK 2.10.0，包格式 3。本文面向维护者，记录已接通的行为和扩展边界。编写效果包请查[脚本 SDK v2 API 参考](../style-reference/README.md)，公开类型以 [Scripting.Abstractions](../../backend/src/MakoKaraGenerator.Scripting.Abstractions)、[原始签名](../../backend/tests/MakoKaraGenerator.Scripting.Tests/Snapshots/sdk-v2-public-surface.txt)和[兼容扩展签名](../../backend/tests/MakoKaraGenerator.Scripting.Tests/Snapshots/sdk-v2-public-surface.additions.txt)交叉核对。

判断一项能力是否可用，需要沿着清单读取、编译、Worker 准入、脚本写入、帧合成、后端执行和像素测试逐层确认。例如图文件允许表达多种坐标空间，当前执行器只接受画布空间。

### 同一次版本内如何声明最低 API

包格式 3 继续接受 SDK 2.10.x 的各补丁。依赖首批[公开增量](../../backend/tests/MakoKaraGenerator.Scripting.Tests/Snapshots/sdk-v2-public-surface.additions.txt)的源码在清单顶层 `requires` 加入 `sdk.api.2.10.r1`。例如 `BeatClock` 和 `SectionMap<T>` 本身无需绘图权限，但会依赖新版引用程序集。原版包保留旧清单、修订与回退分支。宿主不追溯拒绝已经发布且缺少此标记的 2.10 包。

API 修订只约束包准入，不能放入输出的 `requires` 或借助 `optionalRequires` 获得权限。实际写入仍需原有的能力和输出声明。市场透传顶层要求，App 预检后仍以归档内容为准。旧宿主会在读包时拒绝未知必需项，Worker 握手也会核对完整能力集合。后续新增修订时保留旧标记，更新 DevKit 检查与市场说明，分别验证旧包、新包和未知修订。

## 1. 从安装包到输出帧

```text
.mkfx / 作者目录 → 校验完整文件集 → 包修订 → 工程实例或源材质引用
                                              ↓
工程快照 + 固定分析输入 + 编译产物 → Worker 核对部署身份与资源
                                              ↓
             可选 ConfigureTypography → 冻结 Token 排版声明
                                              ↓
                       固定源索引 → Declare → 准备数据与粒子计划
                                              ↓
目标歌曲时刻 → 基础整形与展示 → Evaluate → 合并文字写入
                                              ↓
                              最终几何 → 粒子出生锚点 → EvaluateVisuals
                                              ↓
              PreparedRenderFrame → 文字绘制、材质、图、组与画布合成
                                              ↓
                                  预览 / 验证 / 导出
```

上图是数据依赖。纯图、源材质可以跳过 C# 生命周期。粒子需要历史时刻的文字时，会回到文字求值阶段。画布图元的提交时机与它最终画在文字前后是两件事。

| 想追踪的问题 | 首先阅读 | 继续追踪 |
| --- | --- | --- |
| 归档为什么被拒绝 | [EffectPackageTransfer](../../backend/src/MakoKaraGenerator.Application/EffectPackageTransfer.cs) | [文件闭包](../../backend/src/MakoKaraGenerator.Core/Effects/EffectPackageContents.cs)、[不可变目录](../../backend/src/MakoKaraGenerator.Core/Persistence/EffectPackageStorage.cs) |
| 工程引用了哪一版包 | [ProjectEffectsJson](../../backend/src/MakoKaraGenerator.Core/Effects/ProjectEffectsJson.cs) | [工程效果](../../backend/src/MakoKaraGenerator.Core/Effects/ProjectEffects.cs)、[运行输入指纹](../../backend/src/MakoKaraGenerator.Rendering.Abstractions/ProjectRuntimeEffectInputs.cs) |
| 作者草稿、导入与前端参数 | [作者协调器](../../backend/src/MakoKaraGenerator.Backend.Hosting/Authoring/AuthorWorkflowCoordinator.cs)、[包端点](../../backend/src/MakoKaraGenerator.Backend.Server/ServerEndpoints.EffectPackages.cs) | [包协议](../../frontend/src/protocol/effect-packages.ts)、[样式库](../../frontend/src/editor/library)、[冻结 HTTP 合同](../../backend/web) |
| 编译成功却无法预览 | [宿主准备输入](../../backend/src/MakoKaraGenerator.Backend.Hosting/WorkerProcessProxy.Scripts.cs) | [Worker 读取](../../backend/src/MakoKaraGenerator.Backend.Worker/WorkerScriptInputs.cs)、[设备要求](../../backend/src/MakoKaraGenerator.Rendering.Abstractions/ScriptBackendRequirement.cs) |
| 动画、粒子或颜色不符 | [帧会话](../../backend/src/MakoKaraGenerator.Scripting/Execution/FrameSession.cs) | [帧宿主](../../backend/src/MakoKaraGenerator.Scripting/Execution/FrameEffectHost.cs)、[Skia 渲染管线](../../backend/src/MakoKaraGenerator.Rendering.Skia/SkiaRenderPipeline.cs) |

## 2. 身份、能力与编译边界

### 多种版本各管一层

| 身份 | 当前含义 |
| --- | --- |
| `packageId`、包自身 `version`、`revision` | 包名和作者版本用于识别，工程按包 ID 与内容修订固定实际字节。工程实例还保存导出、参数、种子、绑定、订阅、图层等信息 |
| `packageVersion = 3` | 归档清单格式。现有大量 v2 包已经使用数字 3 |
| `sdkVersion = 2.10.x` | [Core 的选择器](../../backend/src/MakoKaraGenerator.Core/Effects/EffectPackageProfiles.cs)检查规范版本及主次版本。Worker 仅上报 2.10，补丁号不影响能力。保留现有 2.10.x 清单，其他次版本在编译前被拒绝 |
| `skia-ganesh-3.119.4-v2` | 包的执行 profile。启用效果实例或引用运行时源材质要求 Vulkan，闲置包本身不触发此设备要求 |
| `skia-raster-3.119.4-v1` | [包内 shader 程序格式](../../backend/src/MakoKaraGenerator.Core/Effects/ShaderProgramDefinition.cs)，由独立的编译与反射逻辑校验。名称不代表 SDK v2 可以回落 CPU |
| 工程、HTTP、Worker、编译缓存 | [工程 Schema](../../backend/src/MakoKaraGenerator.Core/Projects/Project.cs) 43 支持手动设置 Token 字体与字号。HTTP 合同、Worker 能力、编译规则和产物格式各自演进，与产品版本独立 |

### 三种导出与两类引用

1. `controller` 以 C# 入口执行，可写变换、外观、材质参数、图绑定，亦可声明粒子及晚期图元。
2. `graph` 直接引用图，由宿主按字族、行、组或文字标记执行。`material` 绑定填充或描边区域，声明覆盖方式和基础外观 fallback。二者可只用 JSON 与 SkSL。
3. 工程既可以启用实例，也能从样式、歌词和预设引用包材质。排查时要核对[两类运行时引用的并集](../../backend/src/MakoKaraGenerator.Scripting/Compilation/CompiledProjectEffects.cs)，不能只遍历实例。

`requires` 声明能力，`outputs` 约束输出目标与种类，实例绑定限制可写对象，源订阅限定相关时间线查询。读到目录对象并不自动获得写权限。晚期绘制还要验证准备声明、输出 ID、图元类型、图层与资源所有权。当前可执行导出的 `dependsOn` 使用空数组，图内部另有自己的有向无环依赖。

### 从 C# 到 Worker

- [脚本编译器](../../backend/src/MakoKaraGenerator.Scripting.Compiler/README.md)将源文件与入口、编译选项、引用与 SDK 字节身份、规则版本纳入编译键。参数或种子变化可以复用编译产物，帧准备数据仍须按固定输入重新判定。
- [纯度分析器](../../backend/src/MakoKaraGenerator.Scripting.Compiler/ScriptV2PurityAnalyzer.cs)检查受支持的调用、可变状态、准备数据和阶段句柄逃逸，并提示逐帧分配。它不能证明任意程序终止，也不能取代进程和资源隔离。
- 宿主固定源码、资源与产物，Worker 通过 [ScriptPreparedInput](../../backend/src/MakoKaraGenerator.Scripting/Compilation/ScriptPreparedInput.cs) 和固定产物提供器核对身份。失配应明确失败，不能依靠 Worker 临时重编译纠正。
- [宿主准入](../../backend/src/MakoKaraGenerator.Backend.Hosting/WorkerPackageProfileAdmission.cs)与 [Worker 上报](../../backend/src/MakoKaraGenerator.Backend.Worker/WorkerPackageProfiles.cs)核对唯一的 2.10 身份与完整能力集合。准备输入收集快照内包的 profile，实际 C# 编译按启用实例和源材质筛选。2.1 起可用 `optionalRequires` 声明静态回退。2.2 在 2.1 基础上加入 `cluster.opacity`、`line.opacity` 和 `timeline.events.v2`。

## 3. 一次求值里作者能读写什么

| 阶段 | 输入与输出 | 不能跨越的边界 |
| --- | --- | --- |
| [ConfigureTypography](../../backend/src/MakoKaraGenerator.Scripting.Abstractions/V2/Typography.cs) | 在绑定范围内按源歌词 Token 声明字体和字号。静态声明按属性叠加到已解析的工程样式，参与基础整形及扫字 | 只读固定源 Token、参数和种子。不能查询帧或布局。渲染投影不会改写工程 |
| [Declare](../../backend/src/MakoKaraGenerator.Scripting.Abstractions/V2/PureEffect.cs) | 固定歌词、场景、参数、音频、媒体查询目录、资源、种子、时间线和源索引。返回只读 `PreparedEffect`，可含粒子计划、几何采样策略和画布声明 | 媒体目录只解析查询身份。帧服务和 writer 不得放入准备记录。固定输入变化、重载或失败后重建会再次调用 |
| [Evaluate](../../backend/src/MakoKaraGenerator.Scripting.Abstractions/V2/TextFrame.cs) | 整数微秒时刻、演唱与展示、基础几何、基线样式、行装载与退场副本。通过 [TextOutput](../../backend/src/MakoKaraGenerator.Scripting.Abstractions/V2/TextOutput.cs) 提交有序写入 | 各实例读取基础数据，不能将前一实例的未完成写入当作输入。历史锚点补算可能再次调用 |
| [宿主合成](../../backend/src/MakoKaraGenerator.Scripting/Execution/FrameEffectHost.Pure.cs) | 按目标合成变换、样式、Warp、图和材质槽。生成 [PreparedRenderFrame](../../backend/src/MakoKaraGenerator.Rendering.Abstractions/PreparedRenderFrame.cs) 并校验真实整形分区 | 后写覆盖不会抵消已有写入消耗。材质 uniform 还需匹配整帧最终材质身份 |
| [粒子求解](../../backend/src/MakoKaraGenerator.Scripting/Execution/FrameEffectHost.V2Particles.cs) | 读取出生窗、核算数量、解析出生时最终锚点，再求存活状态与拖尾 | 出生窗可含已死亡粒子。文字消失不会直接删掉仍存活的粒子 |
| [EvaluateVisuals](../../backend/src/MakoKaraGenerator.Scripting.Abstractions/V2/VisualFrame.cs) | 最终文字几何、本实例粒子、固定音频和本次媒体服务。经 [VisualOutput](../../backend/src/MakoKaraGenerator.Scripting.Abstractions/V2/VisualOutput.cs) 提交批次 | 不能回写文字。手动画布输出每个 ID 每次最多一个完整批次，批次内保序，旧接口保留文字前后两层。动态批次支持组内、行内、描边与填充之间等八个插入点 |

歌曲时间以 `long` 微秒表示，一般时间范围为左闭右开。粒子出生查询使用两端包含的闭窗。源行或词元身份可对应多次装载，定位可写目标要保留 `BindingId`。注音和基础字共用字族，独立寻址时还要保留字簇的真实绘制单元及 `RubyId`。

### 从输入到像素的分档能力

- [SDK 2.3](../style-reference/guide-glyph-outline-and-sweep.md) 从实际整形结果提取轮廓与分段扫字交点。脚本可保留不可变路径，查询句柄仅供当次求值使用。
- [SDK 2.4](../style-reference/guide-local-textures-and-uniforms.md) 在声明期固定图、材质和参数槽。绑定句柄属于当前求值，纹理槽使用包内资源。SkSL 在编译前展开内建模块，按实际引用注入输入并保留源文件行映射。
- [SDK 2.5](../style-reference/guide-deformation-and-drawing.md) 将可组合的解析变形加入文字投影，按实际输出密度细分。最终几何可供晚期绘制查询，批次沿实际行与组的绘制顺序插入。
- [SDK 2.6](../style-reference/guide-material-layers-and-lighting.md) 将覆盖、颜色和原始数据区分计费。字形距离场按需生成，临时层归属脚本实例，不改变工程持久化样式。
- [SDK 2.7](../style-reference/guide-audio-reactive-particles.md) 主音轨按授权启动真实 Worker。KAS2 块写入版本化只读轨，绑定运行时摘要。每跳写 1025 个单侧幅值、RMS、峰值与首样本。节拍与预烘信号按声明在固定轨上建立。图资源按设备和帧共享。几何粒子和附着沿用文字锚点补算预算。
- [SDK 2.8](../style-reference/guide-projection-and-afterimages.md) 相机域内稳定排序，复用着色文字，以显式硬切和装载身份约束历史几何。
- [SDK 2.9](../style-reference/guide-text-replacement-and-shutter.md) 按装载和真实绘制单元仲裁文字接管。工程 Schema 39 与 HTTP 1.77.0 同步快门配置，全帧在线性预乘 RGBA16F 中累积。
- [SDK 2.10](../style-reference/guide-padded-fragments.md) 新增 `Mesh.FragmentsPadded`。无留边时将墨迹框传入前两个参数。包准入先于编译，次版本参与编译缓存键。Worker 需要显式上报 2.10 和完整能力表。
- [SDK 2.10 字体扩展](../style-reference/guide-token-typography.md) 按包级 `requires` 授予 `token.typography`、`typography.read` 和 `cluster.font`。两种写入还须检查输出目标。既有可选声明继续走回退分支。静态整形决定字号、字位和扫字路径。[动态字形替换](../../backend/src/MakoKaraGenerator.Rendering.Skia/SkiaSceneGeometry.ClusterFonts.cs)只改变本帧绘制和相应墨迹。晚期通过 `VisualFrame.TryGetDrawnOutline` 读取实际字形，原有轮廓查询仍读取静态结果。
- [自定义字面](../style-reference/guide-custom-glyphs.md)由 `cluster.glyph` 控制，带装饰时追加 `cluster.glyphLayers`。[字簇两态填充和描边](../style-reference/guide-cluster-style.md)使用 `cluster.style`。这些写入在 `StyleModulation/cluster` 单独准入，原有透明度和字族授权范围保持不变。字形使用帧内绘制副本，字身进入材质与原始覆盖，前后层独立参与最终颜色合成。
- [包内字面资源](../style-reference/guide-glyph-resources.md)按固定包修订、角色、路径和字体集合索引定位。`resources.fontHandle` 与 `resources.glyphSet` 采用显式必需声明。图集描述存于包内，工程 Schema 与 HTTP 协议不变。
- [扫字与附着](../style-reference/guide-sweep-attachment.md)在晚期取得当前实例和阶段的扫字场。`sweep.mask` 与 `visuals.attachment` 复用图元预算和输出边界。[字簇文本、笔画和时间工具](../style-reference/guide-glyph-helpers.md)只做查询与确定性计算。旧包将新能力列入可选项时保持先前回退行为。

### SDK 2.2 的索引与生命周期

- `TextLineLoad.RevealTimeUs` 保留真实装载起点，冻结的退场副本沿用同一时刻。旧五参数构造和没有真实装载的编辑试样使用零。每个采样时刻共享[几何表](../../backend/src/MakoKaraGenerator.Scripting.Abstractions/V2/TextGeometryIndex.cs)。`TextFrame.Geometry` 保留原数组签名，`GeometryIndex` 和 `Text` 提供按调用限定的查询视图。[选择器](../../backend/src/MakoKaraGenerator.Scripting.Abstractions/V2/TextSelector.cs)按真实整形单元筛选，不能绕过目标权限。
- [事件索引](../../backend/src/MakoKaraGenerator.Scripting.Abstractions/V2/FrameEventIndex.cs)基于已裁剪的源订阅，复用原时间线并补入有定时的注音分段。装载事件按装载标识区分，真实演唱按源身份区分，播放头变化来自光标后继关系。文字与晚期阶段的 [Events](../../backend/src/MakoKaraGenerator.Scripting.Abstractions/V2/FrameEvents.cs) 默认以当前帧为基准，前查含当前微秒，后查严格晚于当前微秒。区间查询左闭右开。
- 动画标准库只使用显式参数、种子或确定性随机流。作者通过 `Animation`、`Window` 和 `Stagger` 自行安排过渡，布局层只给出装载与隐藏时刻。

**纯求值不等于当前会话可并发调用。** `FrameSession` 用信号量串行准备帧，失败后可重载。稳定的目标时间求值有利于分段渲染，不能据此推断脚本实例、原生图形对象或帧服务可并发复用。

## 4. 文字、网格、播放头与粒子

| 目标 | 可直接写入的主要内容 |
| --- | --- |
| 字族 | 仿射、Warp、解析变形、透明度、两态外观、扫字、图、材质参数，覆盖基础字与注音 |
| 基础字 | 仿射、Warp、解析变形、透明度、两态外观、扫字、材质参数，注音保留父族语义 |
| 字簇 | 仿射、Warp、解析变形 和透明度。共享字形需检查 `CanTransformIndependently`，按真实整形单元处理 |
| 行 | 仿射、图和装载透明度。退场由装载与副本机制提供时间和几何，动画交由效果实现 |
| 组 | 仿射、隔离合成透明度、组图，受父树和写范围约束 |
| 文字标记 | 仿射、Warp、解析变形、外观、扫字、图、材质参数 |

- `MultiplyOpacity` 对同一目标的多个写入累乘。行因子覆盖该装载的基础字与注音，字簇因子只影响指定单元。阴影和共享辉光按贡献加权，零透明单元不能在邻字光晕中挖洞。材质先按原始区域校验，再应用加权覆盖。临时辉光仍用字族、基础字或文字标记的 `AddGlow`。
- [仿射](../../backend/src/MakoKaraGenerator.Scripting.Abstractions/V2/TextOutput.cs)先写 A 再写 B 得到 B × A。[Warp](../../backend/src/MakoKaraGenerator.Scripting.Abstractions/V2/TextOutput.Warp.cs)为同层整体替换，`null` 显式清除，同层依次执行网格、按序追加的解析变形和仿射。基础字簇经 Cluster → Base → Family，注音字簇经 Cluster → Family，再进入行与组。
- [GridWarp](../../backend/src/MakoKaraGenerator.Scripting.Abstractions/GridWarp.cs)每轴 1 至 32 格，每格固定对角线，三角形正向且非退化，边界简单。源域需覆盖墨迹、外扩效果及子变换。它适合可连续追踪的二维变形，无法描述任意折叠和深度遮挡。
- [几何映射](../../backend/src/MakoKaraGenerator.Scripting.Abstractions/TextGeometryMapping.cs)区分点和局部向量。[矩形投影](../../backend/src/MakoKaraGenerator.Scripting.Abstractions/TextGeometryMapping.Mesh.cs)处理分片三角形。[Skia Warp](../../backend/src/MakoKaraGenerator.Rendering.Skia/SkiaTextWarpRenderer.cs)先光栅化源层，再用带纹理坐标的 `SKVertices` 绘制。最大局部缩放会影响整张源表面的采样密度。
- [播放头](../../backend/src/MakoKaraGenerator.Scripting.Abstractions/PlaybackGeometry.cs)基于整形后的演唱进度路径。最终锚点按文字映射计算，颜色图内部的任意像素偏移不会反向更新这些锚点。
- [粒子调度](../../backend/src/MakoKaraGenerator.Scripting/Particles/V2)支持连续发射、桥接和事件爆发。[最终锚点](../../backend/src/MakoKaraGenerator.Scripting/Execution/FrameEffectHost.V2Anchors.cs)默认精确补算出生时刻的文字，复用已加载实例和准备数据，不递归执行晚期阶段。声明连续区间且相关条件均满足时可在 120 Hz 语义网格上插值，不跨不连续边界。缓存只影响工作量。

## 5. 图与材质如何落到像素

[图编译器](../../backend/src/MakoKaraGenerator.Core/Effects/ImageGraphCompiler.cs)校验引用、类型、边界、参数、依赖和预算。[SkSL 编译器](../../backend/src/MakoKaraGenerator.Rendering.Skia/Effects/CompiledRuntimeShader.cs)创建 `SKRuntimeEffect` 并验证原生 uniform 与 child 声明。运行时输入包括目标颜色、字形／描边／已唱／目标区域覆盖、背景媒体、工程底色、已有下层合成与包图片。

| 看起来可以做什么 | 实际运行边界 |
| --- | --- |
| 在 token、line、node 空间执行图 | 图与材质在存在对应目标及授权时可以取局部坐标。颜色表面仍在画布采样，[坐标绑定](../../backend/src/MakoKaraGenerator.Rendering.Skia/SkiaRenderPipeline.LocalMapping.cs)使用仿射逆矩阵或源顶点插值。[实测](../../backend/tests/MakoKaraGenerator.Rendering.Tests/LocalMappingTests.cs)覆盖变形链和不同输出密度 |
| 用图变换同时移动文字和播放头 | [直接图准入](../../backend/src/MakoKaraGenerator.Scripting/Compilation/DirectGraphEffectValidation.cs)与[场景预检](../../backend/src/MakoKaraGenerator.Rendering.Skia/Effects/CompiledImageGraph.ScenePreflight.cs)要求 `ColorOnly`。要同步锚点应写文字几何 |
| 任意高精度中间数据 | Color 使用线性预乘 RGBA16F。Coverage 与 Distance、Scalar、Vector2、Normal 走原始采样。支持的格式及 [20 个内置节点](../style-reference/guide-material-layers-and-lighting.md)受通道、分辨率、采样和预算约束 |
| 动态自由路径和任意网格 | DrawPaths 保留 SVG 资源。DrawPath、DrawMesh2D、DrawRibbon、DrawPolyline 和 DrawInstances 按声明的顶点限额、资源与插入点验证。网格下标使用 16 位无符号整数 |

有活动背景依赖的图在透明输出中走原图旁路，材质用声明的 fallback，即使该背景输入为 optional 也一样。不透明输出缺少必需背景媒体时同样旁路或回退，可选背景媒体可用工程底色。判断依赖时要考虑实际枚举选择。验证应同时检查预乘颜色、覆盖、合成顺序和诊断。

<a id="glow-boundaries"></a>

### 5.1 辉光跳变的历史基线

以下测量记录 SDK 2.1 之前的行为。自 2.1 起，渲染计划合并共享轮廓，作者可以用 `AddGlow`、`CrossFadeGlow` 叠加临时光，或通过 `GlowSlot` 指定合并范围。`SetGlow` 仍保留覆盖语义。

补测基线为 App `5eb7baca` 和 [OfficialMkfxSamples @ f11e824 的「折光记忆」](https://github.com/Zydr114/MakoKaraGenerator-OfficialMkfxSamples/tree/f11e8247c13911fce39b480d2c0f631e6e2707ae/packages/PossibleWorldTransition/package)（`makokara.official.possible-world-transition`）。同一镜头能分离出两种原因。先查准备帧里谁提供辉光，再查哪些轮廓一起接受模糊。

**样式覆盖**　[控制器](https://github.com/Zydr114/MakoKaraGenerator-OfficialMkfxSamples/blob/f11e8247c13911fce39b480d2c0f631e6e2707ae/packages/PossibleWorldTransition/package/src/PossibleWorldTransition.cs#L215-L318) 在词元入场进度 `u < 0.96` 时调用 `SetGlow(WithRuby, Both, ...)`。[TextOutput](../../backend/src/MakoKaraGenerator.Scripting.Abstractions/V2/TextOutput.cs) 展开两态，[宿主](../../backend/src/MakoKaraGenerator.Scripting/Execution/FrameEffectHost.Pure.cs) 生成写入，[StyleUpdate.Then / Apply](../../backend/src/MakoKaraGenerator.Scripting.Abstractions/StyleUpdate.cs) 对每态的单一辉光字段做后写覆盖。即使包内强度趋近零，基础辉光也不会逐渐显现。停写的那一帧才重新露出原值。退场则在 `rawU > 0` 的第一档写入强度为零的辉光。显式清空、零强度覆盖、未写是三个不同操作。

**分批改变蒙版**　`5eb7baca` 在[变化字族](../../backend/src/MakoKaraGenerator.Rendering.Skia/SkiaRenderPipeline.FamilyTransforms.cs)和[字簇分区](../../backend/src/MakoKaraGenerator.Rendering.Skia/SkiaRenderPipeline.TextPartitions.cs)中保留阅读序并按部件绘制，防止邻字阴影压住填充，见[层序测试](../../backend/tests/MakoKaraGenerator.Rendering.Tests/TransformZOrderRenderingTests.cs)。但[整行入口](../../backend/src/MakoKaraGenerator.Rendering.Skia/SkiaRenderPipeline.cs)可以一次传入整个轮廓，分区路径则可能按连续区间、词元或字簇多次调用 [DrawLineGlow](../../backend/src/MakoKaraGenerator.Rendering.Skia/SkiaOverlayRenderer.Glow.cs)。每次都单独扩张、模糊、扣除内部，再将结果叠到画布。两字光晕相交时，这与先合并轮廓再处理一次的结果不同。仅保持 Z 序或剔除精确恒等矩阵都不能保证连续。

**复测方法**　Linux x64、.NET SDK 10.0.116、Skia CPU、640 × 360 透明帧、30 fps，直接按微秒求值。默认工程布局，行 `MM` 显示于 [0, 4 s)，单词元演唱于 [1, 3 s)，双词元在 2 s 处分开。DejaVu Sans 110 px，白色两态、无描边阴影，基础辉光为不透明蓝色、模糊 14 px、扩张 6 px，另测关闭辉光。使用原包默认参数和种子 31，单词元及居中双词元均无延迟、无压缩。

通过 `CompiledProjectEffects.CompileAsync`（含 SVG 校验）与 `PrepareAsync` 读取样式、变换、图绑定。使用[测试辅助方法 Parent](../../backend/tests/MakoKaraGenerator.Rendering.Tests/BaseMaterialPackageFixture.cs) 去掉晚期装饰，按行捕获全画布 `SceneColorPart.BaseGlow`。下表为该部件的 8 位 Alpha 绝对差，未计入后续折光、粒子和背景。读数用于定位原因，不能作为跨设备容差。

| 相邻采样时刻（µs） | 观测 | 最大差 / 差值大于 2 的像素数 |
| --- | --- | --- |
| 406824 → 406825 | 单词元折光图绑定从 1 变 0，辉光仍为同一档。图条件为 `(1−u)³ > 0.015` | 只检查绑定，未测图的像素差 |
| 518399 → 518400 | 单词元停止写辉光。包内第 31/32 档不透明度约 0.0682，下一微秒恢复基础蓝光，图已撤销，变换仍在 | 224 / 27798。关闭基础辉光后为 14 / 4212 |
| 539997 → 539998 | 双词元的变换记录从 2 变 0，样式与图写入均为空，分批回到整行 | 35 / 4558。单词元为 0 / 0 |
| 3999999 → 4000000 → 4000001 | 单词元进入副本时保持原值，随后写入零强度辉光，同时开始绑定退场图 | 前一步 0 / 0，后一步 226 / 27799 |

**无包对照**　在 500000 µs 直接构造空准备帧，仅用 `WithTextPartitions` 给单词元首字簇加恒等矩阵或水平平移 0.00001 px。两种输入相对无变换的辉光部件差异均为 35 / 4558，透明整帧差异均为 35 / 2900，关闭基础辉光后均归零。脚本归并会剔除精确恒等矩阵，此处直接注入用于隔离后端，微小非零变换和双词元实包覆盖正常可达路径。表中的 539998 µs 取决于本例浮点运算，不能写成动画结束规则。

## 6. 音频与媒体固定输入

| 路径 | 已提供的能力 | 使用限制 |
| --- | --- | --- |
| [音频分析](../../backend/src/MakoKaraGenerator.Media/AudioFeatureBuilder.cs) → [规范存储](../../backend/src/MakoKaraGenerator.Core/Persistence/AudioAnalysisJson.cs) → [工程投影](../../backend/src/MakoKaraGenerator.Scripting/Projection/ProjectAudioProjection.cs) → [AudioFeatures](../../backend/src/MakoKaraGenerator.Scripting.Abstractions/AudioFeatures.cs) | 48 kHz 单声道、20 ms 步长，20 至 200 Hz 低频包络、全频能量上升、峰间隔估计。公开 BassLevel、Pulse、可空 BeatPhase、BeatConfidence | `GetAt` 持有左侧真实点，`GetRange` 返回区间内真实点。未分析、失败、无音频、越界和有效静音语义不同。无公开频谱、分轨或音高轨 |
| [媒体轨布局](../../backend/src/MakoKaraGenerator.Core/Media/MediaTrackLayoutV1.cs) → [构建](../../backend/src/MakoKaraGenerator.Media/MediaFeatureTrackBuilder.cs) → [采样](../../backend/src/MakoKaraGenerator.Media/MediaFeatureSampler.cs) → [脚本服务](../../backend/src/MakoKaraGenerator.Scripting.Abstractions/V2/MediaFeatures.cs) | 每帧 32 × 18 网格、每格 7 个统计矩，分块前缀和。源归一化或画布矩形可查询线性预乘均值、亮度及方差等 | 结果来自网格统计，不能用于逐像素抠像。窗口为 0 时取对应帧，正窗口按过去区间加权。当前最多 4 种窗口，最长 2 秒 |

预览可以固定为 Pending，完整分析就绪后需切换输入代次。正式验证和导出等待完整分析结果再固定状态。透明输出向脚本提供 `NoMedia / TransparentOutput`。背景图像通过 shader 输入进入渲染阶段，脚本矩形查询不会返回原始帧。当前 [MDX 分离](../../backend/src/MakoKaraGenerator.Backend.Hosting/Audio/MultitrackAudioExport.cs)用于多轨音频工作流，不能据此推断脚本已有分轨查询。

## 7. 修改前先选回归样本

SDK 2.10 的回归见[三个效果包同屏与重放](../../backend/tests/MakoKaraGenerator.Rendering.Tests/V22MixedPackageTests.cs)、[透明度与目标权限](../../backend/tests/MakoKaraGenerator.Rendering.Tests/V2TextOpacityPackageTests.cs)和 [Worker 版本准入](../../backend/tests/MakoKaraGenerator.Backend.Hosting.Tests/WorkerPackageProfileAdmissionTests.cs)。

在本地仓库包含提交 `430a6a5c` 且已还原后端测试依赖时，从仓库根目录执行 `python3 backend/tools/check-sdk-210-compat.py`。该检查在临时目录构建原版 SDK，用原版引用编译未经修改的 `WordEmphasis`，并在当前宿主分别执行这份二进制和当前编译器生成的版本，核对声明、求值和变换。生产环境仍按当前部署身份重新生成缓存，不能将旧编译缓存直接复制到新宿主。

| 变更风险 | 最小定位路径 |
| --- | --- |
| 公开接口、分析器或编译键漂移 | [公开 API 快照](../../backend/tests/MakoKaraGenerator.Scripting.Tests/SdkV2PublicSurfaceSnapshotTests.cs)、[纯度](../../backend/tests/MakoKaraGenerator.Scripting.Tests/ScriptV2PurityAnalyzerTests.cs)、[共享编译](../../backend/tests/MakoKaraGenerator.Scripting.Tests/SharedCompilationTests.cs) |
| 同行混排与逐帧字体变化 | [作者示例编译](../../backend/tests/MakoKaraGenerator.Scripting.Tests/TypographyGuideTests.cs)、[歌词混排](../../backend/tests/MakoKaraGenerator.Rendering.Tests/LyricTypographyTests.cs)、[字形替换](../../backend/tests/MakoKaraGenerator.Rendering.Tests/ClusterFontTests.cs)、[整包执行](../../backend/tests/MakoKaraGenerator.Rendering.Tests/V2TypographyPackageTests.cs) |
| 文字切片的描边、阴影与辉光被截断 | [外扩网格与预算](../../backend/tests/MakoKaraGenerator.Scripting.Tests/MeshFragmentsPaddedTests.cs)、[弯曲切片的普通和透明帧](../../backend/tests/MakoKaraGenerator.Rendering.Tests/PaddedTextReplacementTests.cs) |
| 透明输出缺失背景媒体后材质报越界 | [作者输出和宿主回退的覆盖检查](../../backend/tests/MakoKaraGenerator.Rendering.Tests/MaterialCoverageTests.cs)、[多层描边](../../backend/tests/MakoKaraGenerator.Rendering.Tests/MixedEffectPackageTests.ProductionMaterials.cs) |
| Warp 破坏注音、连字、扫字或透明像素 | [Warp 像素](../../backend/tests/MakoKaraGenerator.Rendering.Tests/WarpPixelRenderingTests.cs)、[分区](../../backend/tests/MakoKaraGenerator.Rendering.Tests/V2TextPartitionTests.cs) |
| 随机跳转、历史锚点、粒子预算 | [跳转与音频](../../backend/tests/MakoKaraGenerator.Rendering.Tests/V2RandomAndAudioInputTests.cs)、[锚点](../../backend/tests/MakoKaraGenerator.Rendering.Tests/V2FinalAnchorTests.cs)、[采样边界](../../backend/tests/MakoKaraGenerator.Rendering.Tests/V2ParticleBoundaryTests.Sampling.cs) |
| 背景旁路、图绑定、材质归属 | [媒体样例](../../backend/tests/MakoKaraGenerator.Rendering.Tests/V2MediaSamplePackageTests.cs)、[材质](../../backend/tests/MakoKaraGenerator.Rendering.Tests/V2MaterialUniformPackageTests.cs)、[组图](../../backend/tests/MakoKaraGenerator.Rendering.Tests/V2GroupGraphPackageTests.cs) |
| 宿主与传输变化 | [预览传输](../../backend/tests/MakoKaraGenerator.Backend.Server.Tests/PreviewTransportTests.SdkV2Backend.cs)、[Worker 测试](../../backend/tests/MakoKaraGenerator.Backend.Worker.Tests)、[导出测试](../../backend/tests/MakoKaraGenerator.Export.Tests) |

[随仓库夹具](../../backend/tests/Fixtures/ScriptEffectsV2)用于自动化回归。真实包兼容性还需在独立的官方样例仓库固定归档与修订。[规模与诊断参考](../style-reference/07-limits-and-diagnostics.md#19-规模与诊断参考)列出了各类预算。区分每次写入、同帧累计、准备内存、GPU 峰值和历史查询成本。测试存在不代表已在目标设备执行，GPU 用例须记录设备、驱动和跳过项。

### 多样本像素差异的复现

[冻结快门重放](../../backend/tests/MakoKaraGenerator.Rendering.Tests/FrozenShutterReplayTests.cs)先求值并固定每帧的 8 个子样本，关闭脚本会话后，按不同请求顺序重复绘制。比较对象是编码前的预乘 BGRA 字节。常规 CPU 用例检查重放不会再次求值。外部包压力测试仅在显式提供受信任的归档与字体时执行。

在 `backend/` 目录运行，`KAIRO` 和 `DEVKIT` 分别指向真实包工作区及 DevKit 根目录。

```bash
MAKO_REPLAY_RIDGES="$KAIRO/studios/tide/build/ridges/ridges.mkfx" \
MAKO_REPLAY_FONT="$DEVKIT/src/MkfxCli/Assets/NotoSerifCJK-Regular.ttc.br" \
MAKO_REPLAY_DEVICES=2 dotnet test tests/MakoKaraGenerator.Rendering.Tests -c Release \
  -p:MakoMediaPresentationEnabled=false --filter FullyQualifiedName~FrozenShutterReplayTests \
  --logger 'console;verbosity=detailed'
```

每个设备会话渲染五个时刻的普通和透明输出，各重复 12 遍。首批 10 帧作为基准，两个会话共比较 230 对。任一字节不同即失败。记录包修订、字体、设备、首次差异坐标和样本时刻，保留无快门及无包对照。

在 Linux 的 Radeon 880M 上，SDK 2.10 验证期间曾在相同冻结输入下观察到偶发差异。这条证据已排除该次重放重新执行脚本以及 PNG 编码的影响，具体渲染原因仍待定位。单次全部一致不能证明问题消失。调整 GPU 刷新位置时，同时检查组内重放、与未改基准的像素差异和帧耗时。
