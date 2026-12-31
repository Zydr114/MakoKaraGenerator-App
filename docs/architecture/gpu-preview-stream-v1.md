# 桌面连续预览流 v1 合同与架构

本文记录当前代码基线（`0.123.0`）下 Electron 桌面端连续预览流（`/api/v1/gpu-preview-streams`）的协议合同、身份授权、传输协商（`dma-buf` 与 `shm`）、Worker 池与备用机制、硬预算、故障隔离及内部控制/帧生命周期。Skia 设备与渲染管线细节见 [Skia 渲染管线与 GPU 后端架构](../../backend/docs/architecture/render-skia-gpu-backend.md)，对外 HTTP 完整规范见 [backend-api.md](../../backend/docs/architecture/backend-api.md)。

## 1. 概述与传输模式

连续预览流（能力标识 `preview.gpu-streams`）专为 Electron 桌面端提供低延迟、有界三槽的连续帧输出，支持两种渲染设备（`api: "vulkan" | "cpu"`）与两种底层传输（`transport: "dma-buf" | "shm"`）：

- **Linux Vulkan + DMA-BUF**（`DmaBufPreviewPort` / [VulkanGpuFramePool.cs](../../backend/src/MakoKaraGenerator.Rendering.Skia/VulkanGpuFramePool.cs)）：同一 `VulkanSkiaRenderDevice` 上的 Skia surface 经一次同设备 GPU blit（含 BottomLeft 到 TopLeft 的 Y 翻转）进入三槽 DMA-BUF，不经过 CPU 像素回读，通过 Unix `SOCK_SEQPACKET` + `SCM_RIGHTS`（[GpuNativeChannel.cs](../../backend/src/MakoKaraGenerator.Backend.Worker/GpuNativeChannel.cs) 与原生 N-API addon `gpu_preview_broker.node`）将 FD 交付 Electron main 进程导入共享纹理。
- **跨平台 SHM**（`ShmPreviewPort` / [ShmPreviewPort.cs](../../backend/src/MakoKaraGenerator.Rendering.Skia/ShmPreviewPort.cs)）：同时支持 `vulkan` 与 `cpu` 设备，经由平台共享内存后备（Windows `Local\mkg-shm-<token>` + 当前用户 SID 独占受保护 DACL；Linux tmpfs `0600`）与本地流控通道（[LocalStreamPreviewChannel.cs](../../backend/src/MakoKaraGenerator.Backend.Worker/LocalStreamPreviewChannel.cs)，Linux 为 Unix domain socket、Windows 为命名管道 `\\.\pipe\mkg-shm-<hex>`，4 字节小端长度前缀 + 有界 JSON，严禁传递附带句柄）交付帧通知，由 Electron main 中的 [shm-consumer.cjs](../../desktop/gpu-preview/shm-consumer.cjs) 读取。

## 2. 身份、授权与私有启动绑定

一个连续预览流归属单一 `hostInstanceId`、已认证 `clientId` 与固定输入来源，所有 HTTP 可靠操作复用既有 bearer/client、receipt 幂等与修订并发语义，不接受调用方自报 owner；`streamId` 仅作标识而非凭证。

Electron main 每次启动生成随机 128-bit `consumerId`（32 位十六进制）与 256-bit `consumerSecret`（64 位十六进制），拉起自有 Server 时通过私有环境变量注入：

- `MAKO_DESKTOP_CONSUMER_ID`
- `MAKO_DESKTOP_CONSUMER_SECRET`
- `MAKO_DESKTOP_MAIN_PID`

未配置此桌面 consumer 启动身份时，Server 不公布 `preview.gpu-streams` 能力，也不启用连续预览流注册表（[PreviewBackendService.GpuStream.cs](../../backend/src/MakoKaraGenerator.Backend.Server/PreviewBackendService.GpuStream.cs)）。公开 bootstrap 仅提供非机密的 `consumerId`；`consumerSecret` 绝不进入公开 HTTP 响应、URL 或普通日志。

