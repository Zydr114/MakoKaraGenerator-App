# 静态元数据创建器与区域多行并显实施文档（方案 B）

本实施文档基于提交 `8e660b6`（工程 Schema v35、歌词 Schema v21、HTTP 合同 `1.62.0`、产品 `0.120.2`）的现有源码制定，旨在以**最小改动、零格式断代**的方式，解决静态叠加文字（如 0–8 秒多行片头标题/歌手分色、全片左上角常驻角标）创建繁琐与单分支无法同帧多行并显的问题。

---

## 1. 设计原则与范围边界

### 1.1 硬性约束

- **零工程 Schema 升级**：严格保持 `Project.CurrentSchemaVersion = 35` 与 `LyricsDocument.CurrentSchemaVersion = 21`，不新增枚举值、不改持久化 DTO，**现有 `0.120.2` 工程 100% 直接打开与保存**。
- **零 HTTP API 合同与 Worker 快照变更**：不新增路由或命令类型，不修改 `backend/web/*` 冻结产物与 `SnapshotJsonContract` 白名单。
- **严守布局与动画解耦**：布局容器仅负责几何排布与显示/隐藏；片头或角标的淡入淡出等动效一律继续由既有 SDK v2 模板与效果包承载。
- **零历史行为回归**：后端多行并发采样仅对 `Custom` 角色的静态独立分支生效，不改变 `Primary`、`Translation`、`Annotation`、`Karaoke`、`SlotSequence` 或 `FollowPrimary` 的任何既有行为。

### 1.2 核心设计思想：按「画面区域」分分支

在当前场景树架构中，每个分支拥有独立容器 `branch/<branchId>/display/regular`，且 Skia 渲染管线已经具备同容器多行静态竖排引擎（`ArrangeStaticRows`）与组包围盒聚合能力（`MeasureFrameElements`）。因此：

- **同一视觉区域内的多行静态文字 → 放入同一条 `Custom` 分支**（例如 0–8 秒居中的「标题 / 歌手 / 专辑」3 行）。同一容器自动竖排防压字，改任意行字号自动重算行距，编排页可整块拖动并可挂同一个组级进出场模板。
- **画布不同角落的独立区域 → 各自对应一条 `Custom` 分支**（例如「片头信息」与「常驻角标」共 2 条分支）。各自拥有独立的锚点（`Center` vs `TopLeft`）、显示周期、拖拽选框与布局参考占位，互不干扰。

---

## 2. 典型验收场景与工程数据映射

以 **90 秒成片、首句主歌词在 8 秒开始** 为标准样例：

| 区域分支（均复用 `role: "custom"`, `timingMode: "independent"`） | 容器默认位置（`orchestration.setLayoutDefaultPlacement`） | 分支内行与显示区间 | 样式与分色映射（复用既有能力） |
| --- | --- | --- | --- |
| **分支 1：`片头信息`** | `position: { x: 0.5, y: 0.35 }`<br>`anchor: "Center"` | 行 1：`歌曲标题`（`0 ~ 8s`）<br>行 2：`演唱：歌手甲 ／ 歌手乙`（`0 ~ 8s`）<br>行 3：`专辑名`（`0 ~ 8s`） | 行 1/3：可选行模板或直接字号覆盖；<br>行 2：通过 `lyrics.resplitLine`（`estimateTimes: false`）切为 `["演唱：", "歌手甲", " ／ ", "歌手乙"]` 四个无时间 Token，分别给 `歌手甲`、`歌手乙` 分配 Token 模板或 `unsung.fill` 颜色覆盖 |
| **分支 2：`常驻角标`** | `position: { x: 0.04, y: 0.04 }`<br>`anchor: "TopLeft"` | 行 1：`歌手甲・歌手乙 / 歌曲名`（`0 ~ 90s`）<br>（可选行 2：副标题/出处） | 行级小字号模板或直接覆盖；如需角标内歌手同样分色，同样按无时间 Token 切分并赋未唱色/模板 |

效果验证预期：
- `0s <= t < 8s`：画布中上部同时显示片头 3 行（歌手甲/乙分别呈现各自的未唱色），左上角同时显示常驻角标；
- `t >= 8s`：片头 3 行消失，角标位置与尺寸**零跳变**，主歌词正常逐字高亮；
- 修改片头标题字号后，片头 3 行自动重算纵向间距，不互相遮挡；
- 在编排页点击「片头信息」容器可整体拖动 3 行，双击其中某行可单独做 `LocalTransform` 微调；点击「布局参考」模式可正常看到两个区域容器。

