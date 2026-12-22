# 任务队列、会话并发与状态管理

本文档详细解析 `MakoKaraGenerator.Backend.Hosting` 中围绕**客户端生命周期、幂等回执、单写者工程会话、异步任务队列与调度、SSE 事件日志及资源租约**的核心并发控制与状态管理机制。

---

## 1. 客户端身份、租约与按需回收（`ClientLifecycle.cs`）

`ClientRegistry` 维护当前 `hostInstanceId` 下的所有已登记前端客户端（默认上限 `maxClients = 16`）：

1. **登记与恢复**：
   - 首次登记调用 `POST /api/v1/clients`（需 `Authorization: Bearer <bootstrapToken>`），签发随机 `clientId`、`accessToken`（默认 120s）与 `resumeToken`（租约默认 300s）。
   - 令牌过期后，前端凭 `bootstrapToken` + `resumeClientId` + `resumeToken` 恢复，服务端**轮换 `accessToken`**（旧值立即失效），保留同进程内的工程会话与任务上下文。
   - `POST /api/v1/clients/{id}/heartbeat` 续期当前 `accessToken` 与租约，不轮换令牌、不修改工程。
2. **休眠（Dormant）语义**：
   - 客户端租约到期后进入休眠态：保留已打开的工程会话与已接受的正式异步任务，但主动关闭并排空静态/连续预览会话以释放渲染资源；恢复后需重新建立预览。
3. **配额按需回收（`ProjectSessionRegistry.ClientReclamation.cs`）**：
   - 仅当新登记达到 `maxClients` 上限时才触发回收，尝试清理**已过租约且完全空闲**的客户端。
   - **受保护状态（禁止回收）**：有效租约、认证在途请求（含 SSE 长连接）、未关闭工程、运行或排队中的任务、未过保留期的终态任务、作者草稿保留、有效或在途回执、仍有引用的资源。
   - 回收不会静默丢弃用户工程或删除磁盘上的持久化数据。

---

## 2. Hosting 级幂等回执系统（`ClientRequestReceiptStore.cs`）

所有具备副作用的 HTTP 请求（资源上传、工程创建/命令、目录句柄、持久化/验证/导出/音频分析/作者编译任务、预览修改）共享 **Hosting 级 per-client 幂等回执存储**：

- **回执三元组**：`requestId`（1..128 字符）、`hostInstanceId`（必须匹配当前进程）、`validUntilUtc`（晚于服务端当前时间且不超过公布的 `600s` 重试窗口）。
- **判定顺序**：服务端**先查有效回执，再执行 `expectedRevision` 修订门禁**。
  - 若同 `clientId` + 同 `requestId` + 规范操作/目标/语义载荷/deadline 完全一致 → 直接重放原响应（含原 `jobId` 或原预览代次），保证网络抖动重试安全。
  - 若复用同一 `requestId` 但操作、目标、载荷或 deadline 不同 → 返回 `409 requestIdReuse`。
- **硬配额保护**：默认每客户端最多 `1024` 条有效/在途回执、单项上限 `64 KiB`、单客户端累计上限 `64 MiB`；满额拒绝新请求（`429 requestQuotaExceeded`），**绝不驱逐尚未过期的有效回执**。

---

## 3. 单写者工程会话与修订并发控制（`ProjectSession.cs`）

每个已打开的工程由 `ProjectSessionRegistry` 索引为一个 `ProjectSession` 实例，严格遵循**单写者（Single-Writer）+ 不可变快照**架构：

```mermaid
flowchart LR
    Req["HTTP 写命令 / 精确修订读请求"] --> Gate["ProjectSession.Writer<br/>(SemaphoreSlim(1, 1))"]
    Gate --> Kind{"请求类型?"}
    Kind -- "精确修订读 (ReadModelAsync)" --> ReadClosed{"IsClosed?"}
    ReadClosed -- 是 --> Read404["返回 404 sessionNotFound"]
    ReadClosed -- 否 --> ReadRev{"expectedRevision ==<br/>ProjectRevision?"}
    ReadRev -- 否 --> Read409["返回 409 revisionConflict"]
    ReadRev -- 是 --> ReadOut["投影读模型并校验预算<br/>（只读会话正常可读，不改历史）"]

    Kind -- "写命令" --> CheckMut{"MutationBlocked?<br/>(IsClosing || IsClosed || ClosePending)<br/>或 IsReadOnly?"}
    CheckMut -- 是 --> Reject["拒绝 (403/409/503)"]
    CheckMut -- 否 --> CheckRev{"expectedRevision ==<br/>ProjectRevision?"}
    CheckRev -- 否 --> Conflict409["返回 409 revisionConflict"]
    CheckRev -- 是 --> Exec["在 ProjectWorkspace 上执行领域命令<br/>生成新不可变 Project"]
    Exec --> Changed{"是否产生实质变更?"}
    Changed -- "否 (no-op)" --> NoOp["返回 200 changed=false<br/>保留 Redo / 不递增修订"]
    Changed -- "是" --> Commit["ProjectRevision++<br/>更新 Undo 栈 & IsDirty<br/>追加 ClientEventJournal"]
    Commit --> Resp["返回 200 + ProjectChangeSet"]
```

