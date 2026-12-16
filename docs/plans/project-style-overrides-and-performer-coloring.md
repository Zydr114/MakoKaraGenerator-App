# 工程级样式覆写、演唱者分色与 Mako Style Expression 开发计划

> **状态**：阶段 A（工程级样式覆写）与阶段 B（演唱者分色、Mako Style Expression）已在本分支实现，待通过 PR 合入 `main`。
> 阶段 B 已交付 Core 与 SDK v2 共享的 OKLCH 色彩数学内核、MSE 的 OKLCH 色彩变换与混色函数，以及 SDK v2 的 OKLCH 色彩辅助 API。完整的 OKLCH 渐变插值采样、Skia 渲染及前端插值空间支持留给后续独立任务。
> **开发基线**：`main` @ `v0.123.0`（阶段 A 已落地 `Project.CurrentSchemaVersion = 37`、Contract `1.70.0`；`LyricsDocument.CurrentSchemaVersion = 21`、`StyleTemplateLibrary.CurrentSchemaVersion = 10`）

---

## 1. 背景与总体目标

### 1.1 当前核心痛点

1. **工程内样式微调路径过长**：用户在工程中仅想修改某一句或某一歌词分支的字号、配色、描边或模板效果参数，却必须切到样式库复制模板、修改、保存、再回到外观页替换/更新。
2. **模板存在感过强 & 样式库门槛偏高**：外观页的“本层直接覆盖”长期锁为只读，导致新手无法零模板上手；同时样式库面向模板作者，平铺了大量开关与包管理控件，普通用户操作成本高。
3. **合唱/多演唱者分色缺乏原生语义**：目前多演唱者分色往往被迫用多条歌词分支或手工逐行换模板模拟，而歌词分支本身应当只用于“具备独立时间且需要独立打轴的文本”；同时模板颜色写死后无法随演唱者动态响应。

### 1.2 总体三层解耦模型

保持“模板与工程解耦、快照不随库静默漂移”的既有架构优势，将样式解析升级为清晰的三层流水线：

```mermaid
flowchart TD
    T["1. 模板定义 (StyleTemplate)<br/>独立于工程、可跨工程复用<br/>静态样式 / 颜色与色标表达式 / 包材质 / 效果配方"]
    O["2. 工程内就地覆写 + 演唱者语义<br/>按目标逐层继承 (Project → Branch → Node → Clip → Line → Token)<br/>同层模板快照 → 同层工程覆写 (基础样式 / 材质参数 / 效果参数)<br/>歌词标注 PerformerIds → 工程演唱者表 Performer.Color"]
    R["3. 最终解析样式 (Resolved Style)<br/>静态求值 Mako Style Expression (注入 performer.colors)<br/>生成纯静态 LyricStyle / MaterialSpec / GradientSpec + 效果实例"]
    S["消费方<br/>Skia 渲染管线 · .mkfx BaselineStyles · .mkfx 只读 PerformerColors API"]

    T -->|"按目标应用固定快照（可选）"| O
    O -->|"按不可变 ProjectSnapshot 记忆求值"| R
    R --> S
```

### 1.3 两阶段渐进路线

- **阶段 A（工程级就地覆写）**：修正同层优先级、工程基线稀疏化、补齐目标覆写与包材质/效果配方参数覆写、重设计外观页右侧分页检查器。
- **阶段 B（演唱者分色 + Mako Style Expression + `.mkfx` 只读 API）**：引入工程演唱者表与歌词多层继承标注、手写纯函数式样式表达式 AST、前端“零代码预设 + 可选 `fx` 轻量编辑器”、工坊模拟演唱者预览，以及向 `.mkfx` 单向开放二进制兼容的演唱者分色只读 API。

两阶段按顺序交付，但数据结构与解析链路统一设计，避免阶段 B 返工阶段 A。

---

## 2. 核心架构约定与不变量

1. **逐层继承与同层覆写优先级（理解 A）**：
   ```text
   系统默认 (LyricStyle.Default)
     → Project 模板 → Project 稀疏覆写
       → Branch 模板 → Branch 覆写
         → Node 模板 → Node 覆写（默认对容器内歌词生效）
           → Clip 模板 → Clip 覆写
             → Line 模板 → Line 覆写
               → Token 模板 → Token 覆写
   ```
   - **任意同层内**：先应用本层启用的 `PresetApplication` 模板快照，再叠加本层用户手动覆写；同层手动覆写永远高于同层模板，同时下层设置自然覆盖上层设置。
   - **模板更新保留微调**：在外观页执行“从样式库更新模板”时，只刷新底层模板快照，保留本层已有的静态覆写和兼容的效果配方覆写。
   - **表达式求值时机**：先完成上述全部层级合并，得到胜出的样式定义（可能包含颜色/色标表达式），再注入当前目标继承解析出的 `performer.colors` 一次性求值产出纯静态 `LyricStyle`。工程覆写若写入固定色，直接胜出覆盖上层模板表达式。
