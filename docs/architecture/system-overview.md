# 系统整体架构与全局视角

本文从系统全局视角说明 **MakoKaraGenerator-App** 的整体架构设计、顶层子系统划分、桌面端/浏览器双模式运行拓扑、端到端核心数据流与任务调度流程、构建/部署架构及跨子系统协作规范。

> 各子系统内部实现请继续参阅：[后端架构文档](../../backend/docs/README.md)、[前端架构文档](../../frontend/docs/README.md)、[桌面连续预览流 v1 合同](gpu-preview-stream-v1.md) 与 [MKFX SDK v2 实现地图](mkfx-sdk-v2.md)。

---

## 1. 系统定位与技术栈总览

**MakoKaraGenerator** 是一款跨平台（Windows x64 / Linux x64）卡拉 OK 歌词动画制作与可编程字幕视频渲染应用，采用**本机前后端分离 + 受管 Worker 进程隔离 + 可选 Electron 桌面壳**架构：

| 层次 | 技术栈 | 核心职责 |
| --- | --- | --- |
| **前端编辑器（`frontend/`）** | React 19、TypeScript、Vite 8、Vitest 5、React Aria、CodeMirror 6、d3、Signalsmith Stretch（WASM）、`@patdx/kuromoji` | 歌词打轴与多语种注音、覆盖式声学时间轴、多槽位画面编排、双态样式与 MSE 表达式编辑、`.mkfx` 特效工坊、在线市场、实时预览呈现与视频导出控制台 |
| **桌面宿主（`desktop/`）** | Electron 45（锁定 `45.2.1`）、Node.js（`>=24`）、CommonJS runtime 模块 | 启动与托管本地 Web 服务与后端进程、原生文件/目录对话框、`makokara://` 深链唤起、同源词典/市场代理、DMA-BUF / SHM 连续预览帧消费与故障隔离 |
| **原生桥接（`native/`）** | C++ / N-API Addon（`gpu_preview_broker.node`、`shm_bridge.node`）、Vulkan / POSIX SHM / Win32 File Mapping | 零回读 Linux Vulkan DMA-BUF 共享纹理传递（`SOCK_SEQPACKET` + `SCM_RIGHTS`）与跨平台三槽共享内存帧读取 |
| **后端服务与宿主（`backend/`）** | .NET 10（C#）、ASP.NET Core Minimal API（Kestrel Loopback） | 工程会话单写者状态机、持久化（`.mkgproj` ZIP/目录）、客户端认证与幂等回执、SSE 事件流、异步任务调度与受管 Worker 生命周期管理 |
| **渲染、脚本与媒体引擎（`backend/`）** | SkiaSharp（CPU / Vulkan Ganesh）、HarfBuzzSharp、Roslyn（C# 14 动态编译）、FFmpeg / FFprobe、ONNX Runtime（MDX-Net）、Rubber Band | 确定性文字排版与 Ruby 字距求解、SDK v2 效果/材质/ImageGraph 求值与渲染、多通道视频硬件编码导出、两阶段人声分离与多音轨升降调 |

---

## 2. 仓库目录与核心子系统划分

