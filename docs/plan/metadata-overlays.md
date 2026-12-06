# Metadata 分支与静态叠加字幕实施计划

> **状态**：历史方案草案（基于 `0.120.2` 编写，最终按方案 B 落地，现主线已演进至 `0.121.0` / 工程 Schema v36；保留供设计背景追溯）。

本计划基于提交 `a6b8caf` 的源码。目标是在一条「元数据」来源中制作整段片头和全片角标，每项文字有自己的显示区间、画面位置和样式。创建器位于歌词页，画面编排、模板分配和视频输出共用正式工程数据。

## 1. 用一条分支做出这幅画面

以下以 90 秒成片、第一句主歌词在 8 秒开始为验收样例。示例中的时间、文本和模板均可修改。

| 元数据条目 | 显示区间 | 位置 | 样式 |
| --- | --- | --- | --- |
| 歌曲标题 | 0 至 8 秒 | 片头上方居中 | 标题行模板 |
| 演唱：歌手甲 ／ 歌手乙 | 0 至 8 秒 | 标题下方 | 行模板控制字号；两个名字分别用甲、乙的未唱颜色 |
| 专辑名 | 0 至 8 秒 | 演唱信息下方 | 专辑行模板 |
| 歌手甲・歌手乙 / 歌曲名 | 全片 | 左上角，留边距 | 小字号角标行模板 |

0 秒到 8 秒前四项同时可见。8 秒整片头三项消失，角标继续留在原位，主歌词开始自己的逐字高亮。调整成片长度后，角标覆盖新的最后一帧。歌手各占一行的排版可以直接给两行分配不同模板。

## 2. 当前实现决定了哪些改动

| 源码事实 | 对方案的影响 |
| --- | --- |
| 普通独立分支在一帧调用一次 `LyricSampler.Sample`，仅返回一行；带准备区间的路径也会对普通布局选出一行。 | Metadata 需要枚举该时刻全部有效条目，具有各自的行 ID 与装载 ID。[普通采样](../../backend/src/MakoKaraGenerator.Rendering.Abstractions/LyricSceneSampler.cs) · [准备区间采样](../../backend/src/MakoKaraGenerator.Rendering.Abstractions/LyricSceneSampler.LeadIns.cs) |
| Skia 按容器对静态行测量、缩放和重新排列。场景定义也把静态普通容器标为翻译排版。 | 有明确位置的 Meta 条目采用独立布局，片头退场不能改变角标的坐标、大小或锚点。[静态排版](../../backend/src/MakoKaraGenerator.Rendering.Skia/SkiaSceneGeometry.SceneLayout.cs) · [场景定义](../../backend/src/MakoKaraGenerator.Rendering.Abstractions/SceneDefinition.cs) |
| 当前单行只保存相对于容器基准的偏移、旋转、缩放。锚点来自容器或样式。两处编辑器都把空的局部变换视为可删除整条行展示记录。 | 同一分支内要同时拥有居中标题与固定左上角，需保存每项的基础位置和锚点，并修正清空微调时的删除条件。[行展示](../../backend/src/MakoKaraGenerator.Core/Projects/LyricPresentationDefinition.cs) · [行编辑](../../backend/src/MakoKaraGenerator.Core/Projects/PresentationEditor.cs) · [树编辑](../../backend/src/MakoKaraGenerator.Core/Projects/SceneTreeEditor.Clips.cs) |
| 模板已能分配到分支、行和文本单元，渲染器能按文本单元范围绘制未唱填充。字号、字体和布局属于行级属性。 | 一名歌手可对应一个无时间的文本单元。分色沿用现有模板继承和整行整形，编辑器只需提供选择和分配入口。[模板目标](../../backend/src/MakoKaraGenerator.Core/Projects/PresetApplicationTargets.cs) · [元素样式范围](../../backend/src/MakoKaraGenerator.Core/Projects/TokenStyleSupport.cs) · [未唱色绘制](../../backend/src/MakoKaraGenerator.Rendering.Skia/SkiaRenderPipeline.cs) |
| 静态动画已允许字无时间。显式动画策略 `FollowPrimary` 在采样时也关闭逐字进度，但前后端导出检查只对 `Static` 放行。时间轴的附加行轨只筛出翻译，命中重叠行时取第一项。 | 同步修正行级翻译、注音的校验和编辑提示。Meta 时间轴要能单独选中每个重叠条目。[领域校验](../../backend/src/MakoKaraGenerator.Core/Validation/ProjectValidator.cs) · [导出预检](../../frontend/src/editor/model/export-readiness.ts) · [行轨](../../frontend/src/editor/model/line-tracks.ts) · [时间轴命中](../../frontend/src/editor/timeline/Timeline.tsx) |
| 手动新建和粘贴新来源默认生成翻译。文件导入可指定非主角色；`newBranch` 的合同生成器还有一份明确的枚举列表。 | 原生角色要贯通手动创建、来源设置、导入、工程读写和冻结合同。[来源面板](../../frontend/src/editor/lyrics/SourcesSheet.tsx) · [导入命令](../../frontend/src/protocol/lyrics-structure.ts) · [合同生成器](../../backend/tools/backend-api-contract/freeze.py) |