2. **布局与动画解耦**：所有布局容器与槽位仍不内置入场/退场动画或透明度插值。
3. **严格持久化与 Schema 版本**：按仓库守则递增 `Project.CurrentSchemaVersion` 与 `LyricsDocument.CurrentSchemaVersion`，维持 `JsonUnmappedMemberHandling.Disallow`，不静默吞掉非法字段。
4. **SDK v2 二进制兼容**：`MakoKaraGenerator.Scripting.Abstractions` 仅通过新增只读类型与带默认值的 `init` 属性/重载扩展，不破坏既有 `.mkfx` 效果包；且演唱者分色对 `.mkfx` 严格单向只读，`.mkfx` 不解析、不修改、不使用样式表达式。
5. **API 合同单一真值源**：每次合同改动同步更新 `backend/tools/backend-api-contract/`、`backend/web/`（`freeze.py --write`）与 `frontend/src/protocol/`。

---

## 3. 阶段 A：外观页工程级就地覆写

### 3.1 领域模型、持久化与解析器重构（Core & Persistence）

1. **`Project` 级稀疏覆写**：
   - 当前 `Project.LyricStyle` 是完整 49 项非稀疏对象，若放到 `PresetApplication(Project)` 之后会把同层模板全部冲掉，且无法区分“用户主动改过”与“系统默认值”。
   - 引入稀疏的 `Project.StyleOverride`（`LyricStyleOverride?`），并明确 `Project` 层解析为：
     `LyricStyle.Default → PresetApplication(Project) → Project.StyleOverride`。
   - `ProjectStyleEditUseCase` 开放 `StyleEditTargetKind.Project` 的 `styles.restore`（移除指定覆写项以恢复继承模板或系统默认），`GET /style` 的 `local` 真实返回工程层已覆写属性。
2. **`Clip` 与 `Node` 静态样式覆写**：
   - 在 `SceneContainerDefinition.cs` 中为 `LyricDisplayClip` 和 `SceneContainerDefinition` 增加可选字段 `LyricStyleOverride? StyleOverride`。
   - `Node.StyleOverride` 沿用容器继承语义，默认对容器内歌词生效，不额外增加复杂开关。
   - 持久化与 `SourceMaterialCatalog`、`ProjectValidator` 同步收集与校验 `Clip` / `Node` 的 `StyleOverride`。
3. **`PresetStyleResolver` 重构**：
   - 调整 `PresetStyleResolver.ResolveLyrics` 合并顺序，使每一层的 `Apply(target)` 先于该层的 `Overlay(styleOverride)` 执行，并接入 `Node.StyleOverride` 与 `Clip.StyleOverride`。
   - 保持逐属性 `Sources` 持久路径追踪完整准确（区分模板快照路径 `presetApplications.<id>.snapshot.style` 与各层覆写路径）。
   - `PresetSceneStyleProjection.ApplyLines` 放宽早退条件：当存在任意 `PresetApplications`、`Project.StyleOverride`、`Node/Clip.StyleOverride`（以及阶段 B 的表达式/演唱者）时均执行统一投影，保证预览与导出像素完全一致。
4. **模板效果配方工程内覆写（`PresetApplication` 扩展）**：
   - 为 `PresetApplication` 增加工程侧不可变覆写集合（例如 `ImmutableDictionary<string, PresetRecipeOverride> RecipeOverrides`，键为 `recipeId`，值含 `bool? Enabled`、`EffectParameterOverrides? Parameters`）。
   - `PresetApplication.ProjectInstances()` 在投影每个配方实例时，将 `recipe.Parameters` 与 `RecipeOverrides[recipeId].Parameters` 按参数键浅合并（覆写优先，且走唯一包参数解析器严格校验类型与范围），并结合 `Enabled` 状态决定是否启用。
   - `PresetApplicationsEditor.TryUpdate` 更新模板快照时，保留新快照中依然存在对应 `recipeId` 且通过新包参数校验的 `RecipeOverrides`（失效或删除的参数/配方按确定规则清理或提示）。
5. **Schema 递增**：
   - 递增 `Project.CurrentSchemaVersion`（`36 → 37`），同步更新 `ProjectDtoMapper`、`PresetApplicationsJson`、`ProjectJsonReader` 与领域校验测试。

### 3.2 应用用例、HTTP 合同与宿主适配（Application, Contracts & Hosting）

1. **静态样式与包材质参数 patch 打通**：
   - `StyleTargetDto` 与 `StyleEditTarget` 扩展支持 `clip`（`branchId + clipId`）和 `node`（`nodeId`）。
   - `GET /style` 同步支持 `clip` / `node`，并返回包含 `PackageMaterial.ParametersJson` 的完整材质读模型（同时按需附带涉及包的 `EffectPackageInspectResponse` 参数定义，或复用统一工程包元数据读取接口）。
   - `ProjectSession.StyleReadModels` 中的 `CoreMaterial` 放行 `PackageStyleMaterialDto` 写入：要求 `(packageId, revision)` 已注册在当前工程 `project.Effects.Packages` 中，经 `EffectPackageDefinition.ResolveParameters` 与区域检查后写入 `StyleOverride`（允许跨层覆写包材质参数，且可通过 `styles.patch` 替换为纯色/渐变，或 `styles.restore` 恢复继承）。
   - `GET /resolved-style` 支持单选行/字时完整返回新优先级下的有效样式、来源路径及包材质参数信息；对无行上下文的目标（如工程默认/分支/片段/节点）提供合理的有效样式读取，使外观页检查器始终展示真实有效值。