```text
MakoKaraGenerator-App/
├── backend/                     # .NET 10 后端解决方案（19 个 src 工程 + 17 个 tests 工程）
│   ├── src/                     # Core / Application / Rendering / Scripting / Media / Export / Server / Worker
│   ├── tests/                   # 单元、渲染、Worker、HTTP 传输与共享测试夹具
│   ├── web/                     # 冻结 HTTP API 合同唯一真值源（openapi.json 等五件套）
│   ├── tools/                   # backend-api-contract（冻结校验）与 backend-web-host（发布启动）
│   ├── native/                  # 媒体封装与呈现原生组件（media-envelope / media-presentation）
│   └── docs/                    # 后端架构文档与完整 HTTP API 规范
├── frontend/                    # React 19 + TypeScript 前端应用
│   ├── src/protocol/            # 手写 TS 协议类型（与 backend/web/ 零漂移）
│   ├── src/client/              # 无 UI 依赖的 HTTP / SSE / 队列 / 会话基础设施
│   ├── src/editor/              # 编辑器主应用（model + 业务页面 + 音频/注音/时间轴/预览）
│   ├── src/console/             # W0 协议调试控制台（独立入口 /console.html）
│   ├── test/                    # Vitest 单元测试与真实后端集成测试
│   └── docs/                    # 前端架构文档
├── desktop/                     # Electron 45 桌面壳
│   ├── main.cjs                 # Electron 主进程总控（单实例、后端拉起、IPC、预览消费）
│   ├── runtime/                 # 路径隔离、后端托管、静态 Web 服务、深链/市场/词典代理、文件对话
│   ├── gpu-preview/             # 连续预览流消费端、Wire 校验、preload 窄桥接、故障隔离、启动诊断
│   └── splash/                  # 启动闪屏窗口
├── native/                      # 桌面连续预览原生 C++ 代码与 Skia 补丁
│   ├── gpu-preview/             # Linux Vulkan DMA-BUF 生产/代理原生库（gpu_preview_broker.node）
│   ├── shm-preview/             # 跨平台共享内存 N-API 桥接（shm_bridge.node）
│   └── skia/                    # Skia 构建脚本与 Vulkan 状态补丁
├── scripts/                     # 统一构建/运行入口（app.mjs）、双端打包（AppImage / Windows Portable）与冒烟脚本
├── tests/                       # 根级 Node 测试（启动器、构建状态、桌面宿主、打包与私密目录 ACL）
└── docs/                        # 全局架构文档、SDK v2 文档、演进计划与第三方许可声明
```

### 系统全局架构图

```mermaid
flowchart TB
    subgraph ClientTier["用户界面层（浏览器 / Electron Renderer）"]
        Editor["前端编辑器<br/>React 19 + TS (frontend/src/editor)"]
        AudioWorker["浏览器后台 Worker<br/>声学分析 / 日语分词 / 保调 WASM"]
        MakoClient["通信客户端<br/>MakoClient + ProjectCommandQueue + SSE<br/>(frontend/src/client)"]
        Editor <--> AudioWorker
        Editor --> MakoClient
    end

    subgraph DesktopTier["桌面宿主层（仅桌面模式：Electron 45 Main）"]
        MainProc["Electron Main<br/>(desktop/main.cjs)"]
        StaticWeb["本地静态 Web & 代理<br/>web-server.cjs / market-proxy / dict-proxy"]
        PreviewConsumer["连续预览消费端<br/>import-consumer (DMA-BUF)<br/>shm-consumer (SHM)"]
        NativeAddons["原生 N-API Addons<br/>gpu_preview_broker.node / shm_bridge.node"]
        MainProc --- StaticWeb
        MainProc --- PreviewConsumer
        PreviewConsumer --> NativeAddons
    end

    subgraph BackendTier["后端服务层（.NET 10 Loopback Server）"]
        Server["Backend.Server<br/>ASP.NET Core Minimal API<br/>127.0.0.1:0 + LoopbackSecurity"]
        Hosting["Backend.Hosting<br/>ProjectSessionRegistry / ClientRegistry<br/>BackendTaskScheduler / GpuWorkerPool<br/>MultitrackAudioExport (宿主内 MDX/Rubber Band + 外部 FFmpeg)"]
        CoreApp["Core + Application + Scripting.Compiler<br/>不可变 Project / Schema v43 / Roslyn 编译"]
        Server --> Hosting
        Hosting --> CoreApp
    end

    subgraph WorkerTier["受管隔离执行层（Backend.Worker 子进程）"]
        PreviewWorker["渲染 / 预览 Worker<br/>Skia (CPU/Vulkan) + HarfBuzz + SDK v2"]
        JobWorker["任务 Worker<br/>音频准备 / 正式验证 / 视频渲染导出 / 离线音频分析"]
        ExtTools["外部媒体工具<br/>FFmpeg / FFprobe"]
        JobWorker --> ExtTools
    end

    MakoClient -- "HTTP REST + SSE (Bearer + Receipt)" --> Server
    Editor -. "IPC / MessagePort<br/>(window.makoDesktopPreview)" .-> MainProc
    MainProc -- "私有控制 /internal/*<br/>(X-Mako-Desktop-Secret)" --> Server
    Hosting -- "stdin/stdout 帧协议<br/>(WorkerProcessProxy)" --> PreviewWorker
    Hosting -- "stdin/stdout 帧协议<br/>(WorkerBackend*Executor)" --> JobWorker
    PreviewWorker == "DMA-BUF (SOCK_SEQPACKET+FD)<br/>或 SHM (Pipe/Unix Socket)" ==> NativeAddons
```

