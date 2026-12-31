# 核心编辑、音频声学与预览渲染链路

本文档梳理前端 5 条核心业务链路的代码入口、数据流与关键工程实现，帮助开发者快速定位具体功能与调试问题。

---

## 1. 歌词打轴、编辑与全文快编链路（`Workspace.tsx` + `editor/lyrics/`）

[歌词工作区](../../src/editor/workspace/Workspace.tsx) 在新工程或重新打开工程后首先进入全文快编。同一工程会话切页再返回时，保留上次模式、分栏和编辑器视口。导出检查和估算时间核对直接进入打轴。默认显示歌词行列表和完整波形时间轴，可从快编工具菜单分别收起。

三个模式都提供「新建分支」与「管理分支」。[中央对话框](../../src/editor/lyrics/BranchDialog.tsx) 与导入单分支、粘贴新分支共用 [创建预设](../../src/editor/lyrics/branch-presets.ts)。声部、和声默认独立计时并逐字扫色，翻译与读音对照默认跟随主歌词并静态显示，自定义默认独立计时并静态显示。创建时均可调整。预设只负责初始化，已有分支显示工程里的实际设置。跟随主歌词依赖行关联，不能替代逐字打轴。

1. **打轴模式（`timing`）**：
   - `LyricsStageCanvas` 渲染动态滚动卡拉 OK 画布，支持「跟随播放 / 锁定当前行 / 自由滚动」三种视图；
   - `BeatRecorder`（`beat-recorder.ts`）管理 `J`/`K` 轮指连打与 `L` 收尾状态机，将本地硬件时钟采样的拍点经按键延迟校准偏移（`applyTagOffsetUs`）换算为微秒后，发送严格分型命令 `lyrics.strikeBeat` / `lyrics.closeBeat`；
   - 退格 / `G` 触发整拍撤回并按当前倍速自动回跳回听（默认 `1500ms` 前导），同步维护恢复态胶囊；
   - `TapFeedback`（`audio/tap-feedback.ts`）使用纯 Web Audio 合成零网络依赖的本地打轴按键音（木块/短滴/清铃）；`TimingCalibration.tsx` 提供基于硬件输出时钟的延迟校准向导。
2. **稳定编辑模式（`edit`）**：
   - `LineList` 与 `edit-selection.ts` 支持行号拖选、跨行拖选词元、`Shift` 连选与 `Ctrl`/`⌘` 多选，右键菜单按当前选区动态提供拆词、合词、平移、演唱者批量分色（`PerformersPopover`）与清时操作。
3. **全文快编模式（`quickEdit`）**：
   - [全文快编](../../src/editor/lyrics/FullTextQuickEdit.tsx) 按分支维护草稿，只挂载可见的 [CodeMirror 编辑器](../../src/editor/lyrics/LyricEditor.tsx)。视图独立保留撤销栈和选区。编辑器字体与字号只保存在本机，使用已有字体目录与手动输入，不修改预览和导出排版。
   - 选中文字按 `F2` 添加读音，在标记内按 `F2` 修改。用 `Ctrl+Shift+V` 转义字面量。「只看正文」打开临时只读视图。自动注音可以处理当前行、所选行或整个分支，确认后只写入草稿。执行「保存并切分」时先保存全部，再进入逐行编辑预览。
   - `FullTextQuickEdit` 和 `full-text-diff.ts` 使用春日向无时间标签语法 `{二人|ふたり}`。新增或修改读音按当前演唱规则分拍，也可用 `・` 显式分拍。相同读音沿用原分段。方括号按普通正文处理，字面花括号、竖线、反斜线可写成 `\{`、`\}`、`\|`、`\\`。
   - 可见分支有有效时间时，可打开「展开时间戳」。[时间映射](../../src/editor/lyrics/quick-edit-timing.ts) 按原行 ID 关联行、词和注音分拍，用春日向格式 `[分:秒:百分秒]` 显示。例如 `{朝|[00:01:00]あ[00:01:35]さ}[00:02:00]`。时间标签只用于显示，与「只看正文」互斥。复制、编辑或保存歌词都不写入标签，原始计时保留微秒精度。
   - 进入快编时，编辑器把光标定位到播放中的词。若只匹配到行则定位行首，跟随主歌词的分支使用关联主行的时间。没有匹配时保留编辑位置。后续播放和拖动进度只更新行高亮，离开有效区间时取消高亮。
   - 行对齐使用解析后的纯正文，预览对比含注音的文本。内联模式下，修改和新增行在 `lyrics.applyTextDiff` 中携带整行 `rubySpans`，按正文 UTF-16 偏移绑定词元。空数组清除本行注音，未改动行省略该字段。后端按注音范围切分或合并词元，同一词元的读音按片段序号继承时间。正文与注音共用一条撤销记录。
   - 分屏时可独立编辑两份草稿和交换分栏。关联滚动只使用已有主行关系。
   - `Ctrl+Enter` 校验所有草稿并保存到工程，`Ctrl+S` 还会保存工程文件。多分支修改使用单条 `project.applyEdits`，任一分支格式错误或冲突都会阻止整批提交。开始打轴时先完成保存并刷新，再定位明确选中的句子或第一处缺拍。跟随或不计时分支会提示选择独立计时分支。