2. **工程内效果配方覆写命令与跨层独立覆盖**：
   - 新增工程命令：
     - `presetApplications.patchRecipeOverride`：修改指定 `applicationId` 中某 `recipeId` 的 `enabled` 或 `parametersJson`（按参数键合并，走包参数校验与读写预算，记入工程 Undo 历史）。
     - `presetApplications.restoreRecipeOverride`：重置指定配方（单个参数、整条配方或整个分配的全部配方）恢复模板快照默认值。
     - `presetApplications.forkToTargets`：将上层已挂载的 `PresetApplication` 快照直接独立复制到指定下层目标（不依赖原模板仍存在于外部样式库，完全复用工程内已固定的自包含快照与包闭包），支撑跨层“为本目标独立覆盖此模板”快捷操作。
   - 新增/扩展读模型：提供单条或按需的 `PresetApplication` 配方与包参数 Schema 读取（严格受 `ReadModelBudget` 约束），供前端“效果参数”分页渲染 `ParameterFields`。
3. **另存为我的模板（闭环能力）**：
   - 结合已有模板库 `create` 命令，支持在外观页把当前目标解析后的静态样式（或所选模板快照 + 工程覆写合并结果）一键保存为个人模板。

### 3.3 外观页右侧检查器重设计（Frontend Appearance）

1. **布局守则**：严格保持外观页现有**左（目标浏览器）- 中（实时成片预览）- 右（检查器）**三栏结构，不引入额外侧栏或浮动大面板。
2. **右栏顶部结构**：
   - 保留现有 `InspectorHead`（路径面包屑 + 当前选中目标）。
   - 精简“模板”区：已分配模板时以紧凑卡片展示模板名与启停/更新/换模板/移除；未分配模板时仅占一行轻量入口（`选择模板…`），降低模板存在感，让用户无模板也能直接调参。
3. **右栏内部三分页（Tabs）**：
   - **分页 1：基础样式**
     - 按**视觉属性**全量分组，不使用隐藏式搜索添加（保证新手可发现性与未来 i18n 友好），默认仅展开高频组：
       1. **文字**（默认展开：字体、字号、字重与字形；次级折叠/次行：字距、回退字体、字体检查）
       2. **填充**（默认展开：未唱填充、已唱填充紧邻排布；点击色块/渐变条展开编辑）
       3. **描边**（默认收起：标题显示摘要如 `未唱 3px #000`；展开含未唱多层描边 + 已唱描边[跟随/自定义]）
       4. **阴影**（默认收起：标题显示摘要如 `关` 或参数概要；展开含未唱 + 已唱[跟随/自定义]）
       5. **辉光**（默认收起：标题显示摘要；展开含未唱 + 已唱[跟随/自定义]）
       6. **擦除与高亮**（默认收起：羽化宽度、扫字线高亮）
       7. **注音**（默认收起：注音字号比例、与正文间距）
       8. **位置与整体**（默认收起：透明度、缩放、水平对齐、垂直中心；对 Token 目标自动隐藏不支持项）
     - **交互规范**：
       - 彻底去除样式库式的“保存到模板”前置开关；
       - 每个控件始终显示**当前解析后的有效值**；凡属于本层覆写的项带高亮标识点，悬停/右侧提供单键“恢复继承”按钮（`styles.restore`）；
       - 每个折叠组标题显示**当前生效摘要 + 本组已覆写项数角标**，切换目标时不强制剧烈跳动；
       - 分页顶部提供轻量 `只看已覆写` 筛选开关与“全部重置本层覆写”操作；
       - 底部保留默认折叠的**外观来源**（点击来源仍可快速跳转到对应目标）及“另存为我的模板…”入口。
     - **多选支持**：多选同类目标时，展示共同值或 `混合` 占位，编辑后通过 `styles.patch` 原子批量写入，一条 Undo 历史。
     - **撤销粒度保护**：数值输入与滑块/取色器在释放或 `onCommit` 时提交命令（避免连续拖动制造大量冗余历史）。
   - **分页 2：材质参数**
     - 展示当前目标生效的包材质槽位（未唱填充、已唱填充、未唱/已唱最内层描边），复用 `ParameterFields` 进行工程内参数覆写与恢复默认；若当前目标未使用包材质，给出简明空态提示。
   - **分页 3：效果参数**
     - 当本目标存在直接分配且含效果配方的模板时：列出配方清单，支持单配方启停开关、展开后复用 `ParameterFields` 覆写参数及单键恢复模板默认。
     - 当本目标无直接模板、但继承自上层（如工程默认/分支/片段/节点）含效果模板时：清晰列出继承来源，提供**“前往来源层调整”**和**“为本目标独立覆盖此模板”**两个明确动作（调用 `presetApplications.forkToTargets` 后立即在本页展开调参）。

---

## 4. 阶段 B：演唱者分色与 Mako Style Expression

### 4.1 演唱者领域模型与歌词页弹出面板标注

1. **工程级演唱者表（Core `Project`）**：
   - 新增不可变集合 `Project.Performers: ImmutableArray<PerformerDefinition>`，每项包含：
     - `Id`（稳定字符串 ID）
     - `Name`（显示名称，非空）
     - `Color`（`RgbaColor`，单色 RGB/RGBA 代表色）
   - 列表顺序即 UI 展示与快捷编号顺序（`1..9`）；合唱沿用最简模型：同时标注多个演唱者即返回多色数组 `[A.Color, B.Color, ...]`；若用户希望为“AB 合唱”指定独立单色 C，直接新建一个“合唱/AB”演唱者定义并设色 C 即可。