> **进程隔离边界说明**：常规预览、音频准备、正式验证、离线节拍分析与单轨视频导出均交由受管 `Backend.Worker` 子进程执行；但在**多音轨导出**（`Backend.Hosting/Audio/MultitrackAudioExport.cs`）链路中，Hosting 宿主进程会在**进程内**运行 MDX-Net 分离推理、混音，并优先通过 `RubberBandOffline` 在宿主进程内加载原生 Rubber Band 动态库执行变调（仅当原生动态库不可用时才回退调用外部 FFmpeg 进程的 `rubberband` 滤镜），同时直接调用外部 FFmpeg 进程执行解码、编码与混流，仅将无声视频渲染交给导出 Worker；因此进程隔离无法覆盖多音轨导出的整条链路。

---

## 3. 运行模式与进程拓扑

系统支持两种一等运行模式，均由根脚本 `scripts/app.mjs` 统一编排，并严格收敛中间产物至 `.local/` 目录：

| 维度 | 桌面模式（`pnpm desktop` / 打包产物） | 浏览器开发与预览模式（`pnpm dev` / `pnpm start`） |
| --- | --- | --- |
| **前端承载** | Electron `BrowserWindow` 加载 `desktop/runtime/web-server.cjs` 提供的静态 `frontend/dist`（固定端口 `5180` 以保留本机 `localStorage` 偏好） | 系统浏览器访问 Vite Dev Server（`pnpm dev`，默认 `localhost:5173`）或静态服务（`pnpm start`） |
| **后端拉起** | 由 `desktop/main.cjs`（独立模式）或 `scripts/app.mjs`（launch-config 模式）通过 `desktop/runtime/backend-host.cjs` 启动发布版 `MakoKaraGenerator.Backend.Server`，注入 `MAKO_DESKTOP_CONSUMER_ID/SECRET/MAIN_PID` | 由 `scripts/app.mjs` 经 `frontend/scripts/backend-launcher.mjs` 拉起匹配版本后端，并将启动凭证写入临时 bootstrap 文件供 Vite 插件 `/__mako/bootstrap` 读取 |
| **连续预览流** | 启用 `preview.gpu-streams`：仅打包版等 standalone 启动分支（`desktop/main.cjs`）会根据 Electron 检测到的 GPU 数量在 Linux 多 GPU 环境下默认改选 `shm`；`pnpm desktop` 的 `--launch-config` 分支（`scripts/app.mjs`）不执行该检测，Linux 上未显式指定 `MAKO_PREVIEW_TRANSPORT` 时 Vulkan 流仍默认 `dma-buf`（Windows 与 CPU 流默认 `shm`）；通过 Electron Main 共享纹理/共享内存直绘至页面 | 不具备桌面 consumer 身份，服务端不宣告 `preview.gpu-streams`，前端自动使用静态预览会话（`/api/v1/preview-sessions` + PNG 帧拉取） |
| **本地文件与协议** | `desktop/runtime/project-files.cjs`、`export-files.cjs`、`market-protocol.cjs` 提供原生文件对话框、文件拖入、`makokara://` 深链安装与桌面导出目录写入 | 受限于浏览器沙箱：通过 `POST /api/v1/assets` 上传素材、受控目录句柄（`/api/v1/file-handles`）与浏览器下载交互 |
| **外部资源代理** | `web-server.cjs` 提供同源 `/__mako/dict-proxy` 与 `/__mako/market-proxy`（绕过浏览器 CORS 并由 `market-proxy.cjs` 经 Electron `net` 请求） | `frontend/vite.config.ts` 复用同一套 `dict-proxy.cjs` / `market-proxy.cjs` 中间件 |