## 3. 工程表示与时间规则

- **角色与正文。** 在 Core 和 Contracts 的现有枚举末尾追加 `Metadata`，HTTP 使用 `metadata`，界面显示「元数据」。保留「自定义」。一项对应普通 `LyricLine`，正文是整行整形的权威输入。创建器生成独立计时、静态显示的分支。普通文字无需拆分，按名字分色时才生成无时间的文本单元；分隔符也保留，拼接必须等于正文。
- **编排约束。** Metadata 使用独立时间与静态动画（按角色默认或显式 Static）。编辑器、配置命令和展示校验执行同一组合；可自由拖动和分配样式。已有自定义或翻译来源转为 Metadata 时，可沿用有效独立行时间与文本。带槽位轮换、片段、前奏或主行关联的来源，先说明具体冲突并允许取消；从使用其他时间策略的来源复制时，仅在作者选择后将实际可见区间写成独立行时间。已有的逐字和 Ruby 源数据保留，展示时采用静态状态。[展示合法性](../../backend/src/MakoKaraGenerator.Core/Validation/PresentationValidator.cs)
- **条目属性。** 在现有 `LyricLinePresentation` 上增加可选的 Meta 展示设置，按稳定的分支 ID 和行 ID 保存。包含显示区间模式和可选的 `ScenePlacement`。位置使用父参考框的归一化坐标、现有锚点和缩放；既有 `LocalTransform` 继续承载编排页拖动产生的微调。清除微调、复制条目、删除行、替换来源及撤销均须按稳定 ID 正确维护展示设置。普通时间字幕导入到 Metadata 时，缺省为使用行时间和容器默认排版。
- **指定区间。** 起止点写入 `LyricLine.Time`，使用项目现有的微秒半开区间。允许同一分支内完全或部分重叠、相同起点、相同终点。显示顺序独立于起始时间，作者调整叠放顺序不应收到歌词行时间倒序警告。
- **全片。** 显式选择「全片」后，依据同一工程修订的 `Composition.OutputDurationUs` 解析为从零到成片末尾。原始行时间可空；只凭明确的全片设置获得此语义。成片时长未定时允许保存并在单项编排中定位，时间轴提示“待确定成片时长”，正式导出沿用已有时长门禁。修改输出时长后刷新可见区间、索引、时间轴、预览和导出。「按歌词末尾确定时长」忽略全片条目，指定时间的 Meta 仍可贡献真实的片尾时间。[成片时长与歌词末尾](../../backend/src/MakoKaraGenerator.Core/Projects/CompositionEditor.cs)
- **往返编辑。** 从固定区间切到全片时保留已输入的区间作为回切值；显示、按歌词末尾求时长、导出歌词文件时统一采用生效区间。切回指定区间时优先恢复原值，其次取当前已解析的全片区间，仍无区间时进入待填写状态。全片条目的拖动编辑先显式切换为指定区间。来源角色转换时展示原有主行关联、编排策略、全片规则及已有逐字数据的影响；涉及移除设置的转换由用户选择，整次可撤销。
- **版本边界。** 当前产品为 0.120.2、HTTP 合同为 1.62.0、工程 Schema 为 35、歌词 Schema 为 21。本方案在工程展示树增加字段，工程 Schema 计划升至 36。歌词文件仅扩展已有角色取值，计划保留 v21，并回归旧角色歌词与工程 TTML 的读取。新版应用打开工程时会精确比对 `applicationVersion` 和工程 Schema；按现行格式策略，旧版工程无法直接在此次新版打开，原文件保持原样。实施前需确认接受这一发布边界。若要求继续编辑已有 0.120.2 工程，应先约定显式升级副本的范围和验收，不能仅凭字段可选或手改版本号宣称兼容。[版本门禁](../../backend/src/MakoKaraGenerator.Core/Persistence/ProjectStore.cs) · [严格 Schema 读取](../../backend/src/MakoKaraGenerator.Core/Persistence/ProjectJsonReader.cs) · [展示 DTO](../../backend/src/MakoKaraGenerator.Core/Persistence/ProjectDtoMapper.Presentation.cs)