### 关键设计要点

1. **串行写者闸门（`SemaphoreSlim Writer = new(1, 1)`）**：
   - 所有工程写命令（104 种具名命令）与精确修订读模型（`GET .../lyrics/branches`、`lyrics/window`、`settings`、`style`、`orchestration` 等）共用同一个 `Writer` 闸门，避免读写撕裂或分页拼接出跨修订的脏数据。
   - **读写路径分离**：精确修订读取（`ProjectSession.ReadModels.cs`）仅检查 `IsClosed` 与 `expectedRevision`，**只读会话可正常读取**，且读取不会执行领域命令或更新历史；写命令则先检查 `MutationBlocked`（实际定义为 `IsClosing || IsClosed || ClosePending`）并单独判断 `IsReadOnly`。
   - **耗时准备外置**：需要读取大文件或调用外部 Worker 的命令（如 `lyrics.importAsset`、`composition.setBackgroundAsset`、`audio.replaceAsset`）先在 `Writer` 外部完成资源准备与 SHA-256 固定，再重新进入 `Writer` 复核修订并原子提交（若期间修订已前进，返回 `409 revisionConflict`）。
2. **不可变 `Project` 与修订号（`ProjectRevision`）**：
   - `Project` 为不可变 C# `record`，每次实质修改或 `Undo`/`Redo` 均生成新快照并单调递增 `ProjectRevision`（Int64 十进制字符串），同时输出结构化 `ProjectChangeSetDto`（标注受影响的 `areas`、`branchIds`、`lineIds`、`tokenIds` 及 `requiresFullRefresh`）。
   - `ProjectRevision` 独立于保存状态：保存任务捕获修订 `R` 并在后台写盘期间，用户可继续编辑至 `R+1`，保存完成时仅标记 `SavedRevision = R`，**绝不覆盖后续编辑或错误清除 `isDirty`**。
3. **单行与批量响应预算守卫**：
   - 写入与读取前均校验投影预算（单行分页响应 ≤ `1 MiB` UTF-8 JSON、元素 ≤ `20,000` 项；批量重切/样式补丁累计变更投影 ≤ `16 MiB`；完整回执 ≤ `64 KiB`），超限整批返回 `413 resourceTooLarge` 且工程与历史不变。

---

## 4. 异步任务账本与并发调度器

所有耗时操作——包括工程持久化（`open` / `save` / `close` / `recover`）、正式验证（`validation`）、视频导出（`export`）、离线音频分析（`analysis`）以及作者草稿编译/验证（`author-compilation` / `validation`）——统一纳入 `BackendJob` 体系管理。

### 4.1 任务状态机（`BackendJob.cs`）

```mermaid
stateDiagram-v2
    [*] --> queued : 登记入账 (202 Accepted)
    queued --> running : 获取 BackendTaskScheduler 许可
    queued --> cancelled : 排队期间收到 cancel
    queued --> unknown : 宿主异常退出恢复未完成记录
    running --> committing : 执行完成，进入原子提交阶段 (CanCancel=false)
    running --> cancelled : 执行期收到 cancel 并退出
    running --> failed : Worker 异常 / 超时 / 校验失败
    committing --> succeeded : 产物/会话/报告提交成功
    committing --> failed : 提交失败（保留原工程与原会话）
    committing --> unknown : 终态写账本失败 / 宿主异常退出恢复未完成记录
    running --> unknown : 宿主异常退出恢复未完成记录
    succeeded --> [*] : 保留期满清理
    failed --> [*] : 保留期满清理
    cancelled --> [*] : 保留期满清理
    unknown --> [*] : 保留期满清理（不可按失败自动重试）
```

- **终态 `unknown` 与重启恢复语义**：
  - **跨宿主重启恢复**：新宿主启动初始化 `BackendJobLedger` 时，会将旧宿主账本中**所有非终态记录**（包含仍在排队的 `queued`，以及 `running`、`committing`）改写为终态 `unknown`。该恢复过程仅更新磁盘账本，**不会向新宿主的 `ClientEventJournal` 追加事件**，普通 `GET /api/v1/jobs/{id}`（仅查询当前宿主内存中的 `_jobs` 活动任务）也查不到旧任务。
  - **当前宿主运行期**：当 `BackendJob.Finish` 写入终态账本失败时，活动任务同样进入终态 `unknown`（此类当前宿主的活动任务迁移会写入 `ClientEventJournal`）。
  - 无论哪种来源，进入 `unknown` 时目标工程或产物可能已经发布，客户端必须原样呈现并核对实际工程状态，**绝不能将其视作普通失败自动重试**。