### 安全边界设计

1. **严格 Loopback 监听**：`Backend.Server` 仅允许显式回环地址（默认 `http://127.0.0.1:0`），由 `LoopbackSecurity` 同时校验连接源、Host 头与 Origin 白名单；禁止在 URL 查询串传递任何 token。
2. **双层身份隔离**：
   - **前端 Client**：使用启动 `bootstrapToken` 向 `POST /api/v1/clients` 登记，获取短期 `accessToken`（默认 120s，心跳续期）与 `resumeToken`（租约默认 300s）。
   - **桌面 Consumer**：Electron Main 生成独立 128-bit `consumerId` 与 256-bit `consumerSecret`，通过私有环境变量传给 Server，仅用于 `/internal/gpu-preview-streams/*` 领取与故障上报，不暴露给前端 `preload` 或公开 HTTP 响应。
3. **私密目录权限**：`desktop/runtime/private-fs.cjs` 保证 `.local/`、运行目录、bootstrap 文件及共享内存目录具备当前用户独占权限（Linux `0700`/`0600`，Windows 受保护 DACL）。

---

## 4. 端到端核心数据流与任务调度流程

### 4.1 典型编辑与实时同步链路

```mermaid
sequenceDiagram
    participant UI as 前端页面 (Workspace / Appearance / Orchestration)
    participant Session as EditorSession
    participant Queue as ProjectCommandQueue (FIFO)
    participant Server as Backend.Server + ProjectSession
    participant SSE as ClientEventJournal (SSE)

    UI->>Session: 发起编辑操作（如打轴/改样式/编排）
    Session->>Queue: 入队命令（仅传命令与可选 guard）
    Note over Queue: 轮到该命令执行时才填入当前最新 expectedRevision 与新 requestId<br/>（连续入队两条命令时，第二条使用第一条执行后的最新修订）
    Queue->>Server: POST /api/v1/project-sessions/{id}/commands
    Note over Server: 1. 校验 Bearer + ClientId + HostInstanceId<br/>2. ClientRequestReceiptStore 幂等查重<br/>3. 获取 ProjectSession.Writer 单写者锁<br/>4. 校验 expectedRevision 并生成新不可变 Project
    Server-)SSE: 产生变更时先调用 PublishEvent("project.changed", …) 写入事件并生成 eventCursor
    Server-->>Queue: 200 ProjectCommandResponse (projectRevision++, changeSet, eventCursor)
    Note over Queue,SSE: 客户端实际收到 HTTP 响应与 SSE 推送的先后顺序无保证
    Queue-->>Session: 返回命令回执，按 changeSet 触发单飞读模型刷新
    SSE--)Session: 推送事件通知（其他视图/Store 感知变更）
    Session->>Server: GET .../lyrics/window?branchId=<id>&expectedRevision=N (精确修订读取)
    Server-->>Session: 返回一致性分页快照
    Session-->>UI: 更新 ObservableValue 状态，触发 React 局部重渲染
```

### 4.2 异步长任务调度流程（持久化 / 验证 / 导出 / 音频分析 / 作者编译）