---

## 3. 后端最小改动设计

### 3.1 解锁 `Custom` 静态独立分支同帧多行采样

**涉及文件**：
- [LyricSceneSampler.cs](../../backend/src/MakoKaraGenerator.Rendering.Abstractions/LyricSceneSampler.cs)（`SampleIndependent`，约 L111–L133）
- [LyricSceneSampler.LeadIns.cs](../../backend/src/MakoKaraGenerator.Rendering.Abstractions/LyricSceneSampler.LeadIns.cs)（`SamplePreparedProgram`，约 L109–L141）

**改动要点**：
1. 在 `LyricSceneSampler` 新增共享判定辅助方法：
   ```csharp
   private static bool AllowsConcurrentStaticLines(LyricBranch branch, LyricBranchPresentation presentation)
       => branch.Role == LyricBranchRole.Custom
           && branch.TimingMode == LyricBranchTimingMode.Independent
           && presentation.PolicyFor(branch) == LyricBranchAnimationPolicy.Static
           && presentation.SlotSequenceProfile is null;
   ```
2. 在 `SampleIndependent` 中，跳过单行 `LyricSampler.Sample` 前先判断 `AllowsConcurrentStaticLines(branch, presentation)`：
   - 为 `true` 时，按分支内原行序遍历 `segment.Lines`，筛选所有满足 `LyricSampler.TryGetUsableRange(line.Time, out long start, out long end) && start <= timeUs && timeUs < end` 的行；
   - 对每一条命中行，计算 `sourceIndex = LyricDisplaySegmentResolver.IndexOf(branch, line.Id)`，调用 `CreateSample(snapshot, branch, LyricSampler.SampleLine(line, timeUs, sourceIndex))` 并设置 `DisplayContainerId = containerId`、`Presentation = presentation`、`DisplayClipId = segment.Clip?.Id`、`Placement = presentation.DefaultPlacement`、`BindingId = Binding(containerId, line.Id)`；
   - 保持文档行序返回全部 `SceneLineSample`。
   - 为 `false` 时，完全沿用既有 `LyricSampler.Sample` 单行逻辑。
3. 在 `SamplePreparedProgram`（L114–L115）中，对非槽位活跃项折叠为 `.Last()` 的条件同步豁免 `AllowsConcurrentStaticLines(branch, snapshot.LyricPresentation.ResolveDisplay(branch.Id, occurrence.Segment.ContainerId(program)))`，避免在启用准备阶段逻辑时意外将多行折叠回单行。

**既有下游兼容性核对（无需改动）**：
- `LyricSceneSampler.LoadIdentity.cs`：已遍历 `snapshot.Lyrics.AllLines` 收集全部起止时间边界，并在每个边界调用 `SampleLines` 追踪 `BindingId` 集合，多行各自拥有独立 `BindingId`，某行退场不会影响同行其余行的装载连续性。
- `TimelineProjection.cs` & `PureSourceIndexes.cs`：同样基于全量行时间边界与 `BindingId` 集合做左右差分，天然产出每行独立的 `BindingEntered` / `BindingLeft` / `ElementVisible` / `ElementHidden`。
- `SkiaSceneGeometry.SceneFrame.cs`：`Group()` 节点已自动合并容器下全部在场行的 `WorldCorners`。
- `SkiaRenderPipeline.cs` & `SkiaRenderPipeline.Capture.cs`：按 `frame.Lines` 顺序逐行绘制与捕获；Token 未唱分色路径（`DrawChangedFamilies`）已原生支持无时间 Token。

### 3.2 `ArrangeStaticRows` 顶对齐锚点与 `Custom` 行距打磨

**涉及文件**：
- [SkiaSceneGeometry.SceneLayout.cs](../../backend/src/MakoKaraGenerator.Rendering.Skia/SkiaSceneGeometry.SceneLayout.cs)（`ArrangeStaticRows`，约 L10–L61）