consumer 不是 backend client，不能修改工程或替代 owner；`preload`（[preload.cjs](../../desktop/gpu-preview/preload.cjs)）仅暴露窄范围预览控制，不接收 client token。main 对 `/internal/gpu-preview-streams/{id}/claim` 与 `/internal/gpu-preview-streams/{id}/consumer-failed` 的调用使用请求头 `X-Mako-Desktop-Secret` 认证，Server 以恒定时间比较校验密钥，并核对 `consumerId`、`hostInstanceId`、`inputGeneration` / `producerEpoch` 绑定关系。每个 `inputGeneration` 只允许领取一次；换代后新代重新领取，旧代的延迟领取请求被拒绝。

## 3. 桌面传输默认值与诊断配置

传输协商由 [desktop/runtime/preview-transport.cjs](../../desktop/runtime/preview-transport.cjs)、[PreviewTransportSelector](../../backend/src/MakoKaraGenerator.Rendering.Skia/IPreviewPort.cs) 与 [GpuStreamWorkerSession.ResolveEffectiveTransport](../../backend/src/MakoKaraGenerator.Backend.Hosting/GpuStreamWorkerSession.cs) 共同遵循**显式语义、零静默降级**原则：

- **默认选择**：
  - 独立启动时，桌面壳将平台默认值作为渲染进程的 GPU 传输提示，由后端按请求 API 选择传输。仅显式覆写时传入 `MAKO_PREVIEW_TRANSPORT`。开发模式（`--launch-config`）由启动器直接拉起后端，沿用调用方的环境。
  - **Windows**：默认选择 `shm`（适用于 `vulkan` 与 `cpu`）。
  - **Linux**：单硬件 GPU 时 `api: "vulkan"` 默认 `dma-buf`，`api: "cpu"` 固定 `shm`；若 Electron 启动阶段（`app.getGPUInfo('complete')`）枚举到多个硬件 GPU（排除软件厂商 ID `0` 与 `0x1414`），桌面启动层默认选择 `shm`，避免 Vulkan Worker 与 Chromium 选中不同物理 GPU 后 DMA-BUF 导入失败。
  - 多卡偏好通过内部变量 `MAKO_PREVIEW_TRANSPORT_PREFERENCE=shm` 传递。[PreviewTransportPolicy](../../backend/src/MakoKaraGenerator.Rendering.Abstractions/PreviewTransportPolicy.cs) 在服务端开流和 Worker 预热时统一应用该偏好，仅识别 `shm`，显式覆写优先。
- **环境变量覆写 `MAKO_PREVIEW_TRANSPORT=shm|dma-buf`**：
  - 显式值优先于自动探测；未知值立即报错。
  - 若显式指定 `dma-buf`，而请求 `api: "cpu"` 或非 Linux x64 平台，服务端明确拒绝（`422 commandNotSupported` / `PreviewTransportUnsupported` 或 `503` / `GpuPreviewUnsupportedPlatform`），**绝不静默回退至 `shm` 或静态 PNG**。
- **可用性宣告（`PreviewBackendService.GpuStreamsAvailableAsync`）**：
  - 显式 `MAKO_PREVIEW_TRANSPORT=dma-buf` 时，要求 Linux 且 GPU 后端探活成功；
  - 默认或显式 `shm` 模式下，Linux / Windows 上只要 GPU 或 CPU 任一后端可用即宣告 `preview.gpu-streams`。
- **启动诊断日志 `MAKO_PREVIEW_DIAGNOSTICS=1`**：
  - 默认关闭；开启后 [startup-log.cjs](../../desktop/gpu-preview/startup-log.cjs) 在私有运行目录的 `preview-logs/` 下写入轮换的 `preview-<timestamp>-<pid>.jsonl`（最多保留最近 8 个文件，单文件上限 2 MiB），记录图形设备选择、后端阶段耗时（`PREVIEW_DIAGNOSTIC`）及首帧等待状态（5 秒起每 15 秒采样一次直至首帧绘制完成）。

同一次换源的后端事件按 `id` 关联。排查暂停时的换源卡顿，可按下表检查最后完成的阶段。

