# 后端整体架构与模块职责

本文档面向后端开发者，系统阐述 `backend/` 下 **19 个源码工程**与 **17 个测试工程**的分层依赖关系、核心模块职责、HTTP API 契约治理体系、工程与库持久化存储机制、环境变量配置清单以及关键子系统的实现细节。

> **相关深度文档**：
> - 会话、队列与任务状态机 → [任务队列、会话并发与状态管理](jobs-and-state.md)
> - 进程隔离与 GPU 备用池 → [Worker 进程架构与 GPU 调度交互](worker-architecture.md)
> - Skia 三层管线与 Vulkan 细节 → [Skia 渲染管线与 GPU 后端架构](render-skia-gpu-backend.md)
> - 全部 HTTP 路由与 DTO 语义 → [当前后端 HTTP API 完整规范](backend-api.md)

---

## 1. 解决方案分层与工程依赖关系

后端解决方案定义在 [`backend/MakoKaraGenerator.slnx`](../../MakoKaraGenerator.slnx)，使用 `.NET 10`（SDK 版本由 [`backend/global.json`](../../global.json) 锁定）与中央包管理（`backend/Directory.Packages.props`）。

全部 19 个源码工程严格按照**无环分层依赖（DAG）**组织，核心领域层（`Core`）与公开脚本抽象层（`Scripting.Abstractions`）保持**零第三方包引用与零工程引用**：

```mermaid
flowchart BT
    subgraph L0["L0 零依赖基础层"]
        Core["MakoKaraGenerator.Core<br/>(零包/零工程引用)"]
        ScriptAbs["Scripting.Abstractions<br/>(SDK v2 公开表面)"]
        Text["MakoKaraGenerator.Text<br/>(HarfBuzz/Ruby 排版抽象)"]
        Proc["MakoKaraGenerator.Processes<br/>(进程守卫/媒体封装)"]
        Contracts["Backend.Contracts<br/>(HTTP & Worker DTO)"]
        Mdx["Media.Mdx<br/>(ONNX/MDX-Net 推理)"]
    end

    subgraph L1["L1 领域应用与核心引擎层"]
        App["MakoKaraGenerator.Application<br/>(用例/命令执行/工作区)"]
        RenderAbs["Rendering.Abstractions<br/>(帧模型/设备契约)"]
        Media["MakoKaraGenerator.Media<br/>(FFmpeg/音频分析/媒体特征)"]
        Export["MakoKaraGenerator.Export<br/>(多通道视频导出/硬件编码)"]
        Scripting["MakoKaraGenerator.Scripting<br/>(SDK v2 执行宿主与粒子)"]
        Compiler["Scripting.Compiler<br/>(Roslyn 编译与纯度分析)"]
        RenderSkia["Rendering.Skia<br/>(Skia CPU/Vulkan 与预览端口)"]
        BackendRender["Backend.Rendering<br/>(后端预览抽象与会话)"]
    end

    subgraph L2["L2 运行时组合层"]
        RuntimeHost["Runtime.Hosting<br/>(RenderLane 池/校验/工坊试样)"]
    end

    subgraph L3["L3 宿主与进程入口层"]
        BackendHost["Backend.Hosting<br/>(会话/任务/回执/Worker 池)"]
        BackendRenderSkia["Backend.Rendering.Skia<br/>(PNG 编码桥接)"]
        Server["Backend.Server<br/>(ASP.NET Core Minimal API)"]
        Worker["Backend.Worker<br/>(独立受管隔离执行进程)"]
    end

    App --> Core
    RenderAbs --> Core
    RenderAbs --> ScriptAbs
    Media --> Core
    Media --> Proc
    Media --> RenderAbs
    Export --> Core
    Export --> Media
    Export --> Proc
    Export --> RenderAbs
    Scripting --> Core
    Scripting --> ScriptAbs
    Scripting --> RenderAbs
    Compiler --> Scripting
    RenderSkia --> Core
    RenderSkia --> Text
    RenderSkia --> RenderAbs
    BackendRender --> Core
    BackendRender --> Contracts
    BackendRender --> RenderAbs

    RuntimeHost --> Core
    RuntimeHost --> Media
    RuntimeHost --> RenderAbs
    RuntimeHost --> RenderSkia
    RuntimeHost --> Scripting

    BackendHost --> Contracts
    BackendHost --> BackendRender
    BackendHost --> App
    BackendHost --> Core
    BackendHost --> Media
    BackendHost --> Mdx
    BackendHost --> Proc
    BackendHost --> RenderAbs
    BackendHost --> RuntimeHost
    BackendHost --> Scripting
    BackendHost --> Compiler

    BackendRenderSkia --> BackendHost

    Server --> Contracts
    Server --> BackendHost
    Server --> BackendRender
    Server --> BackendRenderSkia
    Server --> RuntimeHost

    Worker --> Export
    Worker --> Proc
    Worker --> Contracts
    Worker --> BackendRender
    Worker --> RuntimeHost
    Worker --> Core
    Worker --> RenderAbs
    Worker --> RenderSkia
    Worker --> Media
    Worker --> Scripting
    Worker --> ScriptAbs
```