2. **歌词三态多层继承标注（Core `LyricsDocument`）**：
   - 为 `LyricBranch`、`LyricLine`、`LyricToken` 分别新增三态字段 `ImmutableArray<string>? PerformerIds`（持久化严格区分三态）：
     - `null`（缺省）：继承上一层；
     - `[]`（显式空数组）：显式无演唱者，阻断上层继承（例如整句标了歌手 A，但句中某个语气词/和声不归属任何歌手）；
     - `["p1", ...]`：显式指定单人或多人合唱（保持去重且保留顺序）。
   - 有效演唱者解析规则：
     ```text
     Token.PerformerIds (若非 null)
       ?? Line.PerformerIds (若非 null)
       ?? Branch.PerformerIds (若非 null)
       ?? []
     ```
   - 根据解析出的 `PerformerIds` 顺序映射 `Project.Performers` 得到 `performer.colors: ImmutableArray<RgbaColor>`；若引用了已删除的 `PerformerId`，`ProjectValidator` 报告 Warning，运行时跳过该失效 ID 温和降级。
   - 递增 `LyricsDocument.CurrentSchemaVersion`（`21 → 22`）与 `Project.CurrentSchemaVersion`（`37 → 38`）。
3. **命令与歌词页交互（Contracts & Frontend Lyrics，仅在歌词页提供）**：
   - 新增工程命令：
     - 演唱者表维护：`performers.add` / `performers.update`（改名/改色）/ `performers.reorder` / `performers.remove`；
     - 歌词标注：`lyrics.setPerformers`（单条原子命令支持 `targets: Array<Branch | Line | Token>`，上限 1000，支持 `set` / `add` / `remove` / `toggle` / `inherit` / `clear` 模式，一次多选操作仅产生一条 Undo 历史）。
   - **统一弹出面板 `PerformersPopover`（参照 `PhoneticsPopover` 风格，不新增重型侧栏/抽屉）**：
     - 挂载在 `LyricsToolbar`（`打轴设置` 旁），采用 React Aria `DialogTrigger + Popover + AriaDialog`；
     - **作用范围 `Segmented`**：自动感知当前选中上下文，在 `已选 N 词元` / `已选 N 行` / `当前行` / `整个来源（分支默认）` 间切换；
     - **一体化管理与分配**：列表内直接展示演唱者序号、可点击取色圆点（复用 `ColorPickerPopover`）、行内改名、多选勾选框（支持合唱多选与混合态展示）、上下排序与删除；底部提供一行式快速新增（输入名 + 自动区分色 + 回车即增）以及 `应用所选` / `恢复继承` / `设为无演唱者` 动作按钮。
   - **多选打通与多入口复用**：
     - 将 `LinePane` 局部多选状态 `marked: ReadonlySet<string>` 提升至 `Workspace`，保持左栏 `GridList` 既有 `Ctrl/⌘` 加选、`Shift` 连选、`checklist` 多选模式与 `Ctrl+A` 全选，并联动 `Timeline`（`AcousticStage` 高亮与 `additive` 点击）、`LyricsStageCanvas` 及 `LinePane` 右键菜单；
     - `LyricsStageCanvas` 在 `edit` 模式现有同行拖选 / `Shift+Click` 连续范围基础上，补齐同行 `Ctrl/⌘+Click` 非连续词元多选；
     - 在 `.bulk-bar`、`.stage-float-bar` 与行首 `.stage-line-gutter` 色点直接复用轻量化 `PerformersPopover` 入口；
     - 补充无冲突数字快捷键作为进阶提速（`timing`/`edit` 模式下 `1–9` 均空闲）：`1–9` 替换、`Shift+1–9` 追加/取消合唱、`0` 恢复继承。
   - **零冲突视觉反馈落位**：
     - `LineList`：`.ll-n` 行号与 `.ll-body` 之间绘制小色点（合唱并排/拼环），避开最左 3px 编辑条与右侧时间状态图标；
     - `LyricsStageCanvas`：行级放在 `.stage-line-gutter`（继承态以半透明/空心环区分本层显式设置）；词元级仅在显式标注或与行不同时于 `.stage-tok` **顶边**绘制 2.5px 圆角细色条，完全避开已被选中态/未注音占用的底边与 `.st-dots`；
     - `AcousticStage`：行顶条左侧 3px 色块 + Token 胶囊顶边 2px 细色条。

### 4.2 Mako Style Expression 语言、手写 AST 引擎与样式桥接（Core & Rendering）