| 观测点 | 事件及含义 |
| --- | --- |
| Host 请求 | `replace` 的 `begin → queue → capture → admission` 分别表示进入换源、取得预览服务锁、取到输入以及完成登记前检查。拒绝时查看 `code`。 |
| Host 与 Worker 通信 | `sendingUpdate → sentUpdate` 记录请求写入。`receivedReply` 表示回执 ID 匹配，后续仍要校验内容。`cancelRequested` 和 `replyIdMismatch` 分别表示触发取消和回执 ID 不匹配。 |
| Worker 热更新 | `workerUpdate` 的 `received → decoded → inputReady → prepared → committed → replied` 覆盖完整收包、解码、固定输入可用、渲染计划准备、切换和写出回执。也可能以 `cancelled` 或 `rejected` 结束。无法识别的协议包只记 `workerInput.packetInvalid` 和进程号，`id=0`。 |
| Host 完成 | `hotUpdate` 包含收发与等待总耗时。`registration` 记录最终登记，`finished` 包括失败回滚所花的时间。 |
| 桌面显示 | 主进程收到有效的 `input-updated` 后按新代次重新计时。按 `attempt` 对照 `first-frame`、`drawn` 与 `waiting`，区分帧到达和实际显示。 |

Worker 的 stderr 与协议回执走不同的管道，记录可能乱序。Host 只转发已知阶段与有界计时，按进程每秒最多接收 96 条更新标记，只保留最近 8 次请求的关联信息。缺少一条标记无法证明该步骤没有执行。各端的 `totalMs` 起点不同，包含关系的耗时不能相加。

## 4. HTTP 接口与可靠状态流转

路由注册于 [ServerEndpoints.GpuStream.cs](../../backend/src/MakoKaraGenerator.Backend.Server/ServerEndpoints.GpuStream.cs)，DTO 契约定义在 [GpuPreviewStreamContracts.cs](../../backend/src/MakoKaraGenerator.Backend.Contracts/GpuPreviewStreamContracts.cs)：

```text
POST   /api/v1/gpu-preview-streams                    -> 201 GpuPreviewStreamState
GET    /api/v1/gpu-preview-streams                    -> 200 GpuPreviewStreamListResponse
GET    /api/v1/gpu-preview-streams/{id}               -> 200 GpuPreviewStreamState
PUT    /api/v1/gpu-preview-streams/{id}/source        -> 200 GpuPreviewStreamState
PUT    /api/v1/gpu-preview-streams/{id}/size          -> 200 GpuPreviewStreamState
DELETE /api/v1/gpu-preview-streams/{id}               -> 200 GpuPreviewStreamState
POST   /internal/gpu-preview-streams/{id}/claim       -> 200 GpuPreviewWorkerClaim (main 私有)
POST   /internal/gpu-preview-streams/{id}/consumer-failed -> 200 { terminated: true, drained: false } (main 私有)
```

关键语义与字段约束：

- **输入来源二选一**：`GpuPreviewStreamCreateRequest` 与 `GpuPreviewStreamReplaceRequest` 中的 `source`（`PreviewSourceDto`）与 `templateSource`（`GpuPreviewTemplateSourceDto`，复用工坊模板试样来源）严格互斥。
- **状态与代际字段**：`GpuPreviewStreamState` 返回 `streamId`、`streamRevision`、`inputGeneration`、`registrationState`、`source`、`size`、`alphaMode`、`api`、`producerEpoch`、`poolGeneration`、`slotCount`、`allocationBytes`、`transport`（`"dma-buf" | "shm"`）、`textureAlphaMode`（固定 `"premultiplied"`）、可选 `lastAppliedControlSeq`、`failureCode`、`workerState`（`GET /{id}` 读取 Worker 实时状态时填充）及可选 `quarantined`（仅进入隔离时为 `true`）。
- **并发与换代**：`source`、`size` 与 `DELETE` 均要求精确 `expectedStreamRevision`（不匹配返回修订冲突）。`GET /api/v1/gpu-preview-streams` 与 `GET /{id}` 对未处于占线变更的流会检查 `IsWorkerAlive`，若进程意外退出则标记 `registrationState: "failed"`（`GpuWorkerExited`）并清理未打开的 SHM。工程关闭完成时（`DrainGpuProjectAsync`）服务端兜底关闭绑定该工程且未隔离的活动流。
- **同 Worker 连续换代复用**：在 `ChangeGpuStreamAsync` 中，若目标 `transport` 未变，且属于同一 `project`（非 `GraphPixelChecks`）或同为 `template` / `authorDraft` 来源，主机可通过 `GpuStreamWorkerSession.ReplaceAsync` 在现有 Worker 上先排空旧池（`CloseKind` + `ClosePackageSession`）再按新 `inputGeneration`（`OpenPreviewDeltaAsync` 或全量 `OpenRuntimeInputSessionAsync`）打开新池，避免不必要的冷启动开销；`OpenPreviewDeltaAsync` 可在 `MAKO_PREVIEW_FULL_INPUT=1` 时关闭。