1. **受控提交**：前端带幂等 `metadata`（`requestId`、`hostInstanceId`、`validUntilUtc`）发起任务 POST 请求，服务端通过 `BackendJobLedger` 登记 `queued` 状态并立即返回 `202 Accepted`（携带 `jobId`）。
2. **统一三层并发准入与调度边界**：正式验证（`validation`）、视频导出（`export`）、离线音频分析（`analysis`）、作者编译（`author-compilation`）与作者验证（`validation`）**共用同一个 `_taskScheduler`**（`BackendTaskScheduler`），共同受全局最大运行数（`MaxRunning`）、单客户端上限（`MaxRunningPerClient`）、单工程上限（`MaxRunningPerProject`）及排队上限（`MaxQueued` / `MaxQueuedPerClient`）约束，会相互占用运行与排队名额，满额返回 `429`。音频准备另有独立的 `_audioPreparationScheduler`；工程持久化（`open` / `save` / `close` / `recover`）则不走 `_taskScheduler` 调度队列。
3. **差异化执行与固定输入**：取得 `_taskScheduler` 许可后，各任务按职责走不同执行路径：
   - **正式验证、作者验证与视频导出**：将工程/草稿快照、资源文件 SHA-256 与已编译脚本产物打包为固定输入，经 `WorkerBackend*Executor` 交由受管 `Backend.Worker` 子进程执行（其中多音轨导出由 Hosting 宿主进程在进程内运行 MDX-Net 分离推理、混音及优先加载原生 Rubber Band 动态库变调，并直接调用外部 FFmpeg 执行解码、编码、混流或变调回退，仅将无声视频渲染交给导出 Worker），Worker 通过进度通道持续回传帧进度或抽帧预览；
   - **离线音频分析（`analysis`）**：仅将固定音频授权 `work.Grant`（路径、大小、SHA-256 与音频档位）交给分析 Worker（`WorkerBackendAnalysisExecutor`）执行并回传采样进度，**无需完整工程快照与脚本产物**；
   - **作者编译（`author-compilation`）**：取得许可后由 Hosting（`AuthorWorkflowCoordinator`）在**宿主进程内**直接调用 `_authorCompiler.CompileAsync()` 执行 Roslyn 编译，不委派给 `Backend.Worker`。
4. **权威状态、运行期 SSE 与重启恢复**：
   - **当前宿主活动任务**：`BackendJob` 状态按 `queued → running → committing → succeeded / failed / cancelled / unknown` 演进，运行期每次状态迁移均写入当前宿主的 `ClientEventJournal`（`job.changed` / `job.progress` / `job.terminal`，含终态写账本失败落入 `unknown` 的情形）；前端 `JobWatcher` 同时监听 SSE 与兜底轮询 `GET /api/v1/jobs/{id}`，断线或重同步时以 `GET` 为唯一权威。
   - **跨宿主重启恢复**：若旧宿主异常退出，新宿主启动时由 `BackendJobLedger` 将旧宿主账本中**所有非终态记录**（包含 `queued`、`running`、`committing`）改写为终态 `unknown`；该恢复过程**不会向新宿主的 `ClientEventJournal` 追加事件**，普通 `GET /api/v1/jobs/{id}`（仅查当前宿主活动任务）也查不到旧任务。处于 `unknown` 时工程可能已经发布，**不能按失败自动重试**。

### 4.3 双模式预览调度流程

- **桌面连续预览流（DMA-BUF / SHM）**：
  1. 前端 `GpuPreviewController`（工程预览）与 `WorkshopStreamController`（样式库试样）共享串行队列 `enqueueDesktopPreviewOperation`，保证跨页切换严格释放每客户端 1 条流的配额。
  2. 前端调用 `POST /api/v1/gpu-preview-streams`（或换代 `PUT .../source`），Server 从 `GpuWorkerPool`（Vulkan 预热备用池 / CPU 按需启动）分配 Worker，打开三槽池。
  3. Electron Main 通过 `/internal/gpu-preview-streams/{id}/claim` 领取通道信息，与 Worker 建立私有直连（Linux `SOCK_SEQPACKET` + `SCM_RIGHTS` 或跨平台 Local Stream + SHM），完成 `hello` 与 `clock-ping/pong` 校准。
  4. 播放时前端仅通过 Electron IPC 投递 `set-playback-state`，Worker 自主按目标帧率渲染并投递帧租约。DMA-BUF 路径必须等待 Electron 触发 `allReferencesReleased` 后，再由 Electron Main 向 Worker 发送 `release` 归还槽位，仅收到 Renderer 的 `drawn` 不能复用槽位；SHM 路径则走独立的确认流程（`shm-consumer.cjs` 在收到 Renderer 经 MessagePort 发回的 `drawn`/`released` 后向 Worker 发送 `release`）。发生不可恢复异常时进入双端 `Quarantine` 隔离。