---

## 2. 多语种分词与注音链路（`editor/phonetics/`）

```mermaid
flowchart LR
    Input["歌词正文 / 语言覆盖"] --> Router["annotate.ts<br/>多语种路由与未注音扫描"]
    Router -- "自定义词典优先" --> UserDict["user-dictionary.ts"]
    Router -- "日语分词" --> Kuromoji["japanese-furigana.worker.ts<br/>(@patdx/kuromoji + NAIST-jdic 缓存)"]
    Kuromoji --> Unihan["kanji-readings.ts<br/>(Unicode Unihan 单字对齐)"]
    Unihan --> Mora["mora-splitter.ts<br/>(3 套分拍方案 + 7 项日语合拍细则)"]
    Router -- "英文音节" --> CMU["english.ts<br/>(CMUdict 按需缓存)"]
    Mora --> Cmd["批量组装 lyrics.setRubySegments / resplitLine"]
    CMU --> Cmd
```

- **按需词典缓存（`dict-store.ts` / `english.ts`）**：`NAIST-jdic` 与 `CMUdict`（`cmudict.dict`）均未打包进安装包（合规门禁），用户通过 `DictionaryManagerDialog` 经同源 `/__mako/dict-proxy`（支持 Electron `net.fetch` 与 Node 代理透传，无代理时自动回退直连）下载或本地离线导入后存入浏览器存储；
- **原地注音（`RubyInlinePopover.tsx` + `romaji-preview.ts`）**：按 `F2` 在画布原地呼出注音浮窗，借助 `wanakana` 实时将罗马音转为平/片假名，支持 `Shift+Enter` 原样提交多语种注音。

---

## 3. 音频播放、保调变速与声学时间轴链路（`editor/audio/` + `editor/timeline/`）

### 3.1 音频播放与 WASM 保调变速

- `AudioController`（`audio-controller.ts`）拉取后端受控音频流（`/api/v1/assets/{id}/content`）解码为 `AudioBuffer`，由 `BufferPlayback` 驱动精准播放与循环单行；
- 开启「保调」开关时，`stretch-node.ts` 加载 **Signalsmith Stretch** AudioWorklet/WASM 模块（`signalsmith-stretch?url`），在 `0.25x ~ 2.0x` 变速播放下保持音高不变，并通过 `tap-clock.ts` 提供高精度播放头时间基准。

### 3.2 Web Worker 声学分析与 Canvas 渲染

- **离线声学分析（`audio-analysis.worker.ts` + `audio-analysis-dsp.ts`）**：
  - 共享音频解码器（`audio-controller.ts`）限制编码音频文件不超过 **128 MiB**、解码后 PCM 内存不超过 **256 MiB**（注：900 秒时长与 16 MiB 结果大小上限属于后端离线音频分析 `WorkerAnalysisContract`）；
  - 后台分块基于 `fft.js` 计算双层 Peak/RMS 波形、Mel STFT 频谱与 Spectral Flux 瞬态 Onset 标记，并通过**多谐波加权显著度（含中置人声软掩蔽与半谐波抑制）+ Viterbi 动态规划追踪**提取 `F0` 人声音高轮廓（当前未调用 `pitchy`）；
  - 切换 4 套感知色带与 3 档动态范围时仅替换 `d3-scale-chromatic` LUT，**零重算**。
- **声学时间轴舞台（`Timeline.tsx` + `AcousticStage.tsx` + `acoustic-stage-draw.ts`）**：
  - 顶部集成 `16px` `TimelineMinimap` 全曲导览与 `TimelineToolbar`；
  - 高倍放大时从 Peak/RMS 聚合无缝切换至真实 PCM 采样曲线，支持 4 种视图（波形/频谱/叠加/分屏）、人声聚焦滤波、双声道波形、瞬态磁吸、固定播放头（32% 锚点滚屏）与 `@use-gesture/react` 中键拖拽/双指捏合缩放；
  - 底部 `BranchContextTracks` 提供可折叠多分支参考轨，支持直接在时间轴拖拽调整伴随分支的行、Token 与 Ruby 注音边界。

---

## 4. 编排、外观、样式库工坊与在线市场链路