## 4. 采样、编排与模板

1. 在 Metadata 的独立静态路径枚举所有包含当前时刻的条目。域层提供同一份有效显示区间解析，供显示调度、逐帧采样、装载边界、后端读模型及导出使用。每行用已有稳定绑定生成规则产生独立装载；片头消失时，角标的绑定身份连续。普通歌词、翻译、槽位和前奏仍执行各自原有的选择规则。对固定工程预计算条目与展示设置的查找，检验随机跳播和正播的一致性，避免每帧为每个条目再遍历整个分支。
2. 有明确位置的 Meta 行使用自己的基础放置，加上局部微调和父矩阵，逐项测量；无位置的导入行可在容器内沿用静态流式排版。固定条目从该排版分组中排除。播放态、单句编辑态、命中框、拖动、同帧测量、模板预览及 Worker 导出使用同样的放置顺序。层叠顺序为基础歌词上方画 Meta，多个 Meta 分支按来源顺序，同一分支按条目顺序由后项覆盖前项。时间轴和选择器始终保留各条目身份。[几何测量](../../backend/src/MakoKaraGenerator.Rendering.Skia/SkiaSceneGeometry.Geometry.cs) · [实际绘制顺序](../../backend/src/MakoKaraGenerator.Rendering.Skia/SkiaRenderPipeline.Capture.cs)
3. 静态文本使用模板的未唱状态。分支模板提供默认外观，标题、专辑和角标可分别使用行模板，歌手名可分别使用适用于文本单元的模板。完整模板继续按已有配方、资源和输入映射执行，纯静态样例选用无动态配方的模板。模板选择器按目标能力过滤，支持同时选中多个名字或多行。分色永远不产生逐字时间。[模板分配](../../frontend/src/editor/appearance/appearance-store.ts) · [固定模板快照](../../backend/src/MakoKaraGenerator.Core/Projects/PresetApplication.cs)
4. Metadata 的时间表达画面可见性。SDK v2 能按角色读到来源、行、文本单元和独立显示绑定；片头入场退场走已有显示事件。避免有行时间的角标被全局效果当成演唱播放头。当前播放投影会把“有行时间、无字时间”的行生成行级光标，实施时同步处理 Metadata 的演唱事件、实时光标、源索引及跳播重建。保留翻译及其他角色的已有脚本行为和 SDK 公开签名。[事件投影](../../backend/src/MakoKaraGenerator.Scripting/Projection/TimelineProjection.cs) · [实时光标](../../backend/src/MakoKaraGenerator.Rendering.Abstractions/PlaybackProjection.cs) · [源索引](../../backend/src/MakoKaraGenerator.Scripting/Projection/PureSourceIndexes.cs) · [装载身份](../../backend/src/MakoKaraGenerator.Rendering.Abstractions/LyricSceneSampler.LoadIdentity.cs)
5. 同步前后端导出预检。仅实际使用 `Karaoke` 的策略需要检查已有实义文本单元的逐字时间；行时间、有效的主行关联或显式全片规则分别决定行是否有可用区间。无效区间、空正文继续给出具体行和原因。整行注音沿用注音来源，绑定到正文的 Ruby 沿用原有校验。歌词页按实际静态策略默认选行、编辑行起止，并将逐字编辑保留为显式入口。