---

## 2. 19 个源码工程职责速查

| 工程名 | 目录 / 核心文件 | 职责边界 |
| --- | --- | --- |
| `MakoKaraGenerator.Core` | `Projects/`、`Lyrics/`、`Effects/`、`Commands/`、`Persistence/`、`StyleExpressions/`、`Media/`、`Time/`、`Validation/` | 纯内存不可变领域模型（`Project`、`LyricsDocument`、`Composition`、`LyricPresentationDefinition`、`ProjectEffects`、`PresetApplications`）、微秒时间与帧率运算、多格式歌词导入导出（ASS/TTML/Kasuga/NicoKara/ELRC/LRC/SRT/VTT/UltraStar）、MSE 样式表达式求值与 OKLCH 色彩计算、工程/模板库/脚本配置库严格 JSON 持久化 |
| `MakoKaraGenerator.Application` | `ProjectWorkspace`、`Editing/`、`EffectPackageTransfer.cs`、`ProjectWriteLeaseConflictException` | 领域编辑用例封装、工作区历史栈（`Undo`/`Redo`）、工程目录写锁、`.mkfx` 包导入导出校验与编排/样式批量编辑 |
| `MakoKaraGenerator.Text` | `ITextLayoutEngine.cs`、`ShapedLine.cs`、`GlyphPartitioner.cs`、`RubySpacingSolver.cs`、`TextElementRules.cs` | 文本整形抽象、字素/字簇分区、HarfBuzz 真实墨迹边界下的相邻长 Ruby 注音字距避让求解 |
| `MakoKaraGenerator.Processes` | `ProcessGuards`、`MediaEnvelope/` | 跨平台子进程组/JobObject/subreaper 隔离守卫、文件大小硬限制与媒体封装进程控制 |
| `MakoKaraGenerator.Scripting.Abstractions` | `V2/PureEffect.cs`、`TextFrame.cs`、`TextOutput.cs`、`VisualFrame.cs`、`GridWarp.cs`、`PerformerPalette.cs` | 面向 `.mkfx` 特效包的稳定公开 SDK v2 契约（通过 `sdk-v2-public-surface.txt` 快照守卫二进制兼容，不暴露 MSE） |
| `MakoKaraGenerator.Scripting` | `Compilation/`、`Execution/`、`Loading/`、`Particles/`、`Projection/` | SDK v2 运行时加载与求值引擎：`FrameSession`、`FrameEffectHost`（`Declare → Evaluate → 粒子求解 → EvaluateVisuals`）与工程/音频/演唱者只读投影 |
| `MakoKaraGenerator.Scripting.Compiler` | `ScriptCompiler.cs`、`ScriptV2PurityAnalyzer.*.cs` | 基于 Roslyn 的 C# 14 受控动态编译、确定性编译键缓存与纯度静态分析器（阻止可变静态状态、非法调用与阶段句柄逃逸） |
| `MakoKaraGenerator.Rendering.Abstractions` | `PreparedRenderFrame.cs`、`ProjectRuntimeEffectInputs.cs`、`ScriptBackendRequirement.cs` | 渲染管线设备中立数据结构、渲染帧与诊断模型、运行时输入指纹与设备需求判定 |
| `MakoKaraGenerator.Rendering.Skia` | `SkiaSceneGeometry.*.cs`、`SkiaRenderPipeline.*.cs`、`SkiaWipeRenderer.cs`、`Effects/`、`VulkanGpuFramePool.cs`、`DmaBufPreviewPort.cs`、`ShmPreviewPort.cs` | Skia 三层渲染实现（几何/对象计划/绘制）、CPU 与 Vulkan Ganesh 设备管理、ImageGraph 与 SkSL 着色器执行、GPU 歌词分区裁切、DMA-BUF 与 SHM 连续预览写入端口 |
| `MakoKaraGenerator.Media` | `AudioFeatureBuilder.cs`、`MediaFeatureTrackBuilder.cs`、`MediaFeatureSampler.cs`、`Audio/` | FFmpeg/FFprobe 封装、48kHz 音频节拍包络分析（`bass-pulse-rbj-v1`）、32×18 背景视频视觉特征网格构建、音频波形峰值准备与 Rubber Band 探测 |
| `MakoKaraGenerator.Media.Mdx` | `MdxSeparator.cs`、`MdxSpectrogram.cs`、`MdxModelDefinition.cs`、`GpuDeviceSelection.cs` | 基于 ONNX Runtime（DirectML / WebGPU EP / CoreML / CPU 回退）的 MDX-Net 两阶段人声/和声分离引擎 |
| `MakoKaraGenerator.Export` | `VideoExporter.cs`、`FfmpegMediaEncoder.cs`、`EncoderAvailability.cs`、`AlphaFrameConverter.cs`、`ExportHardwareMonitor.cs` | 多通道并行视频导出管线、按 MP4 / WebM / MOV 预设生成编码参数，分别探测 H.264 / HEVC 硬件编码器，透明 VP9、Animation 和 ProRes 4444 共用 Alpha 反预乘 SIMD 转换与实时导出抽帧/硬件占用监控 |
| `MakoKaraGenerator.Runtime.Hosting` | `ProjectRenderSession.cs`、`ProjectRenderSessionFactory.cs`、`RuntimeGpuPreparation.cs`、`RuntimeFrameValidator.cs`、`Authoring/` | 组合 `Core` + `Media` + `Scripting` + `Rendering.Skia`：管理 `RenderLane` 并发渲染通道、预热 Vulkan 设备、300/600 帧正式验证与样式库 5 秒日文注音工坊试样场景 |
| `MakoKaraGenerator.Backend.Contracts` | `BackendContracts.cs`、`GpuPreviewStreamContracts.cs`、`GpuWorkerWarmupContract.cs`、`*WorkerContract.cs` | 全部公开 HTTP DTO（请求/响应/错误/108 种具名命令）以及 Host ↔ Worker 私有帧协议契约 |
| `MakoKaraGenerator.Backend.Rendering` | 预览会话状态、帧句柄、诊断模型 | 与具体图形库解耦的后端静态预览会话与检查抽象 |
| `MakoKaraGenerator.Backend.Rendering.Skia` | `SkiaBackendPreviewPngEncoder` | 静态预览帧 PNG 编码器实现 |
| `MakoKaraGenerator.Backend.Hosting` | `ProjectSessionRegistry.*.cs`、`ProjectSession.*.cs`、`ClientRegistry`、`ClientRequestReceiptStore`、`BackendTaskScheduler`、`GpuWorkerPool`、`Authoring/`、`TemplateLibrary/`、`Audio/` | 后端核心业务宿主：客户端认证与回收、幂等回执、单写者工程会话、异步任务账本与调度、资源/波形/媒体特征存储、模板库与作者工作流、多音轨音频编排以及全部 Worker 进程代理与 GPU 备用池 |
| `MakoKaraGenerator.Backend.Server` | `Program.cs`、`LoopbackSecurity.cs`、`ServerEndpoints.*.cs`、`PreviewBackendService.*.cs`、`*WorkerConfiguration.cs` | ASP.NET Core Minimal API 可执行进程：Kestrel 限额配置、Loopback/Host/Origin 安全门禁、启动时各 Worker 能力探测、30+ 组端点映射与优雅停机排水 |
| `MakoKaraGenerator.Backend.Worker` | `Program.cs`、`StaticRenderSession.cs`、`PackageRenderSession.cs`、`GpuStreamSession.cs`、`StaticExportTask.cs`、`AudioPreparationTask.cs` 等 | 独立受管执行进程：承接音频准备、字体检查、场景测量、静态预览、连续 GPU/SHM 预览流、正式验证、视频导出与离线音频分析 |

