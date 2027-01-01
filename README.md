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
    <img src="https://img.shields.io/badge/Version-v0.127.0-1F6FEB?style=flat-square" alt="当前版本 v0.127.0" />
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

> [!WARNING]
> **从 0.126.0 升级前，请保留旧版程序并备份数据**
>
> 当前只支持工程 Schema 43。**Schema 42 及更早的工程无法打开或自动迁移。** 旧个人模板库不能直接复用，效果包只接受 SDK 2.10.x。新版把数据放在程序旁，最近工程和个人库可能为空。请先查看[旧数据位置、备份和清理方法](#便携版数据与升级)。

**MakoKara Generator** 是一款专为音乐视频（MV）、翻唱投稿、歌回字幕与卡拉 OK 歌词动画打造的一体化创作与渲染工具。你可以在同一个 `.mkgproj` 工程里完成**音频与多格式歌词导入**、**微秒级逐字 / Ruby 注音打轴**、**多槽位卡拉 OK 画面编排**、**双态分层样式与 `.mkfx` 可编程 GPU 特效制作**，直至**硬件加速实时预览**与 **MP4、WebM 成片与 WebM、MOV 透明素材导出**，告别在多个打轴软件、字幕工具与后期软件之间反复折腾。

<p align="center">
  <img src="docs/images/workspace-appearance.png" alt="MakoKara Generator 主工作区与实时预览" width="100%" />
</p>
<p align="center">
  <sub>v0.127.0 · 在「外观」页预览《雪为何色》示例的日语注音、逐字渐变与辉光</sub><br />
  <sub>版本基线 · <code>v0.127.0</code> · SDK <code>2.10.0</code> · 工程 Schema <code>v43</code> / 歌词 Schema <code>v22</code> / 模板库 Schema <code>v11</code> · HTTP API 合同 <code>1.85.0</code></sub>
</p>

---

## 快速导航与配套资源

| 资源入口 | 内容亮点 | 适合人群 |
| --- | --- | --- |
| **[官方文档与使用指南 (`mako.talium.site`)](https://mako.talium.site/)** | [10 分钟快速上手](https://mako.talium.site/getting-started/overview/) · [下载安装](https://mako.talium.site/getting-started/installation/) · [打轴与 TTML 互通](https://mako.talium.site/lyrics/workspace-and-modes/) · [多槽位画面编排](https://mako.talium.site/orchestration/concepts/) · [五层样式继承](https://mako.talium.site/styling/inheritance/) · [`.mkfx` 特效开发教程](https://mako.talium.site/authoring/mkfx-overview/) · [快捷键与 FAQ](https://mako.talium.site/reference/shortcuts/) | 所有新老用户、MV 创作者与字幕组 |
| **[官方 MKFX 在线效果市场 (`mkfx.talium.site`)](https://mkfx.talium.site/)**（[源码仓库](https://github.com/Zydr114/MakoKaraGenerator-OfficialMkfxSamples)） | 聚合通过官方工坊普通/透明双通道验收的核心 `.mkfx` 效果包，提供深色舞台与透明通道双视频预览、完整参数表、`.mkfx` 下载与 **`makokara://` 浏览器一键唤起安装**，同时已直接接入本软件顶栏独立「效果市场」页面 | 想直接浏览预览并一键套用高品质特效的创作者 |
| **[MKFX 开发者工具链与 AI Skill (`MakoKaraGenerator-MkfxDevKit`)](https://github.com/Zydr114/MakoKaraGenerator-MkfxDevKit)** | 跨平台自包含单文件无头 CLI **`mkfx`**（免装 .NET SDK，内置字库与 .NET 10 脚本参考集，支持 `doctor` / `init` / `check` / `verify --workshop` / `preview` / `pack` / `inspect`）以及面向 AI 编程 Agent 的 **`mkfx-v2-authoring` Skill** | 编写自定义 `.mkfx` 效果包的开发者与 AI 辅助创作者 |
| **[GitHub Releases](https://github.com/Zydr114/MakoKaraGenerator-App/releases)** | 开箱即用的 Windows x64 自包含便携包、Linux x64 AppImage 与每日 `main` 滚动 Nightly 预发布版（亦支持按下方说明从源码构建桌面端 / 浏览器端） | 桌面端用户与开发者 |

---

## 试用 0.127.0

在首页点击「打开工程」右侧的下拉箭头，选择「示例工程…」，再点击「打开副本」。三套示例共用《雪为何色》（Kotoha 演唱）的五行日语歌词与逐字注音。播放时只有画面，音轨全程静音。每次打开都会生成独立副本，桌面版可将修改另存为自己的工程。

| 示例 | 可以试试 |
| --- | --- |
| 经典双行 | 观察前奏倒计时和双行交替，在画面页调整歌词位置。 |
| 动感歌词 | 在画面页修改渐变与辉光，拖动时间轴查看逐字扫色。 |
| 字幕包装 | 修改歌曲信息，观察引用同一字段的片头、角标和片尾。了解[独立文字和堆叠布局](docs/song-info-and-stack.md)。 |

在预览区打开「画面辅助线」，可单独切换中心线、5% 和 10% 安全区。辅助线只在本机预览中显示，导出视频不会带上它们。示例直接打开「画面」页。新建或打开自己的工程时从「歌词」开始，选中一句点「调整画面」即可继续编辑。

打开「画面」后，在左栏选一句，点右上角的「定位本句」。位置、字体、字号和两种颜色可以在同一个检查器里改。点「选择模板…」或「换模板…」打开[独立选择面板](docs/images/picture-templates.png)，可直接应用，也可点「在画面中试看」回到画布比较。只改一个字时点句子下方的字，再点「回到本句调整位置」返回。

想让几句共用布局或样式，可点左栏「歌词片段 0 → 新建歌词片段…」手填范围，也可以按住 Shift 选中同一来源内连续、有时间的歌词，右键选「新建歌词片段…」。点段名改整段，点段内歌词只改本句。右键段名可「删除片段，保留歌词」。

点左栏「画面结构」管理容器、槽位和文本块，右键节点可上移、下移或删除。点「歌词」回到列表。前奏生成和管理在画布上方的「前奏提示」中。[查看操作示例和重构记录](docs/plan/picture-ux-v2.md)。

<details>
<summary>查看 Adobe 紧凑下的歌词片段、双行字幕和本句属性</summary>

![左栏展开副歌 A，选中第 3 句，右栏标明只改本句，底部时间轴显示整段范围](docs/images/picture-clip-member.png)

</details>

## 核心工作流一览

| 阶段 | 核心能力 | 对应文档 |
| --- | --- | --- |
| **1. 工程与导入** | 单文件 `.mkgproj` ZIP 归档工程（也支持同一 Schema 的目录工程）、首页最近工程与备份恢复；支持 ASS / TTML（兼容 AMLL）/ **Kirakara KRL** / **春日向注音（Kasuga）** / **NicoKaraMaker 3（`.kra`）** / **增强 LRC（方括号边界）** / ELRC / LRC / SRT / VTT / UltraStar 即时预检，以及新版双栏 **导入报告**（指标摘要 + 诊断明细 + 源文件对照） | [新建工程与素材导入](https://mako.talium.site/getting-started/first-project/) |
| **2. 逐字打轴** | **覆盖式声学时间轴舞台**（Peak/RMS 双层波形、Mel 频谱、瞬态 Onset、`F0` 人声音高轮廓、全曲 `Minimap`，离线分析上限扩至 **900 秒 / 15 分钟**）与**可折叠展开的多分支参考轨**；`J`/`K` 轮指连打与整拍撤回自动回听、硬件时钟**按键延迟校准**、可选本地**打轴按键音**、独立 **`保调`** 开关、多标签与双栏分屏全文快编、**演唱者管理与批量分色**（常驻工具条、跨行拖选、选区感知右键菜单），以及**统一「切分与注音」浮层**（`NAIST-jdic` + Unihan + `CMUdict` 英文音节切分 + 语言识别覆盖） | [歌词工作区与三种模式](https://mako.talium.site/lyrics/workspace-and-modes/) |
| **3. 画面编排** | 层级化场景结构树、经典卡拉 OK 双行轮换、片段（Clip）分轨上下文保持、Schema v36 引入的行首内联前奏模块（默认音量柱，支持 9 种图形、6 种动画模式及文字特效联动） | [画面编排系统](https://mako.talium.site/orchestration/concepts/) |
| **4. 样式、特效与市场** | 未唱 / 已唱双态、**OKLCH 感知色空间渐变**（含色相路径）、**两态最多 4 层独立渐变 / 包材质描边**、硬边/渐变阴影与静态外辉光、五层模板继承（`.mktpl`）与[取色器、色板和成片吸管](docs/color-picker.md)；**画面页属性检查器**（样式、材质与效果）与就地稀疏样式/配方覆写；**Mako Style Expression（MSE）样式表达式**（按演唱者情境实时求值 + 专用 `.fx` 编辑器弹窗）；C# 14 + ImageGraph + SkSL 特效引擎（`.mkfx` / **SDK 2.10** 线性预乘 `RGBA16F` 合成、临时辉光/阴影、加权图像图、演唱者分色与多层描边材质槽位 API）、工坊 **5 秒日文注音与模拟演唱者试样、桌面端 60fps GPU/SHM 热切换实时流**、草稿 **300 帧工坊体检**，以及顶栏独立 **MKFX 效果市场**（发现 / 浏览 / 收藏与多维筛选）与 `makokara://` 一键安装 | [样式继承](https://mako.talium.site/styling/inheritance/) · [在线市场](https://mkfx.talium.site/) · [`.mkfx` 开发](https://github.com/Zydr114/MakoKaraGenerator-MkfxDevKit) |
| **5. 预览与导出** | Skia + Vulkan GPU 低延迟实时预览（默认 `720p · 24 fps`，最高支持 `1080p · 120 fps` / `1440p · 60 fps`）；多通道并行渲染，导出 **MP4（H.264 / H.265）**、**WebM（VP9，支持透明）** 或透明 **MOV（Animation / ProRes 4444）**，内置 **MDX-Net 两阶段人声分离与多音轨升降调矩阵导出**（支持单文件多音轨与桌面端渲染 1 次输出多个视频到目录） | [视频导出与透明通道指南](https://mako.talium.site/reference/video-export/) |

---

## 功能详解

### 1. 工程管理与智能导入预检

- **单文件归档工程与焕新首页**：新工程默认保存为单文件 `.mkgproj`（ZIP 归档容器，同一 Schema 也可打开目录工程），新建即选定保存位置；桌面端原生集成系统文件对话框、文件拖入打开、在资源管理器中定位文件夹，以及基于 Schema 版本的兼容提示与备份恢复。
- **新建向导即时预检与新版双栏「导入报告」**：选入音频与歌词后，右侧面板立即完成解码并展示音频波形、时长与声道信息，同时自动识别歌词编码、格式与逐字时间标记并预览解析结果。导入后可查看重新设计的**导入报告**：顶部展示 4 项关键指标卡（识别格式、歌词行数、逐字计时、文件编码），下方采用双栏对照布局——左栏支持按严重程度筛选 **`诊断明细`**，右栏提供带粘性行号与自动换行的 **`源文件对照`**，点击任意问题即可精准跳转并高亮对应源码行。
- **主流格式双向互通**（详见文档：[TTML 格式与跨工具互通](https://mako.talium.site/lyrics/ttml-and-formats/)）：
  - **歌词导入**：支持 **ASS / SSA**（含卡拉 OK `\k` / `\kf` / `\ko` 逐字时间与 MakoLrcStudio 打轴注释）、**TTML / XML**（完整兼容 TTML2 `media` 与 Apple Music / AMLL 逐字及 Ruby 结构）、**NicoKaraMaker 3**（`.kra` / `.lrc` / `.txt` 逐字时间与 `@Ruby`）、**春日向注音（Kasuga）**（`.txt` / `.lrc` 单注音 `{正文|[mm:ss:cc]读音}`）、**增强 LRC（`.elrc` / `.lrc`）** 与 **增强 LRC（方括号逐字时间）**、**普通 LRC**、**SRT**、**WebVTT**、**UltraStar** 与**纯文本**。
  - **Kirakara KRL 导入**支持纯歌词和带 `config` 的 `.krl` 工程，保留正文、行与逐字时间、停顿、注音和演唱者，忽略配置和分页布局。新建工程或导入歌词时可用 [KRL 示例](backend/example/krl-performers.krl) 预检角色名。
    - 支持行内注音和 `@Ruby` 字典。[双注音](backend/example/README.md#kirakara-krl-时间注音与演唱者)只显示第一栏假名，第二栏罗马音仅在第一栏没有时间标签时提供正文起点。第一栏为空时不显示注音。
    - 角色名取自 `【@甲】` 或 `【@甲+乙】`，可在行内切换并沿用到下一行。工程中只有一位同名演唱者时沿用其身份和配色，否则新增。
  - **歌词导出**：完整支持 7 种格式导出——`LRC（逐行）` / `增强 LRC（逐字）` / `增强 LRC（方括号边界）` / `春日向注音（Kasuga）` / `NicoKaraMaker 3` / `TTML（整个工程）` / `TTML（AMLL）`；导出前会生成结构化**损失评估计划**，明确列出差异而绝不静默丢弃数据。
  - **音频输入**：支持 WAV、MP3、FLAC、AAC、MOV、OGG。

<p align="center">
  <img src="docs/images/dialog-new-project.png" alt="新建工程向导与文件检查" width="82%" />
</p>

---

### 2. 逐字歌词编辑、演唱者分色、统一注音与声学时间轴打轴（歌词页）

- **多分支歌词轨道与三种高效工作模式**（详见文档：[歌词工作区与三种模式](https://mako.talium.site/lyrics/workspace-and-modes/)）：
  - 同一工程内可自由创建并管理主歌词、翻译、罗马音等多条歌词分支，并在画布中联动展示伴随参考行。
  - **打轴**：以动态滚动卡拉 OK 画布为核心，直观呈现字簇与 Mora 拍点标记；支持“跟随播放 / 锁定当前行 / 自由滚动”三种视图；右键正文或已有注音可快捷打开编辑入口。
  - **编辑**：采用稳定歌词列表，支持拆分字词、与后词合并、微调单个词元或单句起止时间、整行平移与缺失时间自动补全；支持**行号拖拽选行、跨行拖选词元、`Shift` 连选与 `Ctrl`/`⌘` 多选**，快捷键与可见选区保持一致，并将词元编辑收拢至**选区感知上下文右键菜单**（打轴与编辑两页均支持整行右键菜单）。
  - **全文快编**为每个来源提供独立标签，切换标签保留草稿、选区和滚动位置。打开「分屏」即可左右对照编辑，两栏可分别选来源。只有一份连续歌词时，点「新建声部」可创建空白来源并分屏。创建来源和设置独立计时各占一条撤销记录。
  - **拆分声部**时，选中多行或把光标放在某一行，点「移至右栏」或「移至左栏」，将整行追加到对面末尾。单栏也可用「移动整行到」选择目标。跨来源移动只转移文本，目标行需要重新打轴。要带上读音，请在编辑前开启「内联注音」。
  - **内联注音**支持春日向语法，如 `{二人|ふたり}で{歩|ある}こう`。修改竖线右侧即可改读音，改回 `二人` 即可删除该词的注音。支持自动分拍和用 `・` 手动分拍。
  - **保存全部**（`Ctrl`/`⌘` + `Enter`）会将所有改过的标签一起写入当前工程，保留快编布局，可一次撤销。变更预览显示当前来源的差异。同一来源内未改动的部分保留时间和注音。要保存到磁盘，使用顶栏「保存工程」。
- **演唱者管理与批量分色（Schema `v22` / `v38`）**：
  - 工程与歌词文档内置有序演唱者表（`performers.*` / `lyrics.setPerformers`），支持按 **分支 → 行 → 字词** 逐层继承，也支持显式设为**无演唱者**阻断继承。
  - 歌词页配备**常驻演唱者工具条**、**演唱者管理弹出面板**与三区色标显示，可直接结合跨行拖选或键盘选区执行快捷批量分色；重切分与合并词元时自动保留统一的演唱者标注。
- **打轴 UX v2（连打、回听、延迟校准与保调变速）**：
  - **节拍优先导航与整拍撤回回听**：支持随音乐播放使用 `J` / `K` 轮指连打逐拍推进、`L` 收尾；`←` / `→` 按节拍优先逐拍走过汉字多拍注音；退格 / `G` 触发**整拍撤回**（含 `L` 收尾）并按当前倍速自动回跳回听（默认 `1500 ms` 前导），底栏实时显示恢复态胶囊。
  - **硬件时钟「按键延迟校准」与可选本地「打轴按键音」**：内置基于硬件音频输出时钟的校准向导（前 `4 拍预热` + 后 `16 拍采样`），支持 4 拍高低音重合 **`试听偏移`** 验证并按输出设备持久化多套校准方案；可选开启零网络依赖的本地多音聚音**打轴按键音**（`木块` / `短滴` / `清铃` 三种音色）。
  - **`Q` / `W` 变速与独立「保调」开关**：支持 `0.25x ~ 2.0x` 变速试听，并在播放条提供独立的 **`保调`** 开关（基于 Signalsmith Stretch WASM 频域保调算法，跨工程自动记忆偏好）。
- **统一「切分与注音」浮层与三页签「发音词典管理」**（详见文档：[Ruby 注音与日语自动注音](https://mako.talium.site/lyrics/ruby-and-phonetics/)）：
  - **双栏零滚动条统一「切分与注音」浮层**：内置 `标准卡拉 OK` / `紧凑演唱拍` / `传统逐字` 3 套分拍方案与 7 项 **`日语合拍细则`**，全局统一作用于自动注音、`F2` 原地注音、自定义读音与全文快编。
  - **多语种切分对齐与未注音定位**：支持词界感知日语分词（`@patdx/kuromoji` + 按需缓存的 `NAIST-jdic`）、Unicode **Unihan** 复合汉字读音单字对齐，以及基于 **`CMUdict`** 的英文按音节切分（打轴时连写、编辑态以虚线标示切点）；支持显式 **`语言识别覆盖`** 与顶栏 `{N} 处未注音` 快捷定位器。
  - **日语自动注音**结合同行假名、相邻歌词和来源语言识别日语。部分旧字用新字体查词并在原字上标音，如 `水銀燈` → `すいぎんとう`。也会结合词形处理量词音变、叠字和送假名。遇到特殊唱法，可用 `F2` 校对读音，或加入自定义词典。
  - **三页签「发音词典管理」与 `F2` 原地注音**：统一管理 **`日语分词`**（`NAIST-jdic` 下载/导入/缓存）、**`自定义读音`**（优先于词典，支持 `・` / `,` 分拍与罗马音输入）与 **`英文发音`**（`CMUdict` 下载/导入）；按 `F2` 即可在画布原地呼出注音浮窗（罗马音实时转平/片假名，或 `Shift+Enter` 原样提交多语种注音），后端基于 HarfBuzz 真实字形墨迹自动求解相邻长注音字距避让。
- **[统一波形编辑器](docs/plan/unified-waveform.md)** 在歌词、编排、外观和画面页共用高度、时间范围和当前轨。拖动波形上方的分隔条可调整高度，双击恢复默认。
  - **当前轨叠在波形上**，其他歌词来源、译文、文本块、片段和前奏在下方对照。单击块选中，点轨名切轨，双击块切轨并定位。重叠和过短的块上下错开，所有行同时显示。所有句子的词元共用底部一条带，注音共用上方一条带，各自允许重叠。选中一句即可将该句的词元和注音一起置顶。可在「图层」菜单隐藏或恢复参考轨。
  - **默认显示「歌词」和「画面」**。需要独立的「编排」「外观」页时，在「应用设置 → 外观 → 编辑工作区」打开「启用旧版界面」。偏好保存在本机。关闭时，正在使用的旧版页会切回「画面」。
  - **Web Worker 声学分析与 4 种视图**：后台分块计算双层 Peak/RMS 波形（高倍放大无缝切换真实 PCM 采样曲线）与 Mel STFT 频谱（离线分析上限扩展至 **`900s` / 15 分钟 / `43,200,000` 样本 / `45,000` 点**，Worker 与静态快照字节预算同步提升至 **`16 MiB`**）；支持 `波形` / `频谱` / `叠加` / `分屏` 4 种视图、4 套声学感知色带与 3 档动态范围（切换 LUT 零重算），以及 **`人声聚焦滤波`**（250Hz–3.8kHz）、**`双声道波形`**、Spectral Flux **`瞬态 Onset 标记`**（支持 **`吸附瞬态`** 磁吸）与 **`F0` 人声音高轮廓**（频域中置多谐波显著度 + Viterbi 追踪）。
  - **精细操控与多分支同屏编辑**：支持 **`固定播放头`**（32% 锚点滚屏与 `回到播放头` 角标）、行顶条整行平移、**单 Token 边独立调整**（注音带仍支持相邻联动 / 按住 `Shift` 断开）、鼠标中键拖动与双指捏合缩放；在歌词页展开独立计时的参考轨，可直接调整行、字和注音的时间。跟随译文使用关联主行的时间。

<p align="center">
  <img src="docs/images/workspace-lyrics.png" alt="歌词打轴画布、未注音定位、日语自动注音与声学时间轴工作区" width="100%" />
</p>
<p align="center">
  <sub>歌词工作区：动态滚动打轴画布、拍点与保调控制栏、以及底部带 Minimap 与可折叠分支轨的声学时间轴</sub>
</p>

<table>
  <tr>
    <td width="50%" align="center" valign="top">
      <img src="docs/images/timeline-acoustic-overlay.png" alt="覆盖式声学时间轴舞台：Mel 频谱叠加波形、瞬态 Onset 标记与 F0 人声音高轮廓" width="100%" /><br />
      <strong>覆盖式声学时间轴舞台</strong><br />
      <sub>Inferno Mel 频谱 + 高对比双描边波形与 RMS 能量芯 + 瞬态 Onset 竖线 + F0 人声音高轮廓 + <code>吸附瞬态</code> 与 Minimap</sub>
    </td>
    <td width="50%" align="center" valign="top">
      <img src="docs/images/lyrics-phonetics-popover.png" alt="统一两栏零滚动条「切分与注音」浮层" width="100%" /><br />
      <strong>统一「切分与注音」浮层</strong><br />
      <sub>双栏零滚动条设计：左栏切换分拍方案与 7 项日语合拍细则，右栏配置英文音节切分、语言识别覆盖与发音词典管理入口</sub>
    </td>
  </tr>
</table>

---

### 3. 可视化画面结构与多槽位卡拉 OK 编排（画面 → 画面结构）

- **[添加文字](docs/song-info-and-stack.md)** 可直接输入角标、片头、片尾署名或自由文字。点「模板与效果…」可套用带有组效果和包材质的模板。选中几个字点「独立成块」可单独设置字号，其他属性继续跟随模板。需要多处复用署名时，选「歌曲信息与批量生成」。
- **堆叠容器（Stack）** 支持在组内添加文字或移入已有对象。拖动子项调整顺序，选择横向或纵向排列，用九宫格对齐。歌词继续使用原有调度。
- **层级化画面结构树**（详见文档：[编排核心概念与画面结构树](https://mako.talium.site/orchestration/concepts/)）：自由构建普通组、自动布局容器与**卡拉 OK 轮换槽位容器（`SlotSequence`）**，自定义槽位数量、排列方向、间距与调度策略（揭示时机、可见行数上限、冲突处理与滞留策略），让连续演唱的两行歌词自然交替预显。
- **轮换布局自动分段**默认将至少 8 秒的停唱视为段间间奏。上一段唱完就清屏，间奏后从第一个槽位重新开始。在「来源」中可修改停唱阈值、设置段首提前量或关闭自动分段，无需为每次间奏手动创建片段。
- **卡拉 OK 双行**默认保留唱完的歌词。下一句预显时只替换同槽的旧句，段尾剩下的两句一起退场。可在轮换容器的「调度 → 保留到」切换策略。
- **片段（Clip）分轨与前奏提示**：可将副歌、合唱或过场段落划为独立**片段**并指派到指定容器，同时保持前后句的轮换节奏。Schema v36 引入的前奏模块可按开场与长间奏阈值自动生成提示，默认在行首内联显示音量柱。支持音量柱、圆点、圆角矩形、胶囊、菱形、星形、音符、文字和自定义 SVG 共 9 种图形，以及 6 种动画模式。提示可自动继承歌词外观并联动文字特效，放在首字上方或整行上方居中时会自动避让注音。
- **所见即所得画布与快速布局**：内置 4 套**快速布局**预设一键套用；开启**布局参考**后，直接在预览画布上叠加真实墨迹角点、字簇边界与参考框，配合右侧检查器精调坐标、锚点、旋转与缩放。
- **[卡拉 OK 双行智能布局](docs/plan/karaoke-double-smart-layout.md)** 默认开启。短句分别围绕画面宽度的 35% 和 65% 排列，行宽达到 60% 时恢复左右各 5% 的外侧边距。再次套用会覆盖所选歌词的水平微调，取消勾选后套用可将水平偏移归零。垂直偏移、旋转和缩放保持不变。

<p align="center">
  <img src="docs/images/picture-clip-layout.png" alt="画面结构中的双行轮换容器、槽位与对应歌词片段" width="100%" />
</p>

---

### 4. 双态分层样式、样式表达式与可编程 GPU 模板特效（画面 / 样式库）

#### 静态外观、开关式五层模板继承（`.mktpl`）与画面属性检查器

- **丰富的卡拉 OK 排版与视觉质感**（详见文档：[未唱 / 已唱双态与视觉质感](https://mako.talium.site/styling/states-and-visuals/)）：
  - **行内混排**　选中歌词字词（Token）即可在外观面板分别设置字体和字号，也可以用元素模板批量应用。恢复单项继承会保留另一项。效果包可以在排版前指定两项，或在播放时保持字号和字位只换字体。参见[混排与动态换字体示例](docs/style-reference/guide-token-typography.md)。
  - **文字与注音**：展平排版参数并对齐粗体 / 斜体开关，自由配置系统字体、回退字体链、字号、字重、斜体与字距，清晰呈现继承的注音与副行排版控制并按需展开高级样式。
  - **未唱 / 已唱双态外观**：分别为两态配置纯色 / 线性与径向渐变填充（正式启用 **OKLCH 感知色空间渐变插值**，亦支持 **HSV** / **线性 RGB**，并提供**较短路径 / 较长路径 / 色相递增 / 色相递减** 4 种色相路径，无彩色端点自动沿用另一端色相）或程序化包材质、**未唱 / 已唱两态最多 4 层由内向外独立描边（每层均支持纯色 / 渐变或独立 `.mkfx` 程序化材质填充，按需展开编辑并与普通描边无缝抗锯齿合成）**、合并纯色 / 渐变统一控件且支持无模糊硬边与外扩张的**投影阴影**、透明填充亦可完整发光且不被扫字游标切分的**独立静态外辉光**，以及扫字羽化与前沿高亮带。
- **画面页属性检查器与就地样式/配方覆写（Schema `v37` / API `1.70.0–1.74.0`）**：
  - 画面页在右侧按需展开样式、材质和效果。旧版外观页保留三个分页。两者都支持两态文字填充与最多 4 层描边独立包材质绑定、工程级稀疏样式覆写、节点与片段覆写、预设应用配方覆写及工程包引用闭包；可直接从工程固定快照点击 **`另存为我的模板…`** 固化新模板。
- **开关式属性继承与精准溯源**（详见文档：[模板继承与五层优先级](https://mako.talium.site/styling/inheritance/)）：每个外观参数右侧均设有独立写入开关——开启即 **`保存到模板中`**，关闭则 **`沿用目标设置`**；[取色器](docs/color-picker.md)支持 HEX、RGB 和 HSV 编辑，可从工程色板或冻结的成片帧取色。支持导出/导入 `.mktpl` 模板，按**工程默认 → 歌词轨道 → 节点 → 片段 → 单行 → 文本单元**逐层覆盖，改一处全局模板自动同步全曲，同时安全保留局部特写样式；在「编排」与「外观」工作区之间切换时，实时预览流将无缝保持不断流。

#### Mako Style Expression（MSE）样式表达式与演唱者分色联动

- **按演唱者情境实时求值**：基于 **OKLCH 色彩内核**，可在纯色、材质参数、渐变色标以及阴影 / 辉光 / 扫字高亮颜色中使用样式表达式——纯色字段支持切换 **`固定颜色` / `跟随演唱者` / `表达式`**，渐变色标支持 **`手动色标` / `演唱者硬边` / `演唱者柔和` / `表达式`**；表达式求值失败时输出属性级诊断并使用可恢复回退色。
- **专用表达式编辑器与工坊试算**：提供独立的 **CodeMirror 6 `.fx` 表达式编辑器弹窗**（`编辑样式表达式`）、共用表达式预设与后端试算接口（`POST /api/v1/style-expressions/evaluate`），并在样式库工坊内提供 **`模拟演唱者`** 试样控制，方便在创作模板时即时预览单人 / 多人 / 合唱分色效果。

#### 独立「效果市场」页面与浏览器一键安装（`makokara://`）

- **顶栏独立「效果市场」页面（发现 / 全部效果 / 收藏）**：从应用顶栏直达独立效果市场（样式库组件页亦提供快捷跳转入口），对接 **[官方 MKFX 效果市场（`mkfx.talium.site`）](https://mkfx.talium.site/)** v1 目录索引；支持**精选合集、用途快捷入口与按类目分组发现**，提供**用途 / 视觉风格 / 类别 / 已安装修订等多维分面筛选**、按源隔离的**本地收藏夹**、卡片悬停视频预览，以及含深色舞台 / 透明通道双模式视频切换、相似效果导航栈与默认折叠参数规格表的详情弹窗，下载后自动校验 `SHA-256` 完整性一键导入效果组件库。
- **自定义市场源与批量导入**：在 **应用设置 → 市场** 中可添加自定义静态市场索引源（遵循 [`catalog-v1.schema.json`](https://github.com/Zydr114/MakoKaraGenerator-OfficialMkfxSamples/blob/main/schemas/catalog-v1.schema.json)）；本地也支持多选与拖拽批量导入 `.mkfx` 效果包。
- **`makokara://` 浏览器深链唤起**：在 **[mkfx.talium.site](https://mkfx.talium.site/)** 网页端任意效果详情页点击「在 App 中安装」，系统将通过 `makokara://market/install` 自动唤起桌面端并弹出来源与 `SHA-256` 确认对话框，一键安全导入。Windows 桌面端启动时自动注册该协议，Linux AppImage 可在 **应用设置 → 市场** 一键注册与检测协议状态。

<p align="center">
  <img src="docs/images/workspace-online-market.png" alt="内置在线效果市场：效果包浏览、深色与透明双通道视频预览及参数详情" width="100%" />
</p>
<p align="center">
  <sub>在线效果市场（截图采集自早期内嵌视图；<code>v0.125.0</code> 已重构升级为顶栏独立「效果市场」页面，新增发现 / 分面筛选 / 收藏与详情弹窗）</sub>
</p>

#### 可编程 GPU 模板特效引擎（`.mkfx` / SDK v2）

本版仅接收包格式 3、SDK `2.10.x` 的效果包。打开含旧包的工程或模板前，请先备份并阅读[迁移步骤](docs/style-reference/README.md#migration)。

**MakoKara Generator** 内置确定性、纯函数求值的可编程特效渲染管线，支持在同一 `.mkfx` 效果包中自由组合：
- **纯 JSON + SkSL 材质与声明式图像图（ImageGraph）**：无需编写一行 C#，即可直接实现折射玻璃、磨砂、半调网点、全息棱镜等 GPU 着色器质感；
- **Roslyn 受控编译的 C# 14 控制器**：精确控制逐字 / 注音 / 字簇（HarfBuzz）局部变换、最高 **`32×32` 网格变形（`GridWarp`）**、`line.exit` 退场副本（`ExitReplica`）、声明式粒子发射与 SVG 图集绘制；
- **音频节拍与背景画面视觉感知（`media.features`）**：原生读取低频能量、鼓点脉冲与背景视频色彩/亮度/局部光流，让字幕随音乐律动、随画面光影自然融入 MV；
- **线性合成与多包叠加**支持 `optionalRequires` 可选能力分支。渲染器使用统一的 `RenderFramePlan` 和线性预乘 `RGBA16F` 中间表面。可用 `GlowSlot`、`AddGlow`、`CrossFadeGlow`、`AddShadow` 叠加临时光影，用 `AppendGraph` 和 `SetGraphWeight` 控制图像图的混合权重。
- **演唱者分色与色彩工具**通过 `source.Content` 和 `frame.Content` 提供只读演唱者目录与继承解析结果。可用 `PerformerPalette` 编写合唱分色与专属角色动效。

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
> - **在线浏览与安装**：打开软件顶栏的 **效果市场**，或直接访问 **[官方 MKFX 效果市场（mkfx.talium.site）](https://mkfx.talium.site/)**（源码维护于 [Zydr114/MakoKaraGenerator-OfficialMkfxSamples](https://github.com/Zydr114/MakoKaraGenerator-OfficialMkfxSamples)），查看全部经工坊验收的官方核心效果包（含逐字/逐词缩放强调、扫字线音符与星芒粒子、方向淡入淡出、逐字簇 3D 翻转、风粒子聚散、液态玻璃、毛玻璃、半色调网点、金属箔与全息镭射棱镜材质），一键下载或唤起 App 安装。
> - **使用官方开发者工具链与 AI Skill**：前往 **[Zydr114/MakoKaraGenerator-MkfxDevKit](https://github.com/Zydr114/MakoKaraGenerator-MkfxDevKit)** 安装跨平台单文件 CLI **`mkfx`**（免装 .NET SDK，提供初始化、编译纯度校验、Vulkan 真机拼图验收、循环预览视频生成与确定性打包），配合内置的 **`mkfx-v2-authoring` AI Agent Skill** 可直接通过自然语言创作、渲染自检并打包 `.mkfx`。
> - **查阅教程与 API**：在文档站阅读 **[动态特效包（.mkfx）入门导览](https://mako.talium.site/authoring/mkfx-overview/)** 与 **[样式库草稿工坊](https://mako.talium.site/authoring/draft-workshop/)**，或查阅本仓库完整的 **[脚本 SDK v2 API 参考](docs/style-reference/README.md)**。

#### 应用内特效工坊与单帧成本剖析

样式库内置 CodeMirror 6 在线编辑器、基于 **`1920 × 1080` 逻辑画布 / `1280 × 720` 预览**的 **`5 秒` 日文汉字+注音单行与双行交错前奏试样**（支持**视口懒加载缩略图**与**`模拟演唱者`**分色切换），以及桌面端 **`60 fps` GPU / SHM 热切换实时预览流**（开启「叠加层」或「成本」剖析视图时自动切换为静态逐帧检查，关闭后无缝恢复实时流）。**可视化检查叠加层**（字簇、注音归属、播放头、粒子出生点与效果范围）与**单帧分阶段成本剖析面板**（精确拆解准备 / 脚本 / 图像图 / 材质 / 粒子 / 栅格 / 读回耗时与内存分配）配合应用内草稿 **`300 帧` 准入验证**（`1920×1080 · 30 fps · 5 秒` 不透明与透明各 `150 帧`，与 `MkfxDevKit` 的 `verify --workshop` 采用相同试样，材质可选逐槽验证），让创作者与特效作者直观调优渲染性能。

<p align="center">
  <img src="docs/images/workspace-style-library.png" alt="样式库与动态特效工坊：5 秒日文注音双行交错样本（桜舞う夜空 / 光る未来）、GPU · DMA-BUF · 60 fps 实时流与单帧成本剖析" width="100%" />
</p>
<p align="center">
  <sub>样式库特效工坊：5 秒日文注音双行交错前奏样本（<code>桜舞う夜空</code> / <code>光る未来</code>）以 <code>GPU · DMA-BUF · 60 fps</code> 实时流预览，右侧可一键切换单帧成本剖析与草稿 300 帧工坊体检</sub>
</p>

---

### 5. 实时预览、多音轨硬件加速导出与个性化界面

- **GPU 硬件加速实时预览与背景合成**：支持设置纯色、图片或视频作为背景媒体（支持异步帧预取、适配模式与播放同步）；桌面端采用事件驱动异步唤醒的原生共享纹理（自适应 `DMA-BUF` 退避）与共享内存（`SHM`）管线（Linux 多 GPU 桌面自动默认切换至 `SHM` 传输以保障跨卡稳定呈现），默认以 **`720p · 24 fps`** 启动并支持最高 **`1080p · 120 fps`** / **`1440p · 60 fps`** 多档实时预览预设，同时保留跨平台浏览器入口。
- **MDX-Net 两阶段人声分离与多音轨调性矩阵导出**（`配置多音轨与调性` 弹窗）：
  - **两阶段人声 / 和声分离**：内置 **`UVR-MDX-NET Inst HQ 3`**（阶段 1 分离伴奏与人声）与 **`UVR MDXNET KARA 2`**（阶段 2 拆出和声与主唱），支持 **Windows DirectML**、**Linux WebGPU ONNX EP** 与 **macOS CoreML** 硬件推理加速（不可用时自动安全回退 CPU），并在导出与分离期间实时展示运行设备、步进进度与预计剩余时间（ETA）遥测。
  - **4 种音轨配方 × 升降调矩阵**：优先使用 **Rubber Band R3** 离线双遍变调（快捷覆盖 `±3` / `±6` / `±12` 半音），自由勾选 **`原唱`**、**`留和声伴奏`**、**`纯伴奏`** 与 **`弱导唱`**（可精细调节和声比例与导唱比例），亦提供 `OnVocal + OffVocal（保留和声）` 等常用预设一键配置。
  - **原唱直接变调**：只导出原唱时无需下载分离模型。原唱和伴奏的共振峰随调性变化，单独处理的导唱与和声分轨保留共振峰。
  - **灵活的输出组织方式**：支持 **`单文件多音轨`**（自由设置默认音轨与音轨排序，一首歌装进一个视频文件方便播放器切轨）以及桌面端独有的 **`多个视频到目录`**（**视频画面仅渲染 1 次**，按音轨配方与调性矩阵极速复用混流批量出片）。
- **快门运动模糊**默认关闭。可在「工程设置」中调整快门角度与采样数，也可在导出时仅覆盖本次设置。采样越多，渲染耗时通常越长。
- **视频导出**。在「视频用途」中选择「播放或上传」或「透明叠加」，再挑选当前设备可用的格式。[视频导出与透明通道指南](https://mako.talium.site/reference/video-export/)

  | 用途 | 容器与视频编码 | 可选音轨 | 选择建议 |
  |---|---|---|---|
  | 播放或上传 | MP4 · H.264 | AAC | 默认成片，适合通用播放与投稿 |
  | 播放或上传 | MP4 · H.265 / HEVC | AAC | 压缩高清成片，播放端需支持 HEVC |
  | 播放或上传 | WebM · VP9 | Opus | 网页播放 |
  | 透明叠加 | WebM · VP9 Alpha | Opus | 优先推荐的轻量透明字幕，接收端需支持 VP9 透明通道 |
  | 透明叠加 | MOV · QuickTime Animation | PCM | 无损保留 8 位颜色和透明度，适合大面积留空、局部变化的歌词 |
  | 透明叠加 | MOV · ProRes 4444 | PCM | 高质量合成与剪辑，文件较大 |

  - **透明素材**会移除工程背景。WebM 导出会用 libvpx 读回透明通道，快速验证检查首帧，完整解码验证检查所有帧。若剪辑软件把透明区域显示成黑色，可改用 MOV。
  - **专业参数**仅在 H.264、H.265 和 VP9 下显示。质量值与目标视频码率（100–200000 kb/s）二选一。H.264 / H.265 的质量值范围为 1–51，VP9 为 0–63，数值越小画质越高。编码速度可选快、中、慢。有音轨时可设音频码率（32–320 kb/s），此时会重新编码音轨。留空沿用质量档位。切换格式会重置专业参数，设置不写入工程。
  - **硬件编码**按 H.264 和 H.265 分别探测 NVENC、VAAPI、QSV 与 AMF，软件编码分别使用 libx264 与 libx265。指定编码速度时，自动模式使用软件编码，选用 VAAPI 时隐藏速度选项。两种 MP4 都要求偶数宽高，H.265 宽高至少为 16 像素。
  - **实时抽帧预览与性能仪表盘**：导出采用多通道并行帧渲染与共享视频解码缓存；导出期间右侧实时展示渲染抽帧、渲染设备 / 实际编码器 / 并行通道数、实时与峰值 FPS 趋势曲线、文件体积预估、预计剩余时间及 CPU / GPU 占用率，并可切换「性能明细表」查看详细指标。
  - **导出前预检与正式验证**：自动校验画布尺寸、帧率、歌词时间完整性、音轨与背景媒体，并支持在正式输出前对开头片段（最多 600 帧）分别执行普通与透明双通道逐帧验证。
- **Adobe 紧凑**默认采用钴蓝和较矮的时间轴，原有标志紫仍可在色板中选择。已有的自定义颜色和手调高度继续生效。
- **六种界面风格**可在「应用设置 → 外观 → 界面风格」中切换。MD3 Compact、Fluent UI、Adobe 紧凑、macOS、Synth 工业和 Mako POP 分别保存主题色，支持跟随系统、浅色和深色模式。使用色板、[自定义取色器](docs/color-picker.md)或吸管选色。
- **可读性与性能**。明暗对比度按 WCAG 2.2 AA 校准，最小触控热区为 `24px`。随包提供 `Roboto Flex`、`Noto Sans SC`、`Noto Sans JP` 与 `Maple Mono`（OFL-1.1）字体。非首屏页面、弹窗和汉字读音表按需加载。打轴画布与声学时间轴使用增量绘制和离屏缓存。

<p align="center">
  <img src="docs/images/workspace-export.png" alt="视频导出工作区：准备检查、硬件编码器选择、音轨与调性摘要、实时抽帧预览与导出性能仪表盘" width="100%" />
</p>
<p align="center">
  <sub>视频导出工作区：左侧集成准备检查、视频用途、编码器与「音轨与调性」摘要；右侧实时展示导出抽帧、FPS 趋势与硬件占用仪表盘</sub>
</p>

<p align="center">
  <img src="docs/images/export-audio-matrix.png" alt="配置多音轨与调性弹窗：预设选择、4 配方 × 半音矩阵、混音滑块与 MDX-Net 模型状态" width="92%" />
</p>
<p align="center">
  <sub>配置多音轨与调性：一键切换 OnVocal / OffVocal 预设、在 4 种配方 × 半音矩阵中自由勾选、微调和声/导唱比例并管理 MDX-Net 分离模型</sub>
</p>

<p align="center">
  <img src="docs/images/export-alpha-preview.png" alt="ProRes 4444 透明通道导出实机预览（保留火焰与半透明光晕 Alpha 细节）" width="92%" />
</p>
<p align="center">
  <sub>透明通道直出预览（棋盘格背景）：完整保留动态灼烧、外辉光与半透明边缘 Alpha，直接叠加至任意 MV 轨道</sub>
</p>

<p align="center">
  <img src="docs/images/panel-theme-settings.png" alt="界面外观设置：深浅模式、主题色板与自适应 MD3 弹出式取色器" width="420" />
</p>
<p align="center">
  <sub>MD3 Compact 的外观设置与取色器。其他界面风格可分别设置主题色。</sub>
</p>

<p align="center">
  <img src="docs/images/mako-pop-light.png" alt="Mako POP 浅色歌词工作区，粉色播放头" width="49%" />
  <img src="docs/images/mako-pop-dark.png" alt="Mako POP 深色歌词工作区，黄色播放头" width="49%" />
</p>
<p align="center">
  <sub>Mako POP 桌面版宽屏截图。打轴时，黄色行号贴纸标出当前句，波形区的播放头在浅色模式下为糖果粉，深色模式下为柠檬黄。</sub>
</p>

---

## 便携版数据与升级

Windows 版默认在 `MakoKaraGenerator.exe` 旁、Linux 版在外层 AppImage 旁创建 **`MakoKaraGenerator.Data`**。要避开 Windows 系统盘，请把程序解压到其他盘的可写 NTFS 目录。无法创建或保护数据目录时，应用会提示启动失败，不会回退到用户目录。

| 数据目录内的相对路径 | 内容 |
| --- | --- |
| `profile/projects/` | 新工程首次保存的默认位置。手动选择的其他目录仍然有效 |
| `profile/state/` | 工程会话、自动恢复数据、音频模型和处理缓存 |
| `profile/state/libraries/sdk-2.10/` | 当前 SDK 的个人模板与效果组件库。SDK 补丁升级复用，主版本或次版本变更时分开存放 |
| `electron-profile/` | 桌面端的界面设置、市场收藏和浏览器缓存 |

**升级或搬家**时，先退出程序，备份并保留整个 `MakoKaraGenerator.Data`。在原目录更新程序即可复用数据，换目录时将数据文件夹一同带走。另存到其他位置的工程需要单独备份。不要用新旧版本同时编辑同一工程。

### 从 0.126.0 升级时，旧数据在哪里？

桌面版不会自动搬移或清理旧目录。可把下表的路径粘贴到文件管理器的地址栏。

| 平台 | 旧数据目录 |
| --- | --- |
| Windows | `%LOCALAPPDATA%\makokara-generator`，通常在 `%USERPROFILE%\AppData\Local\makokara-generator` |
| Linux | `~/.local/share/makokara-generator`。若设置了绝对路径 `XDG_DATA_HOME`，请查看 `$XDG_DATA_HOME/makokara-generator` |

1. 用[旧版程序](https://github.com/Zydr114/MakoKaraGenerator-App/releases/tag/v0.126.0)恢复并保存未完成的会话。检查旧目录里的 `profile/projects/`、系统「文档」和自选保存位置。把工程、素材、模板和需要保留的旧数据备份到旧目录之外。
2. 需要沿用歌词时，可在旧版导出「TTML（整个工程）」，在新版新建工程后导入，并核对歌词、注音和时间。画面编排、模板与特效需要重新设置。旧模板库 `profile/state/libraries/templates-v11/` 和组件库 `profile/state/script-configurations-v2/` 不能直接复制到新库。请从市场重新安装兼容包，或按[作者迁移步骤](docs/style-reference/README.md#migration)更新自制包。
3. 退出新旧程序，确认备份可用、无需回退且新版没有使用旧目录后，**建议直接手动删除上表中的旧 `makokara-generator` 文件夹**，释放缓存和模型占用。请保留父目录和新版 `MakoKaraGenerator.Data`。如果路径共用、互相包含或无法确定，保留原目录。

**Windows 自定义路径例外**。设置过 `MAKO_RUNTIME_HOME` 时，新旧版都可能使用 `%MAKO_RUNTIME_HOME%\makokara-generator`，请勿删除共用目录。源码启动默认使用仓库的 `.local/`，浏览器模式的网页数据仍由浏览器管理。

## 从源码构建与运行

> 如果你只是希望直接安装并使用软件，请前往 **[GitHub Releases](https://github.com/Zydr114/MakoKaraGenerator-App/releases)** 下载安装包，并参考文档站的 **[下载、安装与界面导览](https://mako.talium.site/getting-started/installation/)**。

### 环境要求

- **Node.js** `>= 24` 与 **pnpm**（可通过 Corepack 启用）
- **.NET 10 SDK**（遵循 [`backend/global.json`](backend/global.json)，当前锁定 `10.0.112`）
- **Python** `>= 3.10`
- **FFmpeg / FFprobe** 由本机 `PATH` 或 Windows WinGet 安装目录发现。开发环境及 Linux 需安装含相应编码器的版本。WebM 使用 libvpx-vp9，音频使用 libopus，透明导出还需 libvpx-vp9 解码器。Windows 便携版的工具构建脚本包含这些依赖，构建时需 CMake、Ninja 和 Perl。
- **导出升降调**：Linux 优先加载系统的 Rubber Band 3.0 或更高版本动态库，Windows 便携包在 `ffmpeg.exe` 同目录提供 `rubberband.dll`。R3 不可用时自动使用 FFmpeg 的 `rubberband` 滤镜（高质量、双声道联动）。两者均缺失时仍可导出原调。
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
  - **开发者架构文档**：[文档总索引](docs/README.md) · [系统整体架构](docs/architecture/system-overview.md) · [后端架构文档](backend/docs/README.md) · [前端架构文档](frontend/docs/README.md)
  - [脚本 SDK v2 完整 API 参考](docs/style-reference/README.md)
  - [MKFX SDK v2 实现地图](docs/architecture/mkfx-sdk-v2.md) · [SDK v2 增强与优化计划](docs/plan/mkfx-sdk-v2-enhancements.md)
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
| [d3-shape](https://github.com/d3/d3-shape) (`^3.2.1`) / [d3-scale](https://github.com/d3/d3-scale) (`^4.0.3`) / [d3-scale-chromatic](https://github.com/d3/d3-scale-chromatic) (`^3.1.1`) | 声学时间轴单调三次曲线波形与感知色带 LUT 映射 | ISC |
| [fft.js](https://github.com/indutny/fft.js) (`^4.0.4`) / [pitchy](https://github.com/ianprime0509/pitchy) (`^4.1.0`) | Web Worker Mel STFT 频谱分析与声学音高计算 | MIT |
| [@use-gesture/react](https://github.com/pmndrs/use-gesture) (`^10.3.1`) | 声学时间轴鼠标拖动、滚轮缩放与双指捏合手势 | MIT |
| [Signalsmith Stretch](https://github.com/Signalsmith-Audio/signalsmith-stretch)（`signalsmith-stretch` `1.3.2`） | 编辑器高质量频域保调音频变速（Web Audio / WASM，[第三方声明](docs/third-party/audio/README.md)） | MIT |
| [wanakana](https://wanakana.com/) (`^5.3.1`) | 原地注音浮窗罗马音实时转平/片假名预览（[第三方声明](docs/third-party/phonetics/README.md)） | MIT |
| [@patdx/kuromoji](https://github.com/patdx/kuromoji) (`^1.0.4`) | 日语形态素分词引擎（构建时剔除内置词典，[第三方声明](docs/third-party/phonetics/README.md)） | Apache-2.0（内嵌 `doublearray` 为 MIT） |
| `NAIST-jdic` (`0.6.3b`) | 按需下载或本地导入的裁剪日语词典资产（未打入安装包，[第三方声明](docs/third-party/phonetics/README.md)） | BSD-3-Clause |
| [Unicode Unihan](https://www.unicode.org/reports/tr38/)（`Unihan_Readings.txt` `kJapanese` 精简表） | 复合汉字词对齐拆分为单字日语注音（[第三方声明](docs/third-party/phonetics/README.md)） | Unicode-3.0 |
| [CMUdict](https://github.com/cmusphinx/cmudict)（`cmudict.dict`） | 按需下载或本地导入的美式英语发音词典，用于英文单词按音节切分（Carnegie Mellon University） | BSD-2-Clause |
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
| [ONNX Runtime](https://github.com/microsoft/onnxruntime) (`1.24.4`) & [`Microsoft.ML.OnnxRuntime.EP.WebGpu`](https://github.com/microsoft/onnxruntime) (`0.6.0`) | MDX-Net 推理（Windows DirectML、Linux WebGPU/Vulkan EP、macOS CoreML 与 CPU 回退） | MIT |
| [Rubber Band](https://breakfastquay.com/rubberband/) | 离线 R3 变调及 FFmpeg 滤镜，Windows 便携包使用 3.3.0 | GPL-2.0-or-later |
| [MathNet.Numerics](https://github.com/mathnet/mathnet-numerics) (`5.0.0`) | MDX-Net 受管 FFT | MIT |
| [xUnit.net](https://xunit.net/) | .NET 单元测试框架 | Apache-2.0 |

### 媒体编解码与原生桥接

| 项目 | 用途 | 说明 |
| --- | --- | --- |
| [x265](https://www.videolan.org/developers/x265.html) / [libvpx](https://github.com/webmproject/libvpx) / [Opus](https://opus-codec.org/) | Windows 导出工具随附 x265 4.2、libvpx 1.17.0、Opus 1.6.1 | 源码、许可证与声明随 Windows 工具配方打包，见 [构建脚本](scripts/build-windows-export-tools.ps1) |
| [FFmpeg](https://ffmpeg.org/) / [x264](https://www.videolan.org/developers/x264.html) / [zlib](https://zlib.net/) | 音频解码分析、视频背景帧解码与成片编码导出 | Windows 便携工具配方见 [`build-windows-export-tools.ps1`](scripts/build-windows-export-tools.ps1) 与 [`media-presentation/README.md`](backend/native/media-presentation/README.md) |
| [Vulkan-Headers](https://github.com/KhronosGroup/Vulkan-Headers) | Linux 原生 GPU 共享纹理桥接头文件 | Apache-2.0 / MIT |
| [llvm-mingw](https://github.com/mstorsjo/llvm-mingw) | Windows 原生媒体探针跨平台编译工具链 | ISC / Apache-2.0 with LLVM Exception |

### 歌词格式、生态兼容与设计参考

- **ASS / SSA**（含 **MakoLrcStudio** 逐字打轴与注音注释兼容）
- **TTML**（含 **AMLL / Apple Music-like Lyrics** 逐字与翻译、Ruby 注音结构兼容）
- **[Kirakara Player](https://github.com/FMPeach/Kirakara-Player/blob/main/js/parser.js)**（`.krl` 时间标签、注音与角色语法，仅导入）
- **春日向注音（Kasuga）**（RhythmicaLyrics「春日向けテキスト」逐字与 `{正文|[mm:ss:cc]读音}` 单注音兼容）
- **NicoKaraMaker 3**（`.kra` / タイムタグ規格ルビ拡張規格逐字与 `@Ruby` 注音兼容）
- **Enhanced LRC（含方括号边界扩展） / LRC**、**SRT**、**WebVTT**、**UltraStar**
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