## 5. 创建器、编辑命令与读模型

**创建路径。** 歌词页「添加歌词 → 创建元数据字幕」支持新建 Metadata 分支，或向已有 Metadata 分支添加条目。提供空白条目和「片头信息与常驻角标」两种起点。后者在本地草稿中生成标题、歌手图例、专辑和角标，作者可以改名、改字、增删、移动。片头结束可取播放头或首句已定时的主歌词起点；起点为零或主歌词尚未打轴时，由作者填写。角标默认全片和左上角，展示时长从成片时间零点开始。

**样式与修改。** 每条显示正文、区间、位置、行模板；歌手图例另提供按名字划分文本单元及指定模板的控件。普通正文允许直接输入。使用模板选择器和现有外观页继续精调，编排页负责精确拖动。修改已有名字时按文本单元 ID 更新文字并保留其分配；处理整行替换、分段合并或删除时给出受影响的分配，保留未动条目的行 ID、位置、样式与顺序。相同名字以稳定 ID 区分。

**时间轴。** 在 Metadata 分支内按重叠区间分行显示，并提供条目列表以直接选中被遮挡的项。画布、列表和时间轴共用行 ID；处理绘制、点击、边界拖动及键盘选择。主歌词页可展开 Meta 参考轨，长驻角标从逐句伴随歌词匹配中排除。全片模式显示“全片”，固定区间显示起止时间。[歌词舞台](../../frontend/src/editor/lyrics/LyricsStageCanvas.tsx) · [时间轨](../../frontend/src/editor/timeline/Timeline.tsx)

**工程写入。** 建议增加有界的 `lyrics.applyMetadataEntries` 命令，用于一次创建或修改一个分支的一批条目。增加项用请求内键对应草稿行、文本单元和模板目标；更新、删除、重排使用已有稳定 ID。后端分配正式 ID，解析所选库、模板和准确修订以及必要的分支输入，在同一候选工程中写入歌词、展示设置和模板分配。使用现有修订检查、命令回执和历史机制，成功只记一次撤销；模板失效、分段拼不回正文、非法时间或超出预算时整批无变化。同一命令重试返回原回执，修订冲突保留前端草稿。空改动沿用原修订和历史。常规改名、行级校时、编排微调、分配模板继续复用已有命令。合并候选时不得改写待编辑条目之外的属性。[原子工程提交](../../backend/src/MakoKaraGenerator.Application/Editing/ProjectEditSubmission.cs) · [模板候选与预算](../../backend/src/MakoKaraGenerator.Backend.Hosting/ProjectSession.PresetApplications.cs)

**读取与传输。** 复用来源摘要、可编辑歌词窗口、行展示和模板分配读模型。为 Meta 提供有界的条目展示投影，能按同一修订批量取得区间模式、生效区间、位置和目标 ID；全片时区分原始行时间与由成片推导的时间。时长修改也要使该投影失效。冻结命令清单、OpenAPI、示例和 TS 类型，检查 Worker 私有快照的成员白名单及匹配的 Server/Worker 版本。[快照合同](../../backend/src/MakoKaraGenerator.Backend.Rendering/SnapshotJsonContract.cs) · [冻结产物](../../backend/web/contract-manifest.json)