> 后端还包含 `backend/src/Shared/OklchMath.cs`（跨工程共享的 OKLCH 色彩数学实现），以及 `backend/tests/` 下 17 个测试与测试辅助工程（覆盖单元、渲染像素、Worker 协议、HTTP 传输集成测试与 `Fixtures/ScriptEffectsV2` 回归包）。

---

## 3. HTTP API 架构与合同治理体系

### 3.1 `Backend.Server` 请求处理链路

1. **监听与安全门禁（`LoopbackSecurity.cs` + `Program.cs`）**：
   - 默认仅绑定 `http://127.0.0.1:0`（随机可用端口），启动就绪后向 stdout 输出 `BACKEND_READY <地址> <hostInstanceId>`。
   - Kestrel 限制最大并发连接 `64`、请求头总大小 `16 KiB`、请求头超时 `15s`；默认禁用请求体上限（或跟随 `MAKO_BACKEND_MAX_ASSET_BYTES`）。
   - 全局校验 Loopback 来源、Host authority、Origin 白名单与 CORS 预检；屏蔽 query string 日志以防止敏感信息泄露。
2. **端点模块化组织（`ServerEndpoints.*.cs`）**：
   - `ServerEndpoints.cs` 统一注册 `/api/v1` 下的 116 条路由与 `/internal/gpu-preview-streams/*` 两条桌面私有路由，`ServerEndpoints` 共 **31 个文件**（含主文件 `ServerEndpoints.cs` 与 30 个按领域拆分的 partial 文件，如 `ServerEndpoints.ReadModels.cs`、`ServerEndpoints.Style.cs`、`ServerEndpoints.GpuStream.cs`、`ServerEndpoints.Export.cs`、`ServerEndpoints.Author.cs`、`ServerEndpoints.TemplateLibrary.cs` 等）。
   - JSON 序列化统一配置为 `CamelCase`、忽略 `null`（明确 required-null 字段除外）、枚举输出 `camelCase` 字符串；严格请求 DTO 启用未知字段拒绝。