1. **严格限权的槽位挂载方案（MSE 只控制颜色/色标，绝不越权几何/方向/坐标）**：
   - **单色值槽位（产出 `Color`）**：
     - `MaterialSpec`：保留 `Solid(RgbaColor)`、`Gradient(GradientSpec)`、`PackageMaterial(...)`，新增判别分支 **`ColorExpression(StyleExpression Expression)`**（服务于 `Unsung.Fill`、`Sung.Fill`、`Unsung.Strokes[i]`、`Sung.Strokes[i]`）；
     - `ShadowSpec`、`GlowSpec`、`WipeHighlightSpec`（及对应 `Override`）：各自新增伴生可选字段 **`StyleExpression? ColorExpression`**，与静态 `Color` 明确互斥（写入固定色清空表达式，写入表达式标记动态），方向/距离/模糊/外扩/混合方式等几何参数完全保持结构化不受 MSE 干预。
   - **渐变色标槽位（产出 `Stop[]`）**：
     - `GradientSpec`（统一覆盖 `MaterialSpec.Gradient` 与 `ShadowSpec.Gradient`）：完整保留 `Kind`、`AngleDegrees`、`CenterX/Y`、`RadiusX/Y`、`CoordinateSpace`、`ColorSpace`、`HuePath` 全部几何与插值空间字段，仅新增与静态 `Stops` 互斥的 **`StyleExpression? StopsExpression`**（设置时静态 `Stops` 必须为空，由 `IsValid` 与序列化器严格校验）。
2. **手写递归下降 AST（`MakoKaraGenerator.Core.StyleExpressions`）**：
   - 管线：`Lexer (ReadOnlySpan<char>) → Recursive-Descent Parser → Static TypeChecker & BudgetValidator → Pure Evaluator`。
   - **安全与确定性预算**：纯函数无副作用、无循环、无可变状态、无 I/O；强制限制源码长度 `<= 2048` 字符、AST 节点数 `<= 128`、嵌套深度 `<= 16`、求值输出色标数 `<= StyleEditingLimits.MaxStops (256)`。
   - **强静态类型系统（6 种类型，编译期强制 `??` 回退）**：
     - `Color`（非空 sRGB 颜色；单色槽位唯一合法返回类型）
     - `Color?`（可空颜色，如 `performer.color`、`first`、`last`、`at`、`mixAll`；**禁止直接作为槽位返回值或传入色彩函数，必须经 `??` 折叠为 `Color`**）
     - `Color[]`（可能为空的颜色列表，如 `performer.colors`、`[]`）
     - `Color[+]`（**非空颜色列表**，如 `[#FF66AA]` 或 `Color[] ?? Color[+]`；**`hardStops`、`softStops`、`bandStops` 强制要求 `Color[+]`**，未写 `?? [#...]` 回退色将在静态校验阶段直接报错）
     - `Stop[]`（合法渐变色标序列；色标槽位唯一合法返回类型）
     - `Number`（有限 `double`，拒绝 NaN/Infinity）、`Bool`
   - **上下文只读绑定**：
     - `performer.colors`: `Color[]`（当前目标解析出的演唱者颜色数组，未标注时为 `[]`）
     - `performer.color`: `Color?`（首个演唱者颜色，未标注时为空）
     - `performer.count`: `Number`（当前目标演唱者数量）
   - **核心语法与运算符优先级（从低到高）**：
     - 字面量：颜色 `#RGB` / `#RGBA` / `#RRGGBB` / `#RRGGBBAA`、数字与百分比字面量（如 `15% == 0.15`）、布尔 `true` / `false`、颜色数组 `[c1, c2]` / `[]`；
     - 运算符：`? :` → `||` → `&&` → `== !=` → `< <= > >=` → `??`（`Color? ?? Color -> Color`、`Color[] ?? Color[+] -> Color[+]`）→ `|>`（左结合管道语法糖，Parser 阶段脱糖为右侧函数调用的第 1 个参数，如 `(performer.colors ?? [#FF66AA]) |> hueShift(15) |> hardStops()`）→ `+ -` → `* /` → `! -`（一元）。
   - **OKLCH 感知均匀色彩内核与内置纯函数**：
     - Core 与 SDK v2 共享纯数学内核 `OklchMath`（sRGB ↔ Linear RGB ↔ OKLab ↔ OKLCH + sRGB 色域最大 Chroma 二分裁剪）。MSE 通过 `OklchColor` 计算颜色，SDK v2 通过 `ColorRgba` 提供 `MixOklch` 等辅助 API。
     - 渐变色标之间的插值由 `GradientSpec.ColorSpace` 决定。`GradientSupport` 当前仅支持 `LinearRgb` 和 `Hsv`，`GradientSampler` 对 `GradientColorSpace.Oklch` 抛出 `NotSupportedException`。前端可保存 `Oklch` 选项，并将其标为待支持。
     - **明度与彩度按剩余空间比例插值**（`t` 夹取到 `[0, 1]`）：
       - `lighten(c, t)`：$L' = L + (1 - L) \cdot t$
       - `darken(c, t)`：$L' = L \cdot (1 - t)$
       - `saturate(c, t)`：$C' = C + (C_{\max}(L, H) - C) \cdot t$（向当前 `(L, H)` 下 sRGB 色域边界最大可用彩度插值，不溢出色域）
       - `desaturate(c, t)`：$C' = C \cdot (1 - t)$
     - **完整内置纯函数表**（色彩变换函数均自动支持 `Color`、`Color[]`、`Color[+]` 向量化广播并保留非空性）：
       - 色标构造：`hardStops(colors: Color[+])`、`softStops(colors: Color[+])`、`bandStops(colors: Color[+], feather: Number)`、`stops(o1, c1, o2, c2, ...)`
       - 色彩变换：`hueShift(c, deg)`、`lighten(c, t)`、`darken(c, t)`、`setLightness(c, l)`、`saturate(c, t)`、`desaturate(c, t)`、`alpha(c, a)`、`scaleAlpha(c, factor)`、`mix(c1, c2, t)`、`mixAll(colors)`（OKLab 均值混合，`Color[] -> Color?` / `Color[+] -> Color`）、`contrastColor(c, dark, light)`、`luminance(c)`
       - 集合与数值：`first(colors)`、`last(colors)`、`at(colors, index)`、`reverse(colors)`、`take(colors, n)`、`concat(a, b)`、`clamp(x, min, max)`、`lerp(a, b, t)`