## 5. Worker 池、备用机制与硬预算

### 5.1 Worker 生命周期与备用池（[GpuWorkerPool.cs](../../backend/src/MakoKaraGenerator.Backend.Hosting/GpuWorkerPool.cs)、[GpuWorkerSparePool.cs](../../backend/src/MakoKaraGenerator.Backend.Hosting/GpuWorkerSparePool.cs)）

- **Vulkan 备用池**：同一 Host 最多占用 **2 个进程名额**（包含 `Opening`、`Spare`、`Bound`、`Retiring` 与 `Quarantined` 状态），且仅在空闲时维持最多 **1 个未绑定业务输入的备用 Worker**（`standbyOnlyWhenIdle: true`）。备用 Worker 通过 [GpuWorkerWarmupContract.cs](../../backend/src/MakoKaraGenerator.Backend.Contracts/GpuWorkerWarmupContract.cs) 完成 `gpu-worker-warmup-v1` 握手、程序集加载及 `VulkanSkiaRenderDevice` 创建核验；一旦被业务取用或部署配置哈希（`ConfigurationIdentity`）变更，即失效或退出，不放回池中复用。
- **备用参数**：备用 TTL 默认 **30 秒**，失败退避从 **250 ms** 指数增长至 **30 秒**。`VerifyDeviceAsync` 复用同部署下存活的已准备 Worker 读取设备证明（`gpu-worker-device-state-v1`），不另开池外进程。
- **CPU 按需启动**：请求 `api: "cpu"` 时，[GpuWorkerPool.AcquireStreamWorkerAsync](../../backend/src/MakoKaraGenerator.Backend.Hosting/GpuWorkerPool.cs) 按需冷启动带 `RenderBackend = "cpu"`、`EnableGpuPreview = true` 的轻量 Worker，并同样受主机流配额与生命周期管理约束。

### 5.2 v1 初始硬预算

| 资源项 | 硬约束（代码常量与校验边界） |
|---|---|
| 每 client / 每 consumer 活跃流数 | 最多 **1** 条（`GpuPreviewStreamRegistry.TryReserve`） |
| 每 host 活跃流 / 预热名额 | 最多 **2** 条流 / **2** 个 GPU 进程名额 |
| 每池槽位数 | 固定 **3** 槽（`SlotCount == 3`） |
| 输出分辨率范围 | 宽 **64–2560**，高 **64–1440** |
| 单次 `Open` 分配预算上限 | 最多 **64 MiB**（`64 * 1024 * 1024` 字节） |
| 会话级保留池总预算 | `PreviewPortSessionManager` 最多 **2** 代并存池、合计不超过 **192 MiB**（实际换代先排空旧代） |
| 控制/原生包大小限制 | 单包 **1..16,384** 字节（`GpuStreamWorkerContract.MaximumBytes`），`SCM_RIGHTS` 最多 **4 个 FD** |

## 6. 内部 Worker 控制协议与原生通道

Host 与 Worker 的会话通道复用 `ProjectRuntimeInputWorkerContract.OpenKind` 打开固定输入后，再经 [GpuStreamWorkerContract.cs](../../backend/src/MakoKaraGenerator.Backend.Contracts/GpuStreamWorkerContract.cs) 调度流控制：

