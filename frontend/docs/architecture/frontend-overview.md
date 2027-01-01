# 前端整体架构、模块划分与开发规范

本文档介绍 `frontend/` 子系统的整体分层架构、自动化依赖边界门禁、目录与模块职责划分、页面导航与工作区切换设计，以及 Vite 构建、同源代理、合规门禁与测试规范。

> **进阶阅读**：
> - 状态管理与后端交互协议 → [状态管理与后端接口交互规范](state-and-protocol.md)
> - 歌词/声学/预览/导出详细链路 → [核心编辑、音频声学与预览渲染链路](core-pipelines.md)

---

## 1. 严格分层架构与自动化依赖门禁

前端源码（`frontend/src/`）采用清晰的四层单向依赖架构，并由单元测试 [`frontend/test/unit/dependency-boundaries.test.ts`](../../test/unit/dependency-boundaries.test.ts) 在每次 `pnpm --dir frontend run test:unit` 与 CI 中**强制静态扫描验收**，任何越层导入都会导致测试失败：

```mermaid
flowchart TB
    subgraph UILayer["UI 应用层（允许 .tsx 与受控外部包）"]
        Editor["src/editor/<br/>主编辑器应用<br/>(React 19 + React Aria + 动态 CodeMirror)"]
        Console["src/console/<br/>W0 协议调试控制台<br/>(仅 React + UI 基础包)"]
    end

    subgraph ModelLayer["纯领域逻辑层（纯 TS，零外部包）"]
        EditorModel["src/editor/model/<br/>纯业务模型、几何、曲线、样式与时间计算"]
    end

    subgraph ClientLayer["无 UI 通信客户端层（纯 TS，零外部包）"]
        Client["src/client/<br/>MakoClient / ClientSession / HttpTransport<br/>ProjectCommandQueue / EventStream / JobWatcher"]
    end

    subgraph ProtocolLayer["契约类型层（纯 TS，零外部包）"]
        Protocol["src/protocol/<br/>与 backend/web/ 严格对齐的 DTO 与 Int64 工具"]
    end

    Editor --> EditorModel
    Editor --> Client
    Editor --> Protocol
    EditorModel --> Protocol
    Console --> Client
    Console --> Protocol
    Client --> Protocol
```

### 自动化依赖边界规则清单

| 目录 | 允许的内部相对导入 | 允许的外部包 | 特殊约束 |
| --- | --- | --- | --- |
| `src/protocol/` | 仅 `protocol/` 自身 | **无** | 禁止 `.tsx`；类型与 `backend/web/` 零漂移 |
| `src/client/` | `client/`、`protocol/` | **无** | 禁止 `.tsx`；**绝不依赖 React 或任何 UI 库** |
| `src/editor/model/` | `editor/model/`、`protocol/` | **无** | 禁止 `.tsx`；保持纯函数/纯 TypeScript，便于单测 |
| `src/editor/` | `editor/`、`client/`、`protocol/`（禁止导入 `console/`） | React、`react-aria-components` 以及按模块放行的依赖（见下） | `SourceEditor.tsx` 与 `StyleExpressionEditor.tsx` **必须动态 `import()`**，严禁静态引入以免将 CodeMirror 6 打入首屏分块 |
| `src/console/` | `console/`、`client/`、`protocol/`（禁止导入 `editor/`） | 仅基础 UI 包 | 独立调试入口 `/console.html`，与编辑器解耦 |

**按子目录精准放行的外部包白名单**：
- `editor/phonetics/`：`wanakana`、`@patdx/kuromoji`（严禁引用 `@patdx/kuromoji/dict`）
- `editor/audio/`：`fft.js`、`pitchy`、`d3-scale`、`d3-scale-chromatic`；`stretch-node.ts` 独占 `signalsmith-stretch?url`
- `editor/timeline/`：`d3-shape`、`d3-scale`、`d3-scale-chromatic`、`@use-gesture/react`
- `editor/library/SourceEditor.tsx` 与 `StyleExpressionEditor.tsx` 分别按需导入各自使用的 CodeMirror 模块。
- `editor/theme/codemirror.ts` 只使用 `@codemirror/view`、`@codemirror/language` 和 `@lezer/highlight`，只供上述两个编辑器导入。
- `editor/theme/skins/md3/scheme.ts` 独占 `@material/material-color-utilities`。

### 编辑器样式边界