| 工作区 | 核心模块 | 关键交互与数据流 |
| --- | --- | --- |
| **画面编排** | `OrchestrationPage`、`SceneCanvas`、`StructurePane`、`LeadInViews` | 维护层级容器树（普通组 / `Auto` / `SlotSequence`）、片段分轨与 Schema v36 前奏提示；调用后端 `POST /api/v1/project-sessions/{id}/orchestration/measurements` 获取真实 HarfBuzz 墨迹框，在 `SceneCanvas` 上叠加布局参考框与锚点 |
| **外观编辑** | `AppearancePage`、`BasicStyleTab`、`MaterialParamsTab`、`EffectParamsTab`、`ApplicationsPanel` | 右栏三分页编辑六目标静态样式、两态文字/4 层描边材质参数与预设效果配方；通过 `/resolved-style` 实时溯源五层继承链，支持就地稀疏覆写与「另存为我的模板」 |
| **样式库与工坊** | `LibraryPage`、`TemplateEditor`、`DraftDetail`、`SourceEditor`、`StyleExpressionEditor`、`SampleInspection` | 左侧管理 `.mktpl` 模板与 `.mkfx` 组件，右侧支持 5 秒日文注音与模拟演唱者试样；`SourceEditor` 与 `StyleExpressionEditor`（CodeMirror 6）均通过 `React.lazy` / 动态 `import()` 按需加载，避免拖慢首屏；支持草稿 300 帧准入体检与单帧分阶段成本剖析 |
| **效果市场** | `MarketPage`、`MarketDiscoverView`、`MarketBrowseView`、`MarketDetailDialog`、`market-client.ts` | 经同源 `/__mako/market-proxy` 拉取 `catalog.json`（默认 `mkfx.talium.site` 及自定义源），本地分面检索与按源收藏；安装时下载 `.mkfx` 并校验 `SHA-256` 后上传至后端组件库 |

---

## 5. 双轨预览渲染与视频导出链路

### 5.1 桌面 GPU/SHM 连续流 vs 浏览器静态 PNG 双轨预览

[`PreviewPanel.tsx`](../../src/editor/preview/PreviewPanel.tsx) 通过 `SharedPreviewProvider` 统一封装两种渲染后端，按运行环境与视图模式自动切换：

```mermaid
flowchart TB
    Panel["PreviewPanel / SharedPreviewProvider"] --> CheckEnv{"桌面桥接可用 &<br/>preview.gpu-streams &<br/>非静态叠加/剖析模式?"}
    CheckEnv -- "是（桌面连续流）" --> GpuCtrl["GpuPreviewController /<br/>WorkshopStreamController"]
    GpuCtrl --> Serial["enqueueDesktopPreviewOperation<br/>(全局串行队列，保护单流配额)"]
    Serial --> StreamAPI["HTTP /api/v1/gpu-preview-streams<br/>(创建 / 换代 / 缩放 / 关闭)"]
    GpuCtrl --> Bridge["window.makoDesktopPreview IPC<br/>(attach / setPlaybackState / detach)"]
    Bridge --> CanvasGPU["Electron Main 共享纹理 / SHM 绘制"]

    CheckEnv -- "否（浏览器或工坊静态检查）" --> StaticCtrl["PreviewController"]
    StaticCtrl --> StaticAPI["HTTP /api/v1/preview-sessions<br/>(POST frame-requests -> 202 等待就绪 -> GET preview-frames/{id}/content PNG + inspection)"]
    StaticAPI --> CanvasPNG["Canvas / Image 静态帧展示 + 检查叠加层"]
```

- **串行配额保护**：`gpu-preview-controller.ts` 中的 `enqueueDesktopPreviewOperation` 将工程预览与样式库工坊试样的所有流创建/关闭操作排入同一串行 Promise 链，防止 React `useEffect` 清理无法 `await` 导致跨页切换触发 `429 sessionQuotaExceeded`；关闭工程前由 `suspendProjectPreviewForClose` 先行暂停并等待排空。
- **故障隔离响应**：当控制器捕获 `GpuStreamQuarantined` / `GpuConsumerCompletionUnknown` / `GpuStreamOpenQuarantined` 时进入只读隔离态并提示用户重启应用，不再重复尝试建流。

### 5.2 多音轨硬件加速视频导出（`editor/export/`）

- `ExportPage` + `ExportStore` 在导出前读取工程摘要、设置与 `export-readiness.ts` 预检项（画布尺寸、帧率、歌词时间、输出时长、音频/背景资源），可从「去设置」打开 `ProjectSettingsDialog` 并高亮对应分组；
- `AudioMatrixGroup` + `audio-matrix-model.ts` 管理 `4 配方 × 半音升降调` 矩阵、和声/导唱混音比例及 MDX-Net 模型下载状态，提交前调用 `POST /api/v1/audio-export-plan` 预览音轨规划；
- 发起导出后，通过 `JobWatcher` 订阅 SSE 进度与抽帧缩略图（`GET /api/v1/jobs/{id}/export-preview`），实时渲染 FPS 趋势、预计剩余时间、硬件编码器与 CPU/GPU 占用仪表盘；桌面端支持单次视频渲染输出多音轨单文件或多视频到指定目录。