3. **求值集成、全同折叠、缓存与 Worker 快照同步**：
   - `StyleExpression` 在构造/反序列化时一次性完成词法、语法、静态类型与预算校验并缓存不可变 `CompiledStyleExpression`；
   - `PresetStyleResolver` 构造接收工程 `Performers`，先完成阶段 A 全部层级合并，再按 `(branch, line, token)` 解析 `PerformerColors`，若胜出样式 `ContainsExpressions == true` 则一次性静态求值，并缓存至已有 `_lyricsMemo`（同一不可变 `ProjectSnapshot` 内每个 `(line, token, clip, path)` 仅求值一次，60fps 播放与导出零额外表达式开销）；
   - **进入 Skia 前精确全同折叠**：当 `StopsExpression` 求值产生的所有色标 `RgbaColor`（含 R/G/B/A）精确相等（数学上完全等价于纯色 `c`）时，`MaterialSpec.Gradient` 自动折叠为 `MaterialSpec.Solid(c)`，`ShadowSpec` 清空 `Gradient` 写回 `Color = c`，避免创建多余的 `SKShader`；
   - `PresetStyleResolver.RequiresProjection` 纳入任意层含表达式的条件，确保经 `PresetSceneStyleProjection.ApplyLines` 输出给 `SkiaSceneGeometry` / `SkiaRenderPipeline`、`StaticStyleProjection.CreateBaseline` 及 `LeadInStyleResolver` 的样式 100% 为纯静态 `LyricStyle`；
   - **Worker 跨进程快照同步**：同步更新 `ProjectSnapshot`、`StaticProjectSnapshotCodec`、`ProjectSnapshotSourceProject`、`SnapshotJsonContract`（含 `PackageMaterialSpecConverter`）与 `SnapshotPresetApplicationsSourceCodec` 的反射白名单与编解码器；
   - **模板库与 `.mktpl` 版本化**：递增 `StyleTemplateLibrary.CurrentSchemaVersion`（`10 → 11`），并在 `TemplateLibraryCoordinator` 拆分清晰的 `TemplateVersionMismatch` 错误码，确保旧版或跨版本导入 `.mktpl` 时给出明确版本提示而不静默丢失表达式。

### 4.3 向 `.mkfx` 开放单向只读演唱者色与色彩辅助 API（SDK v2 兼容）

1. **二进制兼容扩展（`MakoKaraGenerator.Scripting.Abstractions`）**：
   - 新增只读值类型：`PerformerId`（沿用 `BranchId` 强类型范式）与 `SourcePerformer(PerformerId Id, string Name, ColorRgba Color, int SourceOrder)`；
   - 沿用 `SourceRuby.Segments` 的兼容模式，在 `SourceBranch`、`SourceLine`、`SourceToken` 上保留原有主构造函数签名不变，追加带默认值的只读 `init` 属性与便捷属性：
     - `public ImmutableArray<PerformerId> PerformerIds { get; init; } = [];`
     - `public ImmutableArray<ColorRgba> PerformerColors { get; init; } = [];`
     - `public bool HasExplicitPerformers { get; init; }`
     - 便捷只读属性：`HasPerformers`、`IsChorus`（`PerformerIds.Length > 1`）
   - `ContentCatalog` 保留原有 4 参构造函数不变，新增 5 参重载接收 `ImmutableArray<SourcePerformer> performers`（纳入 `Validate()` 与内部字典索引），公开：
     - `Performers`、`GetPerformer(PerformerId)`、`TryGetPerformer(PerformerId, out SourcePerformer?)`
     - `GetPerformerColors(TokenId / LineId / BranchId)`、`GetPerformerIds(TokenId / LineId / BranchId)`
     - 反向与交接查询（全返回 `ImmutableArray`，零 LINQ 分配）：`FindLinesByPerformer(PerformerId)`、`FindTokensByPerformer(PerformerId)`、`HasPerformer(LineId / TokenId, PerformerId)`、`SamePerformers(LineId a, LineId b)`、`SamePerformers(TokenId a, TokenId b)`
   - 在 `TextFrame` 与 `VisualFrame` 补齐 `public ContentCatalog Content => Source.Content;` 快捷属性，使 `Declare` / `Evaluate` / `EvaluateVisuals` 三阶段均可一致直接访问。
2. **零分配调色板与基础色彩辅助工具**：
   - 新增 `PerformerPalette` 静态辅助类：`PrimaryOr(colors, fallback)`、`Pick(colors, index, fallback)`、`Sample(colors, t, fallback)`、`Blend(colors, fallback)`（OKLab 均匀混合）；
   - `GradientValue` 新增快捷工厂：`HardStops(colors, ...)`、`SoftStops(colors, ...)`（自动等分并兼容单色）；
   - `ColorRgba` 补齐常量（`White`、`Black`、`Transparent`）与常用纯函数（`WithAlpha`、`ScaleAlpha`、`Lerp`、`MixOklch`、`ShiftHue`、`AdjustLightness`、`AdjustChroma`、`ContrastColor`）。