- **静态预览会话（浏览器模式 / 叠加层与成本剖析）**：
  1. 前端 `PreviewController` 创建 `/api/v1/preview-sessions`，通过 `POST /api/v1/preview-sessions/{id}/frame-requests`（携带 `expectedSourceRevision`、`previewGeneration`、`requestSeq`、`timeUs`、`intent` 等字段）请求目标帧，服务端校验后返回 `202 Accepted`。
  2. 后端通过 `ProjectPreviewFrameSessionFactory` 调度 `Backend.Worker` 渲染单帧，经 `SkiaBackendPreviewPngEncoder` 编码为 PNG（及可选检查叠加层/单帧成本剖析 JSON）并受 `PreviewFrameHandleStore` 租约保护；前端等待目标帧就绪后，通过 `GET /api/v1/preview-frames/{id}/content` 拉取 PNG 展示。

### 4.4 文字场景、SDK 与主题的职责边界

排查文字显示问题时，先确认工程里有哪些文字，再区分效果能写什么、当前帧装载了什么。一个字幕节点可以在 SDK 目录中有稳定的行 ID，同时在当前帧没有可见行。

| 环节 | 负责的决定 | 回归检查 |
| --- | --- | --- |
| 工程 → 文字目录 | [TextBlockSchedule](../../backend/src/MakoKaraGenerator.Rendering.Abstractions/TextBlockSchedule.cs) 解析启用块的字段、时段、样式和参考框。[TextPresentationCatalog](../../backend/src/MakoKaraGenerator.Rendering.Abstractions/TextPresentationCatalog.cs) 固定来源与顺序，按需创建字幕单元和采样对象。增删效果不能改变来源身份。 | [同源读取、空帧和字簇](../../backend/tests/MakoKaraGenerator.Rendering.Tests/TextPresentationTests.cs) |
| 目录 → SDK 会话 | [FrameSessionFactory](../../backend/src/MakoKaraGenerator.Scripting/Execution/FrameSessionFactory.cs) 保留原始快照，先测量字幕字簇，再确定订阅和绑定。最后由 `WithLyricTypography` 把歌词排版应用到会话的几何与求值视图。 | [字簇与歌词排版](../../backend/tests/MakoKaraGenerator.Rendering.Tests/V2TypographyPackageTests.cs) |
| 效果 → 字幕 | [TextEffectTargets](../../backend/src/MakoKaraGenerator.Core/Projects/TextEffectTargets.cs) 判断导出在字幕上有无可执行输出。[静态排版](../../backend/src/MakoKaraGenerator.Scripting/Execution/FrameEffectHost.Typography.cs) 只写真实歌词。混合效果保留适用的逐帧输出。 | [SDK 能力、API 修订与输出权限](mkfx-sdk-v2.md) |
| 采样 → 绘制和缓存 | [StaticStyleProjection](../../backend/src/MakoKaraGenerator.Rendering.Abstractions/StaticStyleProjection.cs) 按在场来源更新帧基线，同源的多次装载保留各自外观。[静态帧判定](../../backend/src/MakoKaraGenerator.Runtime.Hosting/ProjectRenderSession.cs) 和绘制都用 [ApplyLines](../../backend/src/MakoKaraGenerator.Rendering.Abstractions/PresetSceneStyleProjection.cs) 解析装载样式，再判断扫字羽化是否还在变化。 | [预显、保留与倒拖像素对照](../../backend/tests/MakoKaraGenerator.Runtime.Hosting.Tests/StaticFrameWipeFeatherRegressionTests.cs) |
| 主题 → 编辑器 | [首帧脚本与运行时](../../frontend/src/editor/theme/bootstrap.ts) 共用风格 ID 和缓存版本。[主题布局](../../frontend/docs/architecture/theme-layout.md) 决定字段放在哪里，外观页按选区与工程修订管理输入草稿。 | [切换主题和参数组](../../frontend/test/unit/linked-style-panel.test.tsx) |