默认编辑页为「歌词」与「画面」。「应用设置 → 外观 → 编辑工作区 → 启用旧版界面」由 `shell/useLegacyInterface.ts` 管理，独立存储在 `mako.legacyInterface`。只有显式开启才显示编排和外观。关闭时 `App.tsx` 更新返回路径，`PictureSelection.requestFromLegacy` 根据当前检查器的目标恢复选区。

在 **应用设置 → 外观 → 界面风格** 中即时切换。新用户默认选择 MD3 Compact，旧版的单个主题色归入 MD3。明暗模式（含跟随系统）和色彩强度由所有风格共用，各自的强调色按风格保存在本机。第一个色块可以恢复当前风格的默认色。小样、图标和时间轴会一起更新，无需重载工程。

| 风格 | 默认强调色种子 | 外观 |
| --- | --- | --- |
| MD3 Compact | 标志蓝 `#019BFE` | 圆角面板、胶囊控件与色调表面 |
| Fluent UI | 微软蓝 `#0078D4` | WinUI 3 风格的分组卡片、可固定侧栏和选中指示条 |
| Adobe 紧凑 | 钴蓝 `#057AD4` | 中性灰工作区、画面页通栏波形、紧凑属性表和横拖数值 |
| macOS | 系统蓝 `#007AFF` | 半透明侧栏、轻量分段控件、编排和外观的可浮动检查器 |
| Synth 工业 | 信号橙 `#EA4E1B` | 分类按键、可输入数值的旋钮、常驻右栏、机械播控、LCD 时间码、状态灯与暖白或暗绿波形 |
| Mako POP | 天空蓝 `#019BFE` | 贴纸页签、硬投影按键、星标开关和条纹滑轨。打轴时用黄色行号标记当前句，双色波形上按明暗模式切换粉色或黄色播放头 |

种子色是调色器的输入。不同表面、明暗模式和文字对比度要求会产生不同的颜色。工程中的歌词材质、演唱者颜色和导出画面独立于界面风格。调试控制台保留自己的样式入口。

编辑器样式集中在 [`src/editor/theme/`](../../src/editor/theme/)。业务组件使用语义类名和 React Aria 状态，按需传递进度、几何测量和工程色块。通用组件和业务模块都通过公共入口访问风格。

| 改动内容 | 文件与职责 |
| --- | --- |
| 加载与分包 | `editor.css` 和 `gallery.css` 共用 `core.css`，加载各套带作用域的风格。工作区、歌词、编排、外观、样式库和市场仍按需加载各自的 `theme/*.css` 入口。 |
| 共享布局与控件 | `layout/*.css` 负责布局和交互几何，`components/*.css` 按语义令牌绘制控件、面板与页面。调整点击命中区和虚拟列表时应核对组件计算使用的行高。 |
| [主题布局接入指南](theme-layout.md) | `skins/<id>/layout.ts` 可声明页面栏宽、底部区、检查器、快捷面板、参数排布、播控和预览状态灯。在 `skin.ts` 注册后由 `SkinProvider` 提供给共享组件。 |
| 风格差异 | `skins/<id>/tokens.css` 定义控件高度、圆角、排版、阴影和动效。按需在同目录 `style.css` 中通过 `:root[data-skin='<id>']` 限定特有样式。小样从对应的令牌读取形状。 |
| 配色 | [`skin.ts`](../../src/editor/theme/skin.ts) 注册各风格的名称、调色器和图标集。`colors.ts` 定义颜色角色及其 CSS 序列化，`scheme.ts` 生成色样。每套风格的算法、默认色与预设保存在自己的 `scheme.ts`，只有 [MD3](../../src/editor/theme/skins/md3/scheme.ts) 使用 Material HCT。 |
| 本机偏好与首帧 | `theme-store.ts` 管理 `mako.theme` 中的 `skin`、`seeds`、`mode` 和 `vivid`。`index.html` 在 React 启动前恢复风格标识和匹配版本的颜色缓存。风格 ID、默认风格、存储键与缓存版本集中在 `theme/bootstrap.ts`，Vite 在开发和构建时将它们内联到首帧脚本。添加风格时在此登记 ID，并在 `theme/skin.ts` 提供完整定义。修改既有配色输出时递增 `THEME_CACHE_VERSION`。 |
| 图标 | `icons.ts` 定义图标接口，`ui/Icon.tsx` 通过 React 上下文即时更换 SVG 坐标、路径和笔画。新增图标时在仓库根目录运行 `node frontend/scripts/gen-icons.mjs` 更新 MD3 资源，并在 `line-icons.ts` 和各风格的 `icons.ts` 中补齐线条图标。 |
| 时间轴和代码编辑器 | `timeline.ts` 注册各风格的字号、字重、圆角和可选的明暗波形配色，`timeline-palette.ts` 使用当前颜色角色生成画笔。两者随时间轴加载。`codemirror.ts` 维护两个代码编辑器的主题与语法高亮。 |

