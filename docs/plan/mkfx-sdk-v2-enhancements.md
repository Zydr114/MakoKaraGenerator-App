# MKFX SDK v2 增强与优化计划

**开发进度　P0～P8 已收官，当前 SDK 为 2.10.0。** SDK v2 沿用纯求值模型和 `packageVersion = 3`，仅接受 `2.10.x`。历史批次的兼容目标已由本次准入调整取代，旧包请按[迁移步骤](../style-reference/README.md#migration)更新。SDK 版本、App 产品版本与正式发布分别管理。

**接手开发请先读[P6～P8 交付记录](#p8-closure)。** 第 0 节记录启动增强计划时的历史问题。第 1～12 节含接口设计草图，已交付的名称与行为以 [SDK v2 API 参考](../style-reference/script-sdk-v2.md)、[实现地图](../architecture/mkfx-sdk-v2.md)和[公开接口快照](../../backend/tests/MakoKaraGenerator.Scripting.Tests/Snapshots/sdk-v2-public-surface.txt)为准。

| 想做什么 | 从这里开始 |
|---|---|
| 复核 P6～P8 已完成项与回归用例 | [本轮交付](#p8-closure) · [P5 交接](#handoff) · [批次总览](#delivery) |
| 追溯增强前的 SDK 2.0 问题 | [历史缺口](#gaps) |
| 确认已锁定的版本、线性合成、范围与取舍 | [顶层架构决策](#architecture) · [原 v3 计划的取舍](#scope) |
| 查看 P0–P8 代码落点与验收标准 | [实施顺序与分批细则](#delivery) |
| 按字错峰、沿笔画发射、弯曲或 2.5D 翻转 | [文字与轮廓](#geometry) · [变换与投影](#transforms) · [扫字与时钟](#sweep) |
| 让纹理贴字、让光效平滑退出、连续调参 | [UV 与 Shader 输入](#shader) · [组合与冲突](#composition) · [材质与图](#materials) |
| 画丝带、复用文字、制作音画联动与粒子 | [自由绘制与替换](#visuals) · [音频信号](#audio) · [粒子](#particles) · [自定义素材（已拆出）](#assets) |
| 减少重复代码、制作残影与快门运动模糊 | [作者标准库](#library) · [时间采样与运动模糊](#sampling) |
| 评审兼容性、协议与回归风险 | [交付检查](#checks) |

文中 **库** 表示可复用的纯函数、曲线或 SkSL 模块，**API** 表示公开接口与宿主查询、声明或写入，**渲染** 表示几何、表面、合成或设备实现。需要媒体分析、编译器、工程存储或前端配合的部分在各批次中单独标明。

---

<a id="p8-closure"></a>

## P6～P8 交付记录

| 批次 | 作者参考与复盘 | App 集成分支 |
| --- | --- | --- |
| SDK 2.7.0 | [API](../style-reference/08-api-signature-index.md#2018-sdk-27-新类型及扩展成员) · [潮汐手测](../style-reference/guide-audio-reactive-particles.md) | `feat/sdk-v2-p6` |
| SDK 2.8.0 | [API](../style-reference/08-api-signature-index.md#2019-sdk-28-新类型及扩展成员) · [回澜手测](../style-reference/guide-projection-and-afterimages.md) | `feat/sdk-v2-p7` |
| SDK 2.9.0 | [API](../style-reference/08-api-signature-index.md#2020-sdk-29-新类型及扩展成员) · [碎光与三包镜头](../style-reference/guide-text-replacement-and-shutter.md) | `feat/sdk-v2-p8`，包含前两批和联调修复 |
| SDK 2.10.0 | [API](../style-reference/08-api-signature-index.md#2021-sdk-210-扩展成员) · [留边切片](../style-reference/guide-padded-fragments.md) | `feat/sdk-2.10`，显式指定样式外扩，保留原有坐标语义 |

- 主音轨由 Worker 离线分析，独立二进制轨保存线性单侧频谱和 PCM 统计，覆盖当前 15 分钟媒体上限。Mel 频带、频谱特征和节奏事件由固定谱轨按需计算并在内存中共享。主音轨的视觉输入不随导出静音或音轨矩阵改变。
- 显式切镜和工程边界截断残影与曝光。重装载只隔离相关对象，换句、导出分段和重开会话不额外裁剪曝光。原生透视绘制使用局部线性纹理，未裁剪平面通过角点导数计算密度上界。共享辉光捕获保持流式执行顺序，按深度分配合成位置。
- Schema 39 仅支持当前版本。HTTP 1.77.0 与手写 TypeScript 同步工程设置、撤销和单次导出覆盖。主界面高级控件单独排期。产品版本及包格式保持不变。
- DevKit 使用 `feat/sdk-v2-p6-p8`。示例分支 `feat/sdk-v2-p6-p8-studies` 在 `examples/resonance` 下提供 Tide、Echo、Shards。Shards 的 verify.json 显式开启 180°、8 样本。历史验证使用过 SDK 2.0 样例。当前前奏回归只在内存中迁移测试副本，原清单会被拒绝。
- 回归入口为 `BackendRuntimeSpectrumInputTests`、`P8CompositeShotTests`、`P8CompositeExposureTests`、`ShutterRenderingTests` 与 `ZeroCopyAndTransparentExitRegressionTests`。透明确认使用实际 ProRes 编码和解码后的 alpha。分段验证以独立会话从目标绝对时刻起算，未拼接多个编码文件。
- 在 Linux x64、Radeon 880M（RADV）下，用真实工程的隔离副本叠加六个实例。取 23.100、27.850、29.500、32.100、85.950、166.800、223.100 秒，比较顺播、逆序和乱序。1920×1080 与 960×540、普通与透明各三轮。关闭快门和 180° 八样本各测 84 帧，各有 56 次字节比对通过。1080p 峰值分别为 415,129,912 字节／32 张表面和 435,532,368 字节／47 张表面，沿用 512 MiB 额度。两轮总用时约 77 s 与 186 s，包含编译、会话重建、提取输出及并发回归负载，不能当作稳定帧率。

---

<a id="handoff"></a>

## P5 收官记录与 P6～P8 交接

### 从已验证的代码继续

以下提交是 P5 收官时的定位点。已推送功能分支，交接时尚未合入 `main`。开工先检查工作树、远程分支与提交祖先关系。若此后已合入主线，按仓库分支规则从包含这些改动的最新主线开工。若尚未合入，保留完整 SDK 分支历史，在其上开后续独立分支。若采用 squash 合并，请再核对能力表、快照和回归测试。

| 仓库 | 分支与提交 | 用途 |
|---|---|---|
| App | `feat/sdk-v2-p2-p5` · `0e7c7eb8` | P1～P5 和渲染修复。性能分支已在 `994b34db` 合入 |
| [MkfxDevKit](https://github.com/Zydr114/MakoKaraGenerator-MkfxDevKit/tree/c8f64ffa1952db29fae852bb5e16853d1e95e781) | `feat/sdk-v2-p2-p5` · `c8f64ff` | CLI、作者文档和 `deps/MakoKaraGenerator-App` 子模块，固定到上述 App 代码 |
| 同一 DevKit 仓库的[效果示例](https://github.com/Zydr114/MakoKaraGenerator-MkfxDevKit/tree/4143b79735545c551cdd307fa47c28618fc44387/examples) | `feat/sdk-v2-four-studies` · `4143b79` | `examples/prism` 含熔金与星轨，`examples/studies` 含四包源码、逐字 ASS 与手测说明 |

P2～P5 的实际接口与手测分别见[轮廓](../style-reference/guide-glyph-outline-and-sweep.md)、[局部纹理](../style-reference/guide-local-textures-and-uniforms.md)、[自由绘制](../style-reference/guide-deformation-and-drawing.md)、[浮点图与临时材质](../style-reference/guide-material-layers-and-lighting.md)。P5 已交付浮点表面、字形距离场与法线、实例私有临时层和 20 个图节点。持久化材质栈仍在本计划范围外。

### 验收依据与回归重点

- Mint、Lagoon、Kite、Press 各通过 Vulkan 工坊验证 300 帧，普通与透明各 150 帧。另在同一真实工程逐包单开，各抽查 10 个 1080p 时间点，均无渲染错误，最高中间表面占用约 240 MiB。该值仅描述本次抽样。多包并发、分段导出和不同设备需分别验证。已有部分硬件相关用例跳过，保留通过与跳过的区别。
- Mint 在描线时动态构造路径和参数，仍有 `MKV2008` 分配提示。其余三包已通过严格检查。字体轮廓顺序不保证手写笔顺。
- 换句时 `GlyphCoverage` 表示几何覆盖，退场透明度应取当前可见颜色。复测注音、字孔、前后行重叠与退场副本，检查透明输出是否留色。缩放预览的距离场跳步需对齐实际纹素（`bffb1967`）。
- 逐字临时层按所属成员限制捕获范围（`11d88b32`），保留[预算回归](../../backend/tests/MakoKaraGenerator.Rendering.Tests/V26MaterialLayerRenderingTests.cs)。用默认 512 MiB 预算复测 1080p 长行和重型包叠加，出现 `ImageSurfaceBudgetExceeded` 先核对表面范围、物理格式与释放时机，避免以提高预算掩盖错误。

### 建议开发顺序

P6、P7、P8 的目标 SDK 版本依次为 `2.7.0`、`2.8.0`、`2.9.0`，按批次集成和验收。主负责人统一管理能力名、版本准入、跨模块接口、公开快照与 DevKit 指针。各组在接口约定后分开修改实现和测试，避免并行覆写同一份快照或能力表。

1. **先打通 P6 音频链路。** 用短合成信号跑通媒体分析、缓存、真实 Worker、脚本读数和预览。先约定时间原点、窗口步长、幅值单位、事件身份、缓存版本与缺失状态，再并行做离线轨、信号与 GPU 输入、粒子源与附着。节拍发射接入稳定事件 ID。按[音频](#audio)与[粒子](#particles)的条件比较顺播、跳转、倒序及分段导出。
2. **P7 可提前独立验证投影数学。** 分开验证相机与裁剪、只读文字表面、历史几何。集成前统一装载身份、最终坐标与资源预算，联测 P6 粒子锚点、注音和变形后的透视 UV。历史查询不得递归触发整帧渲染。切镜和重装载后不应串影。
3. **P8 在 P7 表面与几何稳定后集成。** 先验证本体接管仲裁、恒等切片和漏交拒帧，再做线性快门累积、边界归一化及导出设置。同步工程 Schema 和 HTTP 合同，最后执行[贯穿组合镜头](#checks)的跳转验收。
4. **每批交付**按[第 14 节](#checks)验证兼容与资源约束。同步 App 能力表、宿主和真实 Worker、编译器及公开接口快照。补齐本批 API 清单、手测时刻和可复现示例。App 提交后再更新 DevKit 独立分支的子模块、CLI 校验和作者文档，核对 `scripts/sync-sdk-docs.py` 的同步范围，运行 DevKit 测试。保留测试条件、跳过项和提交号。

---

<a id="gaps"></a>

## 0. SDK 2.0 初始缺口（历史记录）

SDK v2 已经具备可靠的工程基础：`Declare → Evaluate → EvaluateVisuals` 纯求值生命周期、稳定身份（`BindingId` / `DrawUnitId` / `RubyId`）、整数微秒时钟、Roslyn 纯度分析、Worker 进程隔离、确定性随机与精确出生锚点补算。下表记录 `2.0.x` 时期的八类缺口。请按[批次总览](#delivery)判断哪些部分仍待开发。

| 维度 | 增强前的缺口 | 源码锚点 |
|---|---|---|
| **准入与演进锁死** | 清单准入硬编码只接受 `major == 2 && minor == 0`；能力声明仅有全量必需 `requires`，缺少可选能力与静态校验的 fallback 分支；Shader 固定 `uniform-abi-v1` | [EffectPackageProfiles.cs](../../backend/src/MakoKaraGenerator.Core/Effects/EffectPackageProfiles.cs)、[WorkerPackageProfileAdmission.cs](../../backend/src/MakoKaraGenerator.Backend.Hosting/WorkerPackageProfileAdmission.cs)、[WorkerPackageProfiles.cs](../../backend/src/MakoKaraGenerator.Backend.Worker/WorkerPackageProfiles.cs)、[CompiledRuntimeShader.cs](../../backend/src/MakoKaraGenerator.Rendering.Skia/Effects/CompiledRuntimeShader.cs) |
| **渲染路径分裂 & 跳变** | `ObjectPlan` 只覆盖带图/材质/组合导出的对象；普通行、字族变换、字簇分区与 Warp 各自执行。字簇触发分区即拆分 `DrawLineGlow` 多次调用，导致邻字光晕相交处跳变；且合成写死在 `Bgra8888 + sRGB` 下，无法承接物理线性混光、超白发光与线性快门累积 | [SkiaRenderPipeline.ObjectPlan.cs](../../backend/src/MakoKaraGenerator.Rendering.Skia/SkiaRenderPipeline.ObjectPlan.cs)、[SkiaRenderPipeline.TextPartitions.cs](../../backend/src/MakoKaraGenerator.Rendering.Skia/SkiaRenderPipeline.TextPartitions.cs)、[SkiaOverlayRenderer.Glow.cs](../../backend/src/MakoKaraGenerator.Rendering.Skia/SkiaOverlayRenderer.Glow.cs)、[CompiledImageGraph.Drawing.cs](../../backend/src/MakoKaraGenerator.Rendering.Skia/Effects/CompiledImageGraph.Drawing.cs) |
| **多包单槽覆盖 & 无权重** | `SetGlow / SetShadow / SetFill / SetStrokes / SetWarp` 均为单槽后写覆盖；`BindGraph` 同实例后写替换、跨实例无效果权重与旁路，入退场临时效果被迫在阈值处硬切，且缺少结构化冲突诊断 | [FrameEffectHost.Pure.cs](../../backend/src/MakoKaraGenerator.Scripting/Execution/FrameEffectHost.Pure.cs)、[TextOutput.Graphs.cs](../../backend/src/MakoKaraGenerator.Scripting.Abstractions/V2/TextOutput.Graphs.cs) |
| **目标粒度与索引残缺** | `MultiplyOpacity` 仅支持 `Family / Base / Group`，缺少 `Cluster` 与 `Line`；`TextLineLoad` 缺少 `RevealTimeUs`；`TextFrame.Clusters` 仅为扁平去重集合，缺少按装载/视觉序/父子/墨迹的共享索引与官方 C# 动画标准库 | [TextOutput.cs](../../backend/src/MakoKaraGenerator.Scripting.Abstractions/V2/TextOutput.cs)、[TextFrame.cs](../../backend/src/MakoKaraGenerator.Scripting.Abstractions/V2/TextFrame.cs) |
| **字形与扫字黑盒化** | 排版引擎已掌握 HarfBuzz 整形与真实 glyph ID，但脚本仅得外接框与一维进度路径，无法获取带孔真实轮廓、通用可采样 `Path2` 及扫字前沿与笔画墨迹的真实交集 | [SkiaTextLayoutEngine.cs](../../backend/src/MakoKaraGenerator.Rendering.Skia/SkiaTextLayoutEngine.cs) |
| **图与材质静态瓶颈** | 图执行器仅接受 `Canvas` 空间、缺少 Local/Glyph UV，迫使大量包手写 `fit` 恒等补丁；`BindGraph` 无逐帧连续参数槽（催生 25,088 项查表式 `GraphSteps`）；`SetMaterialUniform` 为纯字符串定位且仅限材质；缺少 SkSL `#include` 标准库、非颜色浮点表面、按需 SDF/法线、临时材质层与高频内置图节点 | [ImageGraphDefinition.cs](../../backend/src/MakoKaraGenerator.Core/Effects/ImageGraphDefinition.cs)、[CompiledImageGraph.cs](../../backend/src/MakoKaraGenerator.Rendering.Skia/Effects/CompiledImageGraph.cs)、[TextOutput.MaterialUniforms.cs](../../backend/src/MakoKaraGenerator.Scripting.Abstractions/V2/TextOutput.MaterialUniforms.cs) |
| **变形、绘制与复用受限** | `SetWarp` 同层覆盖，多网格串联存在多边形剪交爆炸与脆性 `Domain` 约束，不可组合；`VisualOutput` 仅支持点/线/拖尾/图精灵/静态 SVG，缺少动态路径/网格/丝带与细粒度层；无 2.5D 透视、文字表面只读复用、本体替换、历史几何残影与快门运动模糊 | [TextOutput.Warp.cs](../../backend/src/MakoKaraGenerator.Scripting.Abstractions/V2/TextOutput.Warp.cs)、[TextGeometryMapping.Mesh.cs](../../backend/src/MakoKaraGenerator.Scripting.Abstractions/TextGeometryMapping.Mesh.cs)、[VisualOutput.cs](../../backend/src/MakoKaraGenerator.Scripting.Abstractions/V2/VisualOutput.cs) |
| **音频与粒子源偏窄** | 音频离线分析仅产出 20 ms 步长的 4 个标量并写入 JSON，缺少频段/频谱纹理/节拍事件与 `Signal<T>`；粒子发射源仅支持游标/桥接/粗粒度事件爆发，不支持轮廓/字内/扫字墨迹/路径/Mesh/节拍发射与附着跟随 | [AudioFeatureBuilder.cs](../../backend/src/MakoKaraGenerator.Media/AudioFeatureBuilder.cs)、[ParticleSchedule.cs](../../backend/src/MakoKaraGenerator.Scripting.Abstractions/V2/ParticleSchedule.cs) |

---

<a id="architecture"></a>

## 0.1 已敲定的顶层架构决策

以下决策为 P0–P8 全部细化实现的共同约束，不再反复摇摆：

1. **版本与能力演进契约**：`packageVersion` 保持 `3`，不推翻旧包格式，当前开发基线仅接收 `2.10.x`。`sdkVersion` 按能力阶梯升次版本（`2.1`、`2.2`…，发版时可合并相邻批次），配合精确 `requires` 与新增 `optionalRequires`（含静态验证的同包 fallback 分支）；宿主、编译器与 Worker 显式握手各自支持的 `2.x` 上限与能力集合。
2. **P0 彻底收口统一渲染计划并一次切线性 RGBA16F**：将普通行、变化字族、字簇分区、Warp、图、材质与组统一收口到单一内部渲染计划（快路径必须与统一计划像素等价）。内部文字合成与辉光在 P0 即切换至**线性预乘 `RGBA16F`**（接受与旧 `2.0.x` 包在 sRGB 半透明混合上的轻微视觉差异，以换取 P0 辉光混合、P5 超白发光与 P8 线性快门累积一次打通）。调试期像素校验按表面语义区分普通 SDR 与允许超白的线性/发光表面。
3. **图、材质与 Shader 统一槽位和预处理模型**：Graph 与 Material 统一采用“`Declare` 期类型化参数槽 + `Evaluate` 期绑定、连续赋值与权重”（保留旧 `BindGraph` 与 `SetMaterialUniform` 向后兼容）。引入 SkSL 预处理器支持 `#include <mako/*>` 与 `mako.*` 自动输入注入，保留源文件行映射并将模块版本与展开结果纳入编译缓存键。
4. **解析可组合 Deformer（零 GPU 回读）**：`AppendDeformer` 作为解析步骤接入 [TextGeometryMapping](../../backend/src/MakoKaraGenerator.Scripting.Abstractions/TextGeometryMapping.cs)，多包变形在 CPU 侧以复合函数直接求值，渲染时按曲率自适应生成紧凑三角网，避免高密度 `GridWarp` 串联时的逐三角校验与多边形剪交爆炸。`Displace(field)` 限定只接受 CPU 确定性矢量场；像素级贴图位移留在 GPU 图节点中且不反向移动锚点。
5. **全量离线音频二进制轨**：音频分析产出独立标准二进制轨（STFT/Mel、RMS/Peak/Waveform/Flux/Centroid、稳定 ID 的 Beat/Onset），不膨胀工程 JSON；GPU 频谱/时频图纹理与 CPU 共享同一份数据；`Signal<T>` 滤镜链在 `Declare` 期按声明预烘为 O(1) 只读数组，保持 `RenderAt(t)` 随机跳转确定性。
6. **2.5D、文本复用、本体替换与运动模糊全部纳入正式主线**：
   - P7 纳入 2.5D 投影（纯平面走 Skia 4×4 透视，与非线性 Deformer/Mesh 混用时通过细分或透视着色器保障 `1/w` 透视校正 UV）、只读文字表面复用与历史几何残影。
   - P8 纳入本体替换（`RequestReplacement / ReplaceWithMesh`）与工程级快门运动模糊（`MotionBlur`）。
7. **明确的拆出、延后与跨层边界**：
   - **拆出独立产品线**：用户自定义贴图/图集参数（因横跨前端素材面板、工程资产库与 GC，独立于 SDK v2 主线推进）。
   - **明确延后**：工程可持久化多材质栈（样式编辑器多材质层 UI、Schema 与模板继承），本计划仅在 P5 提供脚本实例私有的临时材质层 `AddMaterialLayer`。
   - **后端与协议先行**：工坊冲突诊断与 `MotionBlur` 在本计划内聚焦后端渲染管线、结构化诊断事件、最小工程 Schema 与导出开关，前端高级可视化面板与 UI 控件作为配套任务随批次按需排期。

---

<a id="delivery"></a>

## 实施顺序与分批细则

保留 `Declare → Evaluate → EvaluateVisuals`、`controller / graph / material` 导出、稳定身份和按歌曲时间独立求值。布局继续负责几何排布与显隐。动画时钟、曲线和过渡由效果选择。宿主负责权限、归并、最终映射与绘制。纯图和材质无需增加 C# 入口。

### 首批十项优先能力（P0～P5 回顾）

下表按创作收益和现有问题列出优先项。P0–P8 按实施依赖分批，次版本阶梯可随实际发布节奏合并相邻批次，与产品版本号及日期无绑定。

| 顺位 | 优先项 | 直接检验的结果 |
|---|---|---|
| 1 | 统一绘制计划、线性合成与共享辉光 | 加入恒等变换、只读捕获或改变分批，邻字光晕保持一致，线性混合无发灰 |
| 2 | 临时辉光与效果权重 | 入场光、退场光、折光图分别归零，保留其他包当时的贡献 |
| 3 | 字簇独立透明度 | 同一词元内可隐藏一个字，邻字与独立注音不受误伤 |
| 4 | 真实字形轮廓 | 光点能沿带孔字形循迹，跨轮廓不连线 |
| 5 | Local UV | 字纹随字形运动，环境反射可独立锁定屏幕 |
| 6 | 动态 Graph / Material 参数槽 | 300 个词元连续调参，第 257 个仍能循迹，无进度分档 |
| 7 | 解析可组合 Deformer | 两个包分别贡献波浪和弯曲，播放头与粒子仍贴合，零剪交爆炸 |
| 8 | 扫字场与真实笔画交集 | 扫过 `O` 的中心时，只在上下墨迹段发射 |
| 9 | 动画、几何与 SkSL 标准库 | 不同样包复用错峰、路径和材质函数，随机跳转可复现 |
| 10 | 自由 Mesh 与 Ribbon | 一条动态丝带可沿字形轨迹连续贴图 |

### 批次总览

| 批次 | SDK 次版本 | 工作范围 | 退出条件 |
|---|---|---|---|
| **P0** | `2.1` | 准入次版本化与 `optionalRequires`、统一渲染计划、线性预乘 `RGBA16F` 合成、共享辉光、临时光/阴影槽、图权重与后端冲突诊断 | [辉光基线](../architecture/mkfx-sdk-v2.md#glow-boundaries)能区分包停写与渲染分批；零权重、恒等写入和省略等价；线性基线与旧 `2.0.x` 回归全通过 |
| **P1** | `2.2` | 装载 `RevealTimeUs` 与共享索引、字簇与行透明度、时间线事件查询、C# 动画/错峰/噪声标准库 | 多字词元、注音、连字、重装载和退场副本独立定位；隐藏单簇无邻字误伤；零长与压缩窗口确定 |
| **P2** | `2.3` | 真实字形轮廓 `GlyphOutline`、通用 `Path2`、扫字场与真实笔画墨迹交集 | 孔洞、停顿、RTL 排版、注音分段、空白与位图/无轮廓字形均有明确结果 |
| **P3** | `2.4` | Local/Glyph UV、Graph & Material 统一 `Declare` 参数槽、SkSL 预处理器（`#include <mako/*>` + `mako.*` 自动输入） | 平移/旋转/变形时字纹贴附，多目标连续调参替代 25,088 项查表，行号映射与缓存键完整 |
| **P4** | `2.5` | 解析 `Deformer` 链、最终几何映射补全、自由 `DrawPath / Mesh2D / Ribbon / Polyline / Instances` 与细粒度 `VisualLayer` | 叠加非线性变形时源 UV、扫字、轮廓与锚点一致，零 GPU 回读，丝带连续贴图 |
| **P5** | `2.6` | 非颜色浮点数据表面、按需 SDF/梯度/法线、实例私有临时材质层 `AddMaterialLayer`、高频内置图节点 | 玻璃/金属字通过局部与屏幕采样对照，负数与超白值跨图保留，未用数据表面零分配 |
| **P6** | `2.7.0` | 全量离线音频二进制轨、GPU 频谱/时频图纹理、`Signal<T>` 预烘滤镜、粒子新发射源与附着模式 | 合成信号验证 CPU/GPU 频谱与节拍对齐，随机跳转不重复出生，附着与脱离确定 |
| **P7** | `2.8.0` | 2.5D 投影（含深度排序与透视 UV 校正）、只读文字表面复用 `TextSurfaces`、历史几何与残影 | 正反面、侧立、近裁剪与透视 UV 正确，装饰捕获不改变原字，切镜与重装载不串影 |
| **P8** | `2.9.0` | 本体替换 `RequestReplacement / ReplaceWithMesh`、工程级快门运动模糊 `MotionBlur`（后端管线 + 最小 Schema/导出开关） | 恒等零位移切片与原图等价；贯穿组合镜头随机跳转正确；切镜与边界快门归一化通过 |

---

### 分批工程细化（P0–P8）

#### P0：准入升级、统一渲染计划、线性预乘 RGBA16F 与多包平滑合成

- **解决的缺陷**：解除 `2.0.x` 锁死；根治渲染路径分裂导致的邻字辉光跳变；解决单槽 `SetGlow` 与无权重 `BindGraph` 的多包冲突与硬切；一次打通线性预乘 `RGBA16F` 渲染底座。
- **拟议新增能力**：`style.glow.transient`、`style.shadow.transient`、`image.graph.weight`（清单同时引入 `optionalRequires` 语法）。
- **核心代码落点**：
  - `MakoKaraGenerator.Core/Effects/`：[EffectPackageProfiles.cs](../../backend/src/MakoKaraGenerator.Core/Effects/EffectPackageProfiles.cs) 改为版本阶梯支持表（支持 `2.0`～`2.x`），补齐 `optionalRequires` 与静态 fallback 分支校验。
  - `MakoKaraGenerator.Backend.Hosting` & `Worker`：[WorkerPackageProfileAdmission.cs](../../backend/src/MakoKaraGenerator.Backend.Hosting/WorkerPackageProfileAdmission.cs)、[WorkerPackageProfiles.cs](../../backend/src/MakoKaraGenerator.Backend.Worker/WorkerPackageProfiles.cs) 扩展真实能力集与次版本上限握手。
  - `MakoKaraGenerator.Scripting.Abstractions/V2/` & `Scripting/Execution/`：新增 `AddGlow / CrossFadeGlow / AddShadow`、`Declare` 期 `GlowSlot`、`AppendGraph(..., weight)` / `SetGraphWeight`；[FrameEffectHost.Pure.cs](../../backend/src/MakoKaraGenerator.Scripting/Execution/FrameEffectHost.Pure.cs) 保留每级图权重与临时光槽归并，产出后端结构化冲突诊断事件（`PropertyOverride / WarpOverride / MaterialOverride`）。
  - `MakoKaraGenerator.Rendering.Skia/`：以 [SkiaRenderPipeline.ObjectPlan.cs](../../backend/src/MakoKaraGenerator.Rendering.Skia/SkiaRenderPipeline.ObjectPlan.cs) 为起点建立统一的 `RenderFramePlan`，收口普通行、[SkiaRenderPipeline.TextPartitions.cs](../../backend/src/MakoKaraGenerator.Rendering.Skia/SkiaRenderPipeline.TextPartitions.cs)、`FamilyTransforms`、Warp、图与材质；共享辉光改为按行/角色/态/光源归属先投影聚合轮廓再统一扩张模糊；中间颜色表面统一迁至线性预乘 `SKColorType.RgbaF16` + `SkiaColorSpaces.SrgbLinear`（输出前统一转回目标色彩空间）；更新 [CompiledImageGraph.Drawing.cs](../../backend/src/MakoKaraGenerator.Rendering.Skia/Effects/CompiledImageGraph.Drawing.cs) 像素校验以区分普通 SDR 与允许超白的线性/发光表面。
- **第一项验证工作**：从相邻的 `MM` 回归用例开始，保留整行参考、分区绘制、部件蒙版与最终线性预乘帧；先追踪哪些轮廓参与同一次过滤，再改分批；用独立测试区分旧包主动硬切与渲染器非预期跳变。
- **跨层影响**：无工程 Schema 变化；若向工坊暴露后端冲突诊断接口，同步冻结 HTTP 合同。

#### P1：装载索引、字簇/行透明度、时间线事件与 C# 作者标准库

- **解决的缺陷**：消灭作者重复手写几何筛选、错峰计算与缓动模板；补全多字词元内单字簇与整行隐藏能力。
- **2.2 新增能力**：`cluster.opacity`、`line.opacity`、`timeline.events.v2`。
- **核心代码落点**：
  - `MakoKaraGenerator.Scripting.Abstractions/V2/`：[TextFrame.cs](../../backend/src/MakoKaraGenerator.Scripting.Abstractions/V2/TextFrame.cs) 为 `TextLineLoad` 补全 `RevealTimeUs`；保留 `frame.Geometry` 数组，新增共享只读索引 `frame.GeometryIndex` 与链式选择器 `frame.Text.Select()`；扩展 [TextOutput.cs](../../backend/src/MakoKaraGenerator.Scripting.Abstractions/V2/TextOutput.cs) 的 `MultiplyOpacity` 支持 `Cluster` 与 `Line`；扩展 `frame.Events` 查询接口；新增纯函数标准库（`Animation / Window / Stagger / Ease / MathEx / Noise`）。
  - `MakoKaraGenerator.Scripting/Projection` & `Compiler`：每帧建立一次共享查询索引；纯度分析器 [ScriptV2PurityAnalyzer.cs](../../backend/src/MakoKaraGenerator.Scripting.Compiler/ScriptV2PurityAnalyzer.cs) 放行新标准库纯方法。
  - `MakoKaraGenerator.Rendering.Abstractions` & `Rendering.Skia`：`PreparedRenderFrame` 承载字簇与行透明度，统一渲染计划在透明度为 0 时隐藏对应单元及其附属阴影/辉光，且不得在邻字共享光晕中挖洞。
- **跨层影响**：无工程 Schema 或 HTTP 合同变化。

#### P2：真实字形轮廓、通用 `Path2` 与扫字笔画交集

- **解决的缺陷**：打破文字几何与扫字的“矩形框黑盒”，支持沿真实字形轮廓循迹及仅在有墨迹的笔画位置发射粒子/高光。
- [P2 API 与手测](../style-reference/guide-glyph-outline-and-sweep.md)
- **已实现能力**：`geometry.outline`、`sweep.ink`。
- **核心代码落点**：
  - `MakoKaraGenerator.Text` & `Rendering.Skia`：[SkiaTextLayoutEngine.cs](../../backend/src/MakoKaraGenerator.Rendering.Skia/SkiaTextLayoutEngine.cs) 从已选定的 glyph 与字体实例提取只读轮廓并按字形键缓存，明确区分空白、位图/彩色字无可用轮廓、缺字及提取失败；原生 `SKPath` 由宿主托管，不暴露给脚本。
  - `MakoKaraGenerator.Scripting.Abstractions`：新增 `GlyphOutline` / `Contour`、`Path2Builder` / `Path2`（弧长索引、裁剪、偏移、细分、变换）与 `SweepField`（`frame.Sweep.Get(target)`、`GetInkSpans(cluster)`、`Distance / Coverage / TryArrivalTime / TryAge`）。
  - `MakoKaraGenerator.Scripting/Projection`：将有方向分段演唱数据投影为 CPU 与后续 GPU 共享的统一扫字数据。
- **跨层影响**：无工程 Schema 或 HTTP 合同变化。

#### P3：Local UV、统一连续图/材质参数槽与 SkSL 预处理器

- **解决的缺陷**：彻底消除 `Canvas`-only 空间限制与 42 个包的 `fit` 恒等补丁；消灭 25,088 项查表式的 `GraphSteps`；统一 Graph 与 Material 的参数注入体验；提供 SkSL 标准库复用。
- [P3 API 与手测](../style-reference/guide-local-textures-and-uniforms.md)
- **已实现能力**：`material.localUV`、`graph.space.local`、`graph.params.dynamic`、`shader.stdlib.v1`。
- **核心代码落点**：
  - `MakoKaraGenerator.Core/Effects` & `Scripting.Compiler`：扩展 [ImageGraphDefinition.cs](../../backend/src/MakoKaraGenerator.Core/Effects/ImageGraphDefinition.cs) 与 Shader 定义；实现 SkSL 预处理器（按需展开 `#include <mako/*>`、自动注入声明用到的 `mako.*` uniform、限制路径/循环/展开规模、保留源文件行映射，将模块版本与展开字节纳入编译键）。
  - `MakoKaraGenerator.Scripting.Abstractions/V2`：为 `source.Resources.Graph(...)` 与 `Material(...)` 提供 `Declare` 期类型化参数槽（`Float/Float2/Float3/Float4/Color/Texture`）及 `Evaluate` 期绑定句柄（不可逃逸出单次求值），保留旧 `BindGraph` 与 `SetMaterialUniform` 兼容。
  - `MakoKaraGenerator.Rendering.Skia/Effects`：[CompiledImageGraph.cs](../../backend/src/MakoKaraGenerator.Rendering.Skia/Effects/CompiledImageGraph.cs) 接通局部坐标映射与逐目标自动输入（`mako.localUV / glyphUV / lineUV / screenUV / sweep*` 等）；仿射走逆矩阵，非线性路径走源顶点 UV 插值。
- **跨层影响**：无工程 Schema 变化；更新 DevKit 与编译诊断行号映射。

#### P4：解析可组合 Deformer、最终几何映射与自由绘制

- **解决的缺陷**：突破单层覆盖 `GridWarp` 的不可组合性与剪交预算上限；让 `VisualOutput` 支持动态几何、丝带与细粒度层插入。
- [P4 API 与手测](../style-reference/guide-deformation-and-drawing.md)
- **已实现能力**：`geometry.deformer`、`visuals.dynamicPath`、`visuals.mesh2d`、`visuals.ribbon`、`visuals.polyline`、`visuals.instances`、`visuals.layers.extended`。
- **核心代码落点**：
  - `MakoKaraGenerator.Scripting.Abstractions`：扩展 [TextGeometryMapping.cs](../../backend/src/MakoKaraGenerator.Scripting.Abstractions/TextGeometryMapping.cs) 新增封闭的 `Step.Deformer`（`Wave / Bend / Twist / Bulge / Pinch / Shear / FollowPath / CageGrid / Displace`）；补全 `MapNormalAt / TryMapBack / ProjectBounds / GetLocalScale / GetLocalRotation`；扩展 [VisualOutput.cs](../../backend/src/MakoKaraGenerator.Scripting.Abstractions/V2/VisualOutput.cs) 新增 `DrawPath / DrawMesh2D / DrawRibbon / DrawPolyline / DrawInstances`、`Vertex2` 与 8 档 `VisualLayer`；标准库新增 `Mesh.*` / `Slice.*`。
  - `MakoKaraGenerator.Rendering.Skia`：更新 [SkiaTextWarpRenderer.cs](../../backend/src/MakoKaraGenerator.Rendering.Skia/SkiaTextWarpRenderer.cs) 支持按曲率/误差自适应生成紧凑三角网（CPU 求值顶点，零 GPU 回读），并在统一渲染计划中逐项开放扩展 `VisualLayer` 插入点与顶点/字节预算校验。
- **跨层影响**：无工程 Schema 或 HTTP 合同变化。

#### P5：非颜色浮点数据表面、按需 SDF、临时材质层与高频内置图节点

- **解决的缺陷**：消除 24 份 `cov-to-color.sksl` 复制与手动多点采样估算法线；支持多包独立叠加临时材质；补齐发光、模糊、位移、形态学与色彩图节点。
- [P5 API 与手测](../style-reference/guide-material-layers-and-lighting.md)
- **已实现能力**：`graph.surface.float`、`material.glyphSdf`、`material.layer.transient`、`graph.nodes.v2`。
- **核心代码落点**：
  - `MakoKaraGenerator.Core/Effects`：扩展表面语义为 `Color / Coverage / Distance / Normal / Vector2 / Scalar` 与格式 `R8 / R16F / RG16F / RGBA16F`；注册 20 个候选内置图节点定义与边界声明。
  - `MakoKaraGenerator.Scripting.Abstractions/V2`：新增 `AddMaterialLayer / SetLayerOpacity / SetLayerBlendMode / SetLayerUniform`（仅实例私有临时层，不含工程持久化材质栈）。
  - `MakoKaraGenerator.Rendering.Skia/Effects`：复用 P0 的浮点表面预算机制，实现非颜色数据表面的无转换/无预乘传递、按需字形 SDF/梯度/法线纹理生成与释放、每态先混材质再乘一次几何覆盖的合成路径，以及高频内置图节点执行器。
- **跨层影响**：无工程 Schema 变化（工程可持久化多材质栈延后）。

#### P6：全量离线音频二进制轨、GPU 频谱纹理、`Signal<T>` 与粒子扩展

- **解决的缺陷**：突破 4 标量 JSON 音频分析瓶颈；补齐轮廓/字内/扫字墨迹/路径/Mesh/节拍粒子发射与附着跟随。
- **拟议新增能力**：`audio.spectrum`、`audio.rhythm`、`audio.gpuTexture`、`particles.sources.v2`、`particles.attachment`。
- **核心代码落点**：
  - `MakoKaraGenerator.Media` & `Core/Persistence`：在 [AudioFeatureBuilder.cs](../../backend/src/MakoKaraGenerator.Media/AudioFeatureBuilder.cs) 同层新增标准二进制音频分析轨（STFT/Mel、RMS/Peak/Waveform/SpectralFlux/SpectralCentroid、稳定 ID 的 Beat/Onset），独立二进制缓存存储（不膨胀工程 JSON），保留旧 4 标量 `AudioFeatures` 兼容。
  - `MakoKaraGenerator.Scripting.Abstractions` & `Scripting/Particles/V2`：新增 `frame.Audio.Mix` / `Rhythm`、`Signal<T>`（`Declare` 期按声明预烘为 O(1) 只读数组）、扩展 [ParticleSchedule.cs](../../backend/src/MakoKaraGenerator.Scripting.Abstractions/V2/ParticleSchedule.cs) 的发射源、空间与附着模式及解析运动/拖尾/精灵帧库。
  - `MakoKaraGenerator.Rendering.Skia`：按需上传当前频带与历史时频图纹理（`Audio.SpectrumTexture / SpectrogramTexture`），确保与 CPU 读数和单位一致。
- **跨层影响**：音频缓存目录版本化；不改动核心歌词工程 Schema。用户自定义贴图/图集参数已拆出为独立产品线，不绑在本批次。

**P6 开工时先核对已有数据通路。** [StaticAudioAnalysisTask](../../backend/src/MakoKaraGenerator.Backend.Worker/StaticAudioAnalysisTask.cs) 处理受限音频输入。[SnapshotAudioAnalysisSourceCodec](../../backend/src/MakoKaraGenerator.Backend.Rendering/SnapshotAudioAnalysisSourceCodec.cs) 将旧分析数据写入快照，[BoundedAudioAnalysisCodec](../../backend/src/MakoKaraGenerator.Backend.Rendering/BoundedAudioAnalysisCodec.cs) 限制完整分析为 16 MiB、45,000 个点。保留旧四标量数据与读取行为，全量频谱另走有界、可验证的二进制通路。验证缓存失效、取消、缺失、损坏与真实 Worker 隔离，避免把频谱数组塞入旧 JSON 或让脚本访问任意文件路径。

粒子接入从 [CompiledParticleSchedule](../../backend/src/MakoKaraGenerator.Scripting/Particles/V2/CompiledParticleSchedule.cs) 和 [FrameEffectHost.V2Particles](../../backend/src/MakoKaraGenerator.Scripting/Execution/FrameEffectHost.V2Particles.cs) 开始。扩充[音频分析测试](../../backend/tests/MakoKaraGenerator.Media.Tests/AudioFeatureAnalyzerTests.cs)和[粒子采样测试](../../backend/tests/MakoKaraGenerator.Rendering.Tests/V2ParticleBoundaryTests.Sampling.cs)，优先验证静音与无源的区别、时间偏移和跨段重复出生。

#### P7：2.5D 投影、只读文字表面复用与历史几何残影

- **解决的缺陷**：补齐 3D 翻牌/景深透视与深度排序；支持倒影、多重曝光、RGB 分离、拖影等复用已着色文字与历史轨迹的高级动效。
- **拟议新增能力**：`transform.25d`、`visuals.textSurface`、`geometry.history`、`visuals.afterimages`。
- **核心代码落点**：
  - `MakoKaraGenerator.Scripting.Abstractions`：新增 `Transform3D`、`Camera25D`、`AppendTransform3D / SetCamera`、`Project / IsFrontFacing / Depth / IsClipped`；新增 `frame.TextSurfaces.Get(target, parts)` 与 `DrawTextSurface / DrawTextInstances / DrawMesh2D(mesh, surface)`；新增 `frame.Geometry.At / SampleHistory` 与 `output.DrawAfterimages`。
  - `MakoKaraGenerator.Scripting/Execution`：实现历史几何的有限时刻去重补算与全帧预算管控（禁止递归展开晚期绘制/残影/粒子，仅匹配同一装载身份）；记录 `CameraOverride` 诊断。
  - `MakoKaraGenerator.Rendering.Skia`：统一渲染计划增加同相机域代表深度稳定排序与近裁剪保护（纯平面走 Skia 4×4 透视，与非线性 Deformer/Mesh 混用时采用细分或透视着色器保障 `1/w` 透视校正 UV）；实现只读上游文字表面捕获（不改变原字与共享光，禁止同步 GPU 读回）。
- **跨层影响**：无工程 Schema 变化。

#### P8：本体替换与工程级快门运动模糊

- **解决的缺陷**：补齐文字碎散/切片等需要接管原字本体的特效能力；补齐工程级物理快门运动模糊，完成贯穿组合镜头闭环。
- **拟议新增能力**：`visuals.replacement`（快门运动模糊为工程/渲染级设置，脚本侧透明）。
- **核心代码落点**：
  - `MakoKaraGenerator.Scripting.Abstractions/V2` & `Scripting/Execution`：在 `Evaluate` 增加 `RequestReplacement(target)`，宿主展开为真实绘制单元并按工程顺序后写覆盖仲裁（记录 `ReplacementConflict` 诊断）；在 `EvaluateVisuals` 增加 `frame.Replacements.IsGranted(target)` 与 `output.ReplaceWithMesh`，获权后漏交拒帧。
  - `MakoKaraGenerator.Rendering.Skia`：统一渲染计划仅抑制成功接管单元的本体，保留未接管邻字、注音与共享光归属；实现 `MotionBlur`（`Enabled / ShutterAngle / SampleCount / SamplePattern`）独立子样本在线性预乘 `RGBA16F` 空间累积后做一次输出变换，切镜与工程边界裁剪归一化，并与历史几何共享去重预算。
  - `MakoKaraGenerator.Core/Projects` & `Backend.Contracts / web`：新增最小 `MotionBlur` 工程/导出配置字段，递增 `Project.CurrentSchemaVersion`（保持 `JsonUnmappedMemberHandling.Disallow`），同步冻结 `backend/web/` 与 `frontend/src/protocol/`。前端高级 UI 控件作为配套任务另排。

---

<a id="geometry"></a>

## 1. 文字与几何查询

### 1.1 共享索引与选择器（API）

| 拟议入口 | 返回内容 |
|---|---|
| `frame.GeometryIndex.Get(target)`、`GetLineLoad(bindingId)` | 目标几何、装载时间（含 `RevealTimeUs`）和装载身份 |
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

---

<a id="transforms"></a>

## 2. 变换与空间能力

### 2.1 补全可写目标（API + 渲染）

扩展 `output.MultiplyOpacity(cluster, value)` 和 `output.MultiplyOpacity(line, value)`。核对 `output.AppendTransform(target, transform)` 在字簇、基础字、字族、行、组和标记上的一致性。透明度为零时隐藏该单元的附属阴影和辉光，保留邻字贡献且不在邻字光晕中挖洞。组透明度在隔离合成后施加一次。

### 2.2 解析可组合变形（API + 渲染）

```csharp
output.AppendDeformer(target, Deform.Wave(amplitude, frequency, phase));
output.AppendDeformer(target, Deform.Bend(curvature));
```

另提供 `Deform.Twist(angle)`、`Bulge(center, radius, strength)`、`Pinch(center, radius, strength)`、`Shear(x, y)`、`FollowPath(path)`、`CageGrid(grid)`、`Displace(field, strength)`。沿路径区分整字沿切线排布与连续弯曲。

**实现模型**：将 `Deformer` 作为封闭解析步骤接入 [TextGeometryMapping](../../backend/src/MakoKaraGenerator.Scripting.Abstractions/TextGeometryMapping.cs)，不通过“烘焙到高密度 `GridWarp`（如 64×64）”绕路——后者在多包串联时会触发逐三角校验与多边形剪交爆炸（见 [TextGeometryMapping.Mesh.cs](../../backend/src/MakoKaraGenerator.Scripting.Abstractions/TextGeometryMapping.Mesh.cs)），且受脆性 `Domain` 框限制。解析变形链在 CPU 侧直接复合求值（零 GPU 回读），渲染时按局部曲率自适应生成紧凑三角网（普通弯曲仅需约 8×4～24×8 格）。`Displace(field, strength)` 限定只接受纯 CPU 确定性矢量场（如 `Noise.Curl`）；基于贴图的像素级位移留在 GPU 图节点（`Displacement` / `VectorDisplacement`）中执行，且不反向更新锚点。

保留 `SetWarp` 的同层整体替换、显式清空和未写继承。同层先解析旧 `GridWarp`，再按工程实例序和实例内写入序追加解析变形，最后施加仿射。合并计算细分、外扩和采样成本。可追踪的二维文字映射拒绝折叠，翻面与碎片交给 2.5D 投影或显式网格。

### 2.3 最终几何查询（API + 渲染）

`geometry.MapPoint(point)`、`MapVectorAt(point, vector)`、`MapNormalAt(point, normal)`、`TryMapBack(canvasPoint, out localPoint)`、`ProjectBounds(bounds)`、`GetLocalScale(point)`、`GetLocalRotation(point)`。

字簇经基础字、字族、行、父组到空间平面和相机，注音跳过基础字层。最终映射供 `EvaluateVisuals`、播放头、粒子与绘制共用。`Evaluate` 读取同一基础几何，不能读其他包尚未归并的写入。逆映射区分域外、裁剪、奇异和多解。像素滤镜不反向移动锚点。

### 2.4 2.5D 投影（API + 渲染）

与现有 2×3 仿射矩阵 `Affine2`（平行线永不汇聚、无景深与正反面）不同，2.5D 投影引入 4×4 齐次透视、深度排序与正反面语义：

- `Transform3D.Translate(x,y,z)`、`RotateX/Y/Z(angle)`、`Scale(x,y,z)`、`Around(pivot, transform)` 与 `output.AppendTransform3D(target, transform)`。
- `Camera25D.Orthographic(...)`、`Camera25D.Perspective(fov, near, far)` 与 `output.SetCamera(group, camera)`。
- `geometry.Project(point)`、`IsFrontFacing`、`Depth`、`IsClipped` 提供投影与视锥状态，无法判断逐像素遮挡。

默认 `Z = 0` 与画布对齐。先近平面裁剪再做透视除法，侧立允许零面积。仅在同一相机域按代表深度稳定排序，等深回到原绘制序；文字仍为无厚度平面，相交平面的逐像素 Z-buffer 遮挡超出此模型能力。

**Skia 透视 UV 约束**：纯平面 2.5D 变换直接走 Skia 4×4 透视矩阵（原生透视校正）。由于 `SKVertices` 在 Skia 中默认按屏幕空间仿射插值 UV，当 2.5D 透视与非线性 `Deformer` 或自定义网格混用时，后端须通过自适应细分或带 `1/w` 校正的透视着色器保障 UV 不发生对角线折变。

---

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

**坐标与预处理器（编译器 + 渲染）**　SkSL 预处理器静态识别源码实际引用的 `mako.*` 变量，自动注入对应内部 uniform 与坐标转换代码，未引用的变量零开销。字纹随字形运动，环境反射可锁定屏幕。分别约定 UV 的参考框、原点、密度、零面积和域外采样。仿射走可逆矩阵映射，非线性路径以源顶点 UV 插值，透视路径再做齐次校正。逐字数据在对象仍可区分的阶段绑定，重叠后已压平的像素不反猜所属字形。

**字形数据（渲染）**　按需申请 `sampleGlyphDistance(uv)`、`sampleGlyphGradient(uv)`、`sampleGlyphNormal(uv)`、`sampleCoverage(uv)`。距离场约定字内负、字外正，单位为局部逻辑像素，声明精度和最大距离。梯度为零时回退平面法线。支持倒角、玻璃、金属、内外光、侵蚀与溶解。未使用的输入不分配数据纹理。

---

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

`frame.Events.Previous(...)`、`Next(...)`、`Query(startUs, endUs)`、`Count(...)`、`Nth(...)`、`Ordinal(...)` 支持按演唱者、重复次数与源事件筛选。SDK 2.2 事件有 `LineRevealed`、`LineHidden`、`TokenStarted`、`TokenCompleted`、`RubyStarted`、`RubyCompleted`、`PlaybackHeadChanged`。

查询使用整数微秒与半开区间，事件按稳定身份排序。`Previous` 包含当前微秒，`Next` 严格晚于当前微秒。注音按已定时的真实分段生成事件，播放头只记录语义光标切换，预览跳转不生成事件。入场、演唱和退场可重叠。旧装载的 `ExitReplica` 沿用原身份，隐藏后只保留一份副本，各包按自己的时钟求值。重装载另取新身份，副本不产生新的起唱事件。

---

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

所有写入都检查权限、有限值和累计预算，包括后来被覆盖的操作。对同域相机和本体替换，按工程顺序最后一个有效申请者生效，同时记录覆盖来源诊断。普通附加装饰允许并存。

### 5.2 临时辉光与阴影（API + 渲染）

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

槽按实例、声明槽、装载、真实绘制单元和态区分。支持 `GlowScope.PerCluster`、`PerFamily`、`Shared`。普通属性先形成基础辉光，其次按序处理交叉淡化，最后按序叠加临时光。权重 `w` 位于 `[0, 1]`，`B` 为当前下层、`L` 为独立生成的光晕，均在 P0 建立的**线性预乘 `RGBA16F`** 空间中计算。

| 模式 | 结果 |
|---|---|
| 默认叠加 | `wL + (1 − wL.a)B` |
| 交叉淡化 | `(1 − w)B + wL` |
| 权重为零或该槽缺席 | 当前 `B`，保留此刻其他包的贡献 |

先生成两个光晕再混合像素，避免插值半径导致范围突变。旧包在非中性值停止 `SetGlow` 仍可能硬切，作者可迁移到临时槽；宿主不从停写推断作者意图。

### 5.3 图串联与旁路（API + 渲染）

`output.AppendGraph(target, graph)`、`AppendGraph(target, graph, weight: 0.5)`、`SetGraphWeight(target, graph, weight)`。同一图可重复绑定时，权重按实例和绑定句柄定位。

对颜色图，以本级输入 `I` 与输出 `G(I)` 在线性预乘空间按 `(1 − w)I + wG(I)` 混合。取两路有效范围的并集，域外透明。零权重仅旁路本级，完整保留上游图、文字和局部光。旁路仍校验声明和权限。

### 5.4 统一内部绘制计划与线性合成（渲染）

```text
v2 写入 → FrameEffectHost 归并 → PreparedRenderFrame
       → 统一 RenderFramePlan（单元与部件顺序、共享轮廓、捕获、线性 RGBA16F 与过滤范围）
       → Skia 执行（快路径须与统一计划像素等价）→ 输出色彩变换
```

以[对象级计划](../../backend/src/MakoKaraGenerator.Rendering.Skia/SkiaRenderPipeline.ObjectPlan.cs)为起点，彻底收口普通绘制、变化字族、字簇分区、Warp、材质、图与捕获的共同决策，并统一在线性预乘 `RGBA16F` 空间合成。后端可合批、分块、走无特效快路径和复用纹理，但必须满足以下不变量：

1. 默认二维行先基础字后注音，同一角色按局部辉光、阴影、外至内各道描边、填充绘制。同部件按视觉序，避免后字阴影压住前字填充。
2. 同一行、角色、态和共享光源的轮廓映射到共同空间后聚合，再扩张、过滤、扣除内部。临时光单独计算。成员由声明与归属确定，不能由分批、是否写过变换或参数偶然相等决定。
3. 反推外扩和采样范围，分块带足滤镜边缘。只读捕获不改变原有颜色和顺序，透明单元不得在邻字光晕中挖洞。
4. 调试/校验期像素检查按表面类型区分：普通 SDR 表面检查有限值与预乘区间；线性 `RGBA16F` / 发光表面检查有限值、非负 RGB 与 `alpha ∈ [0, 1]`，合法保留 `RGB > alpha` 的超白发光值。
5. 部分替换时保留部件顺序与共享光归属，不能把整行光复制给每个字。先验证恒等零位移网格能重组原图，再开放对应替换范围。

### 5.5 工坊诊断（后端优先 + 前端按需配套）

后端统一产出结构化冲突诊断事件：`PropertyOverride`、`WarpOverride`、`MaterialOverride`、`ReplacementConflict`、`CameraOverride`。每条诊断携带包修订、实例、装载、单元、阶段、时刻、作用域、先后写入者、权重和实际有效值。

例如字簇“花”的基础蓝光被退场包 `SetGlow` 覆盖，入场包和演唱包各自的 `AddGlow` 仍然参与合成，后端诊断可分别查明底光来源和两个临时槽。对平滑样例检查边界前后 1 µs 和边界本身，区分包主动硬切与渲染器非预期差异。本计划优先完成后端诊断接口与测试断言；前端工坊可视化面板作为配套任务按需排期。

---

<a id="materials"></a>

## 6. 材质与图像处理

### 6.1 实例私有临时材质层（API + 渲染）

```csharp
output.AddMaterialLayer(target, TextState.Sung, MaterialPart.Fill,
    material, BlendMode.Screen, opacity: 0.8);
```

用稳定层 ID 寻址 `output.SetLayerOpacity(...)`、`SetLayerBlendMode(...)`、`SetLayerUniform(...)`。候选混合模式为 `BlendMode.Normal`、`Add`、`Screen`、`Multiply`、`Overlay`、`SoftLight`。

每态每部件先混材质，几何覆盖乘一次，再按扫字权重在线性预乘空间混合两态结果。缺失一侧用透明零值。两态相同应与未扫字时一致，半唱边缘不加厚。发光贡献单独计算，避免通过累加 Alpha 模拟亮度。

> **范围明确**：本路线仅实现脚本实例私有的临时材质层；工程可持久化多材质栈（样式编辑器多材质层 UI、Schema 变更与模板继承）明确延后。

### 6.2 静态图与材质的统一连续参数槽（API + 渲染）

Graph 与 Material 统一采用 `Declare` 期类型化参数槽 + `Evaluate` 期绑定与赋值模型（保留旧 `BindGraph` 与 `SetMaterialUniform` 向后兼容）：

```csharp
// Declare 中固定图或材质，并取得类型化参数槽
var graph = source.Resources.Graph("distortion");
var strength = graph.Float("warp", "strength");
var phase = graph.Float("warp", "phase");

// Evaluate 中按目标写入当前值与权重
var binding = output.AppendGraph(target, data.Graph, weight: amount);
binding.Set(data.Strength, amount);
binding.Set(data.Phase, time);
```

同步提供 `Float2(...)`、`Float3(...)`、`Float4(...)`、`Color(...)`、`Texture(...)` 槽位，以及材质对应的 `source.Resources.Material(...)` 类型化槽位。准备记录只保留固定资源和参数槽，逐帧绑定句柄不可逃逸出本次调用。验收时用连续参数彻底替代原[样包调查](mkfx-sdk-v3-plan.md#s2)中 `OutlineTraceFade` 预建 25,088 项查表的妥协。

### 6.3 图节点与浮点数据表面（渲染）

| 分类 | 候选节点 |
|---|---|
| 发光与采样 | `Bloom`、`ExtractBrightness`、`Emission`、`Downsample`、`Upsample` |
| 模糊与镜头 | `DirectionalBlur`、`RadialBlur`、`ZoomBlur`、`ChromaticAberration`、`Vignette` |
| 位移与形态学 | `Displacement`、`VectorDisplacement`、`Dilate`、`Erode` |
| 色彩 | `ColorRamp`、`ColorMatrix`、`LUT3D` |
| 字形 | `DistanceField`、`Gradient`、`NormalFromHeight` |

`Texture<Color>` 复用 P0 建立的线性预乘 `RGBA16F`（支持超白发光），`Texture<Coverage>` 表示覆盖率；`Texture<Distance>`、`Texture<Normal>`、`Texture<Vector2>`、`Texture<Scalar>` 保留原始数值，不预乘也不做色彩空间转换。候选格式包括 `R8`、`R16F`、`RG16F`、`RGBA16F`，按通道和设备能力选择。浮点中间层独立于 HDR10 视频编码交付。

图节点声明分辨率、格式、采样边界、最大偏移和外扩。仅调度活动依赖，按最后一个消费者释放表面。透明输出隔离背景及其派生量，依赖背景的材质走 `optionalRequires` 预先声明并静态校验过的替代分支，无法合成时预检报告原因。

---

<a id="visuals"></a>

## 7. 自由绘制、文字表面复用与本体替换

### 7.1 扩展 VisualOutput（API + 渲染）

`output.DrawPath(...)`、`DrawMesh2D(...)`、`DrawRibbon(...)`、`DrawPolyline(...)`、`DrawSprite(...)`、`DrawInstances(...)` 用于动态光带、液体、闪电、碎片与程序化几何。`Vertex2` 包含 `Vector2 Position`、`Vector2 UV` 和 `ColorRgba Color`。网格使用索引三角形，丝带按弧长映射 UV，约定端帽、连接和急转弯行为。

候选 `VisualLayer` 包括 `BehindGroup`、`BehindLine`、`BehindText`、`BetweenStrokeAndFill`、`AboveText`、`AboveLine`、`AboveGroup`、`Foreground`。按统一绘制计划逐项开放，明确每个插入点所属的组、相机与裁剪范围。声明批次、绑定资源和最大顶点量，校验索引、有限值、退化与累计字节。

### 7.2 只读文字表面复用（P7）与本体替换（P8）

```csharp
var surface = frame.TextSurfaces.Get(target, TextSurfaceParts.FillAndStroke);
output.DrawTextSurface(surface, transform);
output.DrawTextInstances(surface, instances);
output.DrawMesh2D(mesh, surface);
```

`TextSurfaceParts` 可选 `Fill`、`Stroke`、`Shadow`、`Glow`、`FillAndStroke`、`All`。表面引用当前采样的扫字、材质、局部外观和必要外扩，保留源 UV。排除下游替换、晚期装饰、父组图与屏幕 Bloom。可用于倒影、残影、多重曝光、RGB 分离、镜像、切片与碎裂。只能引用合法上游，脚本不能同步读取 GPU 像素。

本体替换作为 P8 正式交付项，沿用两阶段显式仲裁事务：

```csharp
// Evaluate 中申请，宿主展开为真实绘制单元仲裁
output.RequestReplacement(target);

// EvaluateVisuals 中仅为获权范围提交
if (frame.Replacements.IsGranted(target))
    output.ReplaceWithMesh(target, mesh, surface);
```

捕获和装饰不抑制原字。部分交叠的申请先展开为真实绘制单元，逐单元按工程顺序后写覆盖仲裁，未获权的包跳过并记录 `ReplacementConflict` 诊断。获权后漏交替换输出须拒绝该帧。只抑制成功接管的本体，未接管邻字与注音正常绘制。零位移切片须还原原部件顺序和共享光晕，不重复应用透明度。

---

<a id="audio"></a>

## 8. 音频与信号

**已确认的音源约定**　`Audio.Mix` 固定使用工程授权的主音轨。预览、验证、普通与透明导出使用同一音频修订和歌曲时钟。关闭导出音频、变更导出音轨矩阵或分段导出均不改变视觉输入。无主音轨时明确返回无源状态。

| 能力 | 入口 | 配套工作 |
|---|---|---|
| 主音轨分析 | `frame.Audio.Mix.Band(20, 120)`、`Spectrum()`、`Rms()`、`Peak()`、`Waveform()`、`SpectralFlux()`、`SpectralCentroid()` | API 与媒体分析。支持 `FrequencyScale.Linear`、`Logarithmic`、`Mel` |
| 节奏轨 | `frame.Audio.Rhythm.Beats(...)`、`Onsets(...)`、`Bpm`、`Phase`、`Confidence` | 稳定事件 ID，保留强度与置信度 |
| GPU 输入 | `Audio.SpectrumTexture(...)`、`Audio.SpectrogramTexture(...)` | 渲染。当前频带向量与截至当前时刻的历史频谱，单位与 CPU 一致 |
| 组合信号 | `Signal<float>`、`Signal<Vector2>`、`Signal<ColorRgba>` | 库与 API。`Sample(timeUs)`、`Remap`、`Clamp`、`Mix`、`Delay`、`Smooth`、`AttackRelease`、`Integral` |

```csharp
var scale = audio.Mix.Band(40, 120)
    .Smooth(windowMs: 80)
    .Remap(0, 1, 1, 1.5);
```

**存储与随机跳转约束**：媒体分析层为音轨离线生成独立的**标准二进制分析轨**（固化 STFT/Mel 频谱、能量与节拍事件，不写入工程 JSON 以免膨胀），保留旧 4 标量 `AudioFeatures` 兼容。`Declare` 阶段合并分析需求，将 `Band` 聚合与 `Smooth / AttackRelease / Integral` 等有状态时间滤镜预烘为紧凑的 O(1) 只读数组，逐帧按 `timeUs` 直接查表，确保随机跳转与分段导出严格一致。区分有效静音、无源、等待、失败和越界；用正弦、扫频、脉冲和偏移片段验证 CPU、纹理与事件对齐。

---

<a id="particles"></a>

## 9. 粒子系统

| 方向 | 拟议接口 |
|---|---|
| 来源（API） | `EmitterSource.GlyphOutline(...)`、`GlyphInterior(...)`、`SweepInk(...)`、`Path(...)`、`Mesh(...)`、`AudioBeat(...)`、`AudioOnset(...)` |
| 空间与附着（API） | `ParticleSpace.Local / Canvas / Plane25D`，`Attachment.DetachAtBirth / FollowTarget / FollowPath` |
| 解析运动（库） | `Motion.Linear`、`Gravity`、`Drag`、`Spiral`、`Orbit`、`Spring`、`Radial`、`FollowPath`、`CurlNoise` |
| 拖尾与精灵（库 + API） | `Trail.Sample(...)`、`Fade(...)`、`Taper(...)`、`SpriteSheet.FrameAtAge(...)`、`FrameBySeed(...)` |

出生身份由实例、发射器、源或装载、事件或序号、粒子索引决定。字内采样遵守填充规则并限制尝试次数。脱离者以出生时最终锚点为原点，源消失后可继续存活。附着者使用当前映射，源消失时按声明结束或查询最后有效锚点。运动以出生条件和年龄直接求值，拖尾按绝对时间网格取样，不依赖上一帧。

---

<a id="assets"></a>

## 10. 用户自定义素材（已拆出独立产品线）

> **规划边界**：用户自定义贴图与图集参数（`texture` / `spriteSheet`）涉及工程受控资产库、持久化 Schema、HTTP 合同、前端参数上传面板与资产 GC，已拆出作为独立产品线演进，不阻塞 SDK v2.x 主线（P0–P8）交付。

下方保留其拟议清单与参数契约，供后续独立产品线与 P3/P5/P6 的纹理槽位直接对接：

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

对接约束：`source.Parameters.Texture("texture")` 与 `source.Parameters.SpriteSheet("sprites")` 返回受控资源句柄，包内必须提供默认图；用户素材按 `assetId + revision` 进入工程、Worker 和缓存身份，校验尺寸、格式、图集切片、帧数与显存，脚本不可见本地路径。

---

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

`Window.Sample(t)` 区分等待、活动、完成，并返回钳制进度。零时长按阶跃处理。`n` 个单元、单个时长 `d`、间隔 `s` 的错峰总长为 `d + max(0, n − 1) × s`，空集无写入。可按窗口等比压缩 `d` 和 `s`，各边界由绝对起点推导。注音可跟随基础字、按位置错峰、独立计时或跟随注音演唱段。曲线允许过冲，写入透明度前按合法域约束。

```csharp
// 按行内视觉序逐簇显现。临时光按字族写一次，避免同一词元重复叠加。
var units = frame.Text.Select().InLoad(load.Line.BindingId)
    .BaseOnly().WithInk().IndependentOnly().InVisualOrder();
for (int i = 0; i < units.Length; i++)
{
    var u = Animation.Enter(frame.TimeUs, load.RevealTimeUs,
        durationMs: 500, delayMs: i * 40);
    output.MultiplyOpacity(units[i].Target, Ease.OutCubic(u));
}
var t = Animation.Enter(frame.TimeUs, load.RevealTimeUs, durationMs: 500);
foreach (var family in frame.GeometryIndex.GetFamilies(load.Target))
    output.AddGlow(family.WithRuby, TextState.Both, data.Glow, weight: 4 * t * (1 - t));
```

### 11.2 SkSL 模块与预处理器（库 + 编译器）

```glsl
#include <mako/math>
#include <mako/noise>
#include <mako/sdf>
#include <mako/color>
#include <mako/lighting>
#include <mako/easing>
#include <mako/uv>
```

统一提供 `fbm()`、`voronoi()`、`curlNoise()`、`sdCircle()`、`sdBox()`、`sdSegment()`、`smoothUnion()`、`normalFromHeight()`、`fresnel()`、`matcap()`、`rgbToOklch()`、`oklchToRgb()`、`colorRamp()`、`coverageToColor()`。构建时由 SkSL 预处理器按需展开版本化模块并注入被实际引用的 `mako.*` 自动输入，严格限制路径、循环和展开规模，保留源文件行映射，模块版本与展开结果进入编译缓存身份。

---

<a id="sampling"></a>

## 12. 时间采样与快门运动模糊

| 能力 | 拟议入口 | 语义 |
|---|---|---|
| 历史几何（P7，API + 渲染） | `frame.Geometry.At(timeUs, target)`、`SampleHistory(target, count: 8, intervalUs: 16000)` | 按声明过的有限时刻补算文字几何 |
| 残影（P7，库 + 渲染） | `output.DrawAfterimages(target, count: 6, intervalUs: 24000, decay: 0.75)` | 将当前文字表面映射到历史位置，按年龄衰减 |
| 快门（P8，宿主渲染） | `MotionBlur.Enabled / ShutterAngle / SampleCount / SamplePattern` | 工程级独立子样本，在线性预乘 `RGBA16F` 空间累积后做一次输出变换 |

**已确认的切镜约定**　效果在 `Declare` 中显式声明全局切镜时刻。宿主对本次固定输入中的有效声明排序去重，切镜时刻属于新镜头。P7 残影与 P8 快门共享这组边界，并在工程首尾截断。普通换句、重装载与导出分段均不产生全局切镜。重装载仅中断对应对象的历史。

**已确认的快门约定**　默认关闭。启用时默认 180°、8 个均匀子样本，曝光窗口以当前歌曲时刻为中心。预览与导出继承工程设置，导出可仅为本次任务覆盖设置。验收 11.200 s 退场时区分中心时刻的对象存活状态与曝光窗口内更早样本的贡献。

**工程版本约定**　P8 新增持久化配置时按仓库规则递增工程 Schema，仅接受当前版本。保留严格未知字段校验，不增加 v38 读入迁移。真实工程保持只读，升版后的回归仅使用在隔离区准备的当前版测试副本。

历史请求限晚期读取，不能再次展开残影、粒子、快门或完整画面。同一装载与单元才能匹配，切镜、重装载和拓扑失配处断开。

快门运动模糊作为 P8 正式交付项，依托 P0 线性预乘 `RGBA16F` 管线执行：快门窗口按硬切与工程边界裁剪并归一化，缺席对象贡献零；整帧共享采样与资源预算（例如 8 个子样本各查 6 个历史位置，去重前 48 次几何请求不得升级为 48 次完整渲染）。P8 优先完成后端渲染管线、最小工程 Schema（递增 `Project.CurrentSchemaVersion`）与导出配置，前端高级 UI 控件作为配套任务另排。

---

<a id="scope"></a>

## 13. 原 v3 计划的取舍

| 决定 | 范围 |
|---|---|
| **取消** | 新 v3 公开程序集、整套新入口、独立编译与执行链、一次性切换和移除 v2、统一拒绝旧包与旧工程、包格式升 v4 |
| **纳入 v2.x 主线（P0–P8）** | 次版本能力阶梯与 `optionalRequires`、统一渲染计划与线性预乘 `RGBA16F`、临时光与图权重、共享索引与字簇透明度、真实轮廓与扫字交集、Local UV 与统一连续参数槽、SkSL/C# 标准库、解析可组合 Deformer、自由绘制、浮点数据表面与按需 SDF、实例私有临时材质层、全量音频二进制轨与粒子新源、2.5D 投影、只读文字表面与残影、本体替换、工程级快门运动模糊 |
| **后端先行、前端另排** | 工坊冲突诊断可视化面板、快门运动模糊高级 UI 面板、用量追踪与性能报告 UI |
| **拆出独立产品线** | 用户自定义贴图/图集参数与工程受管素材资产系统、HDR10 视频编码全链路、720p 预览性能专项、桌面与浏览器产品策略 |
| **明确延后** | 工程可持久化多材质栈（样式编辑器多材质层 UI + Schema + 模板继承）、新通用合成树、任意跨包对象处理链、真正共享逐像素深度的 3D、AI 感知、逐步状态模拟 |

如未来确需让一个包生成的碎片成为另一包能逐个选择、继续变形并分支复用的新对象，再单独评估场景模型。当前的属性冲突、文字 UV、轮廓、连续变形、2.5D、替换与快门模糊均可在 v2 边界内平滑演进。

**历史资料**　[原路线图](mkfx-sdk-roadmap.md)、[早期接口草案](mkfx-sdk-v3-design.md)、[原 v3 方案与验收样例](mkfx-sdk-v3-plan.md)、[原工作量估算](mkfx-sdk-v3-estimate.md)只供查阅。当时的切换要求、阶段编号、排期和封板条件均已撤销。现有接口和行为以可运行的 v2 与测试为准。

---

<a id="checks"></a>

## 14. 每个增强模块的交付检查

- **兼容与准入**　保持 `packageVersion = 3`，本轮重新冻结 2.10，按迁移指引更新旧调用方（允许 P0 切线性预乘 `RGBA16F` 带来与 sRGB 半透明混合的预期差异并更新基线）。新增能力按目标、阶段和资源显式声明（支持 `requires` 与带静态校验 fallback 的 `optionalRequires`）。P0 解除[包选择器](../../backend/src/MakoKaraGenerator.Core/Effects/EffectPackageProfiles.cs)对 `2.0.x` 的锁死，改为显式 `2.x` 次版本支持表，每批升次版本时同步更新支持表、编译器、[宿主准入](../../backend/src/MakoKaraGenerator.Backend.Hosting/WorkerPackageProfileAdmission.cs)、[真实 Worker](../../backend/src/MakoKaraGenerator.Backend.Worker/WorkerPackageProfiles.cs)、DevKit 和[公开接口快照](../../backend/tests/MakoKaraGenerator.Scripting.Tests/Snapshots/sdk-v2-public-surface.txt)，绝不盲目放宽整个主版本。
- **能力与资源**　覆盖启用实例和样式、模板等源材质引用。缺失必需能力时明确拒绝，可选能力只走静态验证过的同包替代分支。保留纯度分析、帧句柄生命周期、表面与顶点资源预算、零 GPU 回读原则与 Worker 隔离。失败或取消不发布半帧。
- **持久化与协议**　仅在实际改变持久化结构时（如 P8 最小 `MotionBlur` 配置）递增 [Project.CurrentSchemaVersion](../../backend/src/MakoKaraGenerator.Core/Projects/Project.cs) 并维持 `JsonUnmappedMemberHandling.Disallow`。涉及 HTTP 合同时同步 `backend/tools/backend-api-contract/`、重新冻结 `backend/web/` 并同步 `frontend/src/protocol/`，运行 `freeze.py --check`、`validate.py` 与 `contract.test.ts` 验证零漂移。产品版本号按仓库发布流程单独决定。
- **回归与性能**　复用[文字分区](../../backend/tests/MakoKaraGenerator.Rendering.Tests/V2TextPartitionTests.cs)、[层序](../../backend/tests/MakoKaraGenerator.Rendering.Tests/TransformZOrderRenderingTests.cs)、[扫字羽化](../../backend/tests/MakoKaraGenerator.Rendering.Tests/WipeFeatherRenderingTests.cs)、[退场副本](../../backend/tests/MakoKaraGenerator.Rendering.Tests/V2ExitPackageTests.cs)、[Warp 像素](../../backend/tests/MakoKaraGenerator.Rendering.Tests/WarpPixelRenderingTests.cs)和[粒子边界](../../backend/tests/MakoKaraGenerator.Rendering.Tests/V2ParticleBoundaryTests.Sampling.cs)基线。按模块检查普通与透明输出、冷启动、重复、倒序、取消重试、分段导出及不同分辨率。记录采样次数、峰值表面、帧耗时和设备条件，区分通过与跳过。
- **贯穿组合镜头**　同一行挂独立入场、金属扫字与退场包。P1–P4 先验证错峰、字簇透明、真实轮廓、Local UV、注音和粒子锚点；P5–P7 验证浮点表面/SDF、音画联动与 2.5D/残影；P8 具备本体替换与快门运动模糊后，验证 10.000 s 开始碎散、10.800 s 隐藏、延寿 400 ms 的完整镜头——直接跳到 10.950 s 应得到 950 ms 的碎散年龄，材质取当前时刻，11.200 s 旧副本消失，新句与老句不争用同一装载身份。