- `gpu-stream-open-v1`（`GpuStreamWorkerOpen`）→ `gpu-stream-open-result-v1`（`GpuStreamWorkerOpened`）：携带 `Transport`、`BackendApi`、`PixelFormat`、`StrideBytes`、`ShmToken` / `BrokerPath` / `Handshake` 与 `ExpectedMainPid`；仅在真实池分配成功后返回 `ProducerEpoch`、`PoolGeneration`、设备身份与 `ShmResourceName`。
- `gpu-stream-read-v1`（`GpuStreamWorkerRead`）→ `gpu-stream-read-result-v1`（`GpuStreamWorkerState`）：返回 Worker 权威播放与排空状态（`State`、`LastAppliedControlSeq`、`TimelineEpoch`、`TimelineResetId`、`Mode`、`EffectiveMediaTimeUs`、`FailureCode`、`Drained`、`Diagnostics`）。
- `gpu-stream-update-input-v1` → `gpu-stream-update-input-result-v1` 在同一输出池上更新输入。Worker 的标准输入专供带长度前缀的控制包使用。[OwnedMediaProcess](../../backend/src/MakoKaraGenerator.Media/OwnedMediaProcess.cs) 为文件探测和解码进程独立重定向标准输入，启动后立即关闭写端。视频 FFmpeg 还设置 `-nostdin`，ffprobe 保持原参数。
- `gpu-stream-close-v1`（`GpuStreamWorkerClose`）→ `gpu-stream-close-result-v1`（`GpuStreamWorkerClosed`）：确认停止生产并等待在途租约归还（`Drained`），随后关闭固定包会话释放设备与池。

Electron main 与 Worker 间的私有原生通道协议定义在 [GpuStreamProtocol.cs](../../backend/src/MakoKaraGenerator.Backend.Worker/GpuStreamProtocol.cs) 与 [GpuStreamSession.cs](../../backend/src/MakoKaraGenerator.Backend.Worker/GpuStreamSession.cs)，并由共享测试夹具 [GpuStreamWorkerWire.json](../../backend/tests/MakoKaraGenerator.Backend.Worker.Tests/Fixtures/GpuStreamWorkerWire.json) 冻结覆盖 `dma-buf` 与 `shm` 两种负载：

- **消息 `type` 枚举**：`hello`、`hello-accepted`、`clock-ping`、`clock-pong`、`clock-calibrated`、`set-playback-state`、`control-applied`、`input-updated`、`frame`、`release`、`read-state`、`state`、`stop`、`stopped`、`failed`。
- **连接握手与校验**：Worker 在 `openingDeadline`（30 秒）内调用 `TryAccept(ExpectedMainPid)` 验证对端 PID（Linux `SO_PEERCRED` / Windows 命名管道对端身份）并读取 `hello`；使用 `CryptographicOperations.FixedTimeEquals` 恒时比较 64 字符 `Handshake`。
- **时钟校准**：通过 `clock-ping` / `clock-pong` 建立 `workerMinusSenderNs` 与 `uncertaintyNs`，发出 `clock-calibrated`；未校准完成前拒绝进入 `playing` 模式（`WorkerGpuClockUnavailable`）。
- **播放控制与调度**：`set-playback-state` 携带严格递增 `controlSeq`、`mode`（`paused | playing`）、`mediaTimeUs`、`rate`、`targetFps`、`timelineResetId` 与 `clockSample`。Worker 至多保留一个在途渲染任务与一个最新待处理控制（可覆盖）。`timelineResetId` 变更会提升 `timelineEpoch` 并设置硬屏障 `_barrierControlSeq`，旧时间线或屏障前的迟到帧丢弃并计入 `_staleFrames`。
- **诊断与错误排空**：`frame`、`state`、`failed` 携带受限的 `GpuStreamDiagnosticSummary`（由 `GpuStreamDiagnostics` 截断为有界摘要，单条硬错误由 [GpuStreamFailure.cs](../../backend/src/MakoKaraGenerator.Backend.Worker/GpuStreamFailure.cs) 提取稳定错误码、根异常类型、抛出方法与引擎文本，严禁复制脚本原文）。帧提交前发生的确定性效果/图/材质/预算异常（`KnownRenderFailure`，含 `ImageSurfaceBudgetException`）或运行诊断错误（`WorkerRuntimeDiagnosticError`）会停止生产新帧，**继续等待已导出的在途租约完成真实 `release` 排空**，排空后发送 `failed` + `drained: true`；而未受控异常则在隔离租约后发送 `failed` + `drained: false`。

### 换源期间的控制与重试