- **进度单调性校验**：`ReportProgress`（渲染帧进度）与 `ReportAnalysisProgress`（48kHz 采样进度）严格校验单调递增与上限边界，防止乱序或非法进度回退；导出任务还通过 `volatile BackendExportPreviewFrame? _latestExportPreview` 提供无锁最新抽帧预览。
- **不可取消提交屏障**：进入 `EnterCommitting()` 后 `CanCancel` 立即置为 `false` 并落盘状态，避免在最终提交窗口中途撕裂工程或产物状态。
- **确定性错误码映射**：将 `RenderSessionFailureException`、`ValidationTaskException`、`ExportTaskException`、`AnalysisTaskException` 与 `WorkerProtocolException` 映射为稳定 `failureCode`，不泄漏本机路径、FFmpeg 原始参数或内部堆栈。

### 4.2 三层并发调度器（`BackendTaskScheduler.cs`）

`BackendTaskScheduler` 仅管理执行许可（`Reservation`），不复制任务状态或账本：

- **三层运行配额**：`MaxRunning`（全局）、`MaxRunningPerClient`（单客户端）、`MaxRunningPerProject`（单工程）。
- **两层排队配额**：`MaxQueued`（全局排队）、`MaxQueuedPerClient`（单客户端排队），超限立即返回 `null`（HTTP `429`）。
- **防队头阻塞唤醒**：当任意任务释放 `Reservation` 时，调度器遍历等待队列 `_queued`，跳过仍受单客户端/单工程配额阻塞的项，直接授予下一个满足全部配额条件的任务，防止单个慢客户端阻塞全局槽位。

### 4.3 任务持久化与产物存储

| 组件 | 文件 | 职责 |
| --- | --- | --- |
| `BackendJobLedger` | `BackendJobLedger.cs` | 任务状态持久化账本，确保查询与停机排水期间状态一致 |
| `BackendJobArtifactStore` | `BackendJobArtifactStore.cs` | 导出视频等大型终态产物的受控存储、Range 下载租约与过期清理 |
| `BackendJobSidecarStore` | `BackendJobSidecarStore.cs` | 任务附属报告与诊断分页存储（支持游标分页读取） |
| `BackendValidationReportStore` / `BackendAnalysisResultStore` / `BackendAuthorCompilationResultStore` | 对应 `.cs` 文件 | 分别保存验证完整报告、音频分析规范 JSON 字节与作者编译结果引用 |

---

## 5. SSE 事件日志与断线重同步（`ClientEventJournal.cs`）

- **有界重放窗口**：按客户端维护有序事件序列（默认保留最近 `256` 条，`MAKO_BACKEND_MAX_EVENTS`），每条事件携带单调递增的 `eventSeq` 与不透明 `eventCursor`（格式 `<hostInstanceId>:<clientId>:<seq>`）。
- **连接配额与保活**：全局最多 `4` 条并发 SSE 连接、每客户端最多 `2` 条；空闲约 `15s` 发送 `: heartbeat` 注释保持连接活跃（**不等同于客户端租约心跳**）。
- **重同步协议**：
  - 客户端重连时通过 `Last-Event-ID` 或 `?after=<cursor>` 续传；
  - 若游标与当前 host/client 不匹配、超前或落后于重放窗口，服务端下发 `event: resync.required` 并关闭流，客户端须重新 `GET /api/v1/clients/{id}/state`（及活动预览/任务详情）对齐权威状态后再以新游标重连；
  - 若访问令牌失效，下发 `event: client.expired` 后关闭流。
- **预览提示通道**：静态预览状态另设 `128` 条有界 advisory 队列，高负载下允许丢弃旧提示，前端始终以 `GET` 状态为准。

---

## 6. 受控资源、波形与目录句柄租约

- **`ResourceStore`（上传资产）**：流式写入受控暂存区并在计算完整 SHA-256 与字节数后才发布 `assetId`；按 `clientId` 隔离，未引用资产默认 `600s` 后由后台清理循环回收，被工程/预览/任务/草稿引用期间通过 `IDisposable` 租约锁定。
- **`WorkerResourceLeaseStore`**：跟踪传递给 Worker 进程的只读资源租约，确保任务执行期间底层文件不被回收。
- **`WaveformCache`**：复用工程创建/打开/替换音频时的同次准备结果缓存只读峰值金字塔（总预算默认 `64 MiB`，按规范身份去重），不二次解码、不提供原始 PCM 播放；预算满时不阻断工程打开，仅返回 `available: false, reason: "cacheBudgetExceeded"`。
- **`ProjectDirectoryHandles`**：将桌面/浏览器访问的文件路径限制在启动器授予的 `AllowedProjectRoots` 内，通过相对路径句柄（禁止 `.`/`..`/符号链接越界，单客户端上限 `128`）与目录写锁防止并发写冲突（`409 writeLeaseConflict`）。
