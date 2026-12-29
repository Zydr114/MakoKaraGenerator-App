# Worker 进程架构与 GPU 调度交互

本文档说明 **MakoKaraGenerator-App** 后端为何引入独立受管 `Backend.Worker` 进程、Host 与 Worker 之间的私有帧协议与代理体系、`GpuWorkerPool` / `GpuWorkerSparePool` 预热备用池机制，以及桌面连续预览流中 **Server（Host）↔ Worker ↔ Electron Main** 的三方调度与故障隔离架构。

> **配套专项文档**：
> - Skia 三层管线、Vulkan 设备初始化与 DMA-BUF / SHM 写入端口 → [Skia 渲染管线与 GPU 后端架构](render-skia-gpu-backend.md)
> - 桌面连续预览流 v1 完整协议字段、预算与 Wire 消息 → [桌面连续预览流 v1 合同与架构](../../../docs/architecture/gpu-preview-stream-v1.md)

---

## 1. 为什么采用独立受管 Worker 架构

`Backend.Server`（ASP.NET Core 进程）将 Skia/Vulkan GPU 渲染、HarfBuzz 字体检查、音频准备、正式验证、离线节拍分析、单轨视频渲染/编码以及 `.mkfx` 动态编译程序集的运行期求值委派给独立子进程 **`MakoKaraGenerator.Backend.Worker`**：

1. **故障与内存隔离（及多音轨导出边界）**：GPU 驱动崩溃、Vulkan 设备丢失、Worker 侧媒体探测/渲染异常或作者脚本触发内存/预算越界时，仅影响单个 Worker 子进程，不会导致主 `Backend.Server` 崩溃或丢失内存中未保存的工程会话。需要注意的是，在**多音轨导出**（`Backend.Hosting/Audio/MultitrackAudioExport.cs`）中，Hosting 宿主进程会在**进程内**直接执行 MDX-Net 分离推理、混音，并优先通过 `RubberBandOffline` 在宿主进程内加载原生 Rubber Band 动态库执行变调（仅当原生动态库不可用时才回退调用外部 FFmpeg 进程的 `rubberband` 滤镜），同时直接调用外部 FFmpeg 进程进行解码、编码与最终混流，仅将无声视频渲染交给导出 Worker；因此进程隔离无法覆盖多音轨导出的整条链路。
2. **硬资源与进程树管控**：`Backend.Worker` 启动伊始即调用 `ProcessGuards.InitializeCurrentProcessGuard()` 建立独立进程组/JobObject/subreaper，并按需通过 `MAKO_BACKEND_WORKER_MEDIA_LIMIT_BYTES` 施加 OS 级文件大小限制，确保取消或超时后可整组干净回收（含 FFmpeg 子进程）。
3. **固定部署与显式设备绑定**：Worker 启动时即从环境锁定 `MAKO_RENDER_BACKEND`（`cpu` / `vulkan`）与 `MAKO_BACKEND_GPU_PREVIEW`，运行期间任何作者代码均无法篡改设备选择。

> **安全边界提示**：内部进程隔离用于稳定性、资源预算与确定性回收，**不构成针对任意恶意原生代码的 OS Sandbox**。

---

## 2. `Backend.Worker` 进程模型与协议分发

### 2.1 私有 stdin/stdout 帧协议（`Backend.Worker/Program.cs`）

Host（`WorkerProcessProxy`）与 `Backend.Worker` 之间通过标准输入输出（stdin/stdout）传输带长度前缀的 JSON 帧（`WorkerProtocol`），stderr 专用于性能遥测输出（`PerformanceTelemetry`，由 Host 侧 `WorkerTelemetryDrain` 消费）：