**现有行为问题**：
1. L37–L38 始终把 `DefaultPlacement.Position.Y` 当作整组多行的**纵向中心**（`cursor = Math.Clamp(center - total * fit / 2, top, bottom - total * fit)`）。若左上角角标容器有 2 行且 `DefaultPlacement.Anchor` 为 `TopLeft`（例如 `Position.Y = 0.04`），按中心向上伸展一半高度会顶到画布顶边，与单行 `TopLeft` 锚点语义不一致。
2. L34 行距写死为 `const double gap = 6`。对 24–32px 的翻译行合适，但对 60px 标题 + 36px 歌手信息明显过挤。

**改动要点**：
1. **按锚点对齐整组纵坐标**：
   - 当 `branch.DefaultPlacement?.Anchor` 为 `ScenePlacementAnchor.TopLeft` 或 `ScenePlacementAnchor.TopCenter` 时，基准纵坐标 `anchorY = branch.DefaultPlacement.Position.Y * height` 作为多行块**顶边**：
     `cursor = Math.Clamp(anchorY, top, Math.Max(top, bottom - total * fit))`；
   - 当 `Anchor` 为 `ScenePlacementAnchor.BottomRight` 时，`anchorY` 作为多行块**底边**：
     `cursor = Math.Clamp(anchorY - total * fit, top, Math.Max(top, bottom - total * fit))`；
   - 其余锚点（`Center`、`LeftCenter`、`RightCenter` 或 `DefaultPlacement == null`）保持既有**居中**计算逻辑不变。
2. **`Custom` 分支自适应行距（保持既有翻译测试零像素漂移）**：
   - 若分组内行属于 `LyricBranchRole.Custom`，相邻第 `i` 行与第 `i + 1` 行间距取 `Math.Max(6d, Math.Round(Math.Min(fontSize[i], fontSize[i + 1]) * 0.25d))`（在等比缩放时同乘 `fit`）；
   - 非 `Custom` 分支保持原 `gap = 6` 常量，确保已有翻译流式排版回归测试像素完全一致。

### 3.3 单句微调预览几何与实播帧对齐

**涉及文件**：
- [SkiaSceneGeometry.Geometry.cs](../../backend/src/MakoKaraGenerator.Rendering.Skia/SkiaSceneGeometry.Geometry.cs)（`SampleEditingFrame`，约 L49–L100）

**改动要点**：
- 在 `SampleEditingFrame` 的非槽位分支（L86）中，若 `branch.Role == LyricBranchRole.Custom && branch.TimingMode == LyricBranchTimingMode.Independent && presentation.PolicyFor(branch) == LyricBranchAnimationPolicy.Static && selected.Time is { IsValid: true } selectedTime`：
  - 按分支内行序找出所有同属该默认容器、具有有效时间且与 `selectedTime` 存在交集（`t.StartUs < selectedTime.EndUs && selectedTime.StartUs < t.EndUs`）的行，全部加入 `lines`；
  - 随后统一经过 `ArrangeStaticRows` 与测量。
- 这样编排页调用 `GetLocalTransformGeometry(snapshot, lineId)` 时，单句微调的参考坐标与实播帧中该行经 `ArrangeStaticRows` 排布后的位置 100% 一致，不会出现“选中微调时跳到容器中心、松手又回到第 2 行位置”的错位。

### 3.4 静态 `Custom` 分支不生成行级演唱播放头

**涉及文件**：
- [PlaybackProjection.cs](../../backend/src/MakoKaraGenerator.Rendering.Abstractions/PlaybackProjection.cs)（`Sources`，约 L48–L79）
- [TimelineProjection.cs](../../backend/src/MakoKaraGenerator.Scripting/Projection/TimelineProjection.cs)（`AddPerformance`，约 L50–L70）
- [PureSourceIndexes.cs](../../backend/src/MakoKaraGenerator.Scripting/Projection/PureSourceIndexes.cs)（`BuildCursors`，约 L270–L301）

**改动要点**：
- 当一个分支同时满足 `branch.Role == LyricBranchRole.Custom && presentation.PolicyFor(branch) == LyricBranchAnimationPolicy.Static` 且行内没有逐字时间时，其行时间表达的是**静态显示区间**而非卡拉 OK 演唱扫描进度：
  - 在 `PlaybackProjection.Sources`、`TimelineProjection.AddPerformance` 与 `PureSourceIndexes.BuildCursors` 中跳过为这类 `Custom` 静态无字时间行生成 `ProgressSource.Line` 级播放头 / `LinePerformanceStarted|Completed` 事件；
  - 仍完整保留 `BindingEntered` / `BindingLeft` / `ElementVisible` / `ElementHidden` 显示生命周期事件，因此入场/退场类 `.mkfx` 效果包正常工作，同时 0–90s 常驻角标不会被全局光标跟随类效果包误判为演唱播放头。