[依赖测试](../../test/unit/dependency-boundaries.test.ts)、[样式测试](../../test/unit/theme-boundaries.test.ts) 和 [偏好与首帧测试](../../test/unit/theme.test.ts) 检查风格隔离、令牌来源与切换后的恢复。开发时可访问 `/ui-gallery.html?skin=fluent&mode=light` 或 `/ui-gallery.html?skin=adobe&mode=dark&open=dialog`。样张和主程序使用同源偏好，地址参数会写入当前风格和明暗模式。

---

## 2. 目录与模块职责全景

| 目录 | 核心文件示例 | 职责说明 |
| --- | --- | --- |
| `src/protocol/` | `common.ts`、`int64.ts`、`client.ts`、`project.ts`、`editing.ts`、`style.ts`、`style-expressions.ts`、`orchestration.ts`、`preview.ts`、`gpu-preview.ts`、`render-jobs.ts`、`audio-matrix.ts`、`author*.ts`、`templates.ts` | 手写 TypeScript 协议类型与 Int64 字符串/序列工具，覆盖 116 条路由与 109 种工程命令 |
| `src/client/` | `mako-client.ts`、`session.ts`、`transport.ts`、`command-queue.ts`、`event-stream.ts`、`sse-parser.ts`、`job-watcher.ts`、`clock.ts`、`bootstrap.ts`、`observable.ts`、`retry.ts` | 完整后端通信 SDK：认证/续期/重启检测、服务端时钟同步、FIFO 命令队列、SSE 流解析与重连、异步任务监视、轻量响应式原语 |
| `src/editor/session/` | `editor-session.ts`、`project-files.ts`、`project-media.ts` | 工程级会话状态机、修订刷新与本地/桌面文件打开保存桥接 |
| `src/editor/model/` | `lyrics.ts`、`time.ts`、`timeline*.ts`、`orchestration*.ts`、`style-*.ts`、`performers.ts`、`export-readiness.ts`、`render-device.ts` | 50+ 纯 TS 领域计算与视图模型转换模块（零外部依赖） |
| `src/editor/shell/` | `AppBar.tsx`、`AppSettings.tsx`、`StatusChip.tsx`、`AboutDialog.tsx` | 顶栏导航、连接与设备状态胶囊、应用级设置与关于弹窗 |
| `src/editor/home/` | `Home.tsx`、`NewProjectDialog.tsx`、`FileCheck.tsx`、`RecoveryDialog.tsx`、`ProjectCompatibilityDialog.tsx` | 首页最近工程、新建向导即时预检、崩溃恢复与 Schema 兼容提示 |
| `src/editor/workspace/` | `Workspace.tsx`、`WorkLayout.tsx`、`StatusBar.tsx`、`layout-prefs.ts` | 歌词页主容器、三栏可调布局与布局偏好持久化 |
| `src/editor/lyrics/` | `LyricsStageCanvas.tsx`、`LinePane.tsx`、`FullTextQuickEdit.tsx`、`RubyInlinePopover.tsx`、`PerformersPopover.tsx`、`PhoneticsPopover.tsx`、`TimingCalibration.tsx`、`beat-recorder.ts` | 歌词打轴舞台、稳定编辑列表、全文快编 Diff、注音与演唱者浮层、按键延迟校准 |
| `src/editor/phonetics/` | `japanese-furigana.ts`、`japanese-furigana.worker.ts`、`dict-store.ts`、`mora-splitter.ts`、`english.ts`、`kanji-readings.ts`、`user-dictionary.ts` | 日语分词（Worker + NAIST-jdic 缓存）、Unihan 单字对齐、CMUdict 英文音节切分与自定义读音 |
| `src/editor/audio/` | `audio-controller.ts`、`buffer-playback.ts`、`stretch-node.ts`、`audio-analysis.worker.ts`、`audio-analysis-dsp.ts`、`tap-clock.ts`、`tap-feedback.ts`、`Transport.tsx` | Web Audio 播放控制、Signalsmith Stretch WASM 保调变速、后台声学分析 Worker、打轴按键音 |
| `src/editor/timeline/` | `Timeline.tsx`、`AcousticStage.tsx`、`acoustic-stage-draw.ts`、`TimelineMinimap.tsx`、`BranchContextTracks.tsx`、`TimelineToolbar.tsx` | 覆盖式声学时间轴（Peak/RMS/Mel STFT/Onset/F0）、Minimap 与可折叠多分支参考轨 |
| `src/editor/picture/` | `PicturePage.tsx`、`ObjectBrowser.tsx`、`PictureInspector.tsx`、`picture-selection.ts` | 画面页的统一选区、歌词与画面结构、属性检查器和独立模板面板的试看联动 |
| `src/editor/orchestration/` | `OrchestrationPage.tsx`、`SceneCanvas.tsx`、`StructurePane.tsx`、`LeadInViews.tsx`、`QuickLayoutDialog.tsx`、`orchestration-store.ts` | 画面结构树、所见即所得画布、片段分轨、前奏模块与布局参考 |
| `src/editor/appearance/` | `AppearancePage.tsx`、`BasicStyleTab.tsx`、`MaterialParamsTab.tsx`、`EffectParamsTab.tsx`、`ApplicationsPanel.tsx`、`appearance-store.ts` | 旧版外观页右栏三分页、画面与外观共用的模板选择器、稀疏样式/配方覆写、五层模板指派与另存为模板 |
| `src/editor/library/` | `LibraryPage.tsx`、`TemplateEditor.tsx`、`DraftDetail.tsx`、`SourceEditor.tsx`、`StyleExpressionEditor.tsx`、`SampleInspection.tsx`、`workshop-stream-controller.ts` | 独立样式库、`.mkfx` 组件库、作者草稿工坊、300 帧体检、单帧成本剖析与动态加载代码编辑器 |
| `src/editor/market/` | `MarketPage.tsx`、`MarketDiscoverView.tsx`、`MarketBrowseView.tsx`、`MarketDetailDialog.tsx`、`DeepLinkInstallDialog.tsx`、`market-store.ts` | 顶栏独立效果市场（发现/浏览/收藏/详情双视频预览）与 `makokara://` 深链安装确认 |
| `src/editor/preview/` | `PreviewPanel.tsx`、`gpu-preview-controller.ts`、`preview-controller.ts`、`render-device.ts` | `SharedPreviewProvider` 跨页保活、桌面 GPU/SHM 连续流与静态 PNG 双轨预览控制 |
| `src/editor/export/` | `ExportPage.tsx`、`AudioMatrixGroup.tsx`、`RenderJobCards.tsx`、`LyricsExportDialog.tsx`、`export-store.ts` | 视频导出准备检查、MDX-Net 多音轨调性矩阵、实时抽帧性能仪表盘与 7 格式歌词导出 |
| `src/editor/settings/` | `ProjectSettingsDialog.tsx`、`project-resources.ts` | 工程名旁的独立按钮打开居中弹窗，可调整工程名、画布、帧率、背景、音频和输出时长 |
| `src/editor/theme/` & `src/editor/ui/` | `theme-store.ts`、`skin.ts`、`layout/`、`components/`、`skins/`、`Button.tsx`、`Dialog.tsx`、`Menu.tsx`、`hooks.ts` | [编辑器样式边界](#编辑器样式边界)、内置 OFL 字体和 React Aria 基础组件库 |
| `src/console/` | `App.tsx`、`WorkflowPanel.tsx`、`EventLog.tsx`、`ExchangeLog.tsx` | 独立协议调试台（`/console.html`），直接观察 HTTP 交互与 SSE 事件流 |

---

## 3. 页面路由与工作区切换设计

前端**不引入 React Router 等第三方 URL 路由库**，而是由 [`src/editor/App.tsx`](../../src/editor/App.tsx) 与 [`src/editor/shell/AppBar.tsx`](../../src/editor/shell/AppBar.tsx) 基于显式状态机驱动 7 个顶层页面：

```ts
export type Page = 'home' | 'lyrics' | 'orchestration' | 'appearance' | 'library' | 'market' | 'export';
export type EditPage = 'lyrics' | 'orchestration' | 'appearance';
```

### 核心导航与状态保持语义

1. **有工程页面 vs 无工程应用级页面**：
   - `lyrics`、`orchestration`、`appearance`、`export` 依赖当前打开的 `EditorSession`；
   - `library`（样式库）与 `market`（效果市场）属于应用级资源，无工程时也可直接进入；当连接重置（`client.on('reset')`）导致工程会话失效时，停留在 `library`/`market` 的用户不会被强制踢回 `home`。
2. **跨页保活机制**：
   - **共享音频播放器（`useProjectAudio`）**：`AudioController` 挂载在 `App.tsx` 层级，在歌词、画面与旧版编辑页之间切换时保持播放头位置与播放状态不中断。
   - **共享连续预览流（`SharedPreviewProvider`）**：在「画面」与旧版「编排」「外观」之间切换时复用意图与预览流，实现**切换不断流**。
3. **返回栈与离开保护**：
   - `editPage` 记录进入 `export` 前的编辑页，点击「返回编辑」精准回到原页；
   - `marketReturn` 与 `libraryReturn` 分别维护从业务页跳转至独立市场或进入样式库编辑副本时的返回上下文；
   - 离开样式库或关闭未保存工程/作者草稿前，分别触发 `confirmDiscardTemplate`、`askCloseUnsaved` 与 `beforeunload` 保护。
4. **桌面 `makokara://` 深链入口**：
   - `App.tsx` 挂载时订阅 `window.makoDesktopMarket.onDeepLink` 并消费冷启动挂起链接（`consumePendingDeepLink()`），串行弹出 `DeepLinkInstallDialog` 完成来源与 `SHA-256` 校验后一键导入。

---

## 4. 构建、开发与合规门禁规范（`frontend/vite.config.ts`）

### 4.1 双入口与开发直连架构

- **双 HTML 入口**：`index.html`（主编辑器 `/`）与 `console.html`（W0 协议调试台 `/console.html`）。
- **直连 CORS 无代理**：`vite dev` 固定监听 `localhost:5173`（或 `MAKO_APP_PORT`），**刻意不配置 API 反向代理**——前端直接跨源访问 `Backend.Server`，在开发阶段即走真实的 CORS 预检、Origin 白名单与无缓冲 SSE 流。
- **开发用插件**：
  - `makoBootstrapPlugin`：仅在 `vite dev` 中读取 `.dev/backend.json`（或 `MAKO_APP_BOOTSTRAP_FILE`）并向本机受控请求提供 `/__mako/bootstrap`；
  - `makoProxyPlugin`：在开发期挂载 `/__mako/dict-proxy` 与 `/__mako/market-proxy`，直接复用桌面端 `desktop/runtime/dict-proxy.cjs` 与 `market-proxy.cjs` 处理器，保持双端一致。

### 4.2 强制合规构建门禁

1. **AGPL v3 词典资产门禁（`excludeKuromojiIpadicPlugin`）**：构建解析与 `closeBundle` 阶段严禁静态引用 `@patdx/kuromoji/dict` 或在 `dist/` 中输出任何 `ipadic` / `*.dat.gz` 文件；运行时仅由用户按需下载或导入 BSD-3-Clause `NAIST-jdic`。
2. **第三方许可证自动随包分发**：
   - `bundleThirdPartyFontLicensesPlugin` 在 `vite build` 时将 `docs/third-party/fonts/` 中的 5 个文件（4 份 OFL-1.1 许可证原文：`RobotoFlex-OFL.txt`、`NotoSansSC-OFL.txt`、`NotoSansJP-OFL.txt`、`MapleMono-OFL.txt`，以及 1 份 `README.md`）复制到 `dist/licenses/fonts/`；
   - `mako-bundle-stretch-license` 将 `signalsmith-stretch-MIT.txt` 打包至 `dist/licenses/audio/`。

### 4.3 常用开发与验证命令

```bash
# 类型检查（TypeScript 零报错）
pnpm --dir frontend run typecheck

# 全部单元测试（包含 dependency-boundaries.test.ts 与 contract.test.ts）
pnpm --dir frontend run test:unit

# 真实后端集成测试（需先构建匹配后端，串行执行）
pnpm --dir frontend run test:integration

# 生产构建（含 tsc --noEmit 与合规插件校验）
pnpm --dir frontend run build

# 浏览器开发模式（仓库根目录执行，同时拉起匹配后端与 Vite）
pnpm run dev
```