3. **优雅停机排水（`ServerShutdown.cs` + `Program.cs`）**：
   - 监听 `ApplicationStopping`（或 `MAKO_BACKEND_SHUTDOWN_STDIN=1` 时的父进程 stdin 关闭信号），立即停止接收新的 `POST/PUT/DELETE`（返回 `503 sessionClosing`），并等待已接受操作、预览流、音频准备及保存事务完成排水。

### 3.2 API 合同单一真值源与冻结流程

- **真值源目录**：`backend/web/` 包含 5 个受 SHA-256 指纹保护的冻结产物（`openapi.json`、`examples.json`、`api-index.md`、`api-contract.md`、`frontend-workflows.md`）及清单 `contract-manifest.json`。
- **反射生成与零漂移校验**：`backend/tools/backend-api-contract/` 通过 `ContractMetadata.csproj` 反射读取 `Backend.Contracts` 与 `ServerEndpoints` 元数据，由 `freeze.py --write` 生成冻结产物，`freeze.py --check` 与 `validate.py` 负责校验 CI 零漂移。
- 详细接口规范与错误码语义见 [当前后端 HTTP API 完整规范](backend-api.md)。

---

## 4. 存储、持久化与关键配置

### 4.1 工程持久化（`Core/Persistence/ProjectStore.cs` & `ProjectStore.Container.cs`）