- **握手与关停**：`hello`（回报进程组 ID 与文件大小上限）与 `shutdown`（触发 `CancellationTokenSource`，等待所有活动操作排空后退出）。
- **并发与取消边界**：
  - Worker 维护 `active` 字典，允许至多 **2 个重叠活动槽**（1 个串行主调用 + 1 个刚发布确认的交接窗口），超限立即返回 `errorCode: "WorkerBusy"`；
  - Host 可随时发送 `cancel` 帧按 `requestId` 精准取消在途操作；
  - 帧解析或 JSON 格式损坏（`WorkerProtocolException`）视为边界不可信，回报错误后直接终止主循环。
- **内部串行闸门**：Worker 内部按职责持有独立 `SemaphoreSlim` 闸门——`renderSessionGate`、`validationGate`、`exportGate`、`analysisGate`、`preparationGate`——以及 `StaticRenderSession`、`PackageRenderSession` 与 `GpuWorkerPreparationState` 三个会话状态对象。

### 2.2 Worker 承接的全部能力类型

| 协议家族（`Backend.Contracts`） | Worker 执行器（`Backend.Worker`） | 典型用途 |
| --- | --- | --- |
| `GpuWorkerWarmupContract` | `GpuWorkerPreparationState` | Vulkan 设备预热（`gpu-worker-warmup-v1`）与设备身份证明读取（`gpu-worker-device-state-v1`） |
| `WorkerRenderBackendContract` | `RenderBackendVerificationTask` | 启动或切换设备时探活并验证 CPU / Vulkan 渲染能力 |
| `StaticRenderWorkerContract` | `StaticRenderSession` | 无包脚本场景的静态单帧渲染（`open / render / close`） |
| `PackageRenderWorkerContract` / `ProjectRuntimeInputWorkerContract` | `PackageRenderSession` / `ProjectRuntimeInput` / `WorkerScriptInputs` | 含 `.mkfx` 效果包与媒体特征的静态单帧渲染、工坊 5 秒试样渲染与检查叠加层/成本剖析 |
| `GpuStreamWorkerContract` | `PackageRenderSession` + `GpuStreamSession` | 桌面连续预览流（`gpu-stream-open-v1` / `read-v1` / `close-v1`），创建 DMA-BUF 或 SHM 三槽池并开启私有直连通道 |
| `WorkerAudioPreparationContract` | `AudioPreparationTask` | 新建/打开/恢复/替换音频时的媒体探测、单声道解码与多级波形峰值构建（六家族白名单 + BMFF/MOV 结构门禁） |
| `FontWorkerContract` | `Program.RunFontsAsync` | 枚举真实运行环境字体目录与 HarfBuzz 逐元素字体整形/回退/缺字检查 |
| `WorkerSlotWidthContract` | `SceneMeasurementWorker.MeasureSlotWidthsAsync` | [双行智能布局](../../../docs/plan/karaoke-double-smart-layout.md)按候选工程的实际槽位批量测量静态行宽，不生成像素帧 |
| `WorkerSceneMeasurementContract` | `SceneMeasurementWorker` | 编排画布与布局参考所需的真实墨迹边界、行框与字簇几何测量 |
| `WorkerValidationContract` / `RuntimeValidationWorkerContract` | `StaticValidationTask` / `RuntimeFrameValidator` | 工程导出前 600 帧正式验证与作者草稿 300 帧工坊准入体检 |
| `WorkerExportContract` | `StaticExportTask` + `VideoExporter` | 按 ExportProfile 探测 MP4、WebM、MOV 的编码与音轨能力，多通道并行渲染、回报进度并验证成片及透明通道 |
| `WorkerAnalysisContract` | `StaticAudioAnalysisTask` | 48kHz 单声道离线节拍包络分析（`bass-pulse-rbj-v1`） |
| `PackageResourceWorkerContract` | `PackageResourceTask` | 作者包图片/SVG/着色器资源的隔离合法性校验 |

---

## 3. Host ↔ Worker 代理与通信架构（`Backend.Hosting`）

在 `Backend.Server` 启动阶段（`Program.cs`），会复用单个 `startupProbeProxy` 串行完成预览、音频准备、正式验证、视频导出与音频分析等各子系统的 Worker 能力握手，并将真实可用能力写入 `GET /api/v1/capabilities` 与 `features` 列表。