**大工程的内存风险**　[工程校验](../../backend/src/MakoKaraGenerator.Core/Validation/PresentationValidator.TextBlocks.cs) 按歌曲字段展开后的 UTF-16 代码单元计数。每块上限为 65,536，全部启用块合计超过 200,000 时给出 `LargeTextBlockExpansion` 警告，仍可保存、打开和导出。空帧可以跳过字幕整形。大量字幕同时显示或 SDK 读取完整目录时，仍可能一次性创建大量对象。

---

## 5. 构建、开发、测试与部署架构

### 5.1 统一构建与增量感知（`scripts/app.mjs` & `scripts/build-state.mjs`）

- **产物与运行目录隔离**：前端 Web 构建产物位于 `frontend/dist`；后端发布与本地构建中间产物存放于 `.local/`（包括 `.local/backend-dist/<timestamp>`、`.local/backend-current.json` 与发布包），严禁污染源码树或引用外部 `MAKO_BACKEND_REPO`。运行时数据与用户配置在 Linux 下默认位于 `.local/`，在 **Windows 下默认位于用户数据目录**（见 `desktop/runtime/app-paths.cjs`）。
- **增量重建**：`pnpm desktop` 启动前通过 `desktopBuildState` 校验源码输入指纹——后端或原生代码改动触发完整桌面重建（原生库 → 前端 Web → 后端发布），仅前端源码改动则只执行前端构建。
- **后端发布工具**：`backend/tools/backend-web-host/host.py publish` 负责发布匹配版本的 `Backend.Server`、`Backend.Worker`、`.NET 10` 脚本参考集（`script-refs/net10.0`）并写入 `deployment.json`；桌面构建阶段由 `scripts/desktop-build.mjs` 追加原生库哈希至 `gpu-preview-manifest.json`。

### 5.2 CI 质量门禁与双端打包

- **持续集成（`.github/workflows/ci.yml`）**：
  - 在 `ubuntu-latest` 与 `windows-latest` 上并行验证：
    - Linux 原生 `media-envelope` CTest（仅 Linux）；
    - 后端全量构建与 xUnit 测试（排除 `Category=PublishedServer` 与 `Category=RequiresVulkan`）；
    - 前端 `typecheck`、`test:unit`（含依赖边界 `dependency-boundaries.test.ts` 与合同校验 `contract.test.ts`）、`build` 以及根级启动器与桌面运行边界测试（`pnpm run test:root`）与 `backend-web-host` Python 单测；
  - **API Contract CI 仅在 `ubuntu-latest` 上运行**：执行 `freeze.py --check` 与 `validate.py`，保证冻结 HTTP 合同零漂移。
- **自动化 Nightly 与正式发版（`.github/workflows/package.yml`）**：
  - `main` 分支每次推送自动构建双端包并滚动更新 `nightly` Pre-release；
  - 正式版本通过手动 `workflow_dispatch`（`create_release: true`）生成 `vX.Y.Z` Draft Release：
    - **Linux x64**：`scripts/package-appimage.mjs` 打包为自包含 AppImage；
    - **Windows x64**：`scripts/build-windows-export-tools.ps1` + `scripts/package-windows.mjs` 打包为解压即用的自包含便携 ZIP（随附 LGPL/硬件编码 FFmpeg、Rubber Band 与原生 SHM 桥接）。

---

## 6. 跨子系统协作规范（强制架构红线）

开发任何跨层需求时，必须严格遵守以下边界（详见 [AGENTS.md](../../AGENTS.md) §2.3）：

1. **API 合同单一真值源**：
   - `backend/web/`（`openapi.json`、`examples.json`、`contract-manifest.json`、`api-index.md`、`api-contract.md`、`frontend-workflows.md`）是前后端 HTTP 契约的唯一真值源。
   - 修改 `Backend.Contracts`、端点路由、命令或 DTO 后，必须同步更新 `backend/tools/backend-api-contract/` 与 `frontend/src/protocol/`，运行 `python3 backend/tools/backend-api-contract/freeze.py --write`，并通过 `freeze.py --check`、`validate.py` 及前端 `contract.test.ts` 验收。