- **回归注意**：实施时运行 `MakoKaraGenerator.Scripting.Tests` 与 `MakoKaraGenerator.Rendering.Tests`，确认没有依赖 `Custom` 静态分支产生 `LinePerformanceStarted` 的既有测试（若有，在实现时按测试语义明确区分）。

### 3.5 确认无需改动的后端模块

以下模块经源码核查已天然满足方案 B，无需改动：
- **领域模型与持久化**：`Project.cs`、`LyricBranch.cs`、`LyricPresentationDefinition.cs`、`ProjectStore.cs`、`ProjectDtoMapper*.cs`；
- **校验器**：`ProjectValidator.cs`（L223 仅在 `StartUs < previousLineStartUs` 时报 `LinesOutOfOrder`，同起点 0s 多行无警告；L540 已对 `Static` 无时间 Token 放行）；
- **样式解析与渲染**：`PresetStyleResolver.cs`、`PresetSceneStyleProjection.cs`、`SkiaRenderPipeline.cs`、`SkiaRenderPipeline.FamilyTransforms.cs`、`LayoutReferenceScene.cs`；
- **命令路由与合同**：`MakoKaraGenerator.Backend.Contracts`、`MakoKaraGenerator.Backend.Hosting`、`SnapshotJsonContract.cs`、`backend/web/*`。

---

## 4. 前端实现设计

### 4.1 入口与 Store 透传

1. **[App.tsx](../../frontend/src/editor/App.tsx)**（约 L210）：将已有的 `library`（`TemplateLibraryStore` 实例）传入 `<Workspace ... library={library} />`。
2. **[Workspace.tsx](../../frontend/src/editor/workspace/Workspace.tsx)**（约 L60、L525）：接收 `library?: TemplateLibraryStore | null`，继续透传给 `<LinePane ... library={props.library} />`。
3. **[LinePane.tsx](../../frontend/src/editor/lyrics/LinePane.tsx)**（约 L133–L146）：
   - 在左栏顶部「添加歌词」下拉菜单中新增项：
     - `id="metadata"`，图标 `subtitles`（或 `title`），文案「创建静态元数据…」；
     - 启用条件：`!state.summary.isReadOnly && !!state.branches && session.supportsCommand('lyrics.addTranslationBranch') && session.supportsCommand('lyrics.configureBranch') && session.supportsCommand('lyrics.applyTextDiff') && session.supportsCommand('lyrics.setTimeRange')`。
   - 保持现有「导入文件…」「粘贴文本…」位置和行为不变。

### 4.2 纯领域草稿模型与校验

新增纯函数模块：`frontend/src/editor/model/metadata-creator.ts`（零 React 依赖，便于 Vitest 单测）。

**核心数据结构**：

```ts
export type MetadataPositionPreset =
  | 'introCenterTop'   // { x: 0.5, y: 0.35 }, anchor: 'Center'
  | 'center'           // { x: 0.5, y: 0.50 }, anchor: 'Center'
  | 'topLeft'          // { x: 0.04, y: 0.04 }, anchor: 'TopLeft'
  | 'topCenter'        // { x: 0.5, y: 0.04 }, anchor: 'TopCenter'
  | 'bottomRight'      // { x: 0.96, y: 0.94 }, anchor: 'BottomRight'
  | 'custom';

export type MetadataTimeKind = 'intro' | 'fullDuration' | 'custom';

export type MetadataStyleChoice =
  | { kind: 'inherit' }
  | { kind: 'template'; libraryId: TemplateLibraryId; templateId: string; templateRevision: string; name: string }
  | { kind: 'solidColor'; color: StyleColor }; // 仅用于 Token 快速分色

export interface MetadataSegmentDraft {
  id: string;            // 仅前端草稿 React key
  text: string;
  style: MetadataStyleChoice;
}

export interface MetadataLineDraft {
  id: string;
  mode: 'plain' | 'segmented';
  /** mode === 'plain' 时的整行文本 */
  text: string;
  /** mode === 'segmented' 时的有序片段；提交时直接拼接为整行正文并 resplitLine */
  segments: MetadataSegmentDraft[];
  /** 行级模板（仅 line/composite 且不含冲突目标） */
  lineTemplate: Extract<MetadataStyleChoice, { kind: 'inherit' | 'template' }>;
  /** 可选快速字号覆盖（px，通过 styles.patch 写入 typography.fontSizePx）；null 表示继承 */
  fontSizePx: number | null;
}

export interface MetadataBlockDraft {
  id: string;
  enabled: boolean;
  /** 分支名称，如「片头信息」「常驻角标」 */
  name: string;
  /** 新建分支，或追加/替换到已有 custom 分支 */
  targetBranchId: string | null;
  positionPreset: MetadataPositionPreset;
  placement: OrchestrationPlacement;
  timeKind: MetadataTimeKind;
  startUs: number;
  endUs: number;
  lines: MetadataLineDraft[];
}
```