运行期 Host 侧通过两类封装管理 Worker：

1. **通用多路代理 `WorkerProcessProxy`（按能力拆分 8 个 partial 文件）**：
   - `WorkerProcessProxy.cs`：进程拉起、stdin/stdout 帧收发、超时与强制终止确认（`TerminationConfirmed`）；
   - `WorkerProcessProxy.RuntimeInput.cs` & `Scripts.cs`：将工程快照、受控媒体路径/SHA-256、已编译 `.mkfx` 产物打包为固定输入（`ProjectRuntimeInput`），Worker 核对完整 SHA-256 与部署身份后方可执行，**失配直接报错，绝不临时重编译**；
   - `WorkerProcessProxy.GpuWarmup.cs` & `GpuStream.cs`：预热握手、设备探活与连续流控制命令；
   - `WorkerProcessProxy.Fonts.cs`、`Resources.cs`、`RuntimeValidation.cs`、`SceneMeasurements.cs`、`SlotWidths.cs`：字体、资源校验、运行时验证与几何测量。
2. **专用任务执行器（`WorkerBackend*Executor.cs` + `Worker*ProcessProxy.cs`）**：
   - `WorkerBackendAudioPreparationExecutor`、`WorkerBackendValidationExecutor`、`WorkerBackendExportExecutor`、`WorkerBackendAnalysisExecutor` 分别对接 `BackendTaskScheduler` 与 `BackendJob`，在每次任务前后核对固定输入身份，实时转发进度/抽帧，并在取消或超时时按宽限期（如音频准备 2s 宽限）安全终止 Worker 进程组。

---

## 4. GPU Worker 池与备用机制（`GpuWorkerPool` & `GpuWorkerSparePool`）

Vulkan 实例、`GRContext` 与程序集冷启动耗时显著，因此连续预览流在 Host 侧引入了严格的**有界预热备用池**：

```mermaid
stateDiagram-v2
    [*] --> Opening : 池空闲且无备用时触发预热
    Opening --> Spare : gpu-worker-warmup-v1 握手与 Vulkan 核验通过
    Opening --> Retiring : 预热失败/超时（指数退避 250ms -> 30s）
    Spare --> Bound : AcquireAsync 取用（绑定唯一业务流，一次性使用）
    Spare --> Retiring : 超过 30s TTL 或 ConfigurationIdentity 变更
    Bound --> Retiring : 流关闭且排空完成（绝不放回池中复用）
    Bound --> Quarantined : 消费者丢失 / 未知完成状态 / 强杀失败
    Retiring --> [*] : 确认进程终止并归还进程名额
    Quarantined --> [*] : 保留名额直至 Host 退出
```

### 核心不变量（代码级约束）

1. **进程名额硬上限（最多 2 个）**：同一 Host 下 `Opening + Spare + Bound + Retiring + Quarantined` 的 GPU Worker 总数不得超过 **2**；且配置为 `standbyOnlyWhenIdle: true`，仅在空闲时维持最多 **1** 个未绑定业务输入的 `Spare` 备用进程。
2. **一次性绑定（Single-Use）**：`Spare` Worker 一旦被 `AcquireAsync` 取用绑定业务流，用毕即退场销毁，**永不回收放回备用池**，彻底杜绝跨工程/跨客户端的显存或脚本状态残留。
3. **部署配置闭环校验（`GpuDeploymentIdentity`）**：每次 `AcquireAsync` 在 `_configurationGate` 内重新计算部署目录、`deployment.json` 与 `gpu-preview-manifest.json` 的内容哈希（`ConfigurationIdentity`）；若部署文件发生变化，立即作废旧备用进程并在取用后二次复核。
4. **设备证明复用（`VerifyDeviceAsync`）**：查询 GPU 设备信息时直接复用同配置下存活的已准备 Worker 读取 `gpu-worker-device-state-v1`，不额外拉起池外进程。
5. **CPU 连续流按需冷启动**：当请求 `api: "cpu"` 时，`GpuWorkerPool.AcquireStreamWorkerAsync` 按需冷启动轻量 CPU Worker（纳入统一 `OnDemandSlot` 回收），不占用 Vulkan 预热池。