2. **布局与动画严格解耦**：
   - 歌曲字段保存在 `LyricPresentationDefinition.SongFields`，独立文本块保存在场景叶节点的 `TextBlock`。时段通过 `TextBlockResolver` 从主歌词显示计划、演唱时间和合成时长派生。编辑器读取偏移前的边界，预览和导出共用偏移并裁切后的半开区间。
   - Schema 43 允许按歌词 Token 覆盖字体族和字号，沿用歌词 Schema 22 与模板库 Schema 11。SDK 排版只影响渲染投影。
   - Schema 42 将整块手动外观统一存入场景节点的 `StyleOverride`。模板按节点绑定，随工程保存固定快照与包资源。`PresetStyleResolver` 按工程、真实祖先链、节点、行、片段依次解析，同一层的手动值覆盖模板声明的对应属性。字幕采用未唱态外观，MSE 使用空演唱者上下文。内容与排版编辑仅提交各层显式改动。
   - 歌词与字幕共用渲染内部的 `TextRun`，保留整形结果、字体选项、源区间、绘制单元起点和基线偏移。相同排版参数的片段一起整形，跨边界的字簇由首字符所属片段绘制一次。不同字号共用行基线。歌词沿用原有 Token 关联、注音和扫字逻辑。
   - `Stack` 按子节点顺序排列参考框。编辑器与渲染器使用同一 `SceneTreeGeometryResolver`，子项的旋转、缩放影响所占空间，播放时的可见性不影响排布。文本块内部纵向排列非空行，按各行装饰范围测量，超出参考框时整体等比缩小。文本块与歌词共用 `SceneFrame` 和帧绘制计划，默认在歌词之上、`AboveText` 之前绘制。父组和文本块自身的组效果均可捕获文字。
   - `TextPresentationCatalog` 按内容建立快照内的文字目录。歌词与节点文字共用 `TextBranch`、`TextLineContent` 和 `TextUnitContent`。每个有效文本块的非空行都进入目录，无须应用模板或声明文字输出。排版后端提供不可拆字簇边界，歌词保留原始分词与时间。
   - `TextFrameSample` 表达当前行的内容与可选演唱状态，`SceneLineSample` 记录装载和排版。两类来源共用单元几何、材质、捕获和绘制流程。SDK v2 从同一目录和场景读取绑定范围内的文字。内部行不进入工程歌词、打轴界面或可编辑场景定义。扩展方式见[统一文字场景与 MKFX 读取语义](../plan/unified-text-scene.md)。
   - 工程 Schema 40 在每个 `LyricDisplayProgram` 保存可空的 `Paragraphs`。轮换布局按演唱空档派生段界，默认停唱满 8 秒分段。段界重置槽位与预显时钟。卡拉 OK 双行默认使用 `UntilSlotReplacement`，仅延长可见区间，不延长演唱。帧采样、同帧测量和 SDK 时间线共用显示计划。
   - 编排容器与槽位（`Auto`、`SlotSequence` 等）只负责几何排布与可见性调度（`RevealMode`、`MaxVisibleLines`、`ConflictPolicy`、`RetentionPolicy`），**绝不内置入场/退场动画或透明度插值**；所有动态视觉效果统一由 SDK v2 效果组件与模板实现。
3. **严格持久化与 Schema 演化**：
   - 修改持久化数据结构或删改字段时必须递增 [`Project.CurrentSchemaVersion`](../../backend/src/MakoKaraGenerator.Core/Projects/Project.cs)，坚持 `JsonUnmappedMemberHandling.Disallow`，拒绝静默忽略非法或废弃字段。
4. **SDK v2 二进制兼容**：
   - 修改 `MakoKaraGenerator.Scripting` 投影层时，须保持 `MakoKaraGenerator.Scripting.Abstractions` 公开接口快照（`sdk-v2-public-surface.txt`）向后兼容，避免破坏既有 `.mkfx` 效果包。
5. **显式设备与传输语义（零静默降级）**：
   - `MAKO_RENDER_BACKEND=vulkan` 与 `MAKO_PREVIEW_TRANSPORT=dma-buf` 均遵循显式失败原则，硬件或平台不满足时抛出稳定错误码，绝不静默回落至 CPU 或静态 PNG。
