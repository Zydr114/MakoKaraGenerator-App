<p align="center">
  <a href="https://mako.talium.site/">
    <img src="frontend/assets/logo/logo-wide.png" alt="MakoKara Generator" width="460" />
  </a>
</p>

<p align="center">
  <strong>跨平台卡拉 OK 歌词动画制作与可编程字幕视频渲染引擎</strong><br />
  <sub>从微秒级逐字 / 注音打轴、多槽位画面编排、双态分层样式到可编程 GPU 模板特效（<code>.mkfx</code>）与透明通道视频直出</sub>
</p>

<p align="center">
  <a href="https://mako.talium.site/">
    <img src="https://img.shields.io/badge/Docs-mako.talium.site-019BFE?style=flat-square&logo=readthedocs&logoColor=white" alt="官方文档站" />
  </a>
  <a href="https://mkfx.talium.site/">
    <img src="https://img.shields.io/badge/MKFX_Market-mkfx.talium.site-7C5CFF?style=flat-square&logo=sparkles&logoColor=white" alt="官方 MKFX 在线效果市场" />
  </a>
  <a href="https://github.com/Zydr114/MakoKaraGenerator-MkfxDevKit">
    <img src="https://img.shields.io/badge/MKFX_DevKit-CLI_%26_AI_Skill-0A7EA4?style=flat-square" alt="MKFX 开发者工具链" />
  </a>
  <a href="https://github.com/Zydr114/MakoKaraGenerator-App/releases">
    <img src="https://img.shields.io/badge/Version-v0.121.1-1F6FEB?style=flat-square" alt="当前版本 v0.121.1" />
  </a>
  <img src="https://img.shields.io/badge/Platform-Windows_x64_%7C_Linux_x64_%7C_Web-2DA44E?style=flat-square" alt="支持平台" />
  <a href="LICENSE">
    <img src="https://img.shields.io/badge/License-AGPL--3.0-blue?style=flat-square" alt="AGPL-3.0 许可证" />
  </a>
</p>

<p align="center">
  <strong><a href="https://mako.talium.site/">在线文档中心（mako.talium.site）</a></strong>
  &nbsp;·&nbsp;
  <strong><a href="https://mako.talium.site/getting-started/overview/">10 分钟快速上手</a></strong>
  &nbsp;·&nbsp;
  <strong><a href="https://mkfx.talium.site/">官方 MKFX 效果市场（mkfx.talium.site）</a></strong>
  &nbsp;·&nbsp;
  <strong><a href="https://github.com/Zydr114/MakoKaraGenerator-MkfxDevKit">MKFX DevKit</a></strong>
  &nbsp;·&nbsp;
  <strong><a href="https://github.com/Zydr114/MakoKaraGenerator-App/releases">Releases 下载</a></strong>
</p>

---

**MakoKara Generator** 是一款专为音乐视频（MV）、翻唱投稿、歌回字幕与卡拉 OK 歌词动画打造的一体化创作与渲染工具。你可以在同一个 `.mkgproj` 工程里完成**音频与多格式歌词导入**、**微秒级逐字 / Ruby 注音打轴**、**多槽位卡拉 OK 画面编排**、**双态分层样式与 `.mkfx` 可编程 GPU 特效制作**，直至**硬件加速实时预览**与 **MP4 / ProRes 4444 透明背景视频直出**，告别在多个打轴软件、字幕工具与后期软件之间反复折腾。

<p align="center">
  <img src="docs/images/workspace-appearance.png" alt="MakoKara Generator 主工作区与实时预览" width="100%" />
</p>
<p align="center">
  <sub>主工作区：硬件加速实时预览、Ruby 注音排版、样式模板指派与音频波形时间轴</sub>
</p>

---

## 快速导航与配套资源