- **双存储格式**：
  - **单文件归档（`archive`，默认）**：`.mkgproj` ZIP 容器，内置 `project.json`、`data/lyrics/<hash>.json`、受管相对路径音频/背景媒体与 `.mkfx` 效果包闭包，便于跨机搬运。
  - **目录格式（`directory`，兼容既有工程）**：展开的 `.mkgproj/` 文件夹结构。
- **严格 Schema 版本治理**：
  - 工程：`Project.CurrentSchemaVersion = 38`
  - 歌词文档：`v22`（含演唱者标注与 `PhraseEndHint`）
  - 模板库：`v11`
  - 严格采用 `JsonUnmappedMemberHandling.Disallow`，不静默忽略未知或废弃字段；旧版 Schema 明确返回兼容提示而不静默降级转换。
- **不可变内容寻址与自动保存**：
  - `ContentAddressFileStore`、`LyricRevisionStore`、`EffectPackageStorage` 以 SHA-256 固定不可变资产字节；
  - `AutoSaveStore` 与 `AutoSaveSession` 按 `AutoSaveInterval`（默认 30s）在 `StateRoot` 下写入恢复候选，供 `/api/v1/recovery-candidates` 崩溃恢复。

### 4.2 状态目录与库存储布局（`MAKO_BACKEND_STATE_ROOT`）

`Backend.Server` 将用户级持久状态收敛在 `MAKO_BACKEND_STATE_ROOT`。桌面便携版使用程序旁的 `MakoKaraGenerator.Data/profile/state`，源码启动器在仓库 `.local/` 下分配 profile。直接启动 Server 时，未配置的目录以服务程序所在目录为基准。

| 子存储组件 | 管理内容 |
| --- | --- |
| `RecentProjectStore` | 最近打开工程列表与路径授权记录 |
| `TemplateLibraryCoordinator` | 独立样式模板库（`.mktpl` 导入导出与索引修订） |
| `ScriptConfigurationLibrary` | 已安装脚本/效果组件配置库 |
| `ScriptCompiler`（`script-artifacts/`） | Roslyn 编译缓存产物（按源码 + SDK 字节 + 规则版本确定性索引） |
| `AudioModelStore` | MDX-Net ONNX 模型文件（`UVR-MDX-NET Inst HQ 3` / `UVR MDXNET KARA 2`）与校验状态 |
| `BackendMediaFeatureService` | 背景视频 32×18 视觉特征轨缓存产物 |
| `BackendJobLedger` / `ArtifactStore` / `SidecarStore` | 持久化任务账本、验证/导出/分析报告与产物存储 |

### 4.3 核心环境变量配置清单

