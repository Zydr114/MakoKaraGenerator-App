# 「画面」工作区设计提案

> 本文存档一期方案。当前「画面」默认启用，模板从独立面板选择。新入口、操作步骤和实测截图见[画面工作区二期](picture-ux-v2.md#现在如何使用)。

调研基线为 `main` 的 `bd8b12a6`。本文记录设计建议与布局实验。现有页面、工程格式和 API 保持原样。

## 一期实验记录 · 右栏三页签（已由统一检查器替代）

一期曾用实验开关同时控制顶栏页签和歌词页的「调整画面」入口。该开关已移除。原有「编排」「外观」可在「应用设置 → 外观 → 编辑工作区」通过「启用旧版界面」恢复。

左侧仍用「歌词 / 结构 / 分配」选对象。右侧顶部固定页签和当前对象，下面的参数区独立滚动。第 2 节的常驻位置与模板方案保留作初版对照。

| 页签 | 当前选区可编辑的内容 |
| --- | --- |
| 编排 | 单句微调、节点位置和布局、同一来源的多句操作、片段成员或前奏时间与定位 |
| 外观 | 模板试看与管理、字体、填充、描边等样式。前奏显示样式来源、预设和图形尺寸 |
| 材质与效果 | 单个对象的效果配方和材质参数。前奏使用专用的倒计时动画与特效联动控件 |

默认进入「编排」。选中不支持当前页签的对象时，暂时显示「外观」并停用不适用的页签。回到支持原页签的对象后自动恢复。试模板时可切到「编排」改位置，再点「返回外观」应用或取消候选。切换页签不改变选区、播放头或工程修订。

## 1. 要解决的操作

给副歌第 12 句换一套更粗的字，发现和下一句挤在一起，往上挪一点，再听一遍。**从选中第 12 句到回放，用户只选一次对象，能同时看到它的位置、模板和成片。** 换模板不应重置手调偏移，回放不应改变编辑对象。

建议最终将顶栏两个编辑入口合为「画面」。保留「歌词」负责文本和打轴，「样式库」负责制作和管理模板，「效果市场」与「导出视频」沿用现有入口。可以先独立验证新页，等价性回归通过后再收起旧入口。本提案不决定删除旧页面。

### 参考依据

- [Premiere 的字幕工作区](https://helpx.adobe.com/cn/premiere/desktop/add-text-images/insert-captions/about-captions.html)把文本、监视器、样式和时间轴放在一起。[属性面板](https://helpx.adobe.com/cn/premiere/desktop/add-text-images/stylize-text/about-properties-panel.html)随选择变化，多选时表达混合值。[文本样式说明](https://helpx.adobe.com/cn/premiere/desktop/add-text-images/stylize-text/create-text-styles.html)区分样式和变换。这里借用同一检查器内分组的做法，实际可用字段以 MakoKara 的目标和模板定义为准。
- [Sayatoo 官方操作说明](https://www.geemio.com/faq.html)将字幕列表、时间线、播放控制和角色的字体颜色设置联系起来，[2.3.9 界面资料](https://xiazai.zol.com.cn/picture/44/430865.shtml)可见歌词列表、中央预览、右侧样式和下方波形。借用它按句寻找字幕的路径。在 MakoKara 中，演唱者是上下文信息，不能直接视为一条歌词来源。
- 本项目以 [App](../../frontend/src/editor/App.tsx)、[编排页](../../frontend/src/editor/orchestration/OrchestrationPage.tsx) 和 [外观页](../../frontend/src/editor/appearance/AppearancePage.tsx) 的挂载和数据流为准。两个页面都构造工作区、时间轴、循环与全局快捷键。外层已通过 [SharedPreviewProvider](../../frontend/src/editor/preview/PreviewPanel.tsx) 跨页保留预览，但同一个宿主只接受一处当前面板注册。两页的目标选择、测量叠加层和试调图仍由各自页面控制。

把旧页塞进两个大页签仍需来回切换。把两套检查器同时铺在两边又会挤走歌词和结构。建议保留一套对象浏览器和一套随对象变化的属性栏，让最常用的两组控件始终相邻。

## 2. 推荐布局

下图为普通桌面窗口的单句编辑状态。选区、位置和模板在同一屏，详情可独立滚动。示例数值与模板名只用于说明。

```text
工程名    歌词   [画面]    │ 样式库   效果市场                 撤销  重做  保存  导出视频
────────────────────────────────────────────────────────────────────────────────────
 [歌词] 结构 分配          │ [时间预览] 布局参考     显示框  快速布局  │ 主歌词  ›  第 12 句    只改本句
 搜索歌词                 │                                        │ 把晚风装进口袋      定位本句
 工程默认                 │                                        │ 把  晚  风  装  进  口  袋
 ▾ 主歌词                 │            16∶9 成片                   │ ─────────────────────────
   11  天色慢慢暗下来     │                                        │ 本句微调          清除微调
  ▸12  把晚风装进口袋     │      ┌ 把晚风装进口袋 ┐                │ X 偏移  0%    Y 偏移 −4%
   13  沿着海岸去散步     │                 沿着海岸去散步          │ 旋转    0°    缩放   1×
 ▸ 译文                   │                                        │ 模板 · 跟随主歌词     全部
                          │ 成片    00:34.600       只播第 12 句     │ [晴空]   [珊瑚]   [银白]
───────────────────────────────────────────────────────────────────│ ─────────────────────────
 播放  00:34.600   速度   循环选中        波形   图层   吸附   缩放  │ 字体   字号    已唱色  未唱色
 时间尺     ┆             ▼                                        │
 歌词行  ───┴─────────────┼────────────────────────────────────────│ 详情
 声学区  ▂▃▆▃▁▂▆▇▅▁▂▃▇▅▂▃│▃▆▅▁▃▂▃▆▅▃                              │ 布局  基础样式  材质  效果
 文本单元、片段、前奏、选中文本块                                     │ 当前组的参数与来源
────────────────────────────────────────────────────────────────────────────────────
 就绪                                                                      工程修订
```

### 左侧选对象

- **歌词**为首次进入的默认视图。保留工程默认、来源、搜索、行和可展开的文本单元。搜索只过滤列表，不清选区。沿用直接分配标记，保留失效分配的管理入口。
- **结构**只放一棵可编辑树。保留增删、移动、复制、槽位、Stack 和「添加字幕」。在树行上补模板标记，去掉外观页重复的只读对象树。
- **分配**放来源选择、默认容器、片段和前奏，保留创建、调整成员、拆分、合并、生成和排除操作。让它使用整栏高度，解除原来嵌在结构树下部的高度限制。
- 三个视图只改变找对象的方式。切换视图保持当前目标与播放头，分别保留搜索、展开和滚动。用户从时间轴选择片段时，允许通过路径定位到分配列表，避免强制切走当前搜索结果。

### 中间看成片

保留「时间预览 / 布局参考」、显示框、快速布局、分辨率与渲染状态。定位和回放随对象变化。维持当前画布手势，暂停后单击选节点，双击歌词聚焦本句，双击文本块打开内容编辑器。已选本句时可以直接拖，拖动前标明「移动第 12 句」或「移动双行容器」。没有可靠的单句编辑参考时禁止回退为移动整个容器。播放中收起命中框，暂停后等测量与当前帧一致再恢复。

### 右侧改同一个对象

1. **范围常驻**。路径、对象名称、影响范围、定位。行和字沿用「主歌词 › 第 12 句 › 字」切换。提示「只改本句」「只改『风』」「整轨 · 42 句」等，范围不能只靠颜色表达。
2. **首屏常用项**。先放两列位置字段，紧接当前模板、三张适用模板缩略图与「全部」，再放可用的字体、字号、已唱色和未唱色。无直接分配时显示继承信息，可查看来源。横向空间不够时减少缩略图，保留「全部」。滚动详情时保留范围、X/Y 和当前模板入口。短面板可把旋转和缩放收入布局详情。
3. **下方详情**。布局、基础样式、材质、效果按能力显示。常用项与详情共用一份值和草稿，同一字段在当前检查器只出现一次。容器的参考框、内部布局、调度等放入布局，样式的描边、阴影、辉光、擦除、注音、外观来源等留在原有分组。已有分配的启停、更新、移除、编辑副本、另存为模板留在模板详情。
4. **用词区分写入范围**。节点 X/Y 表示锚点在父参考框中的位置。本句 X/Y 表示相对所在容器参考框的偏移。样式里的 `horizontalAlignment`、`verticalCenterRatio`、`scale` 分别称「水平对齐」「垂直中心」「样式缩放」。模板可能改变排版与字宽，几何值仍独立保存。[智能双行布局](karaoke-double-smart-layout.md)仅在用户重新套用时重算偏移。

### 底部找时间

只挂载一个 `Timeline` 和一个 `Transport`，时间轴贯穿左栏和画布下方，右栏可一直延伸到底。行条选句、文本单元条选字、色带选片段或前奏，文本块选中时追加对应时间带。点击标尺或声学空白处定位，框选保留选区。沿用原有播放、声学显示、图层、缩放、吸附、固定播放头和迷你总览。此页不传写时间的回调，打轴继续在「歌词」完成。无音频时保留 `NoAudioBar`、布局参考和可用的属性。

## 3. 选中什么，能改什么

| 主目标 | 位置与布局 | 样式和模板 |
| --- | --- | --- |
| 工程默认、来源 | 无独立 X/Y。单个来源提供「选中默认容器」，点击后才改变对象 | 工程或来源的样式、模板，显示影响范围 |
| 单句 | 本句偏移、旋转、缩放、清除微调，保留注音与前奏入口 | 只改本句，可切换到字或整轨 |
| 文本单元 | 显示「回到本句调整位置」，禁用画布拖动父级 | 按 `TOKEN_TEMPLATE_PROPERTIES` 过滤。现已支持字级字体、字号，仍隐藏对齐和样式缩放 |
| 多句、多字、多来源 | 同来源多句可安排布局或建片段，非连续选区在弹窗中核对范围。跨来源不提供范围编排 | 同层批量操作，差异值显示「混合」，只提交用户明确修改的字段 |
| 单片段 | 显示成员、目标容器、拆分合并。「选中容器」「选中片段内歌词」是两个显式动作 | 作用于片段。多片段限同来源，支持批量外观，隐藏单片段操作 |
| 组、容器、槽位 | 节点变换、参考框、布局及适用的调度。Stack 子项由父级排列，隐藏自由 X/Y 和拖动 | 节点单选。「包括里面的句子」沿用原分配范围，无记录时沿用现有默认开启。开关只影响下一次模板试看和应用 |
| 文本块 | 节点几何、显示时间、排版。内容、行内覆写和字段引用沿用完整编辑器 | 节点目标固定 `includeDescendants=false`，过滤不适用属性。「模板与效果」原地展开 |
| 前奏、来源默认前奏 | 展示前奏专用时间、绑定与位置控件 | 跟随默认或独立样式，沿用倒计时控件。隐藏通用歌词模板，禁止沿用上一句的目标 |

**主目标与关联高亮分开。** 例如选「副歌」后，容器和成员行提供上下文，应用按钮写「应用到副歌片段」。此时不能拖动高亮容器，也不能用 Delete 删它。选择另一个来源、删除目标或撤销结构修改后，重新核对所选 ID。目标丢失时暂停写入，提示改选，禁止自动扩大到工程默认或剩余子集。

## 4. 一边调位置，一边选模板

现有 [TemplatePicker](../../frontend/src/editor/appearance/TemplatePicker.tsx) 使用模态对话框。把它的选择逻辑拆出来，常用模板直接显示在右栏，「全部」只在右栏下半部展开可搜索的内置和个人模板。大列表和快捷缩略图共用同一个候选、适用性检查、来源映射和应用按钮。

| 操作 | 画布与历史 |
| --- | --- |
| 在时间轴选第 12 句，点「定位本句」 | 沿用定位按钮跳到可见时刻。一般选中不自行跳时间。没有完整时间时说明原因 |
| 在成片上向上拖或输入 Y 偏移 | 拖动中只预告框，松手提交一次本句微调。没有改动时不产生历史 |
| 点「珊瑚」 | 暂停，在同一时刻显示「试看 · 珊瑚 · 未应用」。不写工程。来源输入缺失时先补齐映射 |
| 试看时再调位置 | X/Y 仍可提交，位置正常写入工程，按新修订重算候选。要直接拖动，切到「当前」保留候选，拖完切回「试看」。候选帧没有对应的命中测量，不套旧框 |
| 点「取消试看」或「应用到第 12 句」 | 取消只丢弃模板候选，保留已提交位置。应用前核对目标和修订，成功后返回成片并重新测量。撤销一次先撤模板，再撤上次微调 |
| 点「只播第 12 句」 | 按现有回放逻辑检查效果，结束回到本句预览位置。有未应用候选时明确切回已应用成片 |

提供就近文案「位置调整会保留，取消只放弃模板」。切换目标、离页、切换布局参考、开始颜色试调时结束旧模板试看。播放或移动播放头时恢复成片，保留选中的模板卡，用户再次点「试看」时按新时刻生成。切换「当前 / 试看」时保持画布尺寸、对象和列表位置不变。

## 5. 窗口、皮肤与实测

**建议初始值**为左栏 280、右栏 360 CSS px。沿用 [layout-prefs](../../frontend/src/editor/workspace/layout-prefs.ts) 的左右拖动范围 240～400 和 300～440、时间轴 150～480 及双击重置。以 `mako.layout.<skin>.picture` 单独记忆，避免覆盖两个旧页面的偏好。

| 可用窗口 | 处理方式 |
| --- | --- |
| 宽 ≥ 1280 | 三栏停靠，默认 `dock: 'beforeRight'`，时间轴在右栏前结束 |
| 宽 960～1279 | 左侧退到 40 px 窄条，选完收起。右栏保持停靠，避免浮层遮住画布。展开左栏时沿用编排画布让位规则 |
| 宽 < 960 | 沿用窄窗提示和两侧互斥覆盖。桌面 [BrowserWindow](../../desktop/main.cjs) 最小窗口为 1024×640，浏览器仍可能更窄 |
| 高 ≤ 800 | 合并画布工具栏与预览标题，常规提示进状态栏，保留错误提示。初始时间轴画布给 196 px，按实际轨道下限撑开。短窗临时约束高度，不回写宽屏偏好 |

[当前外壳](../../frontend/src/editor/theme/layout/shell.css) 的 `.app` 最小高度是 720 px。要支持 640 px 高的内容区，需在画面页单独放宽这个限制。[时间轴几何](../../frontend/src/editor/model/timeline-overlay-layout.ts) 内部还有最小声学区，设置值和实际高度可能不同。全高右栏会缩窄底坞，宽度 ≤ 1040 px 时[工具栏会换行](../../frontend/src/editor/theme/layout/workspace.css)，必须一起计算。

### 布局实验

用本地 Edge 无头模式加载当前源码的 `WorkLayout`、`SidePanel`、`Timeline`、`Transport`、`AudioController` 和皮肤 CSS。在临时测试页中以 `appearance` 作为已有页面键，注入上述栏宽、停靠和窄屏右栏规则，放宽外壳最小高度。空歌词、模拟音频就绪、片段和前奏两条色带。顶栏、侧栏和成片内容使用占位，预览框使用现有 16∶9 CSS。表中读取的是 `.preview-frame` 的 DOM 尺寸，**仅用于比较两种合并方案**，不代表完整应用或真实视频的验收结果。

| 视口与皮肤 | 合并后保留分行标题与自然轨高 | 采用建议布局 | 右栏可用高度 |
| --- | ---: | ---: | ---: |
| 1440×900 · MD3 Compact | 720×405 | 720×405 | 824 |
| 1366×768 · MD3 Compact | 464×261 | 615×346 | 692 |
| 1280×720 · MD3 Compact | 379×213 | 530×298 | 644 |
| 1280×720 · Adobe 紧凑 | 499×280 | 608×342 | 653 |
| 1280×720 · Synth 工业 | 250×140 | 551×310 | 648 |
| 1024×640 · MD3 Compact | 237×133 | 388×218 | 564 |

- [MD3 Compact](../../frontend/src/editor/theme/skin.ts) 沿用默认的组件、间距和主题色。[Adobe 紧凑](../../frontend/src/editor/theme/skins/adobe/layout.ts) 已有全高右栏、属性表与可拖数值，最接近推荐排布。
- [Fluent UI](../../frontend/src/editor/theme/skins/fluent/layout.ts) 保留固定与临时展开。[macOS](../../frontend/src/editor/theme/skins/macos/layout.ts) 建议新页首次停靠，仍允许用户切换浮窗。浮动、取消固定或收起时底坞恢复通栏。
- [Synth 工业](../../frontend/src/editor/theme/skins/synth/layout.ts) 保留扩展播控、预览指示与旋钮。在足够高的窗口沿用联动快捷区和通栏时间轴。实验中快捷区用 98 px 占位，窗口高低于 860 px 时收回右栏，故此行包含两项调整。落地按实测剩余空间判断。现有 [快捷区](../../frontend/src/editor/theme/layout/workspace.css) 和全高右栏对网格行的定义不同，不能直接叠用。

## 6. 组件复用清单

下表链接指向当前实现。「拆出」表示代码仍在原页面的局部组件或闭包中。

| 区域 | 可沿用 | 需要拆出或适配 |
| --- | --- | --- |
| 外壳、面板 | [WorkLayout](../../frontend/src/editor/workspace/WorkLayout.tsx)、[SidePanel](../../frontend/src/editor/workspace/SidePanel.tsx)、Splitter、FloatingInspector、StatusBar | [AppBar](../../frontend/src/editor/shell/AppBar.tsx)、App 和 [LayoutPage](../../frontend/src/editor/theme/layout.ts) 增加 `picture`。把 `keepRight` 与 `quickPanel === 'linked'` 解耦，新增页显式使用预览断点 |
| 歌词与结构 | [StructurePane、AssignmentSection](../../frontend/src/editor/orchestration/StructurePane.tsx)、AddTextMenu、LeadInList | 从 [AppearancePage](../../frontend/src/editor/appearance/AppearancePage.tsx) 拆出 TargetBrowser 的歌词部分、LineRows、TreeRow 和分配标记。结构页签去掉内嵌分配区，分配区改为可独立使用，补同来源片段多选。结构树和片段列表接收统一选择回调 |
| 画布 | [SceneCanvas](../../frontend/src/editor/orchestration/SceneCanvas.tsx) 内的 CanvasOverlay、[SceneMeasurementController](../../frontend/src/editor/orchestration/scene-measurement.ts)、PreviewPanel、FrameSource | 保留一个 SceneCanvas，透传 replay、titleAction、warning，集中决定 replacement 与命中权限。合并重复的选区定位按钮 |
| 节点、句和片段 | [GeometrySection、LayoutSection、SlotAnimationSection、ParagraphFields](../../frontend/src/editor/orchestration/PropertySections.tsx)、StackSection、RubyStyleSection、LinesSummary | 从 [OrchestrationPage](../../frontend/src/editor/orchestration/OrchestrationPage.tsx) 拆出 NodeInspector、ClipInspector、动作与弹窗控制，从 [LineInspector](../../frontend/src/editor/orchestration/LineInspector.tsx) 拆出 TransformSection。合并标题，把参考框与低频字段下移 |
| 文本块、前奏 | [TextBlockSection](../../frontend/src/editor/orchestration/TextBlockSection.tsx)、[TextBlocksDialog](../../frontend/src/editor/text-blocks/TextBlocksDialog.tsx)、[前奏检查器和弹窗](../../frontend/src/editor/orchestration/LeadInViews.tsx)、LeadInStyleEditor、CountdownAppearanceEditor | 继续调用 `watchTextBlockTimes()`，保留文本块弹窗固定修订、行内编辑和 Stack 约束。将原跳页动作改成展开本地详情 |
| 属性、材质与效果 | [AppearanceScope](../../frontend/src/editor/appearance/AppearanceScope.tsx)、[BasicStyleTab](../../frontend/src/editor/appearance/BasicStyleTab.tsx)、MaterialParamsTab、EffectParamsTab、PropertyOrigin、FillPicker、SaveAppearanceTemplate | 从外观页 Inspector 拆出 StyleSources、ScopeSwitch、表达式和演唱者状态。复用 [QuickStylePanel](../../frontend/src/editor/appearance/QuickStylePanel.tsx) 字段及写入逻辑，按右栏宽度重排。保留 StyleColors、FillPreview 上下文 |
| 模板 | [ApplicationsPanel](../../frontend/src/editor/appearance/ApplicationsPanel.tsx)、TemplateThumb、TemplateThumbnails、templateFacts、TemplateCopyDialog | 从 TemplatePicker 分离选择、适用性、版本校验、来源输入、候选生命周期、PickerGroup 与 BranchInputs。移除对弹窗打开状态和全局 DOM 查询的依赖 |
| 底坞 | [Timeline](../../frontend/src/editor/timeline/Timeline.tsx)、[Transport](../../frontend/src/editor/audio/Transport.tsx)、[clipBands、textBlockBand](../../frontend/src/editor/orchestration/clip-bands.ts)、NoAudioBar | 合并两页的 marked、轨道、循环范围和回放。拆出编排页的 leadInBands、timedSpan。只有一个地方调用 `audio.setLoop` |
| 复杂操作 | QuickLayoutDialog、NewClipDialog、结构和片段成员对话框、样式库副本流程 | 保留独立事务及原撤销边界。模板选择应当非模态，快速布局、内容编辑、拆分等仍用原对话框 |

## 7. 实现要点

### 只有一处决定编辑目标

建议 `PicturePage` 只负责组装。新增工程会话级的 `PictureSelection` 记录目标种类、稳定 ID、来源、选区锚点和待确认状态。视图切换、播放头、键盘焦点独立存放。保留 [EditorSession](../../frontend/src/editor/session/editor-session.ts)、[OrchestrationStore](../../frontend/src/editor/orchestration/orchestration-store.ts) 和 [AppearanceStore](../../frontend/src/editor/appearance/appearance-store.ts) 各自的命令与读取职责。

1. 左栏、画布、时间轴、属性路径、来源追溯和跨页入口都发送一次选择动作。先按当前模型和[外观目标规则](../../frontend/src/editor/model/appearance-targets.ts)校验，再分别派生可编辑的几何目标、样式目标和仅用于提示的高亮。
2. `focusLine`、`clickLine` 与 `setTargets` 都可能写入会话。拆出无导航副作用的投影方法，由选择动作统一写一次 `navigationCursor` 或 `navigationRange`，保留同一句已选的字和注音拍。避免双向订阅或同时运行两份 `followCurrentLine()`。前奏等没有通用外观目标的状态卸下通用编辑器，拒绝旧目标写入。
3. 合并同一来源片段用 `commandTargets`，节点范围纳入 `targetsSignature`。基础属性上限 64 个目标，模板分配按现有规则最多 1000 个目标。超限保留原选区，明确说明需要缩小范围，不静默裁剪。多选的时间轴只投影当前来源。
4. 保留 `appearance.setOrchestration(model)`。提交前复核会话、目标签名、修订、能力、只读和在途命令。旧样式在读取中可能仍留在 state，只可作为禁用占位。属性切换时让有效输入提交到原目标，错误输入留在原控件提示。颜色草稿按现有规则取消。应用模板、几何微调和局部覆写分别进入现有撤销历史。
5. 统一快捷键。树和列表先处理自己的导航，歌词上下选行、左右选字，画布及时间轴沿用空格播放。Delete 只在结构树或画布明确聚焦可删节点时生效。撤销、重做和保存只分发一次，尊重输入法、弹窗、菜单、控件焦点与 `defaultPrevented`。[AcousticStage](../../frontend/src/editor/timeline/AcousticStage.tsx) 目前把 Shift 和 Ctrl/⌘ 合成 `additive`，要支持 Shift 连选和 Ctrl/⌘ 增减两种语义，需从按下时分别传递修饰键。

### 一处预览和一套返回路径

- 预览状态互斥。时间预览用实际已显示帧，只有暂停、修订和微秒时刻均匹配时可命中。布局参考用自身测量和代表行，允许相应节点操作。模板候选及[颜色试调](../../frontend/src/editor/appearance/fill-preview.ts)通过 `replacement` 只显示静帧，不接受几何命中，也不相互覆盖。颜色试调继续遵守已有分配、局部值、材质和时间限制。
- [候选请求](../../frontend/src/protocol/presets.ts)与[场景测量](../../frontend/src/protocol/orchestration.ts)输入不同。现有 `renderCandidateStill` 提供图像，`measureScene` 接受工程修订和采样参数，没有这份候选的模板输入。候选切换时中止旧请求并释放图像 URL，重新核对工程、修订、模板和库版本、目标含作用范围、来源映射、时刻与尺寸。更新过程禁用旧结果的应用。无测量能力时允许数值编辑，无试看能力时展示缩略图与原因，应用权限单独判断。
- [歌词工具栏](../../frontend/src/editor/lyrics/LyricsToolbar.tsx)、[行菜单](../../frontend/src/editor/lyrics/LinePane.tsx) 和 [Workspace](../../frontend/src/editor/workspace/Workspace.tsx) 保留两种意图。「调整本句」带行、字或多选进入，「查看所属布局」带片段或容器进入。保留歌词分割切页保护。样式库保存副本返回后按原会话、目标及模板版本重新试看，禁止自动应用。导出返回编辑、市场返回、LazyPageBoundary 和预览激活条件一起更新。应用设置的「外观」仍表示皮肤。
- 首版可沿用现有 HTTP、项目 Schema、SDK 与渲染边界。无需把动画逻辑放进布局组件。若以后要求直接拖动未应用模板的墨迹，需另行验证候选测量能力。

## 8. 实施顺序和验收

1. **先固定现有行为。** 补选择、来源、选区恢复、快捷键和单预览测试，再拆两页内部组件。旧入口仍可用。
2. **打通最短路径。** 用新工作区跑通「选一句 → 拖动 → 试三套模板 → 改 Y → 应用 → 回放 → 撤销」。验收为零次主导航切换、零次重新选句、常用模板零次模态弹窗。切换模板不产生历史，最终模板与位置可分别撤销。
3. **补齐复杂对象。** 验证多选、片段与成员、组和后代、Stack、文本块、前奏、表达式与来源、动态材质、效果、局部覆写、复制模板返回。重点尝试改到一半换目标、快速切模板、失效修订、只读、无音频及缺 Worker。任何情况下不得写入关联高亮对象。
4. **再收口导航。** 用真实项目覆盖五种皮肤、1024×640 至 1920×1080、横屏和竖屏成片、缩放、拖动分隔条和浮窗。确认换皮肤不重置草稿，连续预览宿主仅一份，取色匹配实际显示帧。邀请原反馈用户分别在两个版本完成同一任务，记录重选、误改范围、切换与完成时间。

回归从 [工作区](../../frontend/test/unit/work-layout.test.tsx)、[画布](../../frontend/test/unit/orchestration-canvas.test.ts)、[作用范围](../../frontend/test/unit/appearance-scope.test.tsx)、[样式副本](../../frontend/test/unit/appearance-copy.test.tsx) 和 [联动面板](../../frontend/test/unit/linked-style-panel.test.tsx) 开始。后续实现需同步迁移 `frontend/scripts` 中依赖旧页面名与 DOM 的冒烟流程，并补合并后跨面板操作的浏览器和桌面验证。
