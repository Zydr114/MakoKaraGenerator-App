# 工程级样式覆写、演唱者分色与 Mako Style Expression 开发计划（草案）

> **状态**：草案（Draft，待评审细化后拆分支落地）  
> **开发基线**：`main` @ `v0.123.0`（`Project.CurrentSchemaVersion = 36`，`LyricsDocument.CurrentSchemaVersion = 21`）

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

### 4.1 演唱者领域模型与歌词页标注

1. **工程级演唱者表（Core `Project`）**：
   - 新增不可变集合 `Project.Performers: ImmutableArray<PerformerDefinition>`，每项包含：
     - `Id`（稳定字符串 ID）
     - `Name`（显示名称，非空）
     - `Color`（`RgbaColor`，单色 RGB/RGBA 代表色）
   - 合唱沿用最简模型：同时标注多个演唱者即返回多色数组 `[A.Color, B.Color, ...]`；若用户希望为“AB 合唱”指定独立单色 C，直接新建一个“合唱/AB”演唱者定义并设色 C 即可。
2. **歌词多层继承标注（Core `LyricsDocument`）**：
   - 为 `LyricBranch`、`LyricLine`、`LyricToken` 分别新增可选的 `ImmutableArray<string> PerformerIds`（默认空数组表示继承上一层；若需要“显式清空为无演唱者”，预留可空或显式空集合区分 `未设置(继承)` 与 `显式空(无演唱者)`）。
   - 有效演唱者解析规则：
     ```text
     Token.PerformerIds (若已显式设置)
       ?? Line.PerformerIds (若已显式设置)
       ?? Branch.PerformerIds (若已显式设置)
       ?? []
     ```
   - 根据解析出的 `PerformerIds` 顺序映射 `Project.Performers` 得到 `performer.colors: ImmutableArray<RgbaColor>`；若引用了已删除的 `PerformerId`，`ProjectValidator` 报告 Warning，运行时跳过该失效 ID 温和降级。
   - 递增 `LyricsDocument.CurrentSchemaVersion`（`21 → 22`）与 `Project.CurrentSchemaVersion`（`37 → 38`）。
3. **命令与歌词页交互（Contracts & Frontend Lyrics）**：
   - 新增工程命令：
     - 演唱者表维护：`performers.add` / `performers.update`（改名/改色）/ `performers.reorder` / `performers.remove`；
     - 歌词标注：`lyrics.setPerformers`（支持批量 `branch / line / token` 设置演唱者 ID 列表或恢复继承，支持 Undo/Redo）。
   - **歌词页 UI**：
     - 工具栏/侧栏提供紧凑的“演唱者”管理入口（添加歌手、改名、取色，显示色点图例）；
     - 选中单行、多行或单个/多个 Token 时，可在工具栏或内联气泡快速勾选演唱者（支持多选合唱、一键恢复继承）；行列表与时间轴/词块上以极轻的色点/色条反馈演唱者归属，不影响原有打轴效率。

### 4.2 Mako Style Expression 语言与手写 AST 引擎（Core）

1. **槽位挂载方案（路线 1：结构化外壳 + 表达式槽位）**：
   - **单色值槽位**（纯色填充、描边纯色、阴影色、辉光色、扫字线高亮色）：支持 `Static(RgbaColor)` 或 `Expression(StyleExpression)`（静态类型约束为产出 `Color`）。
   - **渐变色标槽位**（渐变填充、渐变描边、渐变阴影）：保留 `GradientSpec` 现有的结构化字段（`Kind`、`AngleDegrees`、`CenterX/Y`、`RadiusX/Y`、`CoordinateSpace`、`ColorSpace`、`HuePath`），仅将色标源升级为 `Static(ImmutableArray<GradientStop>)` 或 `Expression(StyleExpression)`（静态类型约束为产出 `Stop[]`）。
   - 当色标表达式在某目标上求值结果退化为单一颜色（例如单人演唱 `hardStops([#FF66AA])`）时，可产出合法的两端同色色标 `[0: c, 1: c]`，并在最终投影阶段按需优化为 `Solid(c)`。