**字幕交换。** 工程保存完整保留角色、位置、全片规则和模板分配。工程 TTML 当前以歌词文档为输入，往返覆盖角色、正文、文本单元和具体行时间。导出 Meta 时按所选工程修订固定全片条目的实际区间，并在损失报告中说明全片联动、画面位置和模板分配需用工程文件保留；成片时长待定时提示先确定时长。已有行级 SRT 等文件可直接导入为元数据。LRC、AMLL 各沿其现有字段和来源范围报告损失。[歌词导出计划](../../backend/src/MakoKaraGenerator.Backend.Hosting/ProjectSessionRegistry.FileLyrics.cs) · [工程 TTML](../../backend/src/MakoKaraGenerator.Core/Lyrics/Export/TtmlExporter.cs)

## 6. 实施次序与提交边界

| 步骤 | 开发范围 | 提交前验证 |
| --- | --- | --- |
| 1. 统一行级时间判定 | Core 校验、前端预检与文案，核对时间策略与动画策略的组合 | 独立静态翻译与注音、跟随且已关联的翻译、显式 FollowPrimary、缺字时间的 Karaoke 对照 |
| 2. 增加角色和展示设置 | Core、DTO、严格持久化、Schema、私有快照及角色读写协议；同步冻结该步合同变更 | 工程存取、旧工程拒绝且文件原样、现有四种角色回归、新角色 TTML、清除微调、复制和删除条目 |
| 3. 实现多项并显和固定定位 | 显示调度、静态布局、几何、顺序、SDK 事件与索引 | 片头同帧四项、角标固定、独立绑定、随机跳播、文本单元未唱色、普通翻译流和主歌词轮换回归 |
| 4. 接入创建和批量修改 | Application、Hosting、Contracts、条目读取、歌词文件投影、协议与冻结文档 | HTTP 创建/修改/重排、模板修订失效、修订冲突、重试、一次撤销/重做、预算失败零写入、全片联动 |
| 5. 完成编辑器 | 来源管理、导入、Meta 创建器、模板选择、静态行编辑、重叠时间轨及编排联动 | 前端类型检查、单测和交互回归；从空分支制作样例、回改一个名字的颜色、逐个选中重叠行 |
| 6. 产品验收与文档 | 匹配的 Server/Worker、浏览器和 Electron；更新用户操作说明与必要的协议说明 | 合同 `freeze.py --check`、`validate.py`、受影响后端测试、前端 typecheck/test:unit/build、根测试及下列实片验收 |

每一步将测试与对应功能放在同一提交。涉及合同的步骤同时运行 `freeze.py --write` 并验证冻结结果。研发开始前确认格式发布策略；实现与验证记录分开，计划阶段不计为产品验收。

## 7. 完成标准

- **真实画面。** 在上述 90 秒工程中检查首帧、片头中段、8 秒前最后一帧、8 秒整、主歌中段、最后一帧。前三个时刻同屏四项；之后只保留角标和该时刻应出现的歌词。比较各帧角标的左上锚点与边界。选用已唱色、未唱色明显不同的模板，确认歌手名显示各自的未唱色，普通主歌词仍扫字。
- **独立编辑。** 将标题移动、专辑改字号、交换两个图例名字的颜色、延长一个片头条目、拖动有重叠的时间条并前移叠放顺序。每次只影响对应对象。全片角标在成片改为 60 秒和 120 秒后覆盖新的最后一帧。
- **往返与失败。** 保存关闭后重开，文字、颜色、位置、层叠、全片模式一致；撤销一次可移除整次片头创建，重做恢复同一批稳定目标。另测只含 Meta 的画面、没有已打轴主句的前奏、全片时长待定、现有自定义来源、导入行级翻译和注音、旧工程拒绝、保留原文件及 TTML 损失提示。
- **渲染路径。** 对同一修订比较浏览器与桌面预览、编排命中框、Worker 导出的透明成片及不透明成片。对编码后帧按位置与颜色容差判定，原始静态画面可按像素比较。记录运行平台与渲染后端。用大量互不重叠条目加少量常驻条目检查播放和跳播的耗时、分配与既有预算，将实测结果附在验收记录。