| 环境变量 | 默认值 / 范围 | 作用 |
| --- | --- | --- |
| `MAKO_BACKEND_RESOURCE_ROOT` | `MakoKaraGenerator.Data/profile/runs/<hostId>/resources` | 上传资源暂存与 Bootstrap 凭证根目录 |
| `MAKO_BACKEND_STATE_ROOT` | `MakoKaraGenerator.Data/profile/state` | 持久化状态、自动保存、编译缓存与模型库根目录 |
| `MAKO_BACKEND_MAX_ASSET_BYTES` / `MAKO_BACKEND_MAX_ASSET_QUOTA_BYTES` | `null`（不限） | 单资源 / 单客户端上传字节上限 |
| `MAKO_BACKEND_ASSET_TTL_SECONDS` | `600` | 未引用上传资源过期时间（秒） |
| `MAKO_BACKEND_CLIENT_TOKEN_SECONDS` / `MAKO_BACKEND_CLIENT_LEASE_SECONDS` | `120` / `300` | 客户端访问令牌与租约有效期（秒） |
| `MAKO_BACKEND_MAX_EVENTS` | `256` | 每客户端 SSE 事件重放窗口大小 |
| `MAKO_BACKEND_AUTOSAVE_SECONDS` | `30` | 工程自动保存周期（秒） |
| `MAKO_BACKEND_PREVIEW_FRAME_LEASE_SECONDS` | `30`（1..300） | 静态预览帧租约有效期（秒） |
| `MAKO_BACKEND_AUDIO_PREPARATION_TIMEOUT_SECONDS` | `60`（1..120） | 音频准备 Worker 超时（秒） |
| `MAKO_BACKEND_VALIDATION_TIMEOUT_SECONDS` / `MAKO_BACKEND_ANALYSIS_TIMEOUT_SECONDS` | `60`（1..60） | 正式验证 / 音频分析超时（秒） |
| `MAKO_BACKEND_EXPORT_*` | 可选正整数 | 导出超时、最大帧数/时长/FPS/分辨率/媒体与产物大小限额 |
| `MAKO_BACKEND_FFMPEG_PATH` / `MAKO_BACKEND_FFPROBE_PATH` | 自动从部署目录或 `PATH` 发现 | FFmpeg / FFprobe 可执行文件路径 |
| `MAKO_RENDER_BACKEND` | 未设或 `cpu` / `vulkan` | 显式指定 Skia 渲染后端（绝不静默回落） |
| `MAKO_PREVIEW_TRANSPORT` | 平台自动（`dma-buf` / `shm`） | 显式指定桌面连续预览传输模式 |
| `MAKO_DESKTOP_CONSUMER_ID` / `MAKO_DESKTOP_CONSUMER_SECRET` / `MAKO_DESKTOP_MAIN_PID` | 仅桌面模式注入 | 启用 `preview.gpu-streams` 的私有 Electron 身份绑定 |
| `MAKO_BACKEND_SHUTDOWN_STDIN` | `1`（由宿主设置） | 父进程 stdin 关闭时自动触发优雅停机 |

---

## 5. 关键业务实现细节速览

- **多音轨导出与 MDX-Net 分离（`Backend.Hosting/Audio/MultitrackAudioExport.cs` & `Media.Mdx`）**：
  - 支持 `原唱`、`留和声伴奏`、`纯伴奏`、`弱导唱` 四种配方与半音升降调矩阵；
  - 两阶段推理先用 `Inst HQ 3` 分离伴奏与人声，再用 `KARA 2` 拆分主唱与和声；仅导出原唱时跳过分离直接变调；
  - 优先使用原生 Rubber Band R3 离线双遍变调，不可用时回退至 FFmpeg `rubberband` 滤镜；桌面端支持「视频画面渲染 1 次 + 多音轨/多调性混流输出多文件到目录」。
- **样式表达式（MSE）与六层静态样式解析（`Core/StyleExpressions/`）**：
  - 基于 OKLCH 色彩空间，按演唱者情境实时求值纯色、渐变色标、材质参数与阴影/辉光颜色；
  - 静态样式覆盖 `project → branch → node → clip → line → token` 6 个层级，共 54 条 wire 属性路径（49 个持久属性），未唱/已唱两态最多 4 层独立描边，支持 `GET .../resolved-style` 结合预设应用做上下文解析。
- **Roslyn 脚本编译与纯度门禁（`Scripting.Compiler`）**：
  - `ScriptCompiler` 将 `script-refs/net10.0` 中的参考程序集与 `Scripting.Abstractions` 注入编译上下文；
  - `ScriptV2PurityAnalyzer` 静态扫描调用白名单、禁止可变静态字段与跨阶段句柄逃逸，并对逐帧堆分配给出诊断告警；编译产物落盘缓存，Worker 仅按 SHA-256 身份加载已校验产物，不在运行期临时重编译。