**内置起步场景工厂（纯函数）**：
1. `createIntroAndWatermarkPreset(context)`（默认选中）：
   - 自动推导建议时间：
     - `introEndUs`：取主歌词中**第一句已定时行的起点**（若 `> 0`），否则默认 `8_000_000`（8 秒）；
     - `fullEndUs`：取 `settings.outputDurationUs ?? settings.audioDurationUs`（若无则取主歌词末行终点，再无则回退 `90_000_000` 并在界面给出明确提示）。
   - 生成两个默认区块：
     - **区块 1「片头信息」**：`introCenterTop`，`0 ~ introEndUs`，包含 3 行：
       1. 普通行：歌曲标题（占位提示或工程名 `settings.name`，快速字号可设如 `64` 或选模板）；
       2. 分色行：`["演唱：", "歌手甲", " ／ ", "歌手乙"]`（`歌手甲`、`歌手乙` 预置不同区分色，支持一键增删歌手、改前缀/分隔符、切换为 Token 模板）；
       3. 普通行：专辑名 / 制作信息（可选，支持删除或继续加行）。
     - **区块 2「常驻角标」**：`topLeft`，`0 ~ fullEndUs`，包含 1 行（可切换普通/分色或再加第 2 行，快速字号如 `28` 或选角标模板）。
2. `createIntroOnlyPreset(context)`：仅生成区块 1（片头多行）。
3. `createBlankBlockPreset(context)`：单个空白静态区域块。

**纯校验函数 `validateMetadataDraft(blocks)`**：
- 至少启用 1 个区块；
- 每个启用区块：`name.trim()` 非空；`startUs >= 0` 且 `endUs > startUs`；`placement` 坐标有限且 `scale > 0`；至少包含 1 行；
- 每一行：实际拼接正文非空；若为 `segmented` 模式，至少 1 个非空片段，丢弃空片段前提示或拒绝空片段（避免 `ProjectValidator` 报 `EmptyText`）；
- 返回逐字段错误表，供表单就地展示，提交前拦截一切非法输入。

### 4.3 基于现有命令的提交流水线

新增模块：`frontend/src/editor/lyrics/metadata-creator-submit.ts`。