工程预览和样式试样共用 [InputReplacement](../../frontend/src/editor/preview/input-replacement.ts)。HTTP 换源等待期间，通过原附着发送播放控制，每次只允许一个在途 IPC，并合并后续目标。暂停定位即使沿用同一重置标识也会建立屏障。旧附着的回执不能解除新附着的屏障。换源结束时先收完在途 IPC，确认生产者和池均未变化才能沿用已发控制，否则重新附着并提交最新目标。

同池换源成功后，暂停目标缺帧持续 2 秒或收到对应的丢帧通知时只补发一次。新帧到达、目标变化或流停止都会撤销等待。若仍未显示，用户可以手动重建。换源结果不明时，控制器先查询服务端流列表、核实隔离状态并回收可关闭的旧流，最多自动重建一次。桌面宿主报告 `previewDisabled` 或服务端确认已隔离时停止重试，保留编辑与保存能力。

## 7. 帧生命周期与故障隔离

### 7.1 三槽生命周期与同步

- **槽位状态**：每池固定 3 槽（`Free → Writing/Reserved → Ready → ConsumerUsing/ExportedAwaitRelease → Free`），无空槽时（`GpuPreviewNoFreeSlot`）合并不超池。
- **DMA-BUF 同步与导出**（[native/gpu-preview/README.md](../../native/gpu-preview/README.md)、[gpu-preview.h](../../native/gpu-preview/gpu-preview.h)）：Skia 完成渲染后经一次 nearest GPU blit 写入槽位，执行 `vkQueueWaitIdle` 并释放到 `GENERAL` / `VK_QUEUE_FAMILY_FOREIGN_EXT` 后标记 Ready（`sync: "queue-idle-foreign-release"`）；每次发布 fresh import，仅在 Electron 确认全引用释放后由 main 回传 `release` 包归槽。
- **SHM 同步与导出**（`ShmPreviewPort`）：写入端通过设备 `ReadPixels` 写入对应槽位内存偏移并施加内存屏障后发布（`sync: "read-pixels-memory-barrier"`），格式支持 `bgra8888` / `rgba8888`，坐标原点为 `top-left`、预乘 Alpha、sRGB。
- **租约超时**：Worker 对超过 `_leaseTimeoutNs`（默认 30 秒）未归还的已导出租约触发 `WorkerGpuConsumerTimeout`。

### 7.2 未知完成状态的隔离规则（Quarantine）

当发生消费者丢失、协议异常、未知完成状态或创建/换代回滚时进程终止失败，系统遵循严格的隔离规则而不伪造正常排空：

1. **Electron 侧隔离**（[failure-isolation.cjs](../../desktop/gpu-preview/failure-isolation.cjs) 与 [desktop/main.cjs](../../desktop/main.cjs) `isolatePreview`）：立即停止轮询与控制投递、关闭原生连接（不释放未知 import 引用、不发补偿 `release` ACK）、通知 renderer detach 并展示需重启应用的提示，并向 Server 发送 `POST /internal/gpu-preview-streams/{id}/consumer-failed` 请求强杀所属 Worker；本 Electron 进程余下寿命内禁止再次 attach 新流。
2. **Server / Registry 侧隔离**（[GpuPreviewStreamRegistry.cs](../../backend/src/MakoKaraGenerator.Backend.Hosting/GpuPreviewStreamRegistry.cs)）：`QuarantineConsumerFailure`、`Quarantine`、`QuarantineChange` 与 `QuarantineOpen` 将对应流或进程名额标为 `Quarantined`（公开 `GpuPreviewStreamState.Quarantined = true`）并保留其配额直至宿主退出；随后对该流发起的 `PUT .../source`、`PUT .../size` 或 `DELETE` 直接返回 `503 previewUnavailable`（保留隔离 `FailureCode`），既不阻塞应用退出（`DrainGpuClientAsync` 跳过已确认隔离终结的流），也不误将未知租约记作安全归槽。
3. **正常未隔离流的退出回收**：对于未进入隔离的正常流，只要代理已确认 Worker 进程终止（`TerminationConfirmed`），即便协议通道中断或 Windows 临时输入目录短暂占用，也不阻塞 `CompleteClose` / `CompleteChange` 归还配额。