2. **手写递归下降 AST（`MakoKaraGenerator.Core.StyleExpressions`）**：
   - 管线：`Lexer → Recursive-Descent Parser → Static TypeChecker & BudgetValidator → Pure Evaluator`。
   - **安全与确定性预算**：纯函数无副作用、无循环、无可变状态、无 I/O；强制限制源码长度（如 `<= 2048` 字符）、AST 节点数（如 `<= 128`）、嵌套深度（如 `<= 16`）、求值输出色标数（`<= StyleEditingLimits.MaxStops = 256`）。
   - **静态类型系统**：`Color`、`Color[]`、`Stop[]`、`Number`、`Bool`。
   - **上下文只读绑定**：
     - `performer.colors`: `Color[]`（当前目标解析出的演唱者颜色数组，未标注时为 `[]`）
     - `performer.color`: `Color?`（首个演唱者颜色，无标注时为空）
     - `performer.count`: `Number`（当前目标演唱者数量）
   - **核心语法**：
     - 颜色字面量：`#RGB`、`#RGBA`、`#RRGGBB`、`#RRGGBBAA`
     - 数字/布尔/数组字面量：`[c1, c2]`
     - 运算符：`??`（空值或空数组回退，如 `performer.colors ?? [#FF66AA]`、`performer.color ?? #FFFFFF`）、三元 `? :`、比较 `== != < <= > >=`、逻辑 `&& || !`、算术 `+ - * /`、可选管道 `|>`（如 `performer.colors |> hueShift(20) |> hardStops()`）
   - **内置纯函数（色彩变换默认基于 OKLCH 感知均匀空间，并支持对 `Color` 与 `Color[]` 自动向量化广播）**：
     - 色标构造：`hardStops(colors)`、`softStops(colors)`（平滑均分）、`stops(offset, color, ...)`
     - 色彩变换：`hueShift(c, deg)`、`lighten(c, amount)`、`darken(c, amount)`、`saturate(c, amount)`、`desaturate(c, amount)`、`alpha(c, a)`、`mix(c1, c2, t)`、`mixAll(colors)`、`contrastColor(c, dark, light)`
     - 集合辅助：`first(colors)`、`last(colors)`、`at(colors, index)`、`reverse(colors)`、`concat(a, b)`
3. **求值集成与缓存**：
   - `PresetStyleResolver` 构造时接收工程 `Performers`，按 `(lineId, tokenId, clipId, nodePath)` 缓存求值后的纯静态 `LyricStyle`；同一不可变 `ProjectSnapshot` 内每个 `(line, token)` 仅求值一次，60fps 播放与导出零额外表达式开销。
   - 模板保存、工程命令提交与 `ProjectValidator` 均执行静态语法与类型校验，返回带行列/字符偏移的精确错误信息。

### 4.3 向 `.mkfx` 开放单向只读演唱者分色 API（SDK v2 兼容）

1. **二进制兼容扩展（`MakoKaraGenerator.Scripting.Abstractions`）**：
   - 新增只读值类型：`PerformerId`（强类型稳定 ID）与 `SourcePerformer(PerformerId Id, string Name, ColorRgba Color)`。
   - 沿用 `SourceRuby.Segments` 的兼容模式，在 `SourceBranch`、`SourceLine`、`SourceToken` 上保留原有主构造函数签名不变，仅新增带默认值 `= []` 的只读 `init` 属性：
     - `public ImmutableArray<PerformerId> PerformerIds { get; init; } = [];`
     - `public ImmutableArray<ColorRgba> PerformerColors { get; init; } = [];`
   - 在 `ContentCatalog` 上保留原有 4 参构造函数不变，新增：
     - `public ImmutableArray<SourcePerformer> Performers { get; init; } = [];`
     - 便捷查询：`TryGetPerformer(PerformerId, out SourcePerformer?)`、`GetPerformerColors(TokenId)`、`GetPerformerColors(LineId)`。
2. **单向投影（`MakoKaraGenerator.Scripting`）**：
   - `ContentProjection` 将已继承解析的演唱者 ID 与 `ColorRgba` 列表填充进 `ContentCatalog`。
   - `.mkfx` 脚本可直接读取 `context.Content.GetToken(id).PerformerColors` 生成随演唱者变化的粒子/光效/装饰颜色；`.mkfx` 侧不暴露、不接收任何样式表达式对象，旧 `.mkfx` 包无需重新编译即可继续运行。

### 4.4 前端预设 + 可选 `fx` 轻量表达式编辑器（Library & Appearance）