**样式分层依据**：经核查 [PresetStyleResolver.cs#L87-L105](../../backend/src/MakoKaraGenerator.Core/Projects/PresetStyleResolver.cs#L87-L105)，解析顺序为：
`工程基线 → 分支覆盖 → 分支模板 → 节点模板 → 行覆盖 → 行模板 → Token 覆盖 → Token 模板`。
因此：
- 行级套用模板（`presetApplications.apply`）或快速字号（`styles.patch` `typography.fontSizePx`）+ 歌手名套用 Token 模板（`presetApplications.apply`）或快速颜色（`styles.patch` `unsung.fill`）**完全正交、无冲突**；
- 若用户后续去外观页给歌手 Token 另选模板，Token 模板会直接覆盖先前的 `token.StyleOverride`，无缝衔接。

**精确命令编排（最小请求数，零新后端 API）**：

对用户确认提交的所有启用区块 `blocks`：

1. **阶段 1 — 创建缺失分支**：
   - 对每个 `targetBranchId === null` 的区块，顺序调用：
     `session.command({ type: 'lyrics.addTranslationBranch', name: block.name.trim(), language: null })`
   - 从响应 `branchResult.selectedBranchId` 收集正式 `branchId`。
2. **阶段 2 — 一次 `project.applyEdits` 完成分支配置、整块建行与容器定位**：
   - 合并所有区块的以下编辑为单次 `session.applyEdits(stage2Edits)`：
     - `lyrics.configureBranch`：`{ branchId, name, language: null, role: 'custom', timingMode: 'independent' }`
     - `lyrics.applyTextDiff`：`{ branchId, lines: block.lines.map(l => ({ text: resolveLineText(l) })) }`（若写入已有分支且选择“追加”，则保留已有行并追加新行）
     - `orchestration.setLayoutDefaultPlacement`：`{ containerId: "branch/" + encodeURIComponent(branchId) + "/display/regular", placement: block.placement }`（后端 `TrySetLayoutDefaultPlacement` 会调用 `WithDefaultPrograms`，新建分支立即可用）
3. **阶段 3 — 读取新建 `lineId`，一次 `project.applyEdits` 写入时间、分词、行字号与行模板**：
   - 等待 `session` 同步至最新修订，从 `session.state.linesByBranch[branchId]` 按顺序取出本次新建行的权威 `lineId`；
   - 合并为单次 `session.applyEdits(stage3Edits)`：
     - 每行 `lyrics.setTimeRange`：`{ target: { branchId, lineId }, startUs: toMicros(block.startUs), endUs: toMicros(block.endUs) }`
     - 分色行 `lyrics.resplitLine`：`{ target: { branchId, lineId }, segments: nonEmptySegmentTexts, estimateTimes: false }`
     - 行快速字号（仅当未选行模板且 `fontSizePx != null` 且后端支持 `styles.patch`）：
       `{ type: 'styles.patch', targets: [{ kind: 'line', branchId, lineId }], changes: [{ property: 'typography.fontSizePx', value: line.fontSizePx }] }`
     - 行模板（若已选且后端支持 `presetApplications.apply`）：按同一模板分组批量发 `presetApplications.apply`（`targets: [{ kind: 'line', branchId, lineId }, ...]`）
4. **阶段 4（按需）— 读取切分后的 `tokenId`，一次 `project.applyEdits` 写入歌手 Token 分色/模板**：
   - 仅当存在带 `solidColor` 或 `template` 的分色片段时执行；
   - 等待 `session` 同步至阶段 3 修订，按行内下标取出权威 `tokenId`（核对 `token.text === segment.text` 防错位）；
   - 合并为单次 `session.applyEdits(stage4Edits)`：
     - `solidColor`：`{ type: 'styles.patch', targets: [{ kind: 'token', branchId, lineId, tokenId }], changes: [{ property: 'unsung.fill', value: { material: { kind: 'solid', color } } }] }`
     - `template`：`presetApplications.apply`（`targets: [{ kind: 'token', branchId, lineId, tokenId }]`）
5. **收尾**：刷新 `orchestration` / `appearance`（利用现有修订监听自动失效），保持或切换选中到首个新建的静态区块分支，弹出成功提示并附「前往编排页微调」「前往外观页精调」快捷引导。

**错误处理原则**：
- 若某一阶段被后端拒绝（如修订冲突 409 或模板修订失效），立即中止后续阶段、**保留弹窗草稿不丢失**，并明确告知用户“已完成哪些步骤、哪一步失败”，便于调整或撤销。

### 4.4 创建器弹窗 UI 设计

新增组件：`frontend/src/editor/lyrics/MetadataCreatorDialog.tsx`（及配套精简样式）。

- **布局结构**：沿用现有 `FormDialog`（左/主区为区块与行编辑器，顶部提供「起步模板」切换条：`片头 + 常驻角标` / `仅片头信息` / `空白区块`）。
- **区块卡片**：
  - 头部：启用开关、区块名称、删除区块按钮；
  - 位置与时间行：位置预设下拉（片头居中 / 居中 / 左上角 / 顶部居中 / 右下角 / 自定义 X/Y/锚点）+ 时间策略（片头至首句主歌词 / 全片时长 / 自定义起止时间，使用现有 `formatTime` / `parseTime`）；
  - 行列表：每行支持：
    - 切换「普通文本」与「分色片段」（在分色模式下提供紧凑的“前缀 + 歌手芯片列表 + 分隔符”编辑体验，每个歌手芯片可一键选色板/自定义色或从 `TemplateLibraryStore` 选择适用于 `token` 的模板）；
    - 行级外观：下拉选择适用行模板（按 `applicability(summary, 'line')` 过滤），或填写快速字号；
    - 行序上移/下移/增删。
- **底部实时摘要**：显示将创建的分支数、总行数、若存在“成片时长未确定”时的清晰提示。

### 4.5 辅助体验打磨

1. **主歌词打轴画布 Ghost 去噪**（[LyricsStageCanvas.tsx#L98-L108](../../frontend/src/editor/lyrics/LyricsStageCanvas.tsx#L98-L108)）：
   - 在 `computeGhostMap` 中过滤 `otherBranches` 时跳过 `b.role === 'custom'`（或仅在未显式关联 `primaryLineId` 时跳过 `custom` 分支的时间重叠匹配），防止 0–90 秒常驻角标和片头贴在主歌词的每一句下方干扰打轴。
2. **常驻角标同步至成片末尾（轻量替代动态全片模式）**：
   - 新增纯辅助函数 `findFullDurationCustomLines(branches, linesByBranch, outputDurationUs)`：找出 `role === 'custom'` 且 `timingMode === 'independent'`、起点为 `0` 且终点与当前 `outputDurationUs` 不一致的长跨度候选行；
   - 在创建器弹窗顶部（或后续扩展至工程设置时长栏）检测到差异时，提供一键「将常驻条目终点同步到当前成片时长」按钮，通过单次 `project.applyEdits`（多条 `lyrics.setTimeRange`）完成更新。
3. **多行重叠行的选择与编辑**：
   - 同一 `Custom` 分支内同时间段的 3 行在左侧 `LineList` 中各自独立展示，可直接点击每一行修改文本、重切词元或微调起止时间；
   - 外观页目标树与编排页 `SceneCanvas` 双击均支持按稳定 `lineId` 精确选中各行，首期无需改造 Canvas 时间轴为多道重叠轨道。

---

## 5. 分步实施计划与提交边界

严格遵循 `AGENTS.md` §2.1：每完成一个逻辑步骤、通过对应编译与测试后立即 `git commit`（只暂存当前步骤相关文件，严禁全量 `git add -A`）。

| 步骤 | 实施范围 | 对应提交建议 | 提交前必跑验证 |
| --- | --- | --- | --- |
| **Step 1：后端多行采样与静态竖排增强** | `LyricSceneSampler.cs`、`LyricSceneSampler.LeadIns.cs`、`SkiaSceneGeometry.SceneLayout.cs`、`SkiaSceneGeometry.Geometry.cs`、`PlaybackProjection.cs`、`TimelineProjection.cs`、`PureSourceIndexes.cs` + 后端单元/渲染回归测试 | `feat(rendering): support concurrent static lines in custom branches` | `dotnet build backend/MakoKaraGenerator.slnx --no-restore -p:MakoMediaPresentationEnabled=false`<br>`dotnet test backend/MakoKaraGenerator.slnx --no-build --no-restore -m:1 --filter "Category!=PublishedServer&Category!=RequiresVulkan" --blame-hang-timeout 90s --blame-hang-dump-type none`<br>`python3 backend/tools/backend-api-contract/freeze.py --check` |
| **Step 2：前端打轴去噪与创建器纯模型** | `LyricsStageCanvas.tsx`（Ghost 过滤 `custom` 分支）、`frontend/src/editor/model/metadata-creator.ts` + 对应 Vitest 单测 | `feat(frontend): add static metadata creator model and filter custom ghosts` | `pnpm --dir frontend run typecheck`<br>`pnpm --dir frontend run test:unit` |
| **Step 3：前端提交执行器与创建器弹窗 UI** | `frontend/src/editor/lyrics/metadata-creator-submit.ts`、`MetadataCreatorDialog.tsx`、`App.tsx`、`Workspace.tsx`、`LinePane.tsx` + 交互与命令编排单测 | `feat(frontend): add static metadata creator dialog in lyrics pane` | `pnpm --dir frontend run typecheck`<br>`pnpm --dir frontend run test:unit`<br>`pnpm --dir frontend run build` |
| **Step 4：端到端验收与文档核对** | 浏览器/桌面实测 90 秒样例（预览、编排页拖拽、布局参考、外观页模板、透明/不透明导出、旧工程打开兼容性） | 按需补充回归修复提交 | 全量后端测试 + 前端 typecheck/test:unit/build + `pnpm run test:root` + `freeze.py --check` |

---

## 6. 测试与验收清单

### 6.1 后端自动化回归测试（Step 1 新增）

1. **同帧多行采样**：`Custom` + `Independent` + `Static` 分支内 3 行同为 `0..8s` 时，`LyricSceneSampler.SampleFrame` 返回全部 3 行且保持文档行序与各自稳定 `BindingId`；第 1 行在 `5s` 提前结束时，第 2、3 行在 `5s` 之后仍可见且 `BindingId` 连续不变。
2. **其他角色零回归**：`Translation` + `Independent` 分支有重叠行时仍沿用既有单行选择规则。
3. **自动竖排与锚点语义**：
   - `Center` 锚点 3 行（字号 64/36/28）渲染后纵向不重叠、字号调大时间距同步张开且自动重排；
   - `TopLeft` 锚点 2 行角标顶部对齐 `Position.Y`，不因行高增加而向上溢出；
   - 与另一条片头 `Custom` 分支同屏存在时，8 秒片头消失前后，角标分支像素坐标与边界完全一致。
4. **Token 分色静态渲染与校验**：分色歌手行无任何 Token 时间，`SkiaRenderPipeline` 渲染出两个歌手各自的未唱填充色，且 `ProjectValidator.Validate(..., ValidationContext.Export)` 零 Error。
5. **单句微调一致性**：`GetLocalTransformGeometry` 返回的几何位置与 `GetSceneFrame(..., timeUs)` 中同一行的基础位置一致。
6. **播放头隔离**：`Custom` 静态行触发 `BindingEntered`/`BindingLeft` 显示事件，但不向全局 `PlaybackProjection` 注入行级演唱光标。
7. **Schema 与合同零漂移**：工程保存/重开仍为 Schema v35，`freeze.py --check` 通过。

### 6.2 前端自动化测试（Step 2–3 新增）

1. **草稿模型单测**：
   - 默认预设正确推导主歌词首句起点与成片时长（及无打轴/无时长时的安全回退）；
   - 分色片段拼接校验、非法时间区间/空正文拦截。
2. **命令流水线单测（Mock `EditorSession`）**：
   - 校验多区块生成发出的命令顺序、载荷格式（`role: 'custom'`, `timingMode: 'independent'`, `estimateTimes: false`, `branch/<id>/display/regular`, `unsung.fill` 与 `presetApplications.apply`）；
   - 校验中间阶段报错时中止后续调用且保留草稿。
3. **Ghost 去噪单测**：验证 `0..90s` 的 `custom` 分支不再出现在主歌词每行的伴随 Ghost 列表中，而 `translation` 分支伴随预览保持原样。
4. **常驻角标时长同步单测**：成片时长从 90s 改为 120s 后，同步函数准确识别角标行并生成 `lyrics.setTimeRange` 批处理。

### 6.3 产品验收场景

- 在 90 秒工程中用创建器一键生成「片头 3 行（0–8s，含歌手分色）+ 左上角常驻角标（0–90s）」：
  - `t = 0s`、`4s`、`7.9s`：同屏可见片头 3 行与左上角角标，两个歌手名呈各自未唱色；
  - `t = 8.0s`、`45s`、`89.9s`：仅剩左上角角标与当前主歌词，角标坐标零抖动，主歌词正常逐字高亮；
  - 编排页可整体拖动片头容器与角标容器，布局参考模式正常显示两容器，双击单行微调不跳变；
  - 外观页可为片头容器挂组级淡入淡出模板、为歌手 Token 更换模板；
  - 保存后关闭重开完全一致，旧版 `0.120.2` 工程正常打开，MP4 与 MOV 透明导出均成功。

---

## 7. 后续可选扩展（非首期范围）

以下能力不影响方案 B 落地，若实际使用后确有需要，可在后续迭代中平滑追加：
- **单步原子撤销创建**：在**不改 Schema** 的前提下，新增一条轻量的后端命令（允许一次请求内创建多个静态分支及其初始行、位置与模板），再按流程重新冻结 HTTP 合同；
- **时间轴重叠行分道显示**：若同一静态区域分支内频繁混排错开时间段的多行，再增强 `Timeline.tsx` 的同轨分道渲染与边界拖拽。