| 资源入口 | 内容亮点 | 适合人群 |
| --- | --- | --- |
| **[官方文档与使用指南 (`mako.talium.site`)](https://mako.talium.site/)** | [10 分钟快速上手](https://mako.talium.site/getting-started/overview/) · [下载安装](https://mako.talium.site/getting-started/installation/) · [打轴与 TTML 互通](https://mako.talium.site/lyrics/workspace-and-modes/) · [多槽位画面编排](https://mako.talium.site/orchestration/concepts/) · [五层样式继承](https://mako.talium.site/styling/inheritance/) · [`.mkfx` 特效开发教程](https://mako.talium.site/authoring/mkfx-overview/) · [快捷键与 FAQ](https://mako.talium.site/reference/shortcuts/) | 所有新老用户、MV 创作者与字幕组 |
| **[官方 MKFX 在线效果市场 (`mkfx.talium.site`)](https://mkfx.talium.site/)**（[源码仓库](https://github.com/Zydr114/MakoKaraGenerator-OfficialMkfxSamples)） | 聚合通过官方工坊 720 帧普通/透明双通道验收的核心 `.mkfx` 效果包，提供深色舞台与透明通道双视频预览、完整参数表、`.mkfx` 下载与 **`makokara://` 浏览器一键唤起安装**，同时已直接接入本软件「样式库 → 在线市场」 | 想直接浏览预览并一键套用高品质特效的创作者 |
| **[MKFX 开发者工具链与 AI Skill (`MakoKaraGenerator-MkfxDevKit`)](https://github.com/Zydr114/MakoKaraGenerator-MkfxDevKit)** | 跨平台自包含单文件无头 CLI **`mkfx`**（免装 .NET SDK，内置字库与 .NET 10 脚本参考集，支持 `doctor` / `init` / `check` / `verify --workshop` / `preview` / `pack` / `inspect`）以及面向 AI 编程 Agent 的 **`mkfx-v2-authoring` Skill** | 编写自定义 `.mkfx` 效果包的开发者与 AI 辅助创作者 |
| **[GitHub Releases](https://github.com/Zydr114/MakoKaraGenerator-App/releases)** | 开箱即用的 Windows x64 自包含便携包、Linux x64 AppImage 与每日 `main` 滚动 Nightly 预发布版（亦支持按下方说明从源码构建桌面端 / 浏览器端） | 桌面端用户与开发者 |

---

## 核心工作流一览

| 阶段 | 核心能力 | 对应文档 |
| --- | --- | --- |
| **1. 工程与导入** | 单文件 `.mkgproj` ZIP 归档工程（兼容旧目录格式）、首页最近工程与备份恢复；导入音频与 ASS / TTML（兼容 AMLL）/ ELRC / LRC / SRT / VTT / UltraStar 时即时波形与注音预检 | [新建工程与素材导入](https://mako.talium.site/getting-started/first-project/) |
| **2. 逐字打轴** | 微秒级时间轴、`J`/`K` 轮指连打、`Q`/`W` 保调变速、字素级无损 Diff 全文快编、日语自动注音与 `F2` 原地注音浮窗 | [歌词工作区与三种模式](https://mako.talium.site/lyrics/workspace-and-modes/) |
| **3. 画面编排** | 层级化场景结构树、经典卡拉 OK 双行轮换、片段（Clip）分轨上下文保持、Schema v36 行首内联前奏模块（默认音量柱，支持 9 种图形、6 种动画模式及文字特效联动） | [画面编排系统](https://mako.talium.site/orchestration/concepts/) |
| **4. 样式、特效与市场** | 未唱 / 已唱双态、4 层渐变描边、硬边/渐变阴影与静态外辉光、五层模板继承（`.mktpl`）、C# 14 + ImageGraph + SkSL 特效引擎（`.mkfx`），以及内置**在线效果市场**、`makokara://` 浏览器一键安装与 `.mkfx` 批量拖拽导入 | [样式继承](https://mako.talium.site/styling/inheritance/) · [在线市场](https://mkfx.talium.site/) · [`.mkfx` 开发](https://github.com/Zydr114/MakoKaraGenerator-MkfxDevKit) |
| **5. 预览与导出** | Skia + Vulkan GPU 低延迟实时预览（支持 60 / 120fps 预设）；多通道并行渲染、硬件编码（NVENC / VAAPI / QSV / AMF）直出 **MP4（H.264）** 或半透明通道 **MOV（ProRes 4444）**，内置导出实时抽帧与性能仪表盘 | [视频导出与透明通道指南](https://mako.talium.site/reference/video-export/) |

---

## 功能详解

### 1. 工程管理与智能导入预检

- **单文件归档工程与焕新首页**：新工程默认保存为单文件 `.mkgproj`（ZIP 归档容器，完整向后兼容既有 `.mkgproj` 目录工程），新建即选定保存位置；桌面端原生集成系统文件对话框、文件拖入打开、在资源管理器中定位文件夹，以及基于 Schema 版本的兼容提示与备份恢复。
- **新建向导即时预检**：选入音频与歌词后，右侧面板立即完成解码并展示音频波形、时长与声道信息，同时自动识别歌词编码、格式与逐字时间标记，并预览前几句歌词与注音解析结果。
- **主流格式双向互通**（详见文档：[TTML 格式与跨工具互通](https://mako.talium.site/lyrics/ttml-and-formats/)）：
  - **歌词导入**：支持 **ASS / SSA**（含卡拉 OK `\k` / `\kf` / `\ko` 逐字时间与 MakoLrcStudio 打轴注释）、**TTML / XML**（完整兼容 TTML2 `media` 与 Apple Music / AMLL 逐字及 Ruby 结构）、**增强 LRC（`.elrc` / `.lrc`）**、**普通 LRC**、**SRT**、**WebVTT**、**UltraStar** 与**纯文本**。
  - **歌词导出**：支持导出为 Plain LRC、Enhanced LRC，以及 **TTML（AMLL 兼容 / 全工程无损双 Profile）**；导出前会生成结构化**损失评估计划**，明确列出差异而绝不静默丢弃数据。
  - **音频输入**：支持 WAV、MP3、FLAC、AAC、MOV、OGG。

<p align="center">
  <img src="docs/images/dialog-new-project.png" alt="新建工程向导与文件检查" width="82%" />
</p>

---

### 2. 逐字歌词编辑、Ruby 注音与波形打轴（歌词页）

- **多分支歌词轨道**：左侧列出全部歌词行并标记时间轴完成度与起始时刻；同一工程内可自由创建并管理主歌词、翻译、罗马音等多条歌词分支，并在画布中联动展示伴随参考行。
- **三种高效工作模式**（详见文档：[歌词工作区与三种模式](https://mako.talium.site/lyrics/workspace-and-modes/)）：
  - **打轴**：以动态滚动卡拉 OK 画布为核心，直观呈现字簇与 Mora 拍点标记；支持随音乐播放用 `J` / `K` 轮指连打逐拍推进、`L` 收尾、退格 / `G` 撤回一拍、可配置按键延迟补偿，以及“跟随播放 / 锁定当前行 / 自由滚动”三种视图。
  - **编辑**：在画布中直接拆分字词、与后词合并、微调单个词元或单句起止时间，支持整行平移与缺失时间自动补全。
  - **全文快编**：带行号的多行文本编辑器（支持切换 `二人[ふ・た・り]` 内联注音语法），实时预览行级与**字素级 Diff**，提交后无损保留未改动字符的已有时间戳、注音与样式覆写——**改错字不再毁掉整行轴**。
- **日语自动注音与原生 Ruby 避让排版**（详见文档：[Ruby 注音与日语自动注音](https://mako.talium.site/lyrics/ruby-and-phonetics/)）：集成 `@patdx/kuromoji` 与按需缓存的 `NAIST-jdic` 词典引擎；按 `F2` 可呼出原地注音浮窗（罗马音实时转平/片假名预览，或 `Shift+Enter` 原样提交拼音、音标等多语种注音）；后端基于 HarfBuzz 真实字形墨迹自动求解相邻长注音字距避让，避免挤叠重叠。
- **音频波形时间轴与保调变速**：底部时间轴同轴呈现完整音频波形与歌词行、词元及注音块，提供 `Q` / `W` **保调变速（`0.25x` ~ `2.0x`）**、单行循环试听与吸附到帧。

<p align="center">
  <img src="docs/images/workspace-lyrics.png" alt="歌词打轴画布、日语自动注音、原地注音浮窗与音频波形时间轴" width="100%" />
</p>

---

### 3. 可视化画面结构与多槽位卡拉 OK 编排（编排页）

- **层级化画面结构树**（详见文档：[编排核心概念与画面结构树](https://mako.talium.site/orchestration/concepts/)）：自由构建普通组、自动布局容器与**卡拉 OK 轮换槽位容器（`SlotSequence`）**，自定义槽位数量、排列方向、间距与调度策略（揭示时机、可见行数上限、冲突处理与滞留策略），让连续演唱的两行歌词自然交替预显。
- **片段（Clip）分轨与前奏提示**：可将副歌、合唱或过场段落划为独立**片段**并指派到指定容器，同时保持前后句的轮换节奏。Schema v36 的前奏模块可按开场与长间奏阈值自动生成提示，默认在行首内联显示音量柱。支持音量柱、圆点、圆角矩形、胶囊、菱形、星形、音符、文字和自定义 SVG 共 9 种图形，以及 6 种动画模式。提示可自动继承歌词外观并联动文字特效，放在首字上方或整行上方居中时会自动避让注音。
- **所见即所得画布与快速布局**：内置 4 套**快速布局**预设一键套用；开启**布局参考**后，直接在预览画布上叠加真实墨迹角点、字簇边界与参考框，配合右侧检查器精调坐标、锚点、旋转与缩放。

<p align="center">
  <img src="docs/images/workspace-orchestration.png" alt="画面编排与布局参考视图" width="100%" />
</p>

---

### 4. 双态分层样式与可编程 GPU 模板特效（样式库 / 外观页）

#### 静态外观与开关式五层模板继承（`.mktpl`）

- **丰富的卡拉 OK 排版与视觉质感**（详见文档：[未唱 / 已唱双态与视觉质感](https://mako.talium.site/styling/states-and-visuals/)）：
  - **文字与注音**：自由配置系统字体、回退字体链、字号、字重、斜体与字距，并独立调整 Ruby 注音比例与间距。
  - **未唱 / 已唱双态外观**：分别为两态配置纯色 / 线性与径向渐变填充（支持 OKLCH / HSV / 线性 RGB 插值）或程序化包材质、**最多 4 层由内向外独立渐变描边**、支持无模糊硬边 / 外扩张 / 渐变的**投影阴影**、透明填充亦可完整发光且不被扫字游标切分的**独立静态外辉光**，以及扫字羽化与前沿高亮带。
- **开关式属性继承与精准溯源**（详见文档：[模板继承与五层优先级](https://mako.talium.site/styling/inheritance/)）：每个外观参数右侧均设有独立写入开关——开启即写入模板，关闭则透传继承。支持导出/导入 `.mktpl` 模板，按**工程默认 → 歌词轨道 → 节点 → 片段 → 单行 → 文本单元**逐层覆盖，改一处全局模板自动同步全曲，同时安全保留局部特写样式。

#### 在线效果市场与浏览器一键安装（`makokara://`）

- **内置「在线市场」页签**：在 **样式库 → 在线市场** 中直接浏览 **[官方 MKFX 效果市场（`mkfx.talium.site`）](https://mkfx.talium.site/)**，支持按分类（控制器 / 图效果 / 文字材质 / 混合特效）与关键词检索、深色舞台与透明通道双模式视频预览、查看完整可调参数与运行能力依赖，并在下载后自动校验 `SHA-256` 完整性一键导入效果组件库。
- **自定义市场源与批量导入**：在 **应用设置 → 市场** 中可添加自定义静态市场索引源（遵循 [`catalog-v1.schema.json`](https://github.com/Zydr114/MakoKaraGenerator-OfficialMkfxSamples/blob/main/schemas/catalog-v1.schema.json)）；本地也支持多选与拖拽批量导入 `.mkfx` 效果包。
- **`makokara://` 浏览器深链唤起**：在 **[mkfx.talium.site](https://mkfx.talium.site/)** 网页端任意效果详情页点击「在 App 中安装」，系统将通过 `makokara://market/install` 自动唤起桌面端并弹出来源与 `SHA-256` 确认对话框，一键安全导入。Windows 桌面端启动时自动注册该协议，Linux AppImage 可在 **应用设置 → 市场** 一键注册与检测协议状态。

<p align="center">
  <img src="docs/images/workspace-online-market.png" alt="样式库内置在线效果市场：效果包浏览、深色与透明双通道视频预览及参数详情" width="100%" />
</p>
<p align="center">
  <sub>样式库「在线市场」：直连官方 mkfx.talium.site 市场源，支持深色舞台 / 透明通道预览、参数速览与 SHA-256 校验一键安装</sub>
</p>

#### 可编程 GPU 模板特效引擎（`.mkfx` / SDK v2）

**MakoKara Generator** 内置确定性、纯函数求值的可编程特效渲染管线，支持在同一 `.mkfx` 效果包中自由组合：
- **纯 JSON + SkSL 材质与声明式图像图（ImageGraph）**：无需编写一行 C#，即可直接实现折射玻璃、磨砂、半调网点、全息棱镜等 GPU 着色器质感；
- **Roslyn 受控编译的 C# 14 控制器**：精确控制逐字 / 注音 / 字簇（HarfBuzz）局部变换、最高 **`32×32` 网格变形（`GridWarp`）**、`line.exit` 退场副本（`ExitReplica`）、声明式粒子发射与 SVG 图集绘制；
- **音频节拍与背景画面视觉感知（`media.features`）**：原生读取低频能量、鼓点脉冲与背景视频色彩/亮度/局部光流，让字幕随音乐律动、随画面光影自然融入 MV。

以下是软件 **实机 GPU 渲染截图**（展示 `.mkfx` 在液态玻璃折射、扫字前沿灼烧、音频律动残影与背景环境光反射等方向的能力）：

<table>
  <tr>
    <td width="50%" align="center" valign="top">
      <img src="docs/images/mkfx-liquid-glass.png" alt="LiquidGlassMaterial 液态玻璃折射材质" width="100%" /><br />
      <strong><a href="https://mkfx.talium.site/effects/liquid-glass-material/">LiquidGlassMaterial（液态玻璃材质）</a></strong><br />
      <sub>纯 SkSL 程序化折射材质：背景柔焦折射、3D 凸面法线、棱镜 RGB 色散与菲涅尔亮边（已上架官方市场）</sub>
    </td>
    <td width="50%" align="center" valign="top">
      <img src="docs/images/mkfx-ember-burn.png" alt="EmberIgniteBurn 扫字前沿灼烧特效" width="100%" /><br />
      <strong><a href="https://github.com/Zydr114/MakoKaraGenerator-OfficialMkfxSamples/tree/main/archive/legacy-packages/EmberIgniteBurn">EmberIgniteBurn（炽焰灼烧）</a></strong><br />
      <sub>C# 14 + ImageGraph：<code>SungCoverage</code> 梯度燃烧前沿与音频调制 FBM 火焰热浪</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center" valign="top">
      <img src="docs/images/mkfx-beat-echo.png" alt="BeatKineticEcho 音频律动残影特效" width="100%" /><br />
      <strong><a href="https://github.com/Zydr114/MakoKaraGenerator-OfficialMkfxSamples/tree/main/archive/legacy-packages/BeatKineticEcho">BeatKineticEcho（律动残影）</a></strong><br />
      <sub>音频节拍驱动：3 路并行 <code>Transform</code> + <code>Blur</code> + <code>Blend(plus)</code> 放射与斜切残影</sub>
    </td>
    <td width="50%" align="center" valign="top">
      <img src="docs/images/mkfx-chrome-foil.png" alt="AdaptiveChromeFoil 背景自适应镀铬箔材质" width="100%" /><br />
      <strong><a href="https://mkfx.talium.site/effects/metallic-foil-material/">金属箔 / 自适应背景反射材质</a></strong><br />
      <sub><code>media.features</code> 背景视觉感知：实时采样 MV 环境光与色彩并注入金属光泽材质（新版已演进为 <code>MetallicFoilMaterial</code>）</sub>
    </td>
  </tr>
</table>

> [!TIP]
> **获取官方效果包 & 编写自定义 `.mkfx`**：
> - **在线浏览与安装**：打开软件内 **样式库 → 在线市场**，或直接访问 **[官方 MKFX 效果市场（mkfx.talium.site）](https://mkfx.talium.site/)**（源码维护于 [Zydr114/MakoKaraGenerator-OfficialMkfxSamples](https://github.com/Zydr114/MakoKaraGenerator-OfficialMkfxSamples)），查看全部经 720 帧工坊验收的官方核心效果包（含逐字/逐词缩放强调、扫字线音符与星芒粒子、方向淡入淡出、逐字簇 3D 翻转、风粒子聚散、液态玻璃、毛玻璃、半色调网点、金属箔与全息镭射棱镜材质），一键下载或唤起 App 安装。
> - **使用官方开发者工具链与 AI Skill**：前往 **[Zydr114/MakoKaraGenerator-MkfxDevKit](https://github.com/Zydr114/MakoKaraGenerator-MkfxDevKit)** 安装跨平台单文件 CLI **`mkfx`**（免装 .NET SDK，提供初始化、编译纯度校验、Vulkan 真机拼图验收、循环预览视频生成与确定性打包），配合内置的 **`mkfx-v2-authoring` AI Agent Skill** 可直接通过自然语言创作、渲染自检并打包 `.mkfx`。
> - **查阅教程与 API**：在文档站阅读 **[动态特效包（.mkfx）入门导览](https://mako.talium.site/authoring/mkfx-overview/)** 与 **[样式库草稿工坊](https://mako.talium.site/authoring/draft-workshop/)**，或查阅本仓库完整的 **[脚本 SDK v2 API 参考](docs/style-reference/script-sdk-v2.md)**。

#### 应用内特效工坊与单帧成本剖析

样式库内置 CodeMirror 6 在线编辑器、12 秒固定样本棋盘格试样、**可视化检查叠加层**（字簇、注音归属、播放头、粒子出生点与效果范围）以及**单帧分阶段成本剖析面板**（精确拆解准备 / 脚本 / 图像图 / 材质 / 粒子 / 栅格 / 读回耗时与内存分配），让创作者与特效作者直观调优渲染性能。

<p align="center">
  <img src="docs/images/workspace-style-library.png" alt="样式库、动态特效试样、检查叠加层与单帧成本分析面板" width="100%" />
</p>

---

### 5. 实时预览、硬件加速导出与个性化界面

- **GPU 硬件加速实时预览与背景合成**：支持设置纯色、图片或视频作为背景媒体（支持异步帧预取、适配模式与播放同步）；桌面端采用原生共享纹理 / 共享内存管线并支持 **60 / 120fps** 预览预设，同时保留跨平台浏览器入口。
- **多通道并行渲染、硬件编码与双格式视频直出**（详见文档：[视频导出与透明通道指南](https://mako.talium.site/reference/video-export/)）：
  - **MP4（H.264）硬件 / 软件编码**：启动导出前自动并行探测本机可用硬件编码器，支持 **NVIDIA NVENC**、**Linux VAAPI**、**Intel QSV** 与 **AMD AMF**（Windows 便携包随附 FFmpeg 原生启用 NVENC 与 AMF），可在界面按需切换并在不可用时自动回退至 `libx264`。
  - **MOV 透明（ProRes 4444）**：保留完整的 Alpha 半透明通道（含 SIMD 向量化反预乘加速，覆盖描边、阴影、外辉光与半透明粒子细节），可直接拖入 DaVinci Resolve、Premiere Pro、After Effects 等非编软件叠在 MV 画面上；导出透明通道时，依赖背景像素的材质与图效果会自动触发声明式渐变 / 旁路兜底，确保画面干净无黑块。
  - **实时抽帧预览与性能仪表盘**：导出采用多通道并行帧渲染与共享视频解码缓存；导出期间右侧实时展示渲染抽帧、渲染设备 / 实际编码器 / 并行通道数、实时与峰值 FPS 趋势曲线、文件体积预估、预计剩余时间及 CPU / GPU 占用率，并可切换「性能明细表」查看详细指标。
  - **导出前预检与正式验证**：自动校验画布尺寸、帧率、歌词时间完整性、音轨与背景媒体，并支持在正式输出前对开头片段（最多 600 帧）分别执行普通与透明双通道逐帧验证。
- **Material 3 动态主题、跨平台内置字体与快捷键**：内置跟随系统 / 浅色 / 深色外观模式，默认从应用标志自动提取配色方案，亦提供精选色板、自定义取色与柔和 / 鲜明色彩强度切换；随包内置 `Roboto Flex`、`Noto Sans SC`、`Noto Sans JP` 与 `Maple Mono`（OFL-1.1）UI 字体，保障 Windows / Linux / 浏览器一致的中文、日文与等宽代码排版。

<p align="center">
  <img src="docs/images/workspace-export.png" alt="视频导出工作区：准备检查、硬件编码器选择、实时抽帧预览与导出性能仪表盘" width="100%" />
</p>
<p align="center">
  <sub>视频导出工作区：左侧集成准备检查、MP4 / ProRes 4444 格式与硬件编码器选择；右侧实时展示导出抽帧、FPS 趋势与硬件占用仪表盘</sub>
</p>

<p align="center">
  <img src="docs/images/export-alpha-preview.png" alt="ProRes 4444 透明通道导出实机预览（保留火焰与半透明光晕 Alpha 细节）" width="92%" />
</p>
<p align="center">
  <sub>透明通道直出预览（棋盘格背景）：完整保留动态灼烧、外辉光与半透明边缘 Alpha，直接叠加至任意 MV 轨道</sub>
</p>

<p align="center">
  <img src="docs/images/panel-theme-settings.png" alt="界面外观设置、主题色与色彩强度" width="360" />
</p>
<p align="center">
  <sub>界面外观：支持深浅切换、软件标志自动取色与多种 Material 3 色板</sub>
</p>

---

## 从源码构建与运行

> 如果你只是希望直接安装并使用软件，请前往 **[GitHub Releases](https://github.com/Zydr114/MakoKaraGenerator-App/releases)** 下载安装包，并参考文档站的 **[下载、安装与界面导览](https://mako.talium.site/getting-started/installation/)**。

### 环境要求

- **Node.js** `>= 24` 与 **pnpm**（可通过 Corepack 启用）
- **.NET 10 SDK**（遵循 [`backend/global.json`](backend/global.json)，当前锁定 `10.0.112`）
- **Python** `>= 3.10`
- **FFmpeg / FFprobe**（开发运行由本机 `PATH` 或 Windows WinGet 安装目录发现）
- **Linux 额外要求**：`flock`、Skia 所需系统字体与 Vulkan 运行库，以及允许非特权 Electron sandbox

> 如需通过代理下载 npm / NuGet 依赖或 Electron，可先设置 `HTTPS_PROXY=http://127.0.0.1:<代理端口>`（及 `ELECTRON_GET_USE_PROXY=1`），本机回环地址保持直连。

### 快速启动

在仓库根目录依次执行：

```bash
# 1. 安装前端依赖
pnpm run setup

# 2. 构建 Web 与匹配版本后端（Server / Worker）
pnpm build

# 3. 启动桌面端（自动检测并构建所需的桌面原生库与产物，访问 http://127.0.0.1:5180）
pnpm desktop
```

若希望在浏览器中使用或进行前端开发调试：

```bash
# 启动生产构建后的 Web 入口（默认 http://127.0.0.1:5173，可传 --port 指定端口）
pnpm start

# 或启动 Vite 热重载开发页面 + 匹配后端
pnpm dev
```

### 打包发布包

```bash
# Linux x64 AppImage（输出至 .local/release/MakoKaraGenerator-<版本>-x86_64.AppImage）
pnpm build:desktop
pnpm package:appimage
```

```powershell
# Windows x64 自包含便携包（需在 Windows x64 环境按 backend/native/media-presentation/README.md 准备媒体工具链）
pwsh -NoProfile -File scripts/build-windows-export-tools.ps1
pnpm package:windows --build
# 输出至 .local/release/MakoKaraGenerator-<版本>-windows-x64.zip，解压即用
```

<details>
<summary>仓库目录速览与技术文档索引</summary>

- [`backend/`](backend)：.NET 10 后端源码（领域模型、歌词导入导出、Skia / Vulkan 渲染、Roslyn C# 脚本编译器、FFmpeg 导出与 HTTP Server / Worker）
- [`frontend/`](frontend)：React 19 + TypeScript + Vite 前端编辑器与协议客户端
- [`desktop/`](desktop)：Electron 桌面主进程、共享纹理 / 共享内存预览消费端与运行时路径管理
- [`native/`](native)：桌面连续预览原生桥接库（`gpu-preview` / `shm-preview`）
- [`scripts/`](scripts) & [`tests/`](tests)：构建、打包、冒烟与集成验证脚本
- 配套站点与文档：
  - [官方使用文档中心（mako.talium.site）](https://mako.talium.site/)
  - [官方 MKFX 在线效果市场（mkfx.talium.site）](https://mkfx.talium.site/) · [市场与官方效果包源码仓库（GitHub）](https://github.com/Zydr114/MakoKaraGenerator-OfficialMkfxSamples)
  - [MKFX 开发者工具链与 AI Skill（MakoKaraGenerator-MkfxDevKit）](https://github.com/Zydr114/MakoKaraGenerator-MkfxDevKit)
  - [脚本 SDK v2 完整 API 参考](docs/style-reference/script-sdk-v2.md)
  - [GPU 预览流 v1 合同](docs/architecture/gpu-preview-stream-v1.md)

</details>

---

## 引用与致谢项目

本项目在渲染、排版、音视频处理与桌面交互方面构建于以下优秀的开源项目与开放标准之上：

### 桌面端与前端界面

| 项目 | 用途 | 许可证 |
| --- | --- | --- |
| [Electron](https://www.electronjs.org/) (`45.2.1`) | 跨平台桌面应用容器与原生纹理/共享内存窗口呈现 | MIT |
| [React](https://react.dev/) (`19.x`) | 编辑器用户界面框架 | MIT |
| [React Aria Components](https://react-spectrum.adobe.com/react-aria/) | 无障碍交互组件基础 | Apache-2.0 |
| [Material Color Utilities](https://github.com/material-foundation/material-color-utilities) | 从软件标志与主题色动态推导 Material 配色方案 | Apache-2.0 |
| [Material Symbols](https://fonts.google.com/icons) | 界面矢量图标集 | Apache-2.0 |
| [CodeMirror 6](https://codemirror.net/) | 特效包脚本在线编辑器与语法高亮 | MIT |
| [Signalsmith Stretch](https://github.com/Signalsmith-Audio/signalsmith-stretch)（`signalsmith-stretch` `1.3.2`） | 编辑器高质量频域保调音频变速（Web Audio / WASM，[第三方声明](docs/third-party/audio/README.md)） | MIT |
| [wanakana](https://wanakana.com/) (`^5.3.1`) | 原地注音浮窗罗马音实时转平/片假名预览（[第三方声明](docs/third-party/phonetics/README.md)） | MIT |
| [@patdx/kuromoji](https://github.com/patdx/kuromoji) (`^1.0.4`) | 日语形态素分词引擎（构建时剔除内置词典，[第三方声明](docs/third-party/phonetics/README.md)） | Apache-2.0（内嵌 `doublearray` 为 MIT） |
| `NAIST-jdic` (`0.6.3b`) | 按需下载或本地导入的裁剪日语词典资产（未打入安装包，[第三方声明](docs/third-party/phonetics/README.md)） | BSD-3-Clause |
| [Roboto Flex](https://github.com/TypeNetwork/Roboto-Flex) | 界面拉丁字母、数字与常用标点内置字体（[第三方声明](docs/third-party/fonts/README.md)） | OFL-1.1 |
| [Noto Sans SC](https://github.com/google/fonts)（`@fontsource-variable/noto-sans-sc` `^5.3.1`） | 界面中文内置可变字体（`100–900`，按 `unicode-range` 切片打包，[第三方声明](docs/third-party/fonts/README.md)） | OFL-1.1 |
| [Noto Sans JP](https://github.com/google/fonts)（`@fontsource-variable/noto-sans-jp` `^5.3.1`） | 打轴舞台、Ruby 注音与日文歌词区内置可变字体（`100–900`，[第三方声明](docs/third-party/fonts/README.md)） | OFL-1.1 |
| [Maple Mono](https://github.com/subframe7536/maple-font)（`@fontsource/maple-mono` `^5.3.0`） | 源码编辑器、时间码与等宽视图内置字体（[第三方声明](docs/third-party/fonts/README.md)） | OFL-1.1 |
| [TypeScript](https://www.typescriptlang.org/) / [Vite](https://vite.dev/) / [Vitest](https://vitest.dev/) | 前端类型检查、构建打包与单元测试 | Apache-2.0 / MIT |

### 图形渲染、文字排版与脚本编译（后端）

| 项目 | 用途 | 许可证 |
| --- | --- | --- |
| [SkiaSharp](https://github.com/mono/SkiaSharp) (`3.119.4`) & `SkiaSharp.Vulkan.SharpVk` | 跨平台 2D 图形绘制、图像滤镜与 Vulkan GPU 渲染 | MIT |
| [HarfBuzzSharp](https://github.com/mono/SkiaSharp) (`8.3.1.5`) & `SkiaSharp.HarfBuzz` | 复杂文字整形、字符边界测量与 Ruby 注音字距计算 | MIT |
| [SharpVk](https://github.com/FacticiusVir/SharpVk) (`0.4.2`) | .NET Vulkan 互操作绑定 | [LICENSE](https://github.com/FacticiusVir/SharpVk/blob/master/LICENSE) |
| [Svg.Skia](https://github.com/wieslawsoltes/Svg.Skia) (`4.9.1`) & [ExCSS](https://github.com/TylerBrinks/ExCSS) (`4.3.1`) | SVG 矢量图形解析与渲染（[第三方声明](backend/docs/third-party/svg-skia/README.md)） | MIT（其中 `Svg.Custom` 为 MS-PL） |
| [Roslyn (`Microsoft.CodeAnalysis.CSharp`)](https://github.com/dotnet/roslyn) (`5.0.0`) | C# 14 脚本特效包受控动态编译 | MIT |
| [CliWrap](https://github.com/Tyrrrz/CliWrap) (`3.10.5`) | 外部媒体进程封装与调度 | MIT |
| [ONNX Runtime](https://github.com/microsoft/onnxruntime) (`1.24.4`) | MDX-Net 推理，Windows DirectML 与 Linux/macOS CPU 原生运行库 | MIT |
| [Rubber Band](https://breakfastquay.com/rubberband/) | 音轨升降调，Windows 便携 FFmpeg 使用 3.3.0 | GPL-2.0-or-later |
| [MathNet.Numerics](https://github.com/mathnet/mathnet-numerics) (`5.0.0`) | MDX-Net 受管 FFT | MIT |
| [xUnit.net](https://xunit.net/) | .NET 单元测试框架 | Apache-2.0 |

### 媒体编解码与原生桥接

| 项目 | 用途 | 说明 |
| --- | --- | --- |
| [FFmpeg](https://ffmpeg.org/) / [x264](https://www.videolan.org/developers/x264.html) / [zlib](https://zlib.net/) | 音频解码分析、视频背景帧解码与成片编码导出 | Windows 便携工具配方见 [`build-windows-export-tools.ps1`](scripts/build-windows-export-tools.ps1) 与 [`media-presentation/README.md`](backend/native/media-presentation/README.md) |
| [Vulkan-Headers](https://github.com/KhronosGroup/Vulkan-Headers) | Linux 原生 GPU 共享纹理桥接头文件 | Apache-2.0 / MIT |
| [llvm-mingw](https://github.com/mstorsjo/llvm-mingw) | Windows 原生媒体探针跨平台编译工具链 | ISC / Apache-2.0 with LLVM Exception |

### 歌词格式、生态兼容与设计参考

- **ASS / SSA**（含 **MakoLrcStudio** 逐字打轴与注音注释兼容）
- **TTML**（含 **AMLL / Apple Music-like Lyrics** 逐字与翻译、Ruby 注音结构兼容）
- **Enhanced LRC / LRC**、**SRT**、**WebVTT**、**UltraStar**
- **[StrangeUtaGame](https://github.com/karaoke-studio/StrangeUtaGame)**（GPL-3.0）：歌词页动态滚动打轴画布、连打交互与注音工作流的界面设计灵感参考（仅参考交互设计思路，未引入或分发其源代码）

---

## 许可证

本项目基于 **[GNU Affero General Public License v3.0（AGPL-3.0）](LICENSE)** 开源发布。上述所引用第三方组件的许可与声明文件均随仓库及打包产物一并保留。

---

## AI 协作开发

本项目在开发与重构过程中得到了以下 AI 编程助手的协作支持：

- **Claude Code**（Anthropic）
- **Codex**（OpenAI）
- **Gemini / Antigravity**（Google）