3. **单向投影与编译器纯度白名单同步（`Scripting` & `Scripting.Compiler`）**：
   - `ContentProjection` 将已继承解析的演唱者 ID、颜色与 `HasExplicitPerformers` 填充进 `ContentCatalog`；内联前奏合成 `SourceToken`（`__mako_leadin__/...`）自动继承目标行的解析演唱者；
   - `.mkfx` 侧不暴露、不接收任何样式表达式对象，旧 `.mkfx` 包无需重新编译即可继续运行；
   - 将 `PerformerId`、`SourcePerformer`、`PerformerPalette` 等全部新增类型显式登记到 `ScriptV2PurityAnalyzer.IsSdkValue` 白名单，递增 `ScriptCompilationIdentity.V2AnalysisRules`（`sdk2-purity-6 → sdk2-purity-7`），并同步更新 `docs/style-reference/script-sdk-v2.md`。

### 4.4 前端预设 + 可选 `fx` 轻量表达式编辑器与工坊模拟预览（Library & Appearance）

1. **零代码默认预设（复用既有共用控件）**：
   - 升级外观页与样式库当前共用的 `ColorField`、`StaticMaterialValue`、`GradientFields`、`StrokeLayerList`：
     - 单色位：`固定颜色` / `跟随演唱者（单色 + 回退色）`
     - 渐变色标位：`手动色标` / `演唱者硬边渐变（+ 回退色）` / `演唱者柔和渐变（+ 回退色）`（渐变几何/角度/坐标/插值空间控件保持独立不变）
   - 预设选择后直接映射为规范 MSE 文本存储（如 `performer.color ?? #RRGGBBAA`、`hardStops(performer.colors ?? [#RRGGBBAA])`），并在重新打开时识别规范形式反向回显为预设态。
2. **可选 `fx` 轻量表达式编辑器（CodeMirror 6 + 后端单一真值源求值）**：
   - 在颜色/渐变控件旁提供小巧的 `fx` 开关按钮，点击原地展开懒加载紧凑组件 `StyleExpressionEditor.tsx`（复用现有 CodeMirror 6 主题与 `--mk-code-*` 令牌，关闭行号/装订线，支持 1~4 行自适应高度）；
   - 补装 `@codemirror/autocomplete`，结合 `@codemirror/language`（`StreamLanguage` 高亮 + 颜色字面量迷你色块）与 `@codemirror/lint`（精确行列诊断标红）提供 `performer.*` 与函数签名补全；
   - **后端单一真值源校验预览（选项 A）**：后端新增轻量无状态接口 `POST /api/v1/style-expressions/evaluate`（前端 50~80ms 防抖调用），统一返回静态语法/类型/预算诊断及 `无标注 / 1人 / 2人合唱 / 3人合唱` 4 情境预览求值结果，保证与渲染引擎零算法漂移；
   - 外观页 `GET /style` 返回原始定义（含表达式）供编辑，`GET /resolved-style` 返回带当前目标真实演唱者求值后的最终静态色与表达式来源标记。
3. **样式库工坊（Workshop）模拟演唱者预览**：
   - 扩展 `TemplatePreviewSessionRequest`、`GpuPreviewTemplateSourceDto` 与 `TemplateSampleScene.Workshop.cs`，新增可选 `simulatedPerformers` 参数（支持 `none` / `solo` / `duet` / `trio` 及自定义示例色）；
   - 在样式库 `SampleView` 控制栏新增轻量“模拟演唱者”切换器，依托既有 `WorkshopStreamController` 的 `PUT /gpu-preview-streams/{id}/source` 原地热更新，60fps 实时验收表达式与 `.mkfx` 联动效果。

---

## 5. 推荐分支与分步实施里程碑

遵循 `AGENTS.md` §2.1 与 §2.2（短生命周期功能分支 + 每步编译测试通过即 `git commit` + 发版前不提前递增对外产品版本号）：

### 分支 1：`feat/project-style-overrides`（阶段 A）

| 步骤 | 范围 | 核心交付 | 必跑验证 |
| :--- | :--- | :--- | :--- |
| **A-1** | Core + Persistence | `Project.StyleOverride` 稀疏化、`Clip`/`Node` `StyleOverride`、`PresetStyleResolver` 同层优先级反转、`PresetApplication.RecipeOverrides`、Schema `v37` | `dotnet build` + `Core.Tests` + `Rendering.Tests` |
| **A-2** | Application + Contracts + Hosting + Web Contract | `styles.patch/restore` 支持 `project/clip/node` 与 `PackageMaterial`；`presetApplications` 配方覆写与 `forkToTargets` 命令与读模型；冻结 `backend/web/` + 同步 `frontend/src/protocol/` | 后端全量测试 + `freeze.py --check` + `validate.py` + `pnpm --dir frontend run test:unit` |
| **A-3** | Frontend Appearance（基础样式分页） | 外观页右栏分页容器、“基础样式”按视觉属性分组可折叠面板、直接覆写/单键恢复、多选混合态、紧凑模板区、另存为模板 | `pnpm --dir frontend run typecheck / test:unit / build` |
| **A-4** | Frontend Appearance（材质参数 + 效果参数分页） | “材质参数”分页（包材质调参）、“效果参数”分页（配方调参/启停/恢复默认、跨层“为本目标独立覆盖此模板”）与端到端回归测试 | 前端全量校验 + 后端集成测试 + 桌面手测验收 |

