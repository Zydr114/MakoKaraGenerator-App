# 静态元数据创建器与区域多行并显实施文档（方案 B）

> **状态**：历史归档（该功能已合入主线；当前主线已演进至产品 `0.121.0` / 工程 Schema v36 / HTTP 合同 `1.64.0`，原文基于 `0.120.2` 保留供追溯）。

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

`frontend/src/editor/model/metadata-creator.ts` 的 `MetadataBlockDraft` 保存区块标识、启用状态、名称、目标分支、位置预设与 `OrchestrationPlacement`、时间策略与起止微秒。每块用 `text` 保存多行原文，用 `template` 保存一个可选模板。默认值 `null` 表示继承外观。选中的 `MetadataTemplate` 记录作用范围（`branch` 或 `line`）、库 ID、模板 ID、选择时的库修订以及显示名称。

`parseMetadataLines(text)` 按输入顺序解析正文，忽略纯空白行，保留其余行的首尾空格。普通行直接写入；带 `|` 的行复用 `token-segments.ts` 的 `SEPARATOR` 和 `parseSegments`，丢弃零长度片段，保留空格片段。去掉分隔符后正文须有非空白字符，相邻片段须在 Unicode 字素边界分开。错误标出文本域内的原始行号。两个及以上有效片段触发切词。

- `createIntroAndWatermarkPreset(context)` 默认生成两个继承外观的区块。片头居中偏上，三行依次为工程名（为空时用「歌曲标题」）、`演唱：|歌手甲| ／ |歌手乙`、`专辑名`。左上角常驻角标为一行 `歌手甲・歌手乙 / 标题`，其中标题与片头首行相同。
- 两块均从 0 开始。片头取第一条已定时主歌词的正起点，缺失或为 0 时取 8 秒。角标依次取正的成片时长、音频时长、最后一条已定时主歌词终点，均不可用时取 90 秒并标记 `fullDurationSource: 'fallback'`。
- `createIntroOnlyPreset` 只生成片头，`createBlankBlockPreset` 生成居中、使用自定义时段、名称与正文待填写的区块。

`validateMetadataDraft(blocks)` 返回逐字段错误。至少启用一个区块；启用区块须有名称及有效正文，起止时间为安全整数微秒且满足 `0 <= startUs < endUs`，位置坐标、旋转角、锚点和正缩放须有效。

### 4.3 基于现有命令的提交流水线

`frontend/src/editor/lyrics/metadata-creator-submit.ts` 校验草稿后，按启用区块顺序执行三阶段。同一分支只有一个默认位置，因此一次提交中每个追加目标只能使用一次。

1. **建分支**。对 `targetBranchId === null` 的区块顺序执行 `lyrics.addTranslationBranch`，从回执 `branchResult.selectedBranchId` 取得正式分支 ID。
2. **写分支、正文、位置与分支模板**。读取当前修订，单次 `session.applyEdits` 合并所有区块的 `lyrics.configureBranch`（`custom / independent`）、`lyrics.applyTextDiff`、`orchestration.setLayoutDefaultPlacement`。追加到已有自定义分支时，按原序保留旧行的 `sourceLineId` 和正文，再追加解析所得的新行。容器 ID 为 `"branch/" + encodeURIComponent(branchId) + "/display/regular"`。若所选模板作用于分支，在同一批次执行 `presetApplications.apply`，目标为 `{ kind: 'branch', branchId }`，其外观覆盖整个目标分支。
3. **写行时间、切词与行模板**。同步至最新修订，根据旧行数量定位新增行，逐行核对正文并读取权威 `lineId`。单次 `session.applyEdits` 为每条新行写 `lyrics.setTimeRange`，起止时间用 `toMicros` 转换。只对两个及以上有效片段追加 `lyrics.resplitLine`，保留片段原文并设置 `estimateTimes: false`。按行模板以该区块本次新增的全部 `{ kind: 'line', branchId, lineId }` 为目标批量应用。两类模板命令的 `templateRevision` 均取选择时的**库修订**。

任一步失败即停止，返回已完成的操作、失败阶段和错误信息，供用户核对或撤销；弹窗保留草稿。成功后选中首个写入分支。切好的词元可在外观页分别应用模板或调整样式。

### 4.4 创建器弹窗 UI 设计

`MetadataCreatorDialog.tsx` 复用 `FormDialog`，宽度上限为 680px。顶部提供「片头 + 常驻角标」「仅片头信息」「空白区块」三种起步场景和新增空白区块按钮。检测到常驻候选时显示角标终点同步条。

- 每块顶部一行排列启用开关、名称输入和删除按钮。下方紧凑排列写入目标、位置、显示时段和模板，窄屏使用两列。预设时间范围紧随时段选择，仅自定义位置或时段展开坐标、锚点或起止输入。
- 模板默认「继承外观」。从内置和个人库筛出无需额外分支输入的模板，按后端返回的目标键判断适用范围。优先选择适用于 `branch` 的模板，其次选择适用于 `line` 的非词元模板，后者标注「（按行）」。
- 正文直接在多行文本域内编辑。其下显示切分说明、行数和按需出现的单行词元芯片预览。表单就地显示错误，底部汇总启用区块与行数；使用回退时提示成片时长未确定。
- 写入成功后可「留在歌词页」「前往外观页应用模板」或「前往编排页调整位置」。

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