---

## 5. 连续预览流三方调度与故障隔离

桌面端连续预览流由 **Server（控制面）**、**Worker（渲染生产面）** 与 **Electron Main（本地消费面）** 三方协同完成：

```mermaid
sequenceDiagram
    participant FE as 前端 (GpuPreviewController)
    participant Server as Backend.Server + GpuPreviewStreamRegistry
    participant Worker as Backend.Worker (GpuStreamSession)
    participant Main as Electron Main (desktop/main.cjs)

    FE->>Server: POST /api/v1/gpu-preview-streams (Bearer + Receipt)
    Server->>Worker: 1. 从 GpuWorkerPool 取用 Worker<br/>2. ProjectRuntimeInput.Open + gpu-stream-open-v1
    Worker-->>Server: 返回 ProducerEpoch / PoolGeneration / BrokerPath 或 ShmToken
    Server-->>FE: 201 GpuPreviewStreamState
    FE->>Main: IPC attach(streamId, inputGeneration, ...)
    Main->>Server: POST /internal/gpu-preview-streams/{id}/claim (X-Mako-Desktop-Secret)
    Server-->>Main: 返回一次性通道凭证与 Handshake（每 inputGeneration 仅可领取一次）
    Main->>Worker: 直连 Unix SEQPACKET (DMA-BUF) 或 Local Stream (SHM)<br/>hello + clock-ping/pong 校准
    Worker-->>Main: hello-accepted + clock-calibrated
    loop 连续播放
        FE->>Main: IPC set-playback-state (controlSeq++, mode, mediaTimeUs, rate, targetFps)
        Main->>Worker: set-playback-state
        Worker->>Worker: 渲染单帧 -> 写入三槽池 (Free -> Writing -> Ready -> ExportedAwaitRelease)
        Worker-->>Main: frame (含 DMA-BUF FD 或 SHM 槽偏移)
        Main->>FE: 共享纹理传递 (DMA-BUF) 或 MessagePort 投递帧缓冲 (SHM)
        Note over Main,FE: DMA-BUF：必须等 Electron 触发 allReferencesReleased 后再归还槽位<br/>（仅收到 Renderer drawn 不可复用）；SHM：走独立 MessagePort 确认流程
        Main->>Worker: release (归还槽位 -> Free)
    end
```

### 同 Worker 连续换代复用（`GpuStreamWorkerSession.ReplaceAsync`）

当用户编辑工程、切换行或修改样式触发 `PUT /api/v1/gpu-preview-streams/{id}/source` 时：
- 若目标 `transport` 未变且属于同一 `project`（或同为 `template` / `authorDraft` 来源），Host 无需冷启动新 Worker，而是先在原 Worker 上排空旧池（`gpu-stream-close-v1` + `ClosePackageSession`），再按增量（`OpenPreviewDeltaAsync`，可通过 `MAKO_PREVIEW_FULL_INPUT=1` 强制全量）或全量输入打开新代池，大幅降低编辑期预览延迟。

### 故障隔离（Quarantine）机制

当发生消费端崩溃、协议破坏、租约超时（默认 30s `WorkerGpuConsumerTimeout`）或终止进程失败导致租约完成状态未知时：
- **Electron Main**（`failure-isolation.cjs`）立即停止投递、切断原生通道（不伪造 `release` ACK）、通知前端展示重启提示并调用 `POST /internal/gpu-preview-streams/{id}/consumer-failed`；
- **Server / Registry**（`GpuPreviewStreamRegistry`）将该流与进程名额标记为 `Quarantined`（保留配额直至宿主退出，对外返回 `503 previewUnavailable`），既防止未归还显存/FD 引发二次崩溃，又确保应用退出排水不会被孤立流死锁。