### 分支 2：`feat/performer-coloring-expressions`（阶段 B）

| 步骤 | 范围 | 核心交付 | 必跑验证 |
| :--- | :--- | :--- | :--- |
| **B-1** | Core StyleExpressions & OKLCH | 共享的 `OklchMath` 色彩内核与 MSE 的 OKLCH 色彩变换、混色函数；手写 MSE Lexer / Parser（含 `\|>`、百分比字面量）/ TypeChecker（6 类型含 `Color?` 与 `Color[+]` 强制 `??` 回退）/ 剩余空间插值 Pure Evaluator 及边界与预算单测 | `dotnet build` + `Core.Tests` |
| **B-2** | Core + Persistence + Rendering + Worker Snapshot | `Project.Performers`、三态 `Branch/Line/Token.PerformerIds` 继承；`MaterialSpec.ColorExpression`、`GradientSpec.StopsExpression` 与 `Shadow/Glow/WipeHighlight.ColorExpression` 桥接 `PresetStyleResolver`（含全同色标折叠纯色）与 `PresetSceneStyleProjection`；Worker 快照编解码守卫同步；Schema 更新（Lyrics `v22` / Project `v38` / TemplateLibrary `v11`） | `Core.Tests` + `Rendering.Tests` + Worker 快照回归测试 |
| **B-3** | Scripting.Abstractions + Scripting + Compiler | 二进制兼容的 `PerformerId` / `SourcePerformer` / `PerformerIds` / `PerformerColors` / `ContentCatalog` 5 参重载与反向/换人查询、`TextFrame`/`VisualFrame.Content`、`PerformerPalette`、`GradientValue.HardStops/SoftStops`、`ColorRgba` 色彩工具；`ContentProjection`（含内联前奏继承）；`ScriptV2PurityAnalyzer` 白名单与 `V2AnalysisRules`（`sdk2-purity-7`）；同步 `script-sdk-v2.md` | `Scripting` / `Compiler` / `Worker` / `Hosting` 测试 |
| **B-4** | Contracts + Hosting + Workshop | 演唱者 CRUD & `lyrics.setPerformers` 批量命令、样式/模板表达式 DTO、`POST /api/v1/style-expressions/evaluate` 权威校验预览接口、`TemplateVersionMismatch` 错误码、工坊 `simulatedPerformers` 试样接口、API 合同冻结与前端协议同步 | 后端全量测试 + `freeze.py --check` + `validate.py` + `contract.test.ts` |
| **B-5** | Frontend Lyrics + Library + Appearance | 歌词页 `PerformersPopover` 弹出面板、行/词元多选打通、零冲突色标与数字快捷键；升级共用颜色/渐变控件预设 + `@codemirror/autocomplete` 紧凑 `StyleExpressionEditor` + 4 情境即时预览条；工坊模拟演唱者切换器 | 前端全量校验 + `pnpm run test:root` + 桌面端全链路验收 |

---

## 6. 已敲定的关键设计决议

原草案列出的全部细化问题均已评审拍板：

1. **阶段 A — `Project.LyricStyle` 收口**：Schema `v37` 已收口为 `LyricStyle.Default + Project.StyleOverride`，磁盘仅持久化稀疏 `styleOverride`。
2. **阶段 A — 交互提交策略**：采用 `onCommit` 提交命令，避免拖动制造冗余 Undo 历史。
3. **阶段 B — 歌词标注三态与交互**：数据模型严格区分 `null`（继承）、`[]`（显式无演唱者）、`[ids...]`（显式指定）；歌词页以参照 `PhoneticsPopover` 的统一弹出面板 `PerformersPopover` 作为主交互入口，同时提供多选打通与 `1–9`/`0` 数字快捷键提速。
4. **阶段 B — MSE 语法、求值与桥接原则**：
   - 一期纳入管道符 `|>`（Parser 脱糖为首参注入）；
   - `lighten`/`darken`/`saturate`/`desaturate` 按剩余空间比例插值（OKLCH 感知空间）；
   - 通过 `Color?` 与 `Color[+]` 静态类型强制要求编写 `??` 回退色；
   - MSE 严格仅产出 `Color` 或 `Stop[]`，绝不越权控制渐变方向/角度/坐标等几何属性；
   - 进入 Skia 前若求值色标精确全同，自动折叠为纯色；
   - 前端 `fx` 编辑器通过后端无状态接口 `POST /api/v1/style-expressions/evaluate`（选项 A）进行权威校验与 4 情境预览，保持单一真值源、零漂移。
5. **阶段 B — `.mkfx` 扩展与 `.mktpl` 兼容**：
   - 阶段 B 一次性补齐演唱者只读模型、`PerformerPalette`、`GradientValue.HardStops/SoftStops`、`ColorRgba` 色彩工具与换人检测 API，同步更新纯度白名单与规则版本；
   - `StyleTemplateLibrary.CurrentSchemaVersion` 递增至 `11`，并在导入预检/执行时透传 `TemplateVersionMismatch`，拒绝旧版或跨版本静默丢数据。