1. **零代码默认预设（普通用户主路径）**：
   - 样式库模板编辑器与外观页“基础样式”覆写共用同一套颜色/渐变编辑组件；
   - 默认提供直观模式切换：
     - 颜色位：`固定颜色` / `跟随演唱者（单色 + 默认回退色）`
     - 渐变色标位：`手动色标` / `演唱者硬边渐变（+ 默认回退色）` / `演唱者柔和渐变（+ 默认回退色）`
   - 预设选择后由前端直接映射为规范的 Mako Style Expression 文本存储，普通用户全程不接触代码语法。
2. **可选 `fx` 轻量表达式模式**：
   - 在颜色/渐变控件旁提供小巧的 `fx` 开关按钮；点击后原地展开轻量表达式编辑区（复用前端已有的 **CodeMirror 6**，配置轻量语法高亮、函数与 `performer.*` 补全、静态语法/类型即时校验提示）。
   - 编辑区底部内嵌**即时多情境预览条**：实时展示 `无标注 / 1人 / 2人合唱 / 3人合唱` 四种情况下的求值色块/渐变条，所见即所得。
3. **样式库工坊（Workshop）模拟演唱者预览**：
   - 样式库独立于具体工程，在工坊试样画布控制栏新增轻量的“模拟演唱者”切换器（`无标注` / `单人` / `双人合唱` / `三人合唱` + 可临时调整的示例色），模板作者可即时在真实卡拉 OK 试样上验收表达式与 `.mkfx` 联动效果。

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
| **B-1** | Core StyleExpressions | 手写 Mako Style Expression Lexer / Parser / TypeChecker / OKLCH Pure Evaluator 及完整单元测试（含边界与恶意预算测试） | `dotnet build` + `Core.Tests` |
| **B-2** | Core + Persistence + Rendering | `Project.Performers`、`Branch/Line/Token.PerformerIds` 继承、颜色/色标表达式槽位接入 `PresetStyleResolver` 与 `PresetSceneStyleProjection`、Schema 更新（Lyrics `v22` / Project `v38`） | `Core.Tests` + `Rendering.Tests` |
| **B-3** | Scripting.Abstractions + Scripting | 二进制兼容的 `SourcePerformer` / `PerformerColors` 只读 API、`ContentProjection` 投影与旧包兼容回归测试 | `Scripting` / `Worker` / `Hosting` 测试 |
| **B-4** | Contracts + Hosting + Workshop | 演唱者 CRUD & 歌词标注命令、样式/模板表达式 DTO、工坊模拟演唱者试样接口、API 合同冻结与前端协议同步 | 后端全量测试 + `freeze.py --check` + `validate.py` + `contract.test.ts` |
| **B-5** | Frontend Lyrics + Library + Appearance | 歌词页演唱者管理与打标 UI；样式库与外观页共享的演唱者预设 + 可选 CodeMirror 6 `fx` 表达式编辑器 + 即时色条预览；工坊模拟演唱者切换器 | 前端全量校验 + `pnpm run test:root` + 桌面端全链路验收 |

---

## 6. 正式动工前待敲定的细化问题

以下细节不影响整体架构，可在启动对应阶段前快速拍板：

1. **阶段 A — `Project.LyricStyle` 的保留方式**：在 Schema `v37` 中，是直接将 `Project` 的磁盘持久化改为仅存稀疏 `styleOverride`（底层固定由 `LyricStyle.Default` 兜底），还是同时保留历史 `lyricStyle` 字段？（倾向彻底收口为 `LyricStyle.Default + Project.StyleOverride`，避免两套基线概念并存。）
2. **阶段 A — 连续拖动滑块/取色器的预览策略**：是仅在 `onCommit` 提交命令（最稳、零历史污染），还是额外支持轻量实时预览节流？
3. **阶段 B — 歌词标注“显式清空为无演唱者”的交互**：当整句标了歌手 A，其中某个语气词/和声词不想归属任何歌手时，是否需要区分“继承行（默认）”与“显式无演唱者（空列表）”？
4. **阶段 B — Mako Style Expression 精确函数表与语法细节**：例如管道符 `|>` 是否需要在一期引入，以及 OKLCH 明度/饱和度调整参数范围（如 `lighten(c, 0.15)` 归一化 `0..1` 还是百分比）。
5. **阶段 B — 模板 `.mktpl` 导入导出兼容**：含表达式的新模板导出版本标记，确保旧版客户端给出明确版本提示而不静默丢失表达式。
