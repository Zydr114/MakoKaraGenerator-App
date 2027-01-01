# 当前后端 HTTP API

当前冻结版本为 **0.127.0／HTTP协议1／合同1.96.0**（125 个路径、141 个显式方法、812 个 schema、109 种具名工程命令）。核心持久格式为工程 Schema **43**、歌词 Schema **22**、模板库 Schema **11**。

- 合同 1.96.0 提供 `mcp.localFiles`。可编辑授权可使用独立投递目录，桌面用户还可选择现有导入目录。
- 合同 1.95.0 提供 `mcp.userRequests`。GUI 可以接受或拒绝 Agent 提出的工程切换或草稿分享请求，范围见 §31。
- 合同 1.94.0 仅当 GUI 同时授权编辑、共享库与 `allowNetwork` 时才允许访问官方市场和内置音频模型源。能力标志为 `mcp.network`，默认关闭。授权不接受自定义 URL。
- 合同 1.93.0 工程保存权限默认关闭。支持 `mcp.save` 时，GUI 可在允许编辑的基础上单独开启 `allowSave`，使用当前工程保存位置，或传入用户选定的可写 `saveTargetHandleId`。未保存工程必须先选位置。目标不向 Agent 暴露，另存到其他位置后需重新授权。
- 合同 1.92.0 在批注中增加可选的区间末帧 `endFrameIndex`，单帧和无时间的意见保持兼容。
- 合同 1.91.0 增加独立监听端口、制作轮状态、画面批注和按需快照取帧。保留旧媒体读取。
- 合同 1.90.0 增加本机免令牌模式、模板库授权与[工程审片](#32-工程审片)。桌面和浏览器 GUI 通过 `/api/v1` 管理授权，Agent 通过同一后端的独立 `/mcp` 端点连接，见 [§31](#31-本机-mcp-工程授权)。
- 合同 1.87.0 以 `lyrics.addBranch` 或导入、追加的 `configuredBranch` 目标同步创建分支和显示程序，两者共享角色、语言、时间和动画策略，使用一次历史。
- 完整路由清单与命令表见 [冻结清单](../../web/api-index.md)。
- 跨版本变更与客户端强制约束见 [执行合同](../../web/api-contract.md) 与 [前端调用速查](../../web/frontend-workflows.md)。
- 机器规范见 [openapi.json](../../web/openapi.json)。
- 演唱者表、样式表达式及 `1.72.0`/`1.73.0` 模板另存行为见 [§30](#30-演唱者和样式表达式合同1710) 与 [§24](#p3-template-workshop-api)。

> 运行能力必须以实际部署的 `GET /api/v1/capabilities`、`GET /api/v1/runtime-info`、`GET /api/v1/render-backends` 及各任务 capabilities 响应为准，不能仅由产品版本号推定；内部进程隔离不构成任意恶意脚本的 OS sandbox。

## 1. 公共传输规则

本节约定适用于 `/api/v1`。独立的 MCP 传输在单独的本机端口检查 Host 和 Origin，凭证、跨域与请求格式见 [§31](#31-本机-mcp-工程授权)。

监听只接受显式 loopback 地址，默认 `http://127.0.0.1:0`。客户端使用启动输出 `BACKEND_READY <地址> <hostInstanceId>`（或可信启动器 `WEB_BACKEND_READY`）中的实际地址。JSON 请求使用 `Content-Type: application/json`；普通响应字段为 camelCase，枚举输出 camelCase 字符串，空的可选响应字段省略（[§6.11](#611-四层静态样式读写0830) 样式字体／效果／局部值、[§13](#13-独立模板库0840) 内联前奏及 [§18](#18-ttml-与独立注音时间轴0960合同1270) `document` `branchId` 等明确 required-null 字段除外）；完整 `validation-result`／`export-result`／`analysis-result` 为登记的原始 JSON 字节，可能保留显式 `null`。**不是所有 DTO 都有 `protocolVersion`**，以各响应字段为准。日期是 ISO 8601 `DateTimeOffset`；截止时间用服务公布的 `serverTimeUtc` 计算。

下文 JSON 中的 `host-H`、`client-C`、`project-P`、`asset-A` 等均为示例身份，时间和 hash 也均为示例，不能当作实际凭证或固定 ID。客户端必须采用实际返回值。大小与帧数为 JSON 整数，布尔为 JSON 布尔。

### 1.1 认证与请求头

除了 `GET /api/v1/health/live` 和 `POST /api/v1/clients` 登记路由，所有路由（包括 capabilities、runtime-info、二进制内容读取与 SSE）都要求：

```http
Authorization: Bearer <accessToken>
X-Mako-Client-Id: <clientId>
X-Mako-Host-Instance-Id: <hostInstanceId>
```

`X-Mako-Host-Instance-Id` 对普通读取是可选的旧主机门禁；提供时必须匹配。`X-Mako-Client-Id` 必须只有一个值，裸 clientId 不授予访问权。登记使用 **bootstrap 启动凭证**，详见 §3；`accessToken` 与 `resumeToken` 不能替代 bootstrap。

连接两端、Host 及 Origin 都校验：本机连接只能使用实际监听 authority；Origin 缺省可用，提供时必须是监听 origin 或可信启动器配置的精确 origin。禁止 URL 参数 `token/access_token/accessToken/bootstrapToken/resumeToken`。响应默认 `Cache-Control: no-store`、`X-Content-Type-Options: nosniff`；允许的 Origin 返回对应 `Access-Control-Allow-Origin` 与 `Vary: Origin`，不使用通配 origin。

`OPTIONS` 预检不要求 client 凭证，但要求允许的 Origin；只允许 `GET/POST/PUT/DELETE/HEAD` 及以下请求头，成功返回 204：`Authorization, Content-Type, X-Mako-Client-Id, X-Mako-Host-Instance-Id, X-Mako-Request-Id, X-Mako-Valid-Until-Utc, X-Mako-Asset-Name, Last-Event-ID, Range, If-None-Match, If-Range`。非法 Host／Origin 返回 403，非法预检方法／头返回 400。

### 1.2 有副作用请求与回执

上传、工程创建／命令、目录句柄、持久化／正式验证／导出／音频分析／作者编译任务与预览修改共用 **Hosting 级 client 回执**，不是每工程独立去重。JSON 通常嵌套：

```json
{"metadata":{"requestId":"op-001","hostInstanceId":"host-H","validUntilUtc":"2026-12-16T10:01:00Z"}}
```

例外：工程 `commands` 的三个字段位于顶层；job `cancel` 正文直接为三个字段；二进制上传使用 `X-Mako-Request-Id`、`X-Mako-Host-Instance-Id`、`X-Mako-Valid-Until-Utc` 请求头。client 注册／heartbeat 不使用该回执。下文所有 JSON 样例中的 `metadata` 均遵循这份定义。

`requestId` 为不超过 128 字符的非空值；host 必须当前；deadline 必须晚于服务时间且不超过公布的 600 秒重试窗口。固定同 client／requestId／规范操作与语义载荷／deadline 重试返回原结果（包括原 `jobId` 或 `seek` 生成的原代次）；不同操作、目标、载荷或 deadline 复用 ID 返回 409 `requestIdReuse`。先查有效回执，再执行修订门禁。默认每 client 1024 有效／在途回执、单项 64 KiB、合计上限 64 MiB，满额拒绝新请求，不驱逐有效回执。

HTTP 断开不撤销已接受操作。202 只表示任务／帧请求已接受，必须读权威状态；不能凭一次断流重发新 `requestId` 猜测操作未执行。停止服务时拒绝新的 `POST/PUT/DELETE` 并等待已接受操作、预览及保存事务排水。

### 1.3 精度与修订

| 字段 | 当前 HTTP 类型／约束 |
|---|---|
| `projectRevision`、`expectedRevision`、`savedProjectRevision`、预览代次、`requestSeq`、`eventSeq`、诊断 `sequence` | 十进制字符串；工程修订、代次非负，帧 `requestSeq` 必须正数且当前代次严格递增；实际整型范围为 Int64 |
| 预览 `sourceRevision`/`expectedSourceRevision` | 不透明字符串；工程预览通常为十进制工程修订，G17 模板试样可为 `libraryRevision:templateRevision` 等复合身份，客户端不得按 Int64 解析 |
| 命令 `startUs`/`endUs`、歌词 `time` 端点、预览 `timeUs`、诊断 `occurrence.timeUs` | Int64 微秒的十进制字符串；预览 `timeUs` 非负，歌词命令解析有符号值后由领域用例验证合法性；未打轴歌词返回 `time:{}`，不是零时间 |
| `eventCursor`、diagnostics `cursor`、ID、SHA | 不透明字符串；不要按工程修订或本机路径解释 |
| 正式任务 `input.outputDurationUs`/`progress.timeUs`/`issues.timeUs`、导出 `derivedVideoDurationUs`/`actualVideoDurationUs`/`audioDurationUs`/`actualAudioDurationUs`、能力 `maxDurationUs`/`maxCompressedAudioDurationUs` | Int64 微秒十进制字符串，`input.sourceRevision` 也是字符串；这些新字段不改变旧 `composition`/`summary` 的 number 合同 |
| `analysisInput.sourceRevision`/`sourceDurationUs`、`analysisProgress.completedSamples`/`totalSamples`/`timeUs`、`analysisResult` 及 `summary.audioAnalysis` 的 `originUs`/`sampleCount`/`durationUs` | 十进制字符串；采样数是 48 kHz 单声道采样计数，不是渲染帧数；算法 `revision`/`contentHash` 为不透明 SHA 身份，见 §12 |
| 完整 `analysis-result` 内 `originUs`/`sampleCount`/`durationUs`/`points[].timeUs` | 保留原 Core 规范 JSON 的整数 number；当前预算内均在 JS 安全整数内，不将原文件改为字符串或重新量化 double |
| `composition.outputDurationUs`、`summary.audioDurationUs` | **当前仍为 JSON Int64 number**；超过 JS 安全整数时客户端须用保留整数的 JSON 解析或拒绝不能保真的值 |
| 演唱者读模型 `performers.revision`、`template-libraries` 列表/详情内部分整数计数与文件长度 | `performers.revision` 为 JSON Int64 number；模板库 `revision` 为小写 SHA-256 或 `"missing"` |
| 文件／帧大小、配额、canvas 尺寸、帧率分子分母、计数 | JSON 整数；读取服务公布上限，不从示例推定配置 |

工程真实变更、`undo`、`redo` 递增 `projectRevision`，no-op 不递增；修订不等于 `Workspace.Generation`、预览代次或 `eventSeq`。保存捕获某修订后继续编辑，完成只标记已保存修订，不能把随后编辑覆盖或自行清 dirty。

未知具名命令拒绝。严格标注的请求 DTO（命令、生命周期、预览、样式、编排、作者、模板库等）拒绝未知 JSON 成员；`create` 及 `composition` 未设同一严格未知字段门禁，客户端仍应只发规范字段。

### 1.4 错误与 HTTP 状态

错误正文为 `application/problem+json` 的 `BackendErrorResponse`（不是完整 RFC Problem Details 结构），尾部带可空的 `failureCode`（为空时省略）：

```json
{"code":"revisionConflict","message":"工程修订已经改变，请先读取当前状态。","field":"expectedRevision","protocolVersion":"1"}
```

`message` 供显示，不能作为程序分支；`field` 可省略，实际大小写随产生处而异。分类如下，各节列出主要领域拒绝：

| HTTP | code |
|---:|---|
| 400 | `invalidRequest`、`resourceEmpty`、`resourcePathNotAllowed`、`pathNotAllowed`、`diagnosticLimitExceeded` 等未另映射错误 |
| 401 | `unauthorizedClient`、`clientTokenExpired`、`resourceUnauthorized` |
| 403 | `readOnlySession`；Host／Origin、预检 Origin 或其他 client 身份门禁可显式返回 `unauthorizedClient`／403 |
| 404 | `resourceNotFound`、`sessionNotFound`、`jobNotFound`、`previewSessionNotFound`、`previewFrameNotFound`、`previewInspectionUnavailable`、`exportArtifactNotFound`；不存在歌词来源可为 `commandRejected`／404 |
| 409 | `hostRestarted`、`sessionConflict`、`revisionConflict`、`requestExpired`、`requestIdReuse`、`writeLeaseConflict`、`sessionClosing`、`dirtySession`、`activeJobs`、`operationNotCancellable`、`previewGenerationConflict`、`previewRequestOutOfOrder`、`diagnosticCursorExpired` |
| 410 | `resourceExpired`、`previewFrameExpired`、`exportArtifactExpired` |
| 413／415 | `resourceTooLarge`／`unsupportedMediaType` |
| 422 | `commandRejected`、`commandNotSupported`、`lyricsImportFailed`、`emptyLyrics`、`noAudioStream`、`audioPreparationFailed`、`projectLoadFailed`、`validationFailed`、`exportInputRejected`、`exportAudioUnsupported` |
| 429 | `requestQuotaExceeded`、`resourceQuotaExceeded`、`clientQuotaExceeded`、`sessionQuotaExceeded` |
| 500／503 | `internalError`、`taskExecutionFailed`／`previewUnavailable`、`taskUnavailable`；服务关闭时停止接受 `POST`/`PUT`/`DELETE` 并显式返回 `sessionClosing`／503 |

`taskExecutionFailed` 可带尾部 `failureCode`，用于受管理 Worker 的稳定程序分支；音频准备包括 `WorkerAudioPreparationTimedOut`、`WorkerAudioPreparationBudgetExceeded`、`WorkerAudioPreparationTransportFailed`、`WorkerAudioPreparationProtocolInvalid` 和 `WorkerAudioPreparationSourceChanged`（仅用于 Worker 前后复核固定输入时的实际身份完整性失败）；Host 原 `VerifyFixedAudioSource` 身份拒绝仍返回 `taskExecutionFailed` 且不新增 `failureCode`。路径、FFmpeg 原始参数、内部异常和凭证不进入 `message` 或 `failureCode`。用户取消沿 `cancelled`／`OperationCanceled` 语义，不把 deadline 写成取消。

无效二进制 Range 为 416、空 body 及 `Content-Range: bytes */<size>`，不返回 JSON 错误。304／HEAD 没有二进制响应 body。未知 HTTP 路由／方法为 404／405 `invalidRequest`。

## 2. 路由索引与能力

当前合同 **1.96.0** 共 **125 个路径、141 个显式方法**（HEAD 单计，全局 OPTIONS 不计）。完整路径、认证、请求及响应类型以 [冻结清单](../../web/api-index.md) 与 [openapi.json](../../web/openapi.json) 为唯一真值源。本文按功能列出 `/api/v1` 下的接口。

- **探针与能力**（§2）：`/api/v1/health/live`（公开，仍校验 Host/Origin）、`/api/v1/capabilities`。
- **客户端与事件**（§3～§4）：`/api/v1/clients*`（登记/恢复使用 bootstrap）、`/api/v1/events`（SSE）。
- **工程审片**（§32）包括 `/api/v1/project-sessions/{id}/collaboration` 和其下的 `/media/{artifactId}`。
- **本机 MCP 工程授权**（§31）包括 `/api/v1/mcp/status`、`/api/v1/mcp/grants`、`/api/v1/mcp/grants/{id}/pause`、`/api/v1/mcp/grants/{id}/respond` 和 `/api/v1/mcp/grants/{id}`。
- **受控上传资源**（§5）：`/api/v1/assets`、`/api/v1/assets/{id}/content`。
- **工程会话、命令与读模型**（§6、§6.12、§13、§17、§30）：`/api/v1/project-sessions*`（含 `commands`、`history`、`lyrics/*`、`settings`、`style`、`resolved-style`、`performers`、`resources`、`orchestration*`、`preset-applications*`、`waveform*`、`lyrics-export*`）、`/api/v1/lyrics-import-plans`、`/api/v1/fonts*`、`/api/v1/style-expressions/evaluate`、`/api/v1/lyrics-exports/{id}/content`。
- **目录句柄、最近工程与持久化任务**（§7～§8）：`/api/v1/file-roots*`、`/api/v1/file-handles`、`/api/v1/recent-projects*`、`/api/v1/jobs/{id}`、`/api/v1/jobs/{id}/cancel`、`/api/v1/recovery-candidates`。
- **静态预览、连续 GPU/CPU 流与设备选择**（§9、§25）：`/api/v1/runtime-info`、`/api/v1/render-backends`、`/api/v1/preview-sessions*`、`/api/v1/preview-frames/{id}/*`、`/api/v1/gpu-preview-streams*`。
- **正式验证、多音轨导出与离线音频分析**（§10～§12）：`/api/v1/validation-*`、`/api/v1/export-*`、`/api/v1/audio-models*`、`/api/v1/audio-export-plan`、`/api/v1/analysis-*`、`/api/v1/jobs/{id}/validation-*`、`/api/v1/jobs/{id}/export-*`、`/api/v1/jobs/{id}/analysis-result`。
- **模板库、包检查、传输与作者草稿/配置库**（§13、§17、§21、§24）：`/api/v1/template-libraries*`、`/api/v1/template-transfers/{id}/archive`、`/api/v1/template-preview-*`、`/api/v1/effect-packages/inspect`、`/api/v1/drafts*`、`/api/v1/profile/author-drafts*`、`/api/v1/script-configurations*`。

> 合同 1.60.0 已清理早期 12 条历史路由（5 条无 `/api/v1` 前缀兼容别名、5 条 `/api/v1/recovery-jobs*` 路由、`POST /api/v1/project-sessions/{id}/edit-previews` 与 `POST /api/v1/project-sessions/{id}/resources/package-asset`），没有 `PATCH` 接口或任意本机路径读取接口；作者草稿删除使用 `DELETE /api/v1/drafts/{id}`，最近工程移除使用 `DELETE /api/v1/recent-projects*`。

`GET /api/v1/health/live` 返回 `{"status":"live","hostInstanceId":"host-H","protocolVersion":"1"}`。`GET /api/v1/capabilities` 返回当前产品／协议、`serverTimeUtc`、允许 MIME、`features` 及各限额，并包含可空尾部对象 `audioPreparation` 与 `gpuPreview`：

```json
{
  "protocolVersion": "1",
  "hostInstanceId": "host-H",
  "productVersion": "0.127.0",
  "maxAssetBytes": null,
  "maxAssetQuotaBytes": null,
  "assetMimeTypes": ["application/octet-stream", "text/plain", "text/lrc", "text/lyrics", "application/ttml+xml", "audio/aac", "audio/flac", "audio/m4a", "audio/mp4", "audio/mpeg", "audio/ogg", "audio/wav", "audio/x-flac", "audio/x-wav"],
  "features": ["clients.register", "clients.heartbeat", "clients.state", "mcp.grants", "mcp.local", "mcp.review", "mcp.authoring", "..."],
  "serverTimeUtc": "2026-12-16T10:00:00Z",
  "maxCommandRetryWindowSeconds": 600,
  "maxCommandReceiptsPerSession": 1024,
  "clientTokenLifetimeSeconds": 120,
  "clientLeaseLifetimeSeconds": 300,
  "maxClients": 16,
  "maxSessionsPerClient": 16,
  "unreferencedAssetLifetimeSeconds": 600,
  "maxEventsPerClient": 256,
  "maxCommandReceiptsPerClient": 1024,
  "maxReceiptBytes": 65536,
  "maxReceiptBytesPerClient": 67108864,
  "maxUploadPreparations": 4,
  "maxUploadPreparationsPerClient": 2,
  "maxEventConnections": 4,
  "maxEventConnectionsPerClient": 2,
  "maxAssets": 4096,
  "audioPreparation": {
    "enabled": false,
    "disabledReason": "WorkerAudioPreparationUnavailable",
    "profile": "self-contained-native-waveform-v1",
    "families": ["wav", "mp3", "flac", "aac", "mov", "ogg"],
    "maxPayloadBytes": 4194304,
    "maxBaseBuckets": 500000,
    "baseBucketSamples": 64,
    "operationTimeoutSeconds": 60,
    "cancellationGraceSeconds": 2,
    "maxRunning": 1,
    "maxRunningPerClient": 1,
    "maxQueued": 4,
    "maxQueuedPerClient": 4
  }
}
```

- `maxAssetBytes` 与 `maxAssetQuotaBytes` 为必返字段（可为 `null`，表示未配置对应字节限额；见 §5）。
- `audioPreparation.enabled` 只有在真实准备 Worker 完成 `EngineIdentity`、profile、六家族、预算、native 工具和进程组/subreaper 握手后才为 `true`，`disabledReason` 只在禁用时出现。
- `gpuPreview` 仅在桌面连续预览流可用（`GpuStreamsAvailableAsync()` 为真）时出现，包含 `maxWidth: 2560`、`maxHeight: 1440`、`slotsPerPool: 3`、`maxAllocationBytesPerPool: 67108864`、`maxStreamsPerHost: 2`、`performanceValidated: false`。
- `preview.*`、`validation.*`、`export.*`、`analysis.*` 仅在对应 Worker 能力实际可用时进入 `features`；`validation.capabilities`、`export.capabilities` 始终公布，任务能力的 `configured-unverified` 文件存在不等同已握手。旧字段 `maxCommandReceiptsPerSession` 保留兼容，实际按 client 级回执限额管理。

## 3. 客户端登记、心跳与状态

`POST /api/v1/clients` 首次正文 `{"protocolVersion":"1"}`，`Authorization` 为 bootstrap。恢复访问令牌时仍使用 bootstrap，正文为 `{"protocolVersion":"1","resumeClientId":"client-C","resumeToken":"<resumeToken>"}`。成功返回 201：

```json
{"clientId":"client-C","hostInstanceId":"host-H","accessToken":"<accessToken>","resumeToken":"<resumeToken>","tokenExpiresAtUtc":"2026-12-16T10:02:00Z","leaseExpiresAtUtc":"2026-12-16T10:05:00Z","serverTimeUtc":"2026-12-16T10:00:00Z"}
```

凭证由服务随机生成，恢复轮换 `accessToken`，旧页凭证随即失效；同进程保留 client 身份及工程，服务重启不能用旧 client 恢复。协议不匹配返回 400，凭证错误返回 401，client 配额不足返回 429。

**配额按需回收：** HTTP 新登记达到默认 16 客户端上限时，异步登记入口才尝试回收已过租约且真正空闲的身份；未到上限不主动清理。有效租约、认证在途请求（包括 SSE／流式响应）、未关闭工程、运行／排队任务、未到保留期限的终态 job、作者草稿保留、在途或有效回执、仍有引用／读取的资源均受保护。回收期间恢复、心跳或认证临时返回 401 `unauthorizedClient`；回收成功后旧 `accessToken` 与 `resumeToken` 均返回 401，须使用 bootstrap 新登记。回收不自动关闭或 discard 工程，也不删除持久工程、ledger、报告或有效资源文件。

`POST /api/v1/clients/{id}/heartbeat` 无 JSON 正文，认证后续期 `accessToken` 及 client 租约；200 返回 `clientId,hostInstanceId,tokenExpiresAtUtc,leaseExpiresAtUtc,serverTimeUtc`，不返回新 token、不修改工程。路径 id 必须匹配认证 client，否则返回 403。

`GET /api/v1/clients/{id}/state` 无正文，返回同次权威读取捕获的工程摘要／job 摘要与游标：

```json
{"clientId":"client-C","hostInstanceId":"host-H","dormant":false,"leaseExpiresAtUtc":"2026-12-16T10:05:00Z","eventCursor":"host-H:client-C:7","sessions":[],"jobs":[]}
```

session 结构见 §6，job 摘要字段为 `jobId,kind,state,projectSessionId?,canCancel,expiresAtUtc,errorCode?,progress?,failureCode?,analysisProgress?`。休眠保留工程，关闭／排水预览并释放其资源，已接受正式任务继续；恢复 client 后需重新建立预览。

## 4. SSE 与重同步

`GET /api/v1/events` 使用带认证头的 fetch 流。游标优先 `Last-Event-ID`，否则 `?after=<cursor>`；可传完整不透明 cursor，纯非负数字序号也会绑定到当前 host／client。默认每 client 重放 256 条，全局 4／每 client 2 连接。无事件时约 15 秒发送 `: heartbeat` 注释，这不是 client 租约心跳。

```text
id: 7
event: project.changed
data: {"eventSeq":"7","eventCursor":"host-H:client-C:7","type":"project.changed","hostInstanceId":"host-H","occurredAtUtc":"2026-12-16T10:00:00Z","summary":{...},"changeSet":{...}}

```

`data` 为 `BackendEventResponse`：固定公共身份／时间，加可选 `summary`、`changeSet`、`job` 或 `preview` 小投影。已生产事件包括 `project.opened`、`project.changed`、`project.saved`、`project.closed`、`project.mediaFeaturesChanged`（见 [§28.6](#sdk2-m10-media-features)）、`job.changed`、`job.progress`、`job.terminal`、`preview.stateChanged`、`preview.frameReady`、`preview.failed`、`preview.closed`；新建发布也使用 `project.opened`，不携带像素、完整工程或完整日志。

游标不匹配、超前或重放窗口缺口时，流发送 `event: resync.required`，data 为 `{"eventCursor":"...","events":[],"resyncRequired":true}` 后关闭；重新 `GET` client state 和需要的 preview／job，再以新游标连接。访问凭证过期时发送 `event: client.expired` 和错误 DTO 后关闭；先恢复登记再重连。SSE 输出 `id` 为 `eventSeq`，事件 data 同时保留完整 `eventCursor`；断线不取消已接受操作。预览提示另有 128 条有界 advisory 队列，可能丢旧提示，`GET` 状态始终权威。

## 5. 上传资源与二进制读取

`POST /api/v1/assets` 支持原始字节（`Content-Type` 为允许 MIME，文件名用 `?fileName=song.wav` 或 `X-Mako-Asset-Name`）或 `multipart/form-data` 的**恰好一个文件**，字段名不固定。两种方式均流式读取并写入受控暂存，不把完整资源读入 Host 内存；完整 SHA/size 固定后才发布 asset。默认 Server 的 `maxAssetBytes`/`maxAssetQuotaBytes` 为 `null`（不施加部署限额）；显式正值经 `capabilities` 公布并在读取中持续检查，断连/失败清理本次暂存。文件名不能是路径／越界片段；上传需 §1.2 三个请求头。MIME 允许不等于内容已通过音频／歌词准备。缺名／多文件返回 400、空资源 400、类型 415、单项超限 413、资源或上传准备配额 429。

201 返回 `AssetResponse`，哈希为完整字节小写 SHA-256，没有服务端路径：

```json
{"assetId":"asset-A","sha256":"<64位小写hex>","size":176444,"contentType":"audio/wav","fileName":"song.wav","expiresAtUtc":"2026-12-16T10:10:00Z"}
```

资源按 client 隔离；未引用资源默认 600 秒到期，工程、预览、正式任务或草稿等拥有引用时由实际租约保持，最后释放后重新进入保留期。没有上传后删除或手动续 TTL 路由。

`GET|HEAD /api/v1/assets/{id}/content` 读取不可变字节，服务持 read lease 至响应结束。返回实际 MIME、`Content-Length`、`ETag:"<sha256>"`、`Accept-Ranges: bytes`；支持单个 `bytes=start-end`／`start-`／`-suffix` Range，匹配 `If-Range` 才走 206，否则完整 200；`If-None-Match` 支持列表、`*` 及同 hash 弱 tag，命中 304。头字段对允许 Origin 暴露。未知 404、越 client 401、已知过期 410；416 规则见 §1.4。

## 6. 工程创建、查询与具名命令

### 工程静态色板（1.82.0）

有 `project-sessions.colors.read` 能力时可调用 `GET /api/v1/project-sessions/{id}/colors?expectedRevision=R`。只接受唯一的精确修订，错误查询返回 400，修订过期返回 409。响应携带会话、修订和按首次出现顺序排列的 `colors`。每项包含四个字节组成的 `color` 和首个来源说明 `source`。先读取工程底色及基础样式，随后按保存顺序遍历来源、句、字、节点、行内外观、片段、前奏和有效且启用的模板分配。模板仅计入勾选属性。颜色包括固定填充、各层描边、阴影、辉光、扫字线和静态渐变色标。跳过动态表达式与包材质。完整结果超过 20000 色或 1 MiB 时返回 413，不截断。读取不改变历史或修订。


### 6.1 创建与摘要

Server 在真实受管理 Worker 能力开启时，将新建、`open` 和 `recover` 的媒体准备切到 Worker-only 执行；能力禁用时返回 503 `taskUnavailable`，不回退 Host native。自包含策略允许 native 的 `wav/mp3/flac/aac/mov`（M4A 家族）/`ogg` 六家族，probe 与 typed decode 共用 `0:a:0` 首音轨与 `-ac 1` mono downmix 策略，对 BMFF/MOV 做有界结构门禁（depth 32 / 100k boxes / 4096 drefs，禁用外部 dref 与绝对路径）。Host 在 prepare 前后核对完整 SHA／size、规范 fullpath 及自身／祖先无链接。

`POST /api/v1/project-sessions` 同步 create-only，**返回 201 摘要，不是 202 job**。必填非空 `name` 及 `metadata`；`audioAssetId`／`lyricsAssetId` 各自可省略或为 `null`，提供时必须是自己上传的非空白资源 ID。两项都省略时直接创建空工程（默认 `primary` 来源、无行、无音轨、无波形、未指定输出时长，`audioAssetId:""`、`audioDurationUs:0`）；仅提供歌词时按导入器与未指定媒体时长规则导入；仅提供音频时准备音轨／波形并保留空歌词。只有提供音频时才占用受管理音频准备名额。`importerId`/`encodingName` 可选，`splitRule` 为 `0` None／`1` Mixed／`2` PerTextElement／`3` LatinWords／`4` ByPunctuation／`5` ByWhitespace（默认 0），`estimateSplitTimes` 默认 `false`。`composition` 可省略，默认 `1920×1080`／`30:1`／黑色 alpha 255／未指定 `outputDurationUs`（`null`）。

摘要示例（也用于 `GET /api/v1/project-sessions/{id}` 与持久化 `job.result`）：

```json
{"projectSessionId":"project-P","hostInstanceId":"host-H","projectRevision":"0","name":"示例歌曲","audioAssetId":"asset-A","lyricsLineCount":2,"audioDurationUs":3000000,"isDirty":true,"canUndo":false,"canRedo":false,"eventCursor":"host-H:client-C:1","protocolVersion":"1","hasPath":false,"isReadOnly":false,"schemaVersion":43,"performerCount":0}
```

- 已保存或已打开工程额外返回 `storageKind`（`"archive"` 或 `"directory"`）、`displayPath` 与 `savedProjectRevision`。
- `performerCount` 总是返回，表示当前工程有序演唱者表的条目数（[§30](#30-演唱者和样式表达式合同1710)）。
- 可选 `audioAnalysis` 为已采用分析的有界投影，未设置时省略：

```json
{"audioAnalysis":{"status":"available","algorithm":"bass-pulse-rbj-v1","sampleRate":48000,"hopSamples":960,"originUs":"0","sourceHash":"<完整音频 SHA>","pcmHash":"<完整PCM SHA>","sampleCount":"48000","durationUs":"1000000","revision":"sha256:<语义SHA>","contentHash":"<完整canonical SHA>","pointCount":50}}
```

`failed`／`noStream` 仅给 `status`，不给 points、原始诊断或路径；`apply` 只接受完整 `available` 结果。其他 client 工程按不存在处理返回 404。只读打开摘要 `isReadOnly:true`，编辑／保存返回 403。

### 6.2 历史与歌词

`GET /api/v1/project-sessions/{id}/history` 返回：

```json
{"projectRevision":"1","canUndo":true,"canRedo":false,"undoName":"<领域命令名>","undoCount":1,"redoCount":0,"protocolVersion":"1"}
```

可空 `undoName`/`redoName` 省略。`GET /api/v1/project-sessions/{id}/lyrics/lines?branchId=primary` 必须提供 `branchId`，返回该来源全部最小行／元素投影（`id`/`text`/`time`/`tokens`），不分页；完整编辑视图使用 §6.4 的 `/lyrics/branches` 与 `/lyrics/window`。缺 `branchId` 返回 400、不存在来源返回 404 `commandRejected`、旧工程 ID 返回 404。

### 6.3 命令

`POST /api/v1/project-sessions/{id}/commands` 顶层为 `expectedRevision`、`command` 和三个回执字段（`requestId`、`hostInstanceId`、`validUntilUtc`），例如：

```json
{"expectedRevision":"0","command":{"type":"lyrics.setTimeRange","target":{"branchId":"primary","lineId":"<实际行ID>","tokenId":"<实际元素ID>"},"startUs":"1000000","endUs":"1500000"},"requestId":"timing-1","hostInstanceId":"host-H","validUntilUtc":"2026-12-16T10:01:00Z"}
```

200 响应平铺历史字段，并携带 `changeSet` 及各命令专属结果字段（`timingResult`、`feedback`、`branchResult`、`tokenResult`、`importResult`、`styleResult`、`presetApplicationResult`、`orchestrationResult`、`layoutResult`、`structureResult`、`basicLayoutResult`、`clipResult`、`leadInResult`、`lineLocalTransformResult`、`propertiesResult`、`leadInGenerationResult`、`clipMembersResult`、`rubyResult`、`editResults`）：

```json
{"projectSessionId":"project-P","previousRevision":"0","projectRevision":"1","changed":true,"isDirty":true,"canUndo":true,"canRedo":false,"undoName":"<领域命令名>","changeSet":{"areas":["lyricsTiming","timeline","renderInputs"],"branchIds":["primary"],"lineIds":["<实际行ID>"],"tokenIds":["<实际元素ID>"],"requiresFullRefresh":false},"eventCursor":"host-H:client-C:2","protocolVersion":"1"}
```

领域 no-op 仍返回 200 且 `changed:false`，不改修订／dirty／redo，不产生本操作 `project.changed` 事件；未知命令返回 422 `commandNotSupported`，旧修订返回 409 `revisionConflict`，非法 JSON／字段返回 400，目标／规则拒绝返回 422 `commandRejected`。

当前 **109 种具名命令**完整清单与必填字段见 [冻结清单 §当前工程命令](../../web/api-index.md#当前工程命令)，涵盖：

- 历史与基础：`history.undo`、`history.redo`、`project.rename`、`project.applyEdits`、`audio.analysis.apply`、`audio.analysis.clear`、`audio.replaceAsset`、`audio.clear`；
- 打轴与歌词结构：§6.5～§6.9、§18.1 及连打/断合行/非破坏性注音与全文快编命令（`lyrics.strikeBeat`、`lyrics.closeBeat`、`lyrics.togglePhraseEndHint`、`lyrics.splitLine`、`lyrics.mergeLines`、`lyrics.setRubySegments`、`lyrics.applyTextDiff`、`lyrics.clearLineTiming`、`lyrics.clearBranchTiming`）；
- 合成与背景：`composition.setCanvasSize`、`setFrameRate`、`setBackgroundColor`、`setBackgroundAsset`、`clearBackground`、`setBackgroundFit`、`setBackgroundPlayback`、`setOutputDuration`、`useLyricsEnd`、`useAudioDuration`；
- 静态样式与表达式：§6.11（`styles.patch`、`styles.restore`）及 §30.1（`performers.*`、`lyrics.setPerformers`）；
- 预设应用与编排：§13.3、§13.5、§13.8、§13.10～§13.19、§17.7（含 `presetApplications.patchRecipeOverride`、`restoreRecipeOverride`、`forkToTargets`）。

<a id="64-精确修订的编辑读模型0760"></a>
### 6.4 精确修订的编辑读模型

三个认证 GET 都必须提供唯一 `expectedRevision` 查询参数（非负十进制 Int64 字符串）。读取在命令同一写者闸门内核对修订并投影；修订不匹配返回 409 `revisionConflict`，不能拼接不同修订的分页结果。无工程或跨 client 均返回 404 `sessionNotFound`；不存在歌词来源返回 404 `commandRejected`。读取无副作用。

- `GET .../lyrics/branches?expectedRevision=0&offset=0&limit=100`：返回 `projectSessionId/projectRevision/primaryBranchId/offset/totalCount/nextOffset?/branches/protocolVersion`。来源为 `id/name/role/language?/timingMode/lineCount/performerIds?`；`role` 为 `primary/translation/annotation/custom`，`timingMode` 为 `independent/followPrimary/none`。
- `GET .../lyrics/window?branchId=ID&expectedRevision=0&offset=0&limit=100`：返回 `projectSessionId/projectRevision/branchId/offset/totalCount/nextOffset?/lines/protocolVersion`。行保留 `branchId/id/text/time/timingStatus/primaryLineId?/tokens/rubyAnnotations/performerIds?`；元素为 `id/text/time/timingStatus/phraseEndHint?/performerIds?`。时间端点为 Int64 字符串，缺失为 `{}`，零起点为 `"0"`；状态为 `missing/imported/estimated/edited/confirmed/invalid`。`performerIds` 三态语义（省略=继承、`[]`=显式无、非空=按标注顺序）见 §30.1。
- `GET .../settings?expectedRevision=0`：返回 `projectSessionId/projectRevision/name/canvasWidth/canvasHeight/frameRateNumerator/frameRateDenominator/backgroundRed/backgroundGreen/backgroundBlue/backgroundAlpha/outputDurationUs?/audioDurationUs/background?/protocolVersion`。新时长字段均为 Int64 字符串；`outputDurationUs` 省略代表尚未确定，导出前必须显式设置。

注音完整保留 `id/baseTokenId/text/language?/relativeScale/gapPx/alignment/segments`，`alignment` 为 `center/start/end`，每个 segment 带独立身份、正文、`time` 与 `timingStatus`（详见 §18）。两个分页端点默认 `offset=0`、`limit=100`（范围 1..100），`offset` 允许等于 `totalCount`，终页省略 `nextOffset`。每次完整响应最多 **1 MiB UTF-8 JSON**、来源/行/元素/注音组/注音片段合计最多 **20,000 项**；超限返回 413 `resourceTooLarge`，不截断单行。

<a id="65-时间动作与严格命令分型0770"></a>
### 6.5 时间动作与严格命令分型

`POST .../commands` 的六种基础时间动作（`lyrics.stampTokenStart`、`lyrics.stampTokenEnd`、`lyrics.clearTokenTime`、`lyrics.nudgeTokenTime`、`lyrics.shiftLine`、`lyrics.setTokenTimes`）及后续 1.59.0 新增的九种连打/断合行/注音分段/清时命令（`lyrics.strikeBeat`、`lyrics.closeBeat`、`lyrics.togglePhraseEndHint`、`lyrics.splitLine`、`lyrics.mergeLines`、`lyrics.setRubySegments`、`lyrics.applyTextDiff`、`lyrics.clearLineTiming`、`lyrics.clearBranchTiming`）均采用严格分型：

- 原五命令（`lyrics.setTimeRange`、`history.undo`、`history.redo`、`audio.analysis.apply`、`audio.analysis.clear`）继续保留已知无关 nullable 槽位显式 `null` 兼容；所有新分型命令只接受自身声明的业务字段，拒绝未知、重复、跨 type 字段。
- 微秒字段为有符号十进制 Int64 字符串；`frameDelta` 为 JSON 整数。`lyrics.strikeBeat` 与 `lyrics.closeBeat` 使用 `LyricBeatTargetDto`（`branchId/lineId/tokenId` 及可选配对的 `rubyId/segmentId`），可返回 `timingResult.closeGuardApplied`。
- 每个 HTTP 确认动作独立一次历史，不跨请求自动合并；no-op 返回 `changed:false` 且保留 redo。单元素打点/微调/整行平移按真实准备音频时长校验；`lyrics.setTokenTimes`（1..1000 项）按输入顺序校验每个中间候选，任一非法整批拒绝。
- 领域拒绝返回 422 `commandRejected` 与稳定 PascalCase `failureCode`（如 `Untimed`、`InvalidRange`、`NudgeOutOfBounds`、`BeyondContentDuration`、`DomainValidationFailed`、`TargetStale`）。若完整 `changeSet` 超过 16 KiB，保留 `areas`、清空 ID 数组并置 `requiresFullRefresh=true`。

<a id="66-正文行操作与标量设置0780"></a>
### 6.6 正文、行操作与标量设置

合同 1.85.0 起，`lyrics.applyTextDiff` 的每个 `lines[]` 条目可提交 `rubySpans: [{ start, length, segments }]`。范围相对于该行纯正文 `text`，按 UTF-16 从零计数，须按序、不重叠且落在完整字素边界。每个范围对应一个词元，`segments` 为非空读音片段数组。省略 `rubySpans` 时沿用正文对齐后的注音，传入数组时整行替换，空数组清空。正文与注音一次提交和撤销，同一词元按序号继承已有注音片段的身份与时间。

正文/行/设置共十一命令沿用同一严格分型、一次历史与 no-op 保 redo 语义：

| type | 业务字段 | 说明 |
|---|---|---|
| `lyrics.setLineText` | 行 `target`、必填非 null `text`（可空串） | 沿 Unicode 重切并保留公共前后缀元素身份/时间/样式 |
| `lyrics.setRubyText` | 元素 `target`、必填非 null `text` | 空串删除基础字注音；已有独立时间或多片段注音改字拒绝 `RubySegmentsRequireExplicitEdit` |
| `lyrics.addLine` | `branchId`、`afterLineId`（可省略/null 末尾追加） | 新增空行未定时、无 token |
| `lyrics.duplicateLine` / `removeLine` | 行 `target` | 复制紧接原行后移并保留关联/注音/展示覆盖，后行重叠仅报告 `overlapsNext` |
| `composition.setCanvasSize` | `width`、`height`（正整数） | 保留奇数尺寸 |
| `composition.setFrameRate` | `numerator`、`denominator`（正整数） | 沿原 GCD 约分 |
| `composition.setBackgroundColor` | `red/green/blue/alpha`（0..255 整数） | 只修改底色，保留当前媒体背景 |
| `composition.setOutputDuration` | `durationUs`（必填；`null` 或正 Int64 字符串） | `null` 表示未确定，导出/验证前阻断 |
| `composition.setMotionBlur` | 必填 `motionBlur`，包含 `enabled`、`shutterAngle`、`sampleCount`、`samplePattern` | 原子替换快门设置，支持撤销和重做 |
| `composition.useLyricsEnd` / `useAudioDuration` | 无 | `useAudioDuration` 使用服务端真实准备时长，不可用返回 422 `MediaDurationUnavailable` |

五种歌词操作可返回 `feedback`（`selection?`、`createdLineId?`、`deletedLineId?`、`insertedIndex?`、`overlapsNext?`、`preservedTokenCount?`、`resetTokenCount?`），设置命令省略 `feedback`。Hosting 提交前用 S1 单行投影预算校验受影响行（≤1 MiB / 20,000 项），超限返回 413 且工程／历史不变。

<a id="67-来源管理0790"></a>
### 6.7 来源管理

`lyrics.addBranch` 一次创建具名分支和显示程序。必填 `name`、`role`、`timingMode`、`animationPolicy`，`language` 可省略或为 `null`。角色支持 `custom`、`translation`、`annotation`，时间策略支持 `independent`、`followPrimary`、`none`，创建时的动画策略支持 `Karaoke` 和 `Static`。文件导入和粘贴追加可以传入同样的字段，目标种类为 `configuredBranch`。分支与显示程序共享一次提交和撤销。

原有接口继续支持 `lyrics.addTranslationBranch`（必填 `name`、`language` 可省/null）、`lyrics.configureBranch`（全部必填 `branchId/name/language/role/timingMode`，`language` 可 `null` 清除）、`lyrics.removeBranch`（`branchId`）、`lyrics.linkPrimaryLine`（全部必填 `branchId/lineId/primaryLineId`，`primaryLineId` 可 `null` 解除）。

主来源不能删除或改为其他角色；`add`/`remove` 真实变化时返回可选 `branchResult:{selectedBranchId}`。来源稳定 ID 只沿 Core 非空白要求，不套 128 字符上限。

<a id="68-元素拆合重排与重切0800"></a>
### 6.8 元素拆合、重排与重切

五种元素结构命令（目标 ID 非空白且 ≤128 字符）：

- `lyrics.splitToken`（元素 `target`）：至少两个 Unicode 文本元素且有有效时间才拆分，否则 no-op；按 `floor(n/2)` 切分、Int128 ties-to-even 分配时间。
- `lyrics.mergeToken`（元素 `target`）：与下一元素合并，末元素为 no-op。
- `lyrics.reorderToken`（元素 `target`、`destinationIndex`、`reassignTimeSlots`）：重排元素并按需重新分配时间槽。
- `lyrics.resplitLine`（行 `target`、`segments` 数组、`estimateTimes`）：`segments` 最多 20,000 项且须精确拼回原正文、符合 Unicode 元素边界（空行允许 `[]`）。
- `lyrics.resplitBranch`（`branchId`、`rule` 枚举、`estimateTimes`）：`rule` 为 `none/mixed/perTextElement/latinWords/byPunctuation/byWhitespace`，整来源原子提交；受单行 1 MiB / 20,000 项及累计改变行 **16 MiB** 预算约束，超限 413 整批不变。

成功返回可选 `tokenResult`（`changedLineCount`、可选 `selection`、`preservedTokenCount?`、`createdTokenCount?`、`estimatedTokenCount?`）。

<a id="69-再次导入与粘贴追加0810"></a>
### 6.9 再次导入与粘贴追加

- `lyrics.importAsset`：必填授权 `assetId` 与 `destination`；`options` 可省不可 `null`（`importerId?`、`encodingName?`、`splitRule`、`estimateSplitTimes`、`sourceBranchId?`）。`destination` 严格区分 `{kind:"existing", branchId}`、`{kind:"newBranch", name, role}`（`translation/annotation/custom`）和 `{kind:"allSources"}`（将多来源文档所有非空分支一次性追加为新来源，主来源降为 `custom`，禁止与 `options.sourceBranchId` 同用）。
- `lyrics.appendText`：必填非 `null` 的 `text` 与 `destination`（`{kind:"existing", branchId}` 或 `{kind:"newTranslation", name}`）；不支持 `allSources`。

文件导入与新建支持文本 MIME、`application/ttml+xml` 及已登记歌词扩展名（`.lrc/.elrc/.txt/.srt/.vtt/.ass/.ssa/.ttml/.xml`）的 `application/octet-stream`。文件导入返回完整 27 字段 `importResult.report`（`offsetUs` 为有符号 Int64 字符串，Error 诊断与合法行并存时仍可导入）；准备工作逻辑配额 64 MiB，单行 1 MiB / 20,000 项，累计改变行 16 MiB，完整回执 64 KiB。资源准备在 Host 2 / client 1 无队列名额内、Writer 外读取后重入 Writer 提交，修订变化返回 409。

<a id="610-有界同源波形读取0820"></a>
### 6.10 有界同源波形读取

基于 create/open/recover/replaceAsset 的同次音频准备结果提供只读峰值缓存，不二次解码，不提供 PCM 播放资源。Host 已保留峰值 payload 总预算默认 64 MiB，按规范身份去重；缓存满时不阻断工程创建/打开，元数据返回 `available:false, reason:"cacheBudgetExceeded"`。

- `GET /api/v1/project-sessions/{id}/waveform`：无查询参数，返回 `available` 及可用时的 `waveformId/sourceSha256/profile/sampleRate/sampleCount/durationUs/sourceChannels/waveformChannels:1/baseBucketSamples/format:"minmax-f32le-v1"/levels`（数组返回全部真实层）。
- `GET|HEAD /api/v1/project-sessions/{id}/waveform/peaks?waveformId=...&level=...&start=...&count=...`：四字段必填唯一，`count` 范围 1..8192，窗口不越界，返回小端 `float32` min/max 交错（`8 * count` 字节，`application/octet-stream`）。支持 `ETag` 与 `If-None-Match`（304），`Range` 一律返回 400 `invalidRequest`；`HEAD` 所有状态无 body。

<a id="611-四层静态样式读写0830"></a>
### 6.11 六目标静态样式与表达式读写

样式系统覆盖 **6 个目标层级**（`project`、`branch`、`node`、`clip`、`line`、`token`），并支持未唱（`unsung`）／已唱（`sung`）两态外观、扫字样式（`wipe`）、注音大小与距离（`ruby`）、工程注册的包材质参数以及样式表达式（详见 [§30](#30-演唱者和样式表达式合同1710)）。

**读取。** `GET /api/v1/project-sessions/{id}/style` 必须唯一提供 `expectedRevision` 与 `targetKind`（兼容旧参数名 `kind`）及对应身份字段：
- `project`：不带 ID；
- `branch`：`branchId`；
- `node`：`nodeId`；
- `clip`：`branchId`、`clipId`；
- `line`：`branchId`、`lineId`；
- `token`：`branchId`、`lineId`、`tokenId`。

所有 ID 要求非空白并保留原 Unicode；未知／跨 client 会话返回 404 `sessionNotFound`，修订冲突返回 409，目标不存在返回 404 `commandRejected`／`TargetStale`。响应为 `projectSessionId/projectRevision/target/baseline/local/staticHierarchy/hasPresetApplications/resolution:"staticHierarchy"/protocolVersion`。
- `baseline` 与 `staticHierarchy` 返回完整嵌套 `CanonicalStyleDto`：包含 `typography`（7 字段）、`ruby`（`relativeScale`、`gapPx`）、`unsung`（`fill`、`strokes` 0..4 层、`shadow?`、`glow?`）、`sung`（`fill` 及 `strokes/shadow/glow` 三个跟随或显式项 `{"kind":"follow"}` | `{"kind":"set","value":...}`）、`wipe`（`featherRatio`、`highlight?`）、`verticalCenterRatio`、`horizontalAlignment`、`opacity`、`scale`。字体 `null`、效果 `null` 与高亮 `null` **始终保留**。
- `local` 仅列本层实际覆盖，并**保留原始表达式源码**（如材质 `kind:"expression"`、渐变 `stopsExpression`、阴影/辉光/高光 `colorExpression`）。
- 包材质读取为 `{kind:"package", packageId, revision, exportId, parametersJson}`；`resolution:"staticHierarchy"` 仅沿工程/分支/节点或行/元素静态继承解析，不包含预设叠加后的上下文（完整上下文解析见 §17.6 `resolved-style`）。

**命令。** `styles.patch` 与 `styles.restore` 沿用顶层 `expectedRevision`、三回执字段与同种 1..1000 个唯一目标（`project` 限 1 个）：
- 共 **54 条 wire 属性路径**（`StyleEditingLimits.PropertyCount = 54`），覆盖排版 7 项、注音 2 项（`ruby.relativeScale`/`ruby.gapPx`）、`unsung.fill`/`sung.fill`、`unsung.strokes`/`sung.strokes`（0..4 层，由内到外，join 为 `miter/round/bevel`；`sung` 支持 `follow` 或 `set`）、`unsung.shadow`/`sung.shadow` 及各自叶子（`color`/`colorExpression`/`gradient`/`opacity`/`angleDegrees`/`distancePx`/`blurRadiusPx`/`spreadPx`）、`unsung.glow`/`sung.glow` 及各自叶子（`color`/`colorExpression`/`opacity`/`blurRadiusPx`/`spreadPx`）、`wipe.featherRatio`、`wipe.highlight` 及叶子（`color`/`colorExpression`/`widthRatio`/`opacity`/`blend`）、`verticalCenterRatio`/`horizontalAlignment`/`opacity`/`scale`。
- 对应同一槽位的 `color` 与 `colorExpression` 共享同一个持久属性（共 **49 个持久属性**），同批 `patch`/`restore` 中不能同时出现父项与叶子或互斥的 `color` 与 `colorExpression`；渐变的 `coordinateSpace` 仅允许 `canvas/line/glyph`。
- `fill` 与第 0 层描边可写入 `solid`、`gradient`、`expression` 或工程已注册的 `package` 材质（校验包修订、导出区域与 `parametersJson`）。
- 元素（`token`）支持两态填充、描边、阴影、辉光、`wipe.*`、注音、整体 `opacity`，以及 `typography.fontFamilyName` 与 `typography.fontSizePx`。同一 Token 的所有文字使用同一组排版参数。字体族传 `null` 显式选择默认字体，`restore` 恢复继承。工程（`project`）不可 `restore`（返回 422 `UnsupportedProperty`）。
- 预算：单条命令 canonical JSON ≤ 64 KiB，`changes` 展开乘目标数及改变目标总投影 ≤ 16 MiB，完整回执 ≤ 64 KiB；字体名 ≤ 256 UTF-16 code units、fallback ≤ 32 项、色标 ≤ 256 个、表达式源码 ≤ 2048 UTF-16 code units。超限整批拒绝 413。

## 6.12 P1 输入、背景、字体与编辑候选

### 歌词导入规划

`POST /api/v1/lyrics-import-plans` 接受 `{"assetId":"asset-L","options":{...}}`。`assetId` 必须是当前 client 已授权的固定资源；只读返回文件名、字节长度、检测到的 importer、格式/编码候选、TTML/多来源分支候选、完整 `LyricsImportReportDto` 及预览行，不产生历史或回执。解析失败返回可读 `preparationError`（如 `UnsupportedLyricsFormat`、`LyricsParseFailed`、`SourceBranchNotFound`、`EmptyImport`）。

### 字体目录与整形检查

`GET /api/v1/fonts` 读取实际受管理 Worker 的字体环境（可选 `family` 最多一个，Host 不按该参数过滤以免掩盖缺失字体）；Worker 不可用返回 503 `taskUnavailable` / `FontWorkerUnavailable`。

`POST /api/v1/fonts/inspect` 严格接收 `text/family/fontSizePx/fontWeight/italic/fallbackFamilies/sessionId/expectedRevision` 八个字段（可空字段显式 `null` 传值）；文本 ≤ 100,000 UTF-16 units、族名 ≤ 256、回退 ≤ 32、字重 100..900。提供 `sessionId` 时必须同时提供匹配的 `expectedRevision`。返回 `requestedAvailable/resolvedFamily/availableWeights/supportsItalic/elements/environment/protocolVersion`，逐元素报告实际字体族、是否回退和是否缺字。

### 背景命令与资源读模型

`POST /api/v1/project-sessions/{id}/commands` 提供四个媒体背景命令：`composition.setBackgroundAsset`（授权 `assetId`、`kind:image|video`，可选 `fit:contain|cover|original`、`playback:loop|freezeLastFrame`）、`composition.clearBackground`、`composition.setBackgroundFit`、`composition.setBackgroundPlayback`。服务固定资源 SHA/size 并在第二次 Writer 中复核后原子提交；`composition.setBackgroundColor` 保留当前媒体背景。`GET .../settings` 返回 `background` 对象，`GET .../resources` 返回受控 `assetId/contentUrl` 与可用性状态。

### 批量编辑

`project.applyEdits` 在同一 `commands` 路由提交 `edits[]` 数组，顺序复用可接受的数据编辑命令并在单个候选工作区整体校验，一次请求至多一次工程历史；排除 `history.*`、资源导入、外部任务及嵌套批处理，中途任一失败整批拒绝。（注：独立只读候选预览路由 `POST .../edit-previews` 已于合同 1.60.0 下线。）

## 7. 目录句柄、最近工程与持久化任务入口

`GET /api/v1/file-roots` 返回启动器允许的逻辑根 `rootGrantIds`；`POST /api/v1/file-handles` 申请受限相对目录句柄（`rootGrantId`、`relativePath`、`access:"read"|"readWrite"`、`metadata`），201 返回 `handleId/canWrite`。相对路径禁止 `.`/`..`/绝对路径/链接；默认每 client 128 句柄，已有目录写者返回 409 `writeLeaseConflict`。

**最近工程（合同 1.64.0）：**
- `GET /api/v1/recent-projects`：按最近打开或保存时间倒序返回条目（含稳定 `entryId`、`name`、`displayPath`、`lastOpenedAtUtc` 与 `peek` 兼容性信息：`exists`/`storageKind`/`projectSchemaVersion`/`lyricsSchemaVersion`/`compatibility`）以及当前程序支持的 `requiredProjectSchemaVersion`（43）、`requiredLyricsSchemaVersion`（22）、`currentApplicationVersion`（`0.127.0`）。
- `POST /api/v1/recent-projects/{entryId}/open-grant`：为最近工程条目申请打开路径句柄，返回 201 `ProjectPathGrantResponse`（`handleId`/`canWrite`/`displayPath`/`peek`）；可选 `access`（默认 `"readWrite"`）与 `metadata`。随后用 `handleId` 提交 `open-jobs`。
- `DELETE /api/v1/recent-projects/{entryId}` 与 `DELETE /api/v1/recent-projects`：移除单条或清空最近工程记录，返回更新后的 `RecentProjectsResponse`（不删除磁盘上的工程文件）。

以下持久化操作均使用嵌套 `metadata`，成功返回 **202 `JobResponse`**（见 §8）：

| 路由 | 除 metadata 外的正文样例 | 语义 |
|---|---|---|
| `POST /api/v1/project-sessions/open-jobs` | `{"projectDirectoryHandleId":"handle-D","access":"readWrite"}` | 加载实际工程、校验 Schema 43/22 与资源闭包并准备受管理音频后发布新会话 |
| `POST /api/v1/project-sessions/recover-jobs` | `{"recoveryId":"<实际候选ID>"}` | 从服务发现的自动保存恢复候选打开工程，不接受任意路径 |
| `POST /api/v1/project-sessions/{id}/save-jobs` | `{"expectedRevision":"1","targetHandleId":"handle-D"}` | 捕获精确修订保存；已有路径可省略 `targetHandleId`，新工程必须提供可写句柄 |
| `POST /api/v1/project-sessions/{id}/close` | `{"expectedRevision":"1","policy":"requireClean","activeJobs":"reject"}` | `policy`: `requireClean/save/discard`；`activeJobs`: `reject/wait/cancelAndWait` |

`open/recover` 在 Server 受管理音频准备能力禁用时终态为 `failed`/`taskUnavailable`（不回退 Host native）。`save` 完成只更新 `savedProjectRevision`，不阻塞或覆盖保存期间之后的新编辑。

## 8. 当前 jobs 与恢复读取

当前 job `kind` 为 `open`、`save`、`close`、`recover`、`validation`、`export`、`analysis`、`author-compilation`，共用唯一注册表／账本。`GET /api/v1/jobs/{id}` 返回 200 权威状态：

```json
{"jobId":"job-J","kind":"save","state":"succeeded","projectSessionId":"project-P","result":{"projectSessionId":"project-P","hostInstanceId":"host-H","projectRevision":"2","name":"示例歌曲","audioAssetId":"asset-A","lyricsLineCount":2,"audioDurationUs":3000000,"isDirty":true,"canUndo":true,"canRedo":false,"hasPath":true,"savedProjectRevision":"1","isReadOnly":false,"schemaVersion":43,"storageKind":"directory","displayPath":"...","performerCount":0,"protocolVersion":"1"},"savedProjectRevision":"1","currentProjectRevision":"2","isDirty":true,"expiresAtUtc":"2026-12-16T11:00:00Z","cancellationRequested":false,"canCancel":false,"diagnostics":[]}
```

`state` 依次为 `queued`／`running`／`committing` 及终态 `succeeded`／`failed`／`cancelled`／`unknown`。没有通用百分比或 ETA：验证／导出进度使用 `progress`（阶段、帧数、时间及可选的 `phaseCompletedUnits`/`phaseTotalUnits`），音频分析使用 `analysisProgress`。默认每 client 保留 128 个 job、全局持久账本 1024／8 MiB、单记录 32 KiB、完成后保留 1 小时。

`POST /api/v1/jobs/{id}/cancel` 正文直接为 `RequestMetadataDto`；可取消时返回 200 `cancellationRequested:true`（不代表立即终态）；`canCancel:false` 且未终态返回 409 `operationNotCancellable`。

`GET /api/v1/recovery-candidates` 返回本机 profile 的自动保存恢复清单（`recoveryId`、`projectName`、`savedAtUtc`、`hasOriginalPath`），无分页，不返回服务端绝对路径。（注：原 `/api/v1/recovery-jobs*` 路由已于合同 1.60.0 退役。）

`BackendDiagnosticDto.severity` 是**字符串**，持久化诊断可能为 `Info/Warning/Error`，Worker runtime／validation／export 诊断通常为 `info/warning/error`，客户端须兼容两种大小写。

## 9. 工程预览与固定 Runtime 输入

### 9.1 runtime-info 与输入门禁

`GET /api/v1/runtime-info` 返回当前部署的静态预览运行配置与启动探测得到的 `sourceProfiles`：

```json
{"enabled":true,"status":"configured-unverified","sourceProfile":"static-lyrics-scene-v1","sourceProfiles":["static-lyrics-scene-v1","static-lyrics-scene-analysis-v1","static-lyrics-scene-presets-v1","package-lyrics-scene-v1","package-lyrics-scene-presets-v1","runtime-project-input-v1"],"executionMode":"worker-process","maxPixelWidth":1280,"maxPixelHeight":720,"maxRawFrameBytes":4194304,"maxSnapshotBytes":16777192,"frameLeaseLifetimeSeconds":30,"maxRetainedFramesPerSession":2,"maxRetainedFrameBytesPerSession":8388608,"maxReadLeases":8,"maxReadLeaseBytes":536870912,"clientLeaseExpiryPolicy":"close-previews-preserve-projects","eventDelivery":"bounded-advisory-read-state-on-gaps"}
```

- 静态预览最大输出 `1280×720`，`width × height × 4 ≤ 4 MiB`；快照总字节上限已扩至 **16 MiB**（200,000 source values；预览净快照 `maxSnapshotBytes = 16,777,192` 字节，已扣 24 字节 open 头）。
- 普通工程预览使用 `source:{kind:"project", sourceId:"<工程会话ID>", sourceRevision:"<精确修订>"}`；需要固定背景媒体、包字体或高级闭包时选用 `runtime-project-input-v1`（见 §23）。
- 预览会话默认总 32／每 client 4、1 个执行中＋1 个最新待处理槽、每会话 2 帧／8 MiB、帧 TTL 30 秒（最大可配 300 秒）、诊断页 128 项、读租约 8 条／512 MiB。

### 9.2 创建与换输入

`POST /api/v1/preview-sessions` 请求携带 `source`、`size`、`alphaMode`（`opaque`/`straight`，默认 `opaque`）、`purpose:"preview"`、可选 `renderBackend`（`cpu`/`gpu`，见 §25）与 `metadata`，201 返回 `PreviewSessionResponse`（含初始 `previewGeneration:"1"` 与 `limits`）。

`PUT /api/v1/preview-sessions/{id}/input` 正文为 `expectedPreviewGeneration`、`expectedSourceRevision`、`source`、`size`、可选 `alphaMode`、可选 `renderBackend`（省略/null 保留当前后端）与 `metadata`。200 返回新 `previewGeneration`，旧帧／诊断失效。工程预览可在**同一 client 所有的工程之间**切换 `sourceId`，但 `project` 与 `authorDraft` 来源不可互换（返回 422 `commandNotSupported`）。同时切换 `alphaMode` 时媒体特征输入按切换后模式固定（`straight` 固定为 `NoMedia`）。

### 9.3 帧请求、状态与关闭

`POST /api/v1/preview-sessions/{id}/frame-requests` 携带 `expectedSourceRevision`、`previewGeneration`、严格递增正整数字符串 `requestSeq`、`timeUs`、`intent`（`playback`/`seek`）、可选 `inspect`（布尔，见 §29）与 `metadata`，202 返回已接受状态。`seek` 生成新 `previewGeneration`；同输入与后端可复用原 Worker，在途渲染经协作取消确认后重建 Runtime 会话。

`GET /api/v1/preview-sessions/{id}` 200 返回 `{session, failure?, renderFailureCode?}`；`session.state` 为 `idle/queued/rendering/ready/failed/closing/closed`，`ready` 带 `latestRequestSeq` 与 `latestFrame`（含 `contentUrl` 及开启检查时的 `inspectionUrl`）。失败不发布占位 PNG。

`POST /api/v1/preview-sessions/{id}/close` 携带 `expectedPreviewGeneration`、`expectedSourceRevision` 与 `metadata`，等待排水后 200 返回 `state:"closed"`。

### 9.4 PNG 与诊断页

`GET|HEAD /api/v1/preview-frames/{id}/content` 沿 §5 不可变二进制与 `ETag/Range/304` 规则，并附 `X-Mako-Preview-Expires-At` 头；到期返回 410 `previewFrameExpired`，淘汰/换代后返回 404，跨 client 返回 401。

`GET /api/v1/preview-sessions/{id}/diagnostics?cursor=<opaque>&limit=128` 分页读取当前代次诊断；`limit` 范围 1..128，非法或超上限返回 400 `diagnosticLimitExceeded`，旧游标返回 409 `diagnosticCursorExpired`。完整诊断上限与 `compileSource`／`imageEffect`／`material`／`runtime`／`transportFailure` 载荷形状见 §20.3。

## 10. 固定工程正式验证任务

正式验证使用共享统一输入（§23），不产出 PNG，成功仅代表固定帧计划在 Final 质量下的验证结果，不代表像素验收。

<a id="project-image-validation-api"></a>

> 历史注记：早期独立的 `project-image-validation-v1` profile 已于合同 1.60.0 下线，图片与视频背景统一并入 `runtime-project-input-v1`。

### 10.1 能力、固定来源与帧计划

`GET /api/v1/validation-capabilities` 返回当前配置，包括 `enabled`、`sourceProfiles`、`maxFramesPerOutput`（1..600）、`maxCanvasWidth`（1920）、`maxCanvasHeight`（1080）、`maxRawFrameBytes`（8 MiB）、`operationTimeoutSeconds`（1..60，默认 60）、`maxReportBytes`（256 KiB）、`maxIssues`（256）、`maxOccurrences`（512）、并发/排队配额（全局 2／每 client 1／每 project 1，排队全局 16／每 client 4）与 `maxReportStorageBytes`（16 MiB）。任务净快照上限为 `16,777,184` 字节（16 MiB 扣 32 字节任务头）。

工程必须已通过 `composition.setOutputDuration` 设置正的 `outputDurationUs`，且每输出 1..600 帧的末帧时刻 `floor(index × 1_000_000 × denominator / numerator)` 不得超过该时长。任务对透明与不透明两种输出各运行一次独立 Runtime 验证。

### 10.2 创建、状态与进度

`POST /api/v1/project-sessions/{id}/validation-jobs` 接收 `expectedRevision`、`framesPerOutput`、可选 `renderBackend` 与 `metadata`，202 返回 `JobResponse`（`kind:"validation"`）。Writer 内固定修订、计划与资源引用后进入队列；后续工程编辑不改变任务输入。`progress` 报告真实完成帧数、`stage`（`validating/disposing/committing/completed/failed/cancelled`）、`timeUs` 与 `transparent`。Worker 超时以 `failed` 终态保留 `failureCode:"WorkerTaskTimedOut"`。

### 10.3 完整结果与实际发生分页

终态后 `job.validationResult` 提供 `{passed, opaqueFrames, transparentFrames, report:{reportId,sizeBytes,sha256}}`。`GET /api/v1/jobs/{id}/validation-result` 严格要求当前 live owner，返回登记的原始 `ValidationReportDto` JSON 字节（无 Range/ETag 合同）。`GET /api/v1/jobs/{id}/validation-diagnostics?cursor=...&limit=128` 对完整报告 `diagnostics` 数组分页（`nextCursor` 存在时继续）。报告完整上限为 256 KiB / 256 issues / 512 occurrences，超限失败且不截断。

### 10.4 重启读取与保留

live 验证报告与诊断仅面向当前宿主 live owner，默认完成后保留 1 小时，重启后旧 job 不进入 live 集合（历史 `/api/v1/recovery-jobs/{id}/validation-result` 已于 1.60.0 下线）。

## 11. 固定工程导出与成片读取

### 11.1 能力、来源与计划

`GET /api/v1/export-capabilities` 返回当前部署配置，包括：
- 渲染与封装：`enabled`、`sourceProfiles`、`formats` 和每种格式的 `formatCapabilities`、`qualities`（`draft/standard/high`）、`audioProfiles`（六音轨家族）、`executionProfiles`（`static-export-pcmwav-v1`、`static-export-compressed-audio-v1`）、`outputFileGuard`（Linux 配置媒体上限时为 `linux-x64-rlimit-fsize`）及各部署上限（默认均为 `null` 表示不施加对应部署限制）。
- **多音轨批量导出能力（合同 1.68.0）：** `audioMatrixAvailable`、`rubberBandAvailable` 与可选说明 `audioMatrixMessage`。

相关音频模型与计划路由（常规 client 认证）：
- `GET /api/v1/audio-models`：返回已知 MDX-Net 模型配置与本地 `available`/`sizeBytes` 状态。
- `POST /api/v1/audio-models`：以 `MdxModelDto`（`id/name/sha256/nfft/dimF/dimT/compensation/primaryStem/stage/downloadUrl?`）登记自定义模型参数。
- `POST /api/v1/audio-models/{id}/content`：以 `application/octet-stream` 上传并校验本地 ONNX 模型字节。
- `POST /api/v1/audio-models/{id}/download`：按需下载并校验目录模型。
- `POST /api/v1/audio-export-plan`：提交 `AudioMatrixDto`（`outputMode`: `"multitrack"|"separateFiles"`、`tracks`: 1..100 个 `{recipe, semitones}`、`stage1ModelId`、`stage2ModelId`、`backingGainDb`: `-60..+6` 默认 0、`guideGainDb`: `-60..0` 默认 -18，`-60` 表示静音、`defaultTrack?` 仅 `multitrack` 允许），纯计算返回去重后的 `tracks`、`separationStages`、`stemShifts`、`videoRenderCount`、`audioEncodeCount` 与 `outputFileCount`，不执行媒体处理。原唱（`original`）直接使用完整混音，非零半音的 `stemShifts` 只增加对应的 `mix` 变调，不要求分离模型。其他配方按需增加分离阶段。

工程必须具有显式正 `composition.outputDurationUs`（两种 MP4 均要求偶数宽高，HEVC 至少 16×16）。导出不要求源音频覆盖派生视频时长：完整严格解码并核对文件身份后，短音轨尾部 `apad` 补静音、长音轨按计划 `-t` 截断，`audioDurationUs` 记录真实源解码时长，`actualAudioDurationUs` 记录归一化产物音轨时长（与派生视频时长容差 50 ms）；`includeAudio:false` 禁止源音频 IO 与音轨编码。

<a id="export-formats"></a>

**导出格式与参数（合同 1.83.0）**

| format | 容器和视频 | 音频 | 透明 |
|---|---|---|---|
| `opaqueMp4` | MP4 / H.264 | AAC | 否 |
| `opaqueMp4Hevc` | MP4 / HEVC | AAC | 否 |
| `opaqueWebmVp9` | WebM / VP9 | Opus | 否 |
| `transparentWebmVp9` | WebM / VP9 | Opus | 是 |
| `transparentMovAnimation` | MOV / Animation | PCM | 是 |
| `transparentProRes4444` | MOV / ProRes 4444 | PCM | 是 |

客户端使用 `formatCapabilities` 中各项的 `videoEncoders`、`supportsAudio`、`supportsQuality`、`hasAlpha`、`minWidth`、`minHeight`、`requiresEvenDimensions`、`extension`（含点）和 `contentType` 约束选项和下载。旧的顶层 `videoEncoders` 保留 H.264 语义。透明预设隔离工程背景。WebM 透明验证显式使用 libvpx 提取原生 Alpha 平面，快速模式检查一帧并计封包，完整模式检查全部解码帧。WebM 音频采用 48 kHz Opus。

仅 H.264、HEVC 和 VP9 接受可选 `encodingOptions`。整数 `qualityValue`（H.264/HEVC 1–51，VP9 0–63）与整数 `videoBitrateKbps`（100–200000）互斥。可选 `speedPreset` 为 `fast`、`medium`、`slow`，显式 VAAPI 不支持，自动选择时指定速度将使用软件编码。整数 `audioBitrateKbps`（32–320）要求有效音轨，并强制重编码。未覆盖项使用所选档位的默认值。参数仅记录在任务 `exportInput`，不写入工程。

### 11.2 创建、状态与两层提交

合同 1.77.0 起，工程 Schema 39 持久化 `composition.motionBlur`。创建工程时省略或传入 `null` 使用默认值 `{"enabled":false,"shutterAngle":180,"sampleCount":8,"samplePattern":"Uniform"}`。读取工程设置总是返回完整的 `motionBlur`，与预览共用。快门角度允许 0 至 360 度（可含小数），子样本数是 1 至 16 的整数，采样分布只允许 `Uniform`。提供对象时四个字段都必填，关闭时也校验。

导出请求的顶层 `motionBlur` 省略或为 `null` 时继承当前工程。提供对象时仅替换本次任务的快门，普通与透明输出都在捕获固定源和计算 `sourceSha256` 前应用。任务以 `exportInput.motionBlur` 记录实际设置，旧任务可能省略。任务覆盖不增加工程修订或撤销历史，不改变保存状态。

`POST /api/v1/project-sessions/{id}/export-jobs` 接收 `expectedRevision`、`format`（默认 `opaqueMp4`）、`quality`（默认 `standard`）、`includeAudio`（默认 `true`）、可选 `renderBackend`、可选 `audioMatrix`（启用时须 `includeAudio:true` 且工程具有授权音源）与 `metadata`，202 返回 `JobResponse`（`kind:"export"`）。

与 validation/analysis 共用调度器（运行全局 2／每 client 1／每 project 1，排队全局 16／每 client 4）。`progress` 报告 `stage`、`completedFrames`/`totalFrames` 及多音轨分离/混音阶段进度 `phaseCompletedUnits`/`phaseTotalUnits`。准备完成后进入不可取消的 `committing` 原子发布媒体与报告，写入唯一 ledger 终态。

### 11.3 完整报告、验证标记与诊断

成功 job 包含 `exportResult:{artifact, report, fallbackDiagnosticCount}`。`GET /api/v1/jobs/{id}/export-result` 严格 live owner 返回原始 `ExportReportDto`（或 `kind:"exportFailure"` 失败报告）JSON：

- `strictlyVerified:true` 验证实际帧数、尺寸、有理帧率、codec、时长容差与文件哈希。
- **兜底诊断（1.51.0）：** 缺背景媒体（`BackgroundMediaUnavailable`）或透明输出无背景（`TransparentBackgroundDependency`）时旁路图效果／材质退回基础外观并写入去重的 `fallbackDiagnostics`（最多 128 项／96 KiB）、`fallbackFrameCount` 与 `fallbackDiagnosticsTruncated`；兜底不进入 `warnings` 与 `diagnostics`。
- **源材质失败（1.52.0）：** 非脚本源材质执行失败以独立 `originKind:"sourceMaterialFailure"`、`severity:"error"` 诊断停止导出，保留安全 `owner`、`stage`、`timeUs`、`code` 及表面超限时的 `budget`，不暴露原始异常或堆栈。
- **多音轨报告（1.68.0）：** `audioMatrix` 返回实际执行配方、削波保护 `mixGain`、执行计划、`separationDevice`、可选 `fileSet:"files-v1"` 及 `files[{fileName, sizeBytes, sha256}]`。`separateFiles` 模式下报告 `mediaSize` 为各视频长度之和，`sha256` 为按清单顺序以 `<fileName>\t<sizeBytes>\t<sha256>`（LF 连接）计算的 UTF-8 SHA-256。

`GET /api/v1/jobs/{id}/export-diagnostics?cursor=...&limit=128` 分页读取实际 `diagnostics`（不含 `fallbackDiagnostics`）。

### 11.4 成片读取、实时预览帧与保留

- `GET|HEAD /api/v1/jobs/{id}/export-content`：严格 live owner 读取单文件成片（MP4/MOV/WebM），支持 200／单 Range 206／`If-None-Match` 304／`If-Range`／`ETag`／`HEAD`。
- `GET|HEAD /api/v1/jobs/{id}/export-files/{fileName}`：按 `export-result.audioMatrix.files` 清单中的文件名认证读取独立视频文件，同样支持 Range／ETag／HEAD。
- `GET /api/v1/jobs/{id}/export-preview`：读取正在导出或最近缓存的最新 JPEG 预览帧（200 `image/jpeg` 带 `X-Mako-Preview-Seq`、`X-Mako-Frame-Index`、`X-Mako-Time-Us` 头；尚无帧返回 204）。

导出产物与报告默认保留 1 小时，重启后旧 job 不进入 live 集合（历史 `/api/v1/recovery-jobs*` 路由已于 1.60.0 下线）。

<a id="audio-analysis"></a>
## 12. 独立离线音频分析（六音轨家族）

### 12.1 能力与固定音频

`GET /api/v1/analysis-capabilities` 始终映射并要求 client 认证：

```json
{"enabled":true,"sourceProfile":"pcm16-wave-analysis-v1","sourceProfiles":["pcm16-wave-analysis-v1","fixed-compressed-audio-analysis-v1"],"algorithm":"bass-pulse-rbj-v1","audioProfiles":["pcm16-wave-self-contained","mp3-layer3-self-contained","native-flac-self-contained","aac-adts-self-contained","mov-audio-self-contained","ogg-audio-self-contained"],"maxAudioBytes":536870912,"maxSourceSampleRate":192000,"maxSourceDurationUs":"900000000","sampleRate":48000,"hopSamples":960,"maxSamples":"43200000","maxPoints":45000,"maxResultBytes":16777216,"maxResultStorageBytes":67108864,"operationTimeoutSeconds":60,"cancellationGraceSeconds":2,"maxRunning":2,"maxRunningPerClient":1,"maxRunningPerProject":1,"maxQueued":16,"maxQueuedPerClient":4,"guardAvailable":true,"toolStartupVerified":true}
```

支持六音轨家族（WAV 使用 `pcm16-wave-analysis-v1`，MP3/FLAC/AAC/MOV/Ogg 使用 `fixed-compressed-audio-analysis-v1`），文件 ≤ 512 MiB、源采样率 ≤ 192 kHz、源真实时长及 48 kHz 单声道分析上限均为 **900 秒（15 分钟）**、最多 **43,200,000** 样本、**45,000** 点、完整规范结果 ≤ **16 MiB**（独立存储总配额 64 MiB）。

### 12.2 创建、进度与工程状态

`POST /api/v1/project-sessions/{id}/analysis-jobs` 正文仅包含 `expectedRevision` 与 `metadata`，202 返回 `JobResponse`（`kind:"analysis"`）。接受、完成和读取结果均**不自动修改工程** `audioAnalysis`、修订或历史；显式采用/清除见 §12.5。`analysisProgress` 报告 `stage`、`completedSamples`、`totalSamples?` 与 `timeUs?`（十进制字符串）。

### 12.3 完整结果、数值与身份

算法固定 48 kHz mono / 960-sample hop（20 ms）。成功 job 的 `analysisResult` 包含 `algorithm`、`sampleRate`、`hopSamples`、`originUs`、`sourceHash`、`pcmHash`、`sampleCount`、`durationUs`、`revision`（`sha256:...`）、`contentHash`、`pointCount` 与 `report:{reportId,sizeBytes,sha256}`。

`GET|HEAD /api/v1/jobs/{id}/analysis-result` 严格要求当前 live owner，返回原 Core `AudioAnalysisJson` 规范字节（≤ 16 MiB，`points` 最多 45,000 项，整数保留 JSON number，`beatPhase` 可 `null`），支持 Range／ETag／304／HEAD。

### 12.4 发布、保留与重启读取

结果完成前预约结果存储预算，默认保留 1 小时。重启后旧 job 不进入 live 集合（历史 `/api/v1/recovery-jobs/{id}/analysis-result` 已于 1.60.0 下线）。

<a id="audio-analysis-apply"></a>
### 12.5 显式采用／清除

通过 `POST /api/v1/project-sessions/{id}/commands` 提交 `audio.analysis.apply`（带当前 live、同工程、同源、未过期的 `succeeded` `analysisJobId`）或 `audio.analysis.clear`（无额外业务字段）。采用允许分析后先修改歌词再按当前 `expectedRevision` 提交，只要工程当前音频身份与源路径仍匹配；实际变化递增修订与历史并允许 `undo/redo`，重复采用或重复清除为 no-op。

<a id="13-独立模板库0840"></a>
## 13. 独立模板库与编排

模板库是 profile 级独立资源，不要求工程、播放头或工程修订；模板库读写与变更不产生工程事件，不改变任何工程 `projectRevision`、`isDirty`、`canUndo` 或 `canRedo`。`builtin` 为只读内置目录，`personal` 为当前 profile 的个人目录；坏个人库不遮蔽 `builtin` 读取。

### 13.1 读取与修订

Host 将固定效果包的个人模板库和组件库分别保存在 `state/libraries/sdk-2.10/templates-v11/index.json` 与 `state/libraries/sdk-2.10/script-configurations-v2/index.json`。SDK 主次版本取自宿主支持的包身份，补丁升级共用同一目录。旧 SDK 和未分 SDK 的目录保留原样，不自动迁移。当前目录仍执行严格校验，拒绝覆盖损坏的库。

- `GET /api/v1/template-libraries`：返回 `builtin` 与 `personal` 两个逻辑描述，不触及个人库文件。
- `GET /api/v1/template-libraries/{id}/templates`：返回同次索引读取的 `revision`（小写 64 位 SHA-256 或 `"missing"`）、`offset`、`totalCount`、`templates` 摘要窗口与可选 `nextOffset`（`limit` 1..100 默认 50）。首次可省略 `expectedRevision`，后续分页必须携带首次返回的 `revision`。
- `GET /api/v1/template-libraries/{id}/templates/detail`：必须唯一提供 `expectedRevision` 与 `templateId`；可选唯一 `definitionFormat=full`。
  - 省略 `definitionFormat` 时：静态模板返回 `definitionAvailability:"staticAvailable"` 及完整 `StaticTemplateDefinitionDto`（含 49 项样式属性选择）；含配方、包或包材质的合法模板返回 `advancedRuntimeAvailable` 与显式 `definition:null`。
  - 显式 `definitionFormat=full` 返回 `definitionAvailability:"fullAvailable"`、完整可编辑 `FullTemplateDefinitionDto`（见 §24.1）与只读 `packageClosureDetails`。

完整单响应最多 1 MiB / 20,000 JSON 值，超限返回 413 `resourceTooLarge`。

### 13.2 个人库命令

`POST /api/v1/template-libraries/personal/commands` 必须包含 `expectedRevision`、`metadata` 与严格分型 `command`：

| type | 语义 |
|---|---|
| `create` | 省略 `definitionFormat` 提交静态定义；显式 `"full"` 提交完整高级定义。服务端在回执 owner 内生成新 `templateId`。 |
| `replace` | 按精确 `templateId` 整体替换；同样区分静态分支与 `definitionFormat:"full"` 高级分支。 |
| `copy` | 固定读取 `sourceLibraryId/sourceRevision/templateId` 完整快照与包闭包后 CAS 写入个人库并命名 `name`。 |
| `rename` | 仅修改 `name`，保留高级配方、包引用、参数和未选材质。 |
| `delete` | 从个人索引移除 `templateId`，不自动删除历史包文件。 |

命令 canonical JSON（不含 `metadata`）上限 **256 KiB**；名称/字体 ≤ 256 UTF-16 code units、fallback ≤ 32、色标 ≤ 256。所有存在性检查、CAS、ID 生成、预算校验和发布在同一 client 回执 owner 内完成，相同 `requestId` 重试返回原回执。

<a id="133-工程内显式预设分配0850"></a>
### 13.3 工程内显式预设分配

工程命令 `presetApplications.apply`、`presetApplications.update`、`presetApplications.setEnabled`、`presetApplications.remove` 以及配方微调/复制命令 `presetApplications.patchRecipeOverride`、`presetApplications.restoreRecipeOverride`、`presetApplications.forkToTargets` 均沿用精确 `expectedRevision`、client 回执与一次历史语义：

- `apply` 与 `update` 必须提供 `templateLibraryId`（`builtin`/`personal`）、`templateId` 和**库级修订**（字段名为 `templateRevision`），可选 `branchInputs`。Host 在工程 Writer 外固定完整模板快照后交付工程提交，后续模板库更新不自动追改已应用的工程快照。
- `apply` 的 `targets` 为 1..1000 个不重复目标，严格区分 `project`、`branch`、`line`、`token`、`clips`（`branchId` + 1..1000 个不重复 `clipIds`）和 `node`（`nodeId` + 显式 `includeDescendants`）。
- `update` 保持原 `applicationId`、实例身份/种子和启停状态；`setEnabled` 切换总开关；`remove` 移除 1..1000 个不重复应用 ID。
- **工程配方覆写与复制（1.71.0 / 1.73.0）：**
  - `presetApplications.patchRecipeOverride`：`applicationId`、`recipeId`，`enabled` 与 `parametersJson` 至少提供一个，参数按键浅合并到工程覆写层；
  - `presetApplications.restoreRecipeOverride`：`applicationId`，可选 `recipeId`，指定配方后可选 `parameterId`（恢复单键、整条配方或全部配方覆写）；
  - `presetApplications.forkToTargets`：`applicationId` 与 1..1000 个不重复 `targets`，将工程内的固定模板快照直接复制到新目标并返回新建的 `applicationIds`。

<a id="g15-preset-applications"></a>
### 13.4 工程预设分配读模型（G15）

- `GET /api/v1/project-sessions/{id}/preset-applications?expectedRevision=...`：返回完整分配列表，每项包含 `applicationId`、`target`、`targetValid`、`enabled`、`snapshot`（含 `templateId/name/kind/properties/hasEffectRecipes/hasPackageMaterials/hasPackages/hasRecipeOverrides`）、`source`（`comparable:false, libraryId:null, revision:null, newVersionAvailable:null`）与 `branchInputs`。
  - 已保存应用的顶层 `target`（含对应 `clipId`）被删除后，`targetValid` 返回 `false`；运行时跳过该失效应用而不删除快照，恢复相同 ID 目标后按原状态恢复运行。
- `GET /api/v1/project-sessions/{id}/preset-applications/{applicationId}/recipes?expectedRevision=...`：返回工程内该应用每条配方的快照值（`snapshotEnabled`/`snapshotParametersJson`）、覆写值（`overrideEnabled` 未覆写为 `null`、`overrideParametersJson` 默认 `"{}"`）、有效值（`effectiveEnabled`/`effectiveParametersJson`，含应用总开关）及去重包声明 `packages`。
- `GET /api/v1/project-sessions/{id}/preset-applications/{applicationId}/snapshot?expectedRevision=...`（合同 **1.73.0**）：返回工程内固定的完整模板定义 `definition`（`FullTemplateDefinitionDto`），其中 `packages` 使用 `kind:"project"` 绑定当前 `projectSessionId` 与 `projectRevision`；用于将工程中的已应用快照结合 `resolved-style.definition` 与 `recipes` 有效参数另存为个人模板（见 §24.1、§30.3）。

<a id="w4-orchestration-default"></a>
<a id="135-工程编排读模型与默认容器-w4-合同1130"></a>
### 13.5 工程编排读模型与默认容器（W4）

`GET /api/v1/project-sessions/{id}/orchestration?expectedRevision=...` 返回精确修订下的 `nodes` 与 `programs`（含 `id`、`branchId`、`rootContainerId`、`defaultContainerId`、`animationPolicy`、`recognizedLayoutPreset?`、`clips?`、`leadIns?`、可空 `leadInGeneration` 与可空 `leadInStyle`）。单响应最多 1 MiB / 20,000 项。

`orchestration.setDefaultContainer` 要求非空白 `branchId` 与 `containerId`（≤128 字符，指向当前工程已有歌词容器），不支持清除为 `null`。

<a id="g16-preset-candidate-preview"></a>
### 13.6 工程预设候选试看（G16）

`POST /api/v1/project-sessions/{id}/preset-application-previews` 在精确 `expectedProjectRevision` 上创建只读候选预览（`previewKind:"presetCandidate"`、`committable:false`），支持原四引用（`templateLibraryId/templateLibraryRevision/templateId/templateRevision`）或互斥 `source`（`savedTemplate` / `full draft`，见 §24.3），不写工程历史或模板库。

<a id="g17-template-fixed-sample"></a>
### 13.7 模板固定试样（G17）

`POST /api/v1/template-preview-sessions` 创建脱离工程的模板试样（`previewKind:"template"`、`committable:false`），支持 `savedTemplate`（`libraryId/libraryRevision/templateId/templateRevision`，源修订为 `libraryRevision:templateRevision`）与 `draft`，支持 `default-v1`、`workshop-single-line-v1`、`workshop-multi-line-v1` 及 `simulatedPerformers`（见 §24.3、§30.3）。

<a id="g18-basic-layout"></a>
### 13.8 G18 快速布局

`orchestration.previewBasicLayout`（只读预演，不写历史）与 `orchestration.applyBasicLayout`（一次历史，返回 `basicLayoutResult`）共享 `branchId`、`preset`、`layoutName`、`slotNames`、`selectedSegmentName`、`retainedSegmentName` 与可选 `selectedLineIds`（`null`/省略表示整来源，数组表示连续行范围）。片段布局仅支持独立计时 Karaoke 来源，其他来源返回 422 `UnsupportedSource`。

合同 1.78.0 起，仅 `KaraokeDouble` 可附带布尔字段 `smartAlignment`。上下槽中心高度为 68% 和 85%，分别在横向 5% 和 95% 处左对齐和右对齐。已有布局在主动套用时更新位置。

- `true` 按候选工程的实际槽位及有效样式测量行宽占比 `w`，上槽水平偏移设为 `max(0, 0.30 - w / 2)`，下槽反向。短句中心分别位于 35% 和 65%。未进入显示计划的行保留原偏移。测量失败返回 422 `MeasurementFailed`，不写入部分结果。
- `false` 将范围内各行的水平偏移归零，包括尚未计时的行。省略字段保留原偏移，显式 `null` 无效。上述操作均保留垂直偏移、旋转和缩放。
- 两条命令均通过 `basicLayoutResult.wouldChange` 报告候选结果是否与原工程不同。预演的 `changed` 恒为 `false`。应用时布局和微调共同计入一次历史，若无变化则不增加修订或历史。

<a id="g19-clip-range"></a>
### 13.9 G19 片段范围与编排投影

`GET .../orchestration` 的每个 `program` 返回 `clips[]`，含 `id`、`name?`、连续 `lineIds`、`containerId` 及可选 `scheduleContext`（`lineIds`、`isDefaultSegment`、`previousLineId?`、`nextLineId?`）。

<a id="g19b-clip-lifecycle-0910"></a>
### 13.10 G19-B 显式片段生命周期命令

`orchestration.createClip`（`branchId/clipId/name?/lineIds/containerId`）、`orchestration.renameClip`（`branchId/clipId/name`）、`orchestration.setClipContainer`（`branchId/clipId/containerId`）与 `orchestration.deleteClip`（`branchId/clipId`）。要求独立计时 Karaoke 来源及连续 1..1000 行范围，成功返回 `clipResult` 并更新 `orchestration`／`renderInputs`。

<a id="g20-structure-0910"></a>
### 13.11 G20 有限节点结构编辑

六种严格结构命令（ID 非空白 ≤128 UTF-16 units）：`orchestration.setNode`（`nodeId/name`）、`orchestration.reparent`（`nodeId/parentId`）、`orchestration.reorderChildren`（`parentId/orderedIds` 1..2000 项）、`orchestration.addSlot`（`containerId/slotId/name`）、`orchestration.removeNode`（`nodeId`）、`orchestration.reorderSlots`（`containerId/orderedIds` 1..2000 项）。成功返回 `structureResult`。

<a id="g21-layout-placement-0910"></a>
### 13.12 G21 内部布局默认位置

`orchestration.setLayoutDefaultPlacement` 显式提供 `containerId` 与 `placement`（完整 `{x,y,anchor,rotationDegrees,scale}` 或 `null` 清除），成功返回 `layoutResult`。

<a id="song-text-stack"></a>
### 13.12.1 歌曲信息、独立文本块及堆叠组（1.81.0）

`GET orchestration` 总是返回 `songFields`、`textBlockTimingDefaults` 和 `textBlockPresetStyles`。字段包括稳定的 `id`、显示名 `name` 与单行 `value`。字段名和值可以修改。内置和自定义字段共享最多 256 个名额，标识和名称最多 128 个 UTF-16 单元，值最多 4096 个单元。歌曲信息仅由用户手填。

- `orchestration.setTextBlocks` 一次替换歌曲字段表并新增或更新 `blocks` 列出的文本节点。未列出的节点保持不变。字段表和文本块共同校验、撤销、重做。传空 `blocks` 可单独改字段。删除仍有引用的字段会拒绝整个命令。删除块使用 `orchestration.removeNode`。
- 每项提供 `id/name/parentId/placement/referenceRect/textBlock`。新增标识用 `node/` 后接 ASCII 字母、数字、下划线或短横线，整体不超过 128 个单元。父节点是普通组、堆叠组或画布（显式 null）。文本块为叶子节点，无歌词分支或独立词时间。读模型的 `textBlockRange` 是按当前修订解析出的半开区间。
- `timing.mode` 可选 `BeforeFirstVisible`、`BeforeFirstSung`、`FullDuration`、`AfterLastSung`、`Custom`，分别对应首句实际出现前、首句起唱前、全片、末句结束后和自定义区间。`startUs/endUs` 是必填非负 Int64 微秒字符串，仅自定义时生效。`startOffsetUs/endOffsetUs` 是必填有符号微秒字符串，作用于两端并裁切到成片范围。没有可用时间时 `warning` 说明原因，内容保留，画面不显示。`textBlockTimingDefaults` 提供四种非自定义模式的原始基准，尚未叠加偏移或裁切。基准仅在数据缺失时带有诊断。编排与字幕预览优先使用输出时长。尚未设置时临时采用已准备的音频时长，不写入工程，也不改变导出校验。
- 块含 `enabled/timing/layout/rows/style`，最多 256 行。行含 `id/hideWhenEmpty/spaceAfterPx/spans/style`，最多 128 个片段。片段使用 `id/style` 加 `text` 或 `fieldId` 二选一。行和片段标识在同一父项内唯一。固定文字最多 4096 个 UTF-16 单元，单块引用展开后最多 65536 个单元。当所引用字段全为空时，`hideWhenEmpty` 可以连同标签隐藏整行。
- 新建时可选 `initialPreset` 为 `intro/corner/credits/blank`。在同一次事务内以节点为目标应用对应内置模板，省略或 null 时不新建分配。更新已有节点时传入非空值会拒绝整个命令。新建草稿可按键从 `textBlockPresetStyles` 读取结合当前画布高度与工程公共属性的根级模板预览。
- 在堆叠组内新建时，优先使用组节点的 `newTextBlockPresetStyles`。它按实际祖先链、组本层可继承样式与四种初始模板分别解析。和根级样式相同时省略。字段缺省或为 null 时使用根级 `textBlockPresetStyles`。现有文本块的继承基线仍由 `textBlockBaseStyle` 提供。
- `textBlock.style` 是节点手动覆写，与 `styles.patch/restore` 的 `node` 目标共用同一份数据。节点的 `textBlockBaseStyle` 是含工程、祖先、当前节点模板的解析基线，不含当前节点手动值。切换、停用和移除模板走 `presetApplications`，查询最终值和来源走 `resolved-style?targetKind=node&nodeId=…`。不继承歌词分支。效果包按实际节点绑定与导出能力校验，文本块不生成逐字时间。
- 块、行和片段的 `style` 分层继承，空数组表示本层无覆写。允许 `typography.*`、`unsung.fill`、`unsung.strokes`、`unsung.shadow`、`unsung.glow` 以及其分量和 `opacity`。每项只出现一次。阴影、辉光可读写整项、显式 null 关闭或稀疏叶，同一层同一效果整项与叶互斥。填充和描边支持已注册的效果包材质，颜色表达式在空演唱者上下文中求值。编辑内容时仅回传各层手动值，避免固化模板属性。
- `orchestration.setStack` 传 `containerId` 和 `stack`，可为普通组或堆叠组设置排列方式。显式 null 恢复普通组。`orchestration.createNode` 使用 `kind: "stack"` 直接新建堆叠组。组内按现有子节点顺序排列固定参考框，保留歌词调度。主轴方向 `Vertical/Horizontal`，主轴与交叉轴各自接受 `Start/Center/End`。间距、内边距和行后间距为 0 到 65536 逻辑像素。块内 `layout` 使用同一格式，方向固定为纵向。
- 两个新命令均返回 `propertiesResult`。普通组与文本块的几何仍走已有接口。完整读模型和树预算与 §13.17 相同。

<a id="g21b-orchestration-properties-0910"></a>
### 13.13 G21-B 有限几何、布局与槽位调度属性

五种严格属性命令（成功返回 `propertiesResult`）：

| type | 必填业务字段 |
|---|---|
| `orchestration.setNodeGeometry` | `nodeId`、完整 `placement`（`x/y/anchor/rotationDegrees/scale`，`anchor` 为 `Center/TopLeft/TopCenter/BottomRight/LeftCenter/RightCenter`）、完整 `referenceRect`（正有限 `widthRatio/heightRatio`） |
| `orchestration.setLayoutSettings` | `containerId`、完整 `safeArea`（`left/top/right/bottom` 在 0..1 且 `right>left`、`bottom>top`）、`maxWidthRatio`（0<值≤1） |
| `orchestration.setSlotAnimation` | `containerId`、显式 `slotAnimation`（完整 7 字段或 `null`；`SlotSequence` 不允许 `null`） |
| `orchestration.setParagraphs` | `branchId`、显式 `paragraphs`。传 `null` 关闭自动分段，启用时必须同时提供正数 `gapThresholdUs` 与非负 `leadUs`，均为 Int64 微秒字符串 |
| `orchestration.setProgramAnimationPolicy` | `branchId`、显式 `animationPolicy`（`Karaoke`/`Static`/`FollowPrimary` 或 `null`） |

`slotAnimation` 仅控制槽位显示/隐藏调度（不内置入场/退场动画或透明度插值），包含 7 个必填字段：`revealMode`（`Progress`/`TimeAfterPreviousStart`/`LeadBeforeNextStart`）、`revealProgress`（0..1）、`revealDelayUs`、`revealLeadUs`（非负 Int64 微秒字符串）、`maxVisibleLines`（正整数）、`conflictPolicy`（`QueueUntilSlotFree`/`AllowOverflow`/`ReplacePrevious`/`Skip`）与 `retentionPolicy`（`UntilLineEnd`/`UntilNextReveal`/`Immediate`/`UntilSlotReplacement`）。

合同 1.79.0 起，工程 Schema 40 在每个显示程序保存自动分段设置。编排读取总是返回 `program.paragraphs`，关闭时为 `null`。新程序默认值为 `{"gapThresholdUs":"8000000","leadUs":"0"}`。更改设置只影响轮换调度，不创建片段或修改歌词时间。

- 相邻演唱之间停唱达到阈值就分段。逐字定时完整时使用实际演唱范围，有重叠时取此前最晚唱完的时间。未定时行不占槽位，紧随其后的行不推断停唱。
- 间奏前按上段演唱末端清屏，下一段从首槽起排。段首起唱时间减去 `leadUs` 与显式前奏起点取较早者，最早到上段演唱末端。独立片段仍限制普通预显范围。前奏必须完整可见，冲突导致前奏被截短时拒绝该编排。
- 新套用的 `KaraokeDouble` 默认使用 `UntilSlotReplacement`。唱完的行留在原槽，同槽下一句实际显示时换掉它，段末仍在槽内的行同时隐藏。同屏容量不足时优先释放最早唱完的行。仍在演唱的行按原冲突策略处理。重新对齐相同的双行布局会保留已编辑的调度参数。

<a id="g22-fixed-reference-0910"></a>
### 13.14 G22-A 单节点固定容器参考

`GET /api/v1/project-sessions/{id}/orchestration/geometry` 必须且只能唯一提供 `expectedRevision` 和 `nodeId`（1..1024 UTF-8 字节）。返回 `reference`、`parentReference`（`width/height/worldMatrix/pivot/worldCorners`）、`referenceKind:"fixedContainerReferenceV1"`、`finalPixelGeometry:false`。不包含文字测量或动画几何；节点上限 1024 / 深度 64。

<a id="g23-lead-ins-0910"></a>
### 13.15 G23 手工前奏编辑

Schema v36 起前奏为程序内联模型，不再使用独立倒计时容器或标记节点（`orchestration.createCountdown` 已退役）：

- `orchestration.createLeadIn` / `orchestration.updateLeadIn`：全部必填 `branchId`、`leadInId`、`name`（可 `null`）、`targetLineId`、`durationUs`（正 Int64 字符串）、`enabled`、`styleOverride`（`null` 继承程序样式，或提供完整 `LeadInStyleSpecDto`）。
- `orchestration.deleteLeadIn`：`branchId`、`leadInId`。

成功返回 `leadInResult:{operation, branchId?, leadInId?, changed}`。手动创建或实质修改自动前奏会将其 `origin` 设为 `Manual`；同值修改为 no-op。

<a id="g24-line-local-transform-0910"></a>
### 13.16 G24 单句局部微调

- `GET /api/v1/project-sessions/{id}/orchestration/line-local-transform`：严格唯一提供 `expectedRevision`、`branchId`、`lineId`，返回 `transform`（完整 `{offsetXRatio, offsetYRatio, rotationDegrees, scale}` 或显式 `null`）。
- `orchestration.setLineLocalTransform`：提供 `branchId`、`lineId` 与显式 `transform`（完整对象或 `null` 清除），成功返回 `lineLocalTransformResult`。

<a id="g20b-node-creation-0930"></a>
### 13.17 G20-B 有限节点创建与子树复制

- `orchestration.createNode`：显式 `kind`（`group`/`auto`/`stack`/`slotSequence`）、`parentId`（`null` 为根层，否则为已有普通组或堆叠组）、`name`（可 `null`，≤256 UTF-16 units）与 `slotCount`（`group`/`auto`/`stack` 为 `null`，`slotSequence` 为 1..64 整数）。
- `orchestration.copySubtree`：显式 `nodeId` 与 `name`（`null` 清除副本根名），同父完整复制子树（最多 128 节点），不复制歌词或程序/片段/前奏/预设绑定。

成功 `structureResult` 返回 `createdNodeIds`（新根第一，其余按候选新增顺序）。树上限 2000 节点／深度 64／验证输入 20,000 项／累计字符 1 MiB，完整编排读模型 1 MiB / 20,000 项。

<a id="1318-布局类型与单句展示继承合同1240"></a>
### 13.18 布局类型与单句展示读模型

- `orchestration.setLayoutKind`：显式提供 `containerId`、`kind`（严格 `"Auto"` 或 `"SlotSequence"`）、`slotIds` 与 `newSlotCount`。`Auto` 要求空 `slotIds` 与 `newSlotCount:0`；`SlotSequence` 要求现有直属节点与新槽位合计 1..64。
- `GET /api/v1/project-sessions/{id}/orchestration/line-presentation`：严格唯一提供 `expectedRevision`、`branchId`、`lineId`，返回 `{projectSessionId, projectRevision, branchId, lineId, localTransform, protocolVersion}`（`localTransform` 为对象或显式 `null`；内置行入场动画相关字段与命令已随布局/动画解耦及 Schema v36 退役，所有视觉入场/退场动效由 SDK v2 效果包与模板实现）。

<a id="1319-前奏生成mark与附着合同1240"></a>
### 13.19 程序内联前奏样式与批量生成

Schema v36+ 的显示程序始终包含可空 `leadInStyle`（默认行首 `VolumeBars`）与 `leadInGeneration`（`includeOpening/includeLongGaps/gapThresholdUs/durationUs/excludedLineIds`），每条前奏始终包含可空 `styleOverride`：

| 命令 | 完整业务字段与行为 |
|---|---|
| `orchestration.setProgramLeadInStyle` | `branchId`、`style`（完整 `LeadInStyleSpecDto`：`placement`、`retention`、`shape`、`animation`、`appearance`、`effects`）。`shape.svgXml` 仅在 `kind:"CustomSvg"` 时非空白且静态安全内联 SVG ≤ 64 KiB UTF-8，其余分支必须 `null`；`appearance.custom` 仅在 `mode:"Custom"` 时提供 `SceneTextAppearanceDto`，其余分支必须 `null`。含 `CustomSvg` 命令 JSON 上限 **256 KiB**，其余样式/生成命令 **64 KiB**（`deleteLeadIn` 及空覆写创建/修改限 **16 KiB**）。 |
| `orchestration.setLeadInGeneration` | `branchId`、`settings`（5 字段或 `null` 清除）；仅修改设置，不自动生成。 |
| `orchestration.previewLeadInGeneration` | `branchId`、`settings`（非 `null`）；只读分析返回 `leadInGenerationResult.candidates`（`New/Update/Remove/Preserved/Skipped` 及原因）与 `diagnostics`，不改修订或历史。 |
| `orchestration.applyLeadInGeneration` | `branchId`、`settings`、`selectedLineIds`（显式数组）；按当前精确修订重新分析并原子应用明确选择。 |
| `orchestration.deleteLeadInAndExclude` | `branchId`、`leadInId`；删除前奏并将目标行加入 `excludedLineIds`。 |

（注：原 `createCountdown`、`setCountdownAppearance`、`setCountdownPresentation`、`setLeadInAttachment`、`addMark`、`setMarkText`、`reorderMarks`、`spaceMarks`、`setMarkAppearance` 已于 Schema v36 退役。）

<a id="1321-真实worker同帧测量合同1240"></a>
### 13.21 真实 Worker 同帧测量

`POST /api/v1/project-sessions/{id}/orchestration/measurements` 不接受 query，正文严格包含 `expectedRevision`、`mode`（`"time"`|`layout`）、`timeUs`（`time` 模式非负 Int64 字符串，`layout` 模式必须显式 `null`）、`width`（1..1280）、`height`（1..720）、`alphaMode`（`"opaque"`|`transparent`）与可选 `renderBackend`（`cpu`/`gpu`）。不产生回执、持久 job 或预览会话。

合同 1.86.0 增加可选布尔值 `geometryOnly`，省略等价于 false，拒绝 null。只有服务公布 `orchestration.measurements.time-geometry-v1` 且测量已提交工程的时间帧时可以设为 true。此时 `samplingProfile` 为 `time-geometry-v1`，参与输入指纹，`pngSha256` 和 `png` 两字段必须显式为 null。静态源使用相同字体和 Skia 几何，不开背景解码器。含运行时效果的源沿用正式预览的图检查策略，继续求值、绘制、校验运行时诊断及返回兜底信息。两个路径保持原有的媒体身份、设备、可编辑元素与完整几何验证。若图片编码导致超限，错误码为 `SceneMeasurementImageBudgetExceeded`。

默认由受管理 Worker 复用真实 Runtime/Skia 采样、文字整形和渲染同帧输出 `measurement`（`sourceSha256`、`sampleInputFingerprint`、`sourceProfile`、`samplingProfile` 为 `time-v1` 或 `layout-reference-v1`、`elements`、`pngSha256`、base64 `png`、`renderBackend?` 与必填 `fallbackDiagnostics` 数组）。每个 `element` 的 `kind` 为 **`container`、`slot`、`line` 或 `ruby`**，给出 `representative/visible/opacity`、`geometryStatus`（`notVisible/emptyReference/measuredInk`）与四个可空几何对象（`worldMatrix/pivot/worldCorners/fixedReference/editReference`）。`fallbackDiagnostics` 预算超限以 `SceneMeasurementBudgetExceeded` 失败；Worker 输入上限 **16 MiB**，完整 HTTP 响应上限 **2 MiB**（`elements` ≤ 4096、`corners` ≤ 20,000）。

## 14. 受管理音频准备边界

<a id="b4-managed-audio-preparation-api"></a>

Server 的 `open`、`recover`、含音频 `create` 与 `audio.replaceAsset` 在受管理音频准备能力启用时由私有 Worker 执行（`profile:"self-contained-native-waveform-v1"`，六家族 `wav/mp3/flac/aac/mov/ogg`，最多 500,000 base 桶 / 64 samples 每桶 / 4 MiB payload，默认 timeout 60 秒可配 1..120，取消宽限 2 秒，全局 running 1 / queued 4）。Worker 禁用时不回退 Host native（返回 503 `taskUnavailable` 或相应失败 job）。Worker 前后复核绝对路径、size 与 SHA-256 及祖先无链接，并等待进程组／native 子进程排水后发布结果。

## 15. 配置与部署

以下属于可信组合根环境变量，不能由 HTTP 正文覆盖；非法超时或越界预览租约直接拒绝启动：

| 配置 | 默认／含义 |
|---|---|
| `--urls`（优先）／`ASPNETCORE_URLS` | `http://127.0.0.1:0`；显式 http／https loopback，禁止 `0.0.0.0` 或通配监听 |
| `MAKO_BACKEND_RESOURCE_ROOT` | 单独启动 Server 时默认使用程序旁的 `MakoKaraGenerator.Data/profile/runs/<hostInstanceId>/resources` |
| `MAKO_BACKEND_STATE_ROOT` | 启动器指定持久化目录，单独启动 Server 时默认使用程序旁的 `MakoKaraGenerator.Data/profile/state` |
| `MAKO_BACKEND_ALLOWED_ROOTS` | 空授权；JSON 对象如 `{"projects":"/absolute/path"}`，目录根由启动器控制 |
| `MAKO_BACKEND_ALLOWED_ORIGINS` | 额外允许 origin 列表，以分号分隔；显式 http／https origin，不带路径／query／fragment |
| `MAKO_BACKEND_BOOTSTRAP_TOKEN` | 未设置则生成 32 随机字节 hex；设置值须 32～256 非空白字符 |
| `MAKO_BACKEND_CREDENTIAL_FILE` | 无继承 bootstrap 时默认 resource root 下 `bootstrap.json`（CreateNew、Unix 0600，正常退出删除） |
| `MAKO_BACKEND_MAX_ASSET_BYTES`／`MAKO_BACKEND_MAX_ASSET_QUOTA_BYTES` | 默认 `null`，无对应单资源/总字节部署限额；显式值须为正整数且单资源 ≤ 总量 |
| `MAKO_BACKEND_ASSET_TTL_SECONDS` | 600，1～86400 |
| `MAKO_BACKEND_CLIENT_TOKEN_SECONDS`／`MAKO_BACKEND_CLIENT_LEASE_SECONDS` | 120／300，合法上限分别 3600／86400 |
| `MAKO_BACKEND_MAX_EVENTS` | 256，1～4096 |
| `MAKO_BACKEND_AUTOSAVE_SECONDS` | 30，固定工程恢复快照周期 |
| `MAKO_BACKEND_WORKER_PATH` | Server 同目录 Worker apphost（Windows `.exe`）；显式值须绝对路径／存在／可执行，无同进程 fallback |
| `MAKO_BACKEND_PREVIEW_FRAME_LEASE_SECONDS` | 30，正值最大 300 |
| `MAKO_BACKEND_VALIDATION_TIMEOUT_SECONDS` | 默认 60，1～60 |
| `MAKO_BACKEND_EXPORT_TIMEOUT_SECONDS` | 默认 `null`，无该维度部署时限；提供时须为正整数秒 |
| `MAKO_BACKEND_EXPORT_MAX_FRAMES`／`MAKO_BACKEND_EXPORT_MAX_DURATION_US`／`MAKO_BACKEND_EXPORT_MAX_FPS` | 默认 `null`；显式值须为正整数 |
| `MAKO_BACKEND_EXPORT_MAX_CANVAS_WIDTH`／`MAKO_BACKEND_EXPORT_MAX_CANVAS_HEIGHT`／`MAKO_BACKEND_EXPORT_MAX_RAW_FRAME_BYTES` | 默认 `null`；显式值须为正整数 |
| `MAKO_BACKEND_EXPORT_MAX_MEDIA_BYTES`／`MAKO_BACKEND_EXPORT_MAX_AUDIO_BYTES`／`MAKO_BACKEND_EXPORT_MAX_COMPRESSED_AUDIO_DURATION_US`／`MAKO_BACKEND_EXPORT_MAX_ARTIFACT_STORAGE_BYTES` | 默认 `null`；显式值须为正整数 |
| `MAKO_BACKEND_ANALYSIS_TIMEOUT_SECONDS` | 默认 60，1～60 |
| `MAKO_BACKEND_AUDIO_PREPARATION_TIMEOUT_SECONDS` | 默认 60，1～120 |
| `MAKO_BACKEND_FFMPEG_PATH`／`MAKO_BACKEND_FFPROBE_PATH` | 导出／音频分析／音频准备 Worker 使用的可信绝对路径；未设置时从 `PATH` 绝对目录解析 |
| `MAKO_RENDER_BACKEND` | `cpu`｜`vulkan`（未设置默认 `cpu`）；`vulkan` 映射为公开 `gpu` |
| `MAKO_PREVIEW_TRANSPORT` | 桌面连续流传输覆写（`shm`｜`dma-buf`）；详见 [#preview-transport-01160](#preview-transport-01160) |

Kestrel 限制：配置单资源大小时请求 body 最多该配置＋64 KiB，未配置时不设该 body 字节上限；64 并发连接、16 KiB 请求头、15 秒头读取超时。Linux x64 部署与启动入口参考 [backend-web-host](../../tools/backend-web-host/README.md)；私有 snapshot／Worker／PNG 合同不是 HTTP 客户端 API。

## 16. 维护与验证边界

本规范以 [ServerEndpoints](../../src/MakoKaraGenerator.Backend.Server/ServerEndpoints.cs)、[Contracts](../../src/MakoKaraGenerator.Backend.Contracts/BackendContracts.cs) 及 Hosting 实际校验为准。任何涉及路由、DTO、命令分型或读写模型字段的改动，必须同步更新 `backend/tools/backend-api-contract/` 与 `frontend/src/protocol/`，并用 `freeze.py --write` / `--check`、`validate.py` 与前端 `contract.test.ts` 核对零漂移。离线合同检查仅证明 wire 形状与边界一致性，不替代真实 Worker、媒体编码、像素输出或浏览器端验收。

<a id="basic-business-0950"></a>
## 17. 基础工程业务

### 17.1 授权单层目录

`GET /api/v1/file-roots/{rootGrantId}/entries?relativePath=&offset=0&limit=100` 使用启动器已有 `rootGrantId`，只列直接子目录（Ordinal 排序，最多扫描 4096 项，单页 1..100）；`isProject` 仅表示存在普通工程入口文件，不载入工程或探测媒体。越界、链接或超限整体拒绝。

### 17.2 工程改名与资源清单

- `project.rename`：提供显式 `name`（非空白、原输入 ≤ 256 UTF-16 units，按 Trim 后保存，不移动目录）；同名 no-op。
- `GET /api/v1/project-sessions/{id}/resources?expectedRevision=R&offset=0&limit=100`：返回精确修订下工程实际引用的资源闭包（按 `resourceId` Ordinal 排序、去重并合并 `roles`），不混入无关上传。覆盖当前音频、背景声明、已采用分析、直接效果包（展开为只读 `effectPackageManifest` 与 `effectPackageFile`，不提供 `assetId` 或下载链接）和预设快照及其包。清单先受 20,000 项 / 1 MiB 预算约束再分页。（注：原 `POST .../resources/package-asset` 路由已于 1.60.0 退役。）

### 17.3 来源与 TTML 全文档歌词评估、确认与下载

- `POST /api/v1/project-sessions/{id}/lyrics-export-plans`：`expectedRevision/format/options/metadata`，可选 `scope`（`branch` 要求非空 `branchId`；`document` 仅允许 `ttml.project` 且禁止 `branchId` 含 `null`）。`format` 为 `lrc.plain/lrc.enhanced/ttml.project/ttml.amll`。201 返回 `planId`、核心损失计划与 `requiresLossAcceptance`。
- `POST /api/v1/project-sessions/{id}/lyrics-exports`：`expectedRevision/planId/acceptLosses/metadata`，有损失时须 `acceptLosses:true`，201 返回 `exportId`、`contentUrl` 与实际报告。
- `GET|HEAD /api/v1/lyrics-exports/{id}/content`：认证读取固定 UTF-8 字节（`.lrc` `text/plain` / `.ttml` `application/ttml+xml`），支持 ETag/Range/HEAD。计划与产物保留 300 秒（单 client ≤ 8、全局 ≤ 32）。

### 17.4 替换/清除工程音频

`audio.replaceAsset`（授权 `assetId`）在 Writer 外经受管理 Worker 准备后再次核对修订提交，清除已采用分析并保留音频与波形的撤销/重做引用；`audio.clear` 清除音频、媒体声明、分析与波形。两者均不改 `outputDurationUs` 或歌词时间。

### 17.5 完整 `.mktpl` 归档传输

- `POST /api/v1/template-libraries/{id}/imports/preflight`：仅允许 `personal`，提交 `assetId/metadata` 解析全归档，201 返回一次性 `preflightId`（保留 300 秒）。**合同 1.71.0 起**：归档 `schemaVersion` 与当前模板版本不匹配时返回 422、`code:"commandRejected"`、`failureCode:"TemplateVersionMismatch"`、`field:"schemaVersion"`，消息包含实际与预期版本。
- `POST /api/v1/template-libraries/{id}/imports`：绑定 `expectedRevision/preflightId/metadata`，为导入模板生成新 ID，一次 CAS 整体导入。
- `POST /api/v1/template-libraries/{id}/exports`：提交 `expectedRevision/templateIds`（1..100 项）/`metadata`；内置模板在归档内映射为 `exported:<原builtinID>`，返回 `exportId` 与 `contentUrl`。
- `GET|HEAD /api/v1/template-transfers/{id}/archive`：认证下载 `MakoKara-templates.mktpl`，支持 ETag/Range/HEAD。归档及完整解压各 ≤ 256 MiB、单文件 ≤ 64 MiB、≤ 1024 项。

### 17.6 最终静态预设样式与来源解释

`GET /api/v1/project-sessions/{id}/resolved-style?expectedRevision=R...` 按真实上下文解析工程/分支/节点祖先（遵守 `includeDescendants`）/片段/行/词元的静态预设与手动覆写叠加（`resolution:"staticPresetHierarchy"`、`finalPixelAppearance:false`）：

- **查询方式（1.70.0 起扩展）：** 支持两种精确查询组合（拒绝未知字段与重复参数）：
  1. 行或词元目标（不传 `targetKind`）：必填 `branchId` + `lineId`，可选 `tokenId`、`clipId`、`nodeId`（必须等于实际推导的片段与容器/调度槽位，`FollowPrimary` 不假造独立 Karaoke 槽位，`nodePath` 包含动态 `text` 叶节点）。
  2. 更高层级目标（传 `targetKind`）：`targetKind=project`（无目标 ID）、`branch`（`branchId`）、`node`（`nodeId`）、`clip`（`branchId` + `clipId`）。
- **响应内容（1.71.0 / 1.72.0）：** 返回 `context`、`definition`（保留原始表达式源码的有效定义）、`style`（按当前上下文求值后的静态样式，表达式失败槽位回退到静态值）、49 个持久属性的 `sources`、`evaluationDiagnostics`（必填数组，每项 `{propertyPath, code, message}`）、`hasExpressions` 与有序 `effectivePerformers`（已过滤被移除的演唱者）。预算上限 1 MiB / 20,000 项，超限 413。

### 17.7 clip 成员扩缩与显式拆合

仅接受独立计时 Karaoke 来源的连续唯一成员（1..1000 行）：
- `orchestration.setClipMembers`：`branchId/clipId/lineIds`，保原身份/名称/容器/调度上下文。
- `orchestration.splitClip`：`branchId/clipId/splitBeforeLineId/newClipId`，左段保原 ID、右段用显式 `newClipId`，验证所有成员调度时间与槽位不变。
- `orchestration.mergeClips`：`branchId/clipIds/targetClipId`，合并同容器/上下文且连续的片段，保 `targetClipId` 身份与纯静态一致的应用（冲突则返回 `ReferenceConflict`）。

成功返回 `clipMembersResult`。

<a id="18-ttml-与独立注音时间轴0960合同1270"></a>
## 18. TTML 与独立注音时间轴

### 18.1 片段读模型与严格命令

`lyrics/window` 的每个 `rubyAnnotations[]` 必返 `segments[]`，每片段包含 `id/text/time/timingStatus`（端点为 Int64 十进制字符串，缺失省略）。七种严格命令为：`lyrics.setRubySegmentTime`、`lyrics.clearRubySegmentTime`、`lyrics.setRubySegmentText`、`lyrics.addRubySegment`（四级 `target` + `text` + 必填可 `null` 的 `afterSegmentId`）、`lyrics.removeRubySegment`（删末片段同时移除注音组）、`lyrics.reorderRubySegments`（四级 `target` + `orderedSegmentIds`）与 `lyrics.setRubySegmentTimes`（1..1000 项）。四级目标为 `branchId/lineId/tokenId/rubyId`，五级追加 `segmentId`。成功返回可选 `rubyResult`，changeSet 使用 `lyricsRubyTiming/lyricsRubyContent`。

### 18.2 TTML 导入、完整 document 导出与报告

上传/创建/导入接受 `application/ttml+xml`。标准 TTML、AMLL profile 与 mkg 项目 profile 分别按各自时间约定解析，`ttm:agent` 与 `x-bg`/`x-translation`/`x-roman` 映射为具名分支。多分支文档使用 `existing`、`newBranch` 或 `configuredBranch` 再次导入时须指定 `options.sourceBranchId`（可省不可 `null`），使用 `destination.kind:"allSources"` 时一次性追加全部分支为新来源且禁止与 `sourceBranchId` 同用。

导出 `scope:"document"` 仅支持 `ttml.project`（禁止 `branchId`），响应 `branchId` 显式 `null`，保完整分支、关联、`PrimaryLineId`、raw 微秒、状态与 ruby 参数；`LyricsExportReportDto` 返回 `writtenRubySegmentCount`/`skippedRubySegmentCount`/`droppedRubySegmentTimeCount` 及 AMLL 消费端毫秒舍入/精度损失计数。

### 18.3 持久化、采样与渲染边界

当前歌词 Schema 为 **22**（严格版本保护，拒绝不兼容版本）；`DiagnosticCode.RubySegmentOutsideParent=57` 提示超父区间但不自动夹紧。timed 片段按自身半开区间计算进度与高亮裁切，无独立时间片段沿基础 token 规则。

<a id="ruby-style-01150"></a>
## Ruby 大小与距离

静态样式包含 `ruby.relativeScale`（有限正数）与 `ruby.gapPx`（有限非负数），支持 `project/branch/node/clip/line/token` 继承、模板定义与预设应用；标记外观不含这两项。局部 `styles.patch` 传显式 `null` 表示遮蔽上层、使用歌词自身原始参数，`styles.restore` 移除本层覆写恢复继承。工程／歌词／模板当前 Schema 为 **43 / 22 / 11**，不兼容版本按严格拒绝处理。

<a id="preview-transport-01160"></a>
## 桌面连续预览多设备与传输协商

桌面端连续预览流接口 `/api/v1/gpu-preview-streams` 支持 `api:"vulkan" | "cpu"`，并在 `GpuPreviewStreamState` 返回必需字段 `transport`（`"dma-buf" | "shm"`）。传输覆写仅由启动环境变量 `MAKO_PREVIEW_TRANSPORT=shm|dma-buf` 控制：

- **协商与零静默降级：** Linux 下未设置 `MAKO_PREVIEW_TRANSPORT` 时 `vulkan` 默认 `"dma-buf"`、`cpu` 默认 `"shm"`；显式 `shm` 时双设备均走 `shm`；显式 `dma-buf` 叠加 `api:"cpu"` 以 `422 commandNotSupported` / `failureCode:"PreviewTransportUnsupported"` 拒绝，绝不静默降级。
- **生命周期：** `vulkan` 复用预热备用池，`cpu` 按需冷启动轻量 Worker 且与 GPU 共享单主机最多 2 条活动流配额。含 SDK v2 效果的工程在 `api:"cpu"` 下返回 `commandNotSupported` / `PackageBackendUnsupported`。

<a id="gpu-stream-recovery-1580"></a>
## 桌面连续预览流权威查询与配额回收语义

- `GET /api/v1/gpu-preview-streams`：返回当前客户端名下全部连续预览流权威状态（`GpuPreviewStreamListResponse`），用于对账 `OutcomeUnknown`、配额占用与最新 `streamRevision`。
- `GpuPreviewStreamState` 可选布尔字段 `quarantined`（仅进入隔离时为 `true`）。已隔离流保留配额直至服务进程退出，对其发起关闭或来源/尺寸变更返回 `503 previewUnavailable`（保留隔离 `failureCode`）；工程会话关闭完成时（`project.closed`）服务端兜底关闭绑定该工程且未隔离的活动流。

<a id="ruby-spacing-0970"></a>
## 19. 自动 ruby 水平间距

预览、同帧测量与渲染共享自动 ruby 墨迹间距求解：当聚合 ruby 垂直墨迹区间有严格正长度交集时，按视觉单调顺序在合法完整字簇/基础 token 刚性组间插入最小正向平移，使水平墨迹间距至少为两段连续排版的自然接缝且不少于 1 个缩放前布局像素。注音对齐、自然 overhang 与进度路径边界沿最终位置保持一致；联合墨迹受容器 `maxWidthRatio` 与 `safeArea` 统一缩放。

<a id="public-package-preview-0980"></a>
## 20. 历史：直接效果包公共项目预览

> 历史注记：本节保留早期的直接效果包公共项目预览说明与至今共用的公共诊断/兜底规则；当前工程/媒体/字体/预设统一接入方式见 [§23](#unified-runtime-input-01020)。

### 20.1 来源与实际能力

实际 Worker 协商成功后公布 `package-lyrics-scene-v1`；服务端核对 `EngineIdentity`、SDK/shader profile 与 `diagnosticsVersion`，不匹配返回 503 `previewUnavailable`（`WorkerPackageProfileMismatch` / `WorkerPackageUnavailable`），运行失败通过 `renderFailureCode`（如 `WorkerPackageCompilationFailed`、`WorkerRuntimeDiagnosticError`、`WorkerPackageTimedOut`）报告。

### 20.2 固定输入与生命周期

在唯一 Writer 内固定修订、snapshot 与资源引用，Worker 外编译执行；包字节一次 open 固定，总字节上限已扩至 16 MiB（200,000 源值）。关闭/失败/换代完整归还资源引用。

### 20.3 完整公共诊断

`GET /api/v1/preview-sessions/{id}/diagnostics` 的 `BackendDiagnosticDto` 按 `originKind` 携带互斥载荷（未使用字段省略）：

| `originKind` | 载荷字段 | 完整内容 |
|---|---|---|
| `compileSource` | `source` | `packageId/revision`、可选 `instanceId/exportId`、`code/message/isError`、可选 `path/line/column` |
| `imageEffect` | `imageEffect` | `instanceId/artifactHash`、`graph{packageId,revision,exportId}`、`inputId/code` |
| `material` | `material` | `owner`（`script` 或 `source` union，其中 `source.slot` 为 `0..3`，3 为已唱描边）、`material{packageId,revision,exportId}`、`inputId/code` |
| `runtime` | `occurrence` | `epoch/sequence/instanceId/artifactHash/stage/timeUs/location?/package?` |
| `transportFailure` | 无 | 无真实 runtime occurrence，不伪造源码/图/材质发生 |

**缺背景媒体与透明背景兜底：** 透明输出无背景（`TransparentBackgroundDependency`）或不透明输出无可用背景媒体（`BackgroundMediaUnavailable`）时，预览、导出与同帧测量均不再整帧失败：声明必需 `BackgroundMedia` 输入的图效果旁路为原样，材质退回包内兜底外观，诊断 `severity` 为 `warning`（message 写明原因）；可选 `BackgroundMedia` 输入以工程底色代替且无诊断。`compileSource.isError` 或 `runtime` Error 仍禁止发布新帧。

### 20.4 分页、预算与恢复

公共完整诊断数组最多 768 项 / 512 KiB UTF-8（runtime 与各包类最多 256 项，三包类合计 512 项），每页最多 128 项 / 最多 32 页；超限 `failed`（`diagnosticLimitExceeded` / `PreviewDiagnosticsBudgetExceeded`），不截断。

<a id="backend-author-p4"></a>
<a id="21-无-gui-作者草稿与源码采用0981合同1320"></a>
## 21. 无 GUI 作者草稿、试样与个人配置库

### 21.1 草稿创建、认领、配置与源码

- `POST /api/v1/drafts`：从授权 `packageAssetId` 或精确个人配置库 `configurationId + expectedConfigurationRevision` 建立持久草稿，仅由当前 owner 客户端操作（每客户端最多 16 个草稿 / 合计 256 MiB）。
- `GET /api/v1/drafts` / `GET /api/v1/drafts/{id}`：读取当前客户端拥有的草稿（含 `draftRevision`、`currentSourceRevision`、编译摘要、`canCompile`、`configuration`、`sampleOptions`、`packageVersion`/`sdkVersion`）。
- `GET /api/v1/profile/author-drafts` / `POST /api/v1/profile/author-drafts/{id}/claim`：发现本机 profile 草稿并按 `expectedDraftRevision` + `expectedOwnershipRevision` 双 CAS 认领 `orphaned`/`dormant` 草稿。
- `GET /api/v1/drafts/{id}/sources?expectedDraftRevision=...&sourceRevision=...`：读取保留源码修订的 C# 文件与包身份。
- `PUT /api/v1/drafts/{id}/configuration`：更新完整配置（`name/exportId/parametersJson/relativeTarget/readScope/branchInput/fixedSeed/overlayLayer`，`fixedSeed` 为 UInt64 十进制字符串或 `null`）；SDK2 C# 来源变化时须先有该精确源码的成功编译记录（否则 422 `AuthorSourceCompilationRequired`）。
- `POST /api/v1/drafts/{id}/source-revision-jobs`：提交全部 C# 文件生成新源码修订（相同字节保留原修订与摘要）。
- `DELETE /api/v1/drafts/{id}`：按精确 `expectedDraftRevision` 删除草稿并释放固定包。

### 21.2 包文件编辑、源码检查与资源整份替换

- `GET /api/v1/drafts/{id}/package-files` / `PUT /api/v1/drafts/{id}/package-files`：读取并原子保存 `manifest.json` 及全部文本文件（`csharp`、`shader`、`shaderProgram`、`graph`、`svg`、`svgResource`；单文件 ≤ 4 MiB、合计 ≤ 16 MiB、最多 256 个文本文件、JSON ≤ 32 MiB）。
- <a id="author-package-replacement"></a>**整份替换包内图片与字体：** 能力 `author.drafts.package-files.replace` 存在时，`PUT .../package-files` 可传 `replacedFiles:[{path,assetId}]` 与 `baseSourceRevision`，将 `image` 或 `font` 文件整份替换为已上传资源（须同格式且通过解码/字体目录校验，单文件 ≤ 64 MiB，清单 sha256 重算；SVG 属文本按文本保存）。只读检查接口 `POST /api/v1/drafts/{id}/package-file-replacement-inspection` 返回原/新尺寸或字体家族名及 `imageSizeChanged`/`fontFamilyChanged` 提醒。
- `GET /api/v1/drafts/{id}/source-inspection?expectedDraftRevision=...&sourceRevision=...`：只读检查精确保留源码声明（最多 8 MiB）。仅准入 SDK v2 包（`packageVersion: 3`、`shaderProfile: "skia-ganesh-3.119.4-v2"`）。
- `GET /api/v1/drafts/{id}/source-revisions`：分页读取保留源码修订与编译摘要。
- `GET /api/v1/drafts/{id}/package` 与 `GET /api/v1/script-configurations/{id}/package`：按精确修订下载 `.mkfx` 归档（全局最多 2 并发下载槽位，30 秒期限）。

### 21.3 编译、试样预览、验证与采用

- `POST /api/v1/drafts/{id}/compilation-jobs`：可选 `sourceRevision` 与 `executionMode`（省略/`"sync"` 同步返回 200；`"async"` 返回 202 `JobResponse`，成功后经 `GET /api/v1/jobs/{id}/compilation-result` 读取固定源码的完整结果）。编译先对包内全部 SVG 执行静态语义与图片闭包校验，再调用 Roslyn（当前 profile `script-artifacts` 缓存默认 256 MiB，PE/PDB 各 32 MiB、清单 1 MiB）。诊断 ≤ 256 项、完整编译回执 ≤ 48 KiB。最近一次编译摘要由 `GET /api/v1/drafts/{id}/compilation` 读取。
- `POST /api/v1/drafts/{id}/adopt-source-revision`：按 `expectedDraftRevision` + `sourceRevision` + 可选完整 `configuration` 显式采用源码修订（SDK2 C# 要求该精确源码已成功编译）。
- **作者试样预览与验证：** 复用 `POST /api/v1/preview-sessions`（`source.kind:"authorDraft"`、`previewKind:"authorDraft"`、`committable:false`）及 `PUT .../input`；`POST /api/v1/drafts/{id}/validation-jobs` 固定 640×360、30 fps、12 秒、360 帧/输出（`sourceProfile:"author-script-sample-v1"`）。SDK2 作者试样与验证均要求 `gpu`（Vulkan），非 GPU 选择返回 422 `commandNotSupported` / `PackageBackendUnsupported`（`field:"renderBackend"`）。

### 21.4 个人配置库

- `GET /api/v1/script-configurations`、`GET /api/v1/script-configurations/{id}?expectedRevision=...` 与 `POST /api/v1/script-configurations/commands`（严格 `create/replace/copy/rename/delete`）：以个人库 SHA-256 修订 CAS 管理，与工程/草稿修订独立；`create/replace` 的 `source` 严格三选一（固定草稿修订、个人配置修订或授权包引用）。

<a id="project-image-preview-0990"></a>
## 22. 历史：已保存工程图片背景的受管预览

> 历史注记：早期独立的 `project-image-preview-v1` 与 `project-image-export-v1` 已于合同 1.60.0 下线；当前图片与视频背景、包字体、预设与效果包统一由 [§23](#unified-runtime-input-01020) `runtime-project-input-v1` 承载。

<a id="unified-runtime-input-01020"></a>
## 23. 统一 Runtime 输入

工程预览、预设候选、模板固定试样、作者草稿试样、同帧测量、正式验证与正式导出共用统一不可变输入链路：

- Host 在工程 Writer 内固定精确修订、snapshot 及已授权媒体/包资源引用；Writer 外复制/准备媒体与完整包闭包并核对 size/SHA/包修订；进入运行时前再次核对会话身份、修订及关闭状态。
- 当工程包含背景图片/视频、包内字体或预设+效果包时，任务与预览统一使用 `runtime-project-input-v1`；三类基础静态源及直接包仍按各自实际协商的 `sourceProfiles` 选择。
- 包内字体从固定包闭包按家族/字重/斜体与回退链解析，不接受任意本机路径或字体安装请求。模板工坊与作者草稿试样按配方与绑定次序分配固定实例身份，未指定 `fixedSeed` 时使用固定试样种子以保证重复刷新结果稳定。

<a id="p3-template-workshop-api"></a>
## 24. 完整模板与预设工坊

### 24.1 完整定义读取与保存

- `GET /api/v1/template-libraries/{id}/templates/detail?expectedRevision=...&templateId=...&definitionFormat=full` 返回 `definitionAvailability:"fullAvailable"`、完整 `FullTemplateDefinitionDto`（`name/kind/style/properties/effectRecipes/packages`）及只读 `packageClosureDetails`。
  - `properties` 为至多 **49 项**持久样式属性路径（支持纯配方模板且 `properties:[]`）；`style` 保留完整字段、表达源码及包材质（`packageId/revision/exportId/parametersJson`）；`effectRecipes` 保留 `recipeId/name/target/packageId/revision/exportId/parametersJson/overlayLayer/enabled/readScope/branchInput/fixedSeed/configurationId`。`parametersJson`（对象 JSON 字符串）与 `fixedSeed`（UInt64 十进制字符串或 `null`）须无损保留。
  - `packages` 为 `EffectPackageReferenceDto[]`（各来源字段按 `kind` 互斥：`asset`、`library`、`configuration` 或 `project`）。个人库读取总是返回 `library` 引用。
- **从工程固定快照另存模板（合同 1.73.0）：**
  1. 调用 `GET /api/v1/project-sessions/{id}/preset-applications/{applicationId}/snapshot?expectedRevision=...` 读取工程内该预设应用固定下来的完整模板定义，其 `packages` 自动携带 `kind:"project"`、`projectSessionId` 与精确 `projectRevision`。
  2. 结合同一工程修订下的 `GET .../resolved-style`（使用 `definition` 保留未求值表达式源码）与 `GET .../preset-applications/{applicationId}/recipes`（读取 `effectiveEnabled` 与 `effectiveParametersJson`）构造新的 `FullTemplateDefinitionDto`。
  3. 可选调用 `POST /api/v1/effect-packages/inspect`（传 `kind:"project"` 引用）预检包声明，再提交至 `POST /api/v1/template-libraries/personal/commands`（`create` + `definitionFormat:"full"`）。服务端按工程会话及精确修订解析注册包闭包；工程修订过期返回 409 `revisionConflict`，应用或包修订缺失返回 404 `resourceNotFound`。

### 24.2 包检查

`POST /api/v1/effect-packages/inspect` 接收授权 `packageAssetId`（可带 `expectedPackageRevision`）或互斥的完整 `reference`（`asset` / `library` / `configuration` / `project`）。只读返回包身份、完整 `manifest`/`manifestJson`、参数 schema（`defaultValueJson/minimumJson/maximumJson` 保留文本精度）、导出声明、`bindingKinds`、`inputs`、文件摘要及结构诊断，不编译或执行脚本。

### 24.3 试样选项与完整草稿候选

- `POST /api/v1/template-preview-options`：输入 `savedTemplate` 四引用或 `draft`（支持 `definitionFormat:"full"`），返回可选试样（`workshop-single-line-v1` / `workshop-multi-line-v1`，12 秒 `12000000` µs）、稳定目标 key 及未唱填充、已唱填充和两态各 4 层描边材质槽状态。
- `POST /api/v1/template-preview-sessions`：支持可选 `targetKey`、`materialSlot` 与 `simulatedPerformers`（见 §30.3）；`default-v1` 不支持 `targetKey`/`materialSlot` 且仅支持无演唱者。
- `POST /api/v1/project-sessions/{id}/preset-application-previews`：支持互斥 `source`（`savedTemplate` 或 `full draft`）创建工程预设候选试看。

### 24.4 clips 与高级 Node 应用

工程预设应用、候选试看及读回支持 `{kind:"clips", branchId, clipIds}`（1..1000 个不重复属同来源的 `clipId`）和 `{kind:"node", nodeId, includeDescendants}`（支持原模型合法的高级模板与 `branchInputs`，由 `PresetApplicationTargets.CanApply` 校验兼容）。

<a id="render-backend-selection"></a>
## 25. CPU/GPU 显式选择与连续流

### 25.1 设备可用性与部署默认

`GET /api/v1/render-backends` 返回 `defaultBackend` 与 `backends[]`（`renderBackend`: `"cpu"|"gpu"`、`available`、`api`: `"raster"|"vulkan"`、可用时安全设备摘要 `device` 与不可用时 `unavailableReason`）。公开枚举严格为小写 `"cpu"` 或 `"gpu"`，部署默认由 `MAKO_RENDER_BACKEND=cpu|vulkan` 在启动时固定（未设置默认 `"cpu"`）。设备不可用或执行失败时绝不自动回退。

### 25.2 创建、更新与正式任务

工程/作者草稿预览、模板试样、预设候选、工程/作者正式验证、导出与同帧测量均支持可选 `renderBackend`。创建与任务省略/null 使用启动默认；`PUT .../input` 省略/null 保留当前预览选择；候选测量省略/null 沿用候选固定选择。各对象与报告回显固定的 `renderBackend`。

### 25.3 已有预览只切换设备

`PUT /api/v1/preview-sessions/{id}/render-backend` 接收 `expectedPreviewGeneration`、必填非 `null` 的 `renderBackend` 与 `metadata`，适用于 `project`、`authorDraft`、`template`、`presetCandidate` 四类静态预览会话，保留原固定输入与媒体闭包。同后端为 no-op；异后端成功准备后原子换代、清空旧帧/诊断并排水旧 Worker；失败保留原输入与代次。

### 25.4 错误与边界

非法枚举返回 400 `invalidRequest`；设备层不可用/不匹配通过 `field:"renderBackend"` 返回稳定 `failureCode`：`RenderBackendUnavailable`、`RenderBackendUnsupported`、`RenderBackendMismatch`、`RenderBackendProtocolInvalid`。桌面连续预览流见 [#preview-transport-01160](#preview-transport-01160) 与 [#gpu-stream-recovery-1580](#gpu-stream-recovery-1580)。

<a id="sdk2-m08-particles"></a>
## 26. SDK2 精确粒子与晚期画布输出

### 26.1 包声明、阶段与 GPU 准入

SDK v2 效果包仅准入 `packageVersion: 3`、`sdkVersion: 2.0.x`、`shaderProfile: "skia-ganesh-3.119.4-v2"`（SDK v1 已完全移除）。包清单 `requires` 与 `Overlay/canvas` 输出已接入：`particles.continuous`、`particles.burst`、`visuals.dots`、`visuals.segments`、`visuals.trails`、`visuals.sprites`。

`emitters` 须声明唯一 `id`、`cursor|burst` 种类及 `1..5,000,000` µs 的 `maxLifetimeUs`。执行顺序为：固定 `Declare`/计划准备 → 当前文字 → 出生时刻最终文字锚点补算 → 解析存活粒子 → 可选 `EvaluateVisuals`。SDK2 效果运行要求 GPU（Vulkan）；在 CPU 后端上预览、验证、导出或测量均以 `422 commandNotSupported` / `PackageBackendUnsupported`（`field:"renderBackend"`）拒绝，不回退 CPU。

### 26.2 出生、寿命、锚点与生产管线规则

- 粒子以实例、发射器及完整 Continuous/Burst 来源构成结构身份；存活条件 `birthUs <= timeUs < deathUs`，闭出生窗 `[max(0, timeUs - 5,000,000), timeUs]`。
- 出生锚点默认 `Exact` 采样，显式 `Continuous120Hz` 仅在完整必要文字依赖同区段连续时按固定网格插值。纯实例仅在绑定范围于当前时刻有在场内容时被调用。
- 生产管线默认关闭逐像素检查（仅在作者试样、校验任务与进程内编译校验开启）；图/材质按对象实际墨迹、装饰外扩与采样偏移收紧工作框并按输出像素对齐，对已知空部件跳过捕获并复用共享空层；注音装饰（描边/阴影/辉光）按 `relativeScale` 缩放；扫字羽化与高亮峰叠加于本态填充与描边上（包材质羽化过渡带按交叉淡化合并为单层）。

### 26.3 独立预算与诊断

| 范围 | 默认上限 |
|---|---|
| 单粒寿命／清单最大发射器数 | 5,000,000 µs／32 |
| 准备账本（全部实例累计） | 发射器每实例 32；速率段与启用窗合计 4096；来源区段与 episode 合计 200,000；Burst 行 50,000；256 MiB |
| 精确整数 | 4096 bits |
| 一次帧查询 | 完整出生 50,000；Alive 20,000；反解操作 4,000,000；拖尾节点 200,000；64 MiB |
| 最终锚点补算 | 唯一时刻 4096；实际文字实例调用 32,768；未来端点 1024；挂死保护 15,000 ms |
| 最终锚点 memo | 2048 条目／64 MiB |

准备、查询与晚期错误沿 `runtime` 诊断载荷传播具名原因（如 `InvalidParticleDeclaration`、`ParticlePrepareBudgetExceeded`、`LiveParticleBudgetExceeded`、`FinalParticleAnchorUnavailable`、`VisualOutputBudgetExceeded`）。

<a id="sdk2-m09-svg-warp"></a>
## 27. SDK2 Warp 与固定 SVG

正式准入 `token.warp`、`cluster.warp`、`mark.warp`、`visuals.paths`、`resources.svg.vector`（`PathBatch`）与 `resources.svg.atlas`（`AtlasSpriteBatch`，需同时声明 `visuals.sprites`）。

SVG 使用 `svgResourceVersion:1`、`mako-svg-static-1/grammar-2` 受控内存闭包，拒绝外部 URI、脚本、动画、文字/机器字体及 `clipPath` 内 `g/symbol/use`。作者编译前自动执行全部 SVG 静态语义与图片闭包校验（失败返回包内逻辑路径与错误码，不创建 native 资源）。

<a id="sdk2-m09-graph-material-group"></a>
## 28. SDK2 图绑定、Base 材质、真实组与宿主媒体特征

SDK 接口详见 [SDK 2.0 参考](../../../docs/style-reference/script-sdk-v2.md#10-图绑定与材质参数)。

### 28.1 完整图值、动态 Transform 与事务

`TextOutput.BindGraph` 整体替换 `GraphBindingValue`（固定 `GraphHandle`、`ParameterValues`、逐节点 uniform 与 `Transform` 覆盖）。`image.graph` 已准入 `Family`/`Line`/`Mark`（以及满足组门禁的 `Group`），支持无 DLL 直接图。

### 28.2 最终材质 uniform 与独立 Base

`material.uniform` 通过 `TextOutput.SetMaterialUniform` 定位真实 `Family`/`Base`/`Mark` 的 `UnsungFill`/`SungFill`/`UnsungStroke`/`SungStroke` 部位、固定 `MaterialHandle` 与 `nodeId/name`。独立 Base 包材质已接通两态填充、描边与 uniform（Base 捕获不含 Ruby）。

### 28.3 真实组、独立颜色／擦除与 owned Below

组图须同时声明 `image.graph` 与 `image.graph.group`，仅允许 `Project` 或显式 `Node` 授予的真实运行父树范围。主画布沿父树隔离（子材质/子图/子组先完成），保留独立预乘颜色 C 与擦除 E（`C + B*(1 - E)`）；`BackdropBelow` 固定进入组前的前缀并重绘 `BehindText` 批次。

### 28.4 固定预算与诊断

| 范围 | 固定限制 |
|---|---|
| 填充、描边、材质 uniform | 每个真实 `TextTarget` 共 256 次，按态及实际描边层数计费，空描边每态算一次 |
| 图绑定写入 | 每帧 256 次，含覆盖与更新 |
| 临时辉光和阴影 | 每帧共 256 条，声明期每实例另限 256 个辉光槽 |
| 临时材质层 | 每帧 256 个不同的（实例、层号）组合，每层含首次追加共 256 次写入 |
| 共享验证预算 | 图、材质、临时装饰和材质层的原始写入共 65,536 个标量、8 MiB 保守验证字节 |
| 组调度 | 32 层递归、256 层祖先、4096 运行单元、256 组绑定、256 图结果 |
| 活动来源与实际工作 | 512 活动来源层、8192 累计捕获／图／合成 pass |
| Below 重绘 | 4096 批次、200,000 实际图元／轨迹点 |
| 默认图／表面账 | 每图 32 pass、每帧 256 活动表面、会话 512 MiB 估算像素存储、表面每边 8192 像素 |

SDK 单次求值与宿主跨实例合成分别检查上述输出预算。不同装载的字族、基础字及标记有各自的材质写入计数。同一目标的多个实例共享整帧额度。被替换的写入仍消耗验证预算。更新临时材质层只增加该层写入次数和验证开销。

`GraphOutputBudgetExceeded` 表示输出超限，诊断指出受限项目和数值。运行时写入还附带作用域、操作与目标。连续预览在已有的诊断摘要中优先展示引擎生成的预算错误，摘要仍限 4 项、每条消息最多 192 个 UTF-16 代码单元。静帧和导出通过已有的失败诊断提供详情。

组调度与图形表面各自使用 `GroupCompositionBudgetExceeded` 和 `ImageSurfaceBudgetExceeded`。表面字节按每路渲染会话共享，包含固定包图片与仍存活的中间存储。并行导出的不同渲染通道分别计量。

### 28.5 固定场景目录纯度准入

SDK2 作者可在纯函数中读取固定 `SceneCatalog` 中的 `SourceNode`、`SourceProgram`、`SourceClip` 与 `SourceCue` 全部只读值并进入递归只读 `PreparedEffect`。

<a id="sdk2-m10-media-features"></a>
### 28.6 宿主媒体特征轨

- **跨平台媒体探针：** Server 启动时创建宿主背景分析服务（Windows x64 随受控 `mkg-presentation.exe` 启用并在 128 MiB Job Object 中执行；创建失败仅记 `BACKEND_MEDIA_FEATURES_UNAVAILABLE` 并由依赖包走 fallback）。
- **包能力：** v2 包在 `manifest.json.requires` 声明 `media.features` 后，可在根部声明 `mediaQueries`（`id`、`space`: `sourceNormalized|canvasPixels`、`window`: 0..2,000,000 µs）并在导出中为 `pending`、`unavailable`、`noMedia` 三状态提供 fallback；纯函数通过 `frame.Media.Sample(query, rect, timeUs)` 读取。
- **固定输入与重试：** 工程预览/候选等待快速检查（超时按 `pending`），工坊与作者试样最多等待 20 秒，正式验证与导出等待完整分析制品。透明输出固定为 `NoMedia`。分析失败后下次准入按 30 秒 / 2 分钟 / 10 分钟退避重试（最多 3 次）。
- **事件与失败码：** 分析完成对打开的工程会话发 SSE `project.mediaFeaturesChanged`（不改修订与 dirty）。失败码包括 `MediaFeatureOutputMismatch`、`MediaFeatureBindingRequired`、`MediaFeatureBindingMismatch`、`MediaFeatureResultMismatch`。

<a id="preview-frame-inspection"></a>
## 29. 预览帧检查投影与单帧成本

`POST /api/v1/preview-sessions/{id}/frame-requests` 携带可选 `inspect:true` 时，Worker 从同一准备帧生成只读检查投影（不影响 PNG 字节或导出）。成功帧返回 `inspectionUrl`（`GET /api/v1/preview-frames/{frameId}/inspection`），与 PNG 同寿命。

`PreviewFrameInspectionResponse` 包含帧身份、`inspection`（画布坐标系下的 `tokens[]`、`clusters[]`、`ruby[]`、`lines[]`、`cursors[]`、`particles[]`、`effects[]` 与 Worker 墙钟耗时/分配 `cost`）及 `host`（Host 往返耗时、PNG 编码耗时与字节数）。Web UTF-8 JSON 上限 **262,144 字节**（默认上限：tokens 1000、每字 clusters 16、ruby 8、lines 256、cursors 64、每实例出生点 256、effects 64、每效果源行 64），超出按比例收紧并标记 `truncated` 与 `omitted*`。

导出源材质失败（`originKind:"sourceMaterialFailure"`）详见 §11.3；GPU 流硬失败与隔离见 [#gpu-stream-recovery-1580](#gpu-stream-recovery-1580)。

<a id="30-演唱者和样式表达式合同1710"></a>
## 30. 演唱者和样式表达式

### 30.1 演唱者表与歌词标注

- `GET /api/v1/project-sessions/{id}/performers?expectedRevision=...`：严格唯一 `expectedRevision`（非负十进制 Int64 字符串），读预算 1 MiB / 20,000 项。响应 `revision` 为 JSON Int64 number，`performers[]` 按表顺返回 `id`、`name` 与 RGBA `color`。工程摘要的 `performerCount` 总是返回。
- 工程命令 `performers.add`（可省略 `id` 由服务生成）、`performers.update`、`performers.reorder`（全表身份精确排列）、`performers.remove`（删除保留已有歌词标注中的原始身份，解析时过滤）。演唱者表最多 **64 项**，名称 Trim 后最多 64 UTF-16 code units，ID 最多 128 字符。
- `lyrics.setPerformers`：接收 1..1000 个唯一目标（`branch`、`line`、`token`），`mode` 支持 `inherit`、`clear`（两者省略 `performerIds`）及 `set`、`add`、`remove`、`toggle`（提供 1..64 个身份，按首次出现顺序去重；增删/切换基于提交前同一快照解析继承值）。歌词读模型（`branches`/`lines`/`tokens`）省略 `performerIds` 表示继承，`[]` 表示显式无演唱者，非空数组保留标注顺序。

### 30.2 样式读写与权威求值

- `style` 保留局部源码和静态层级的原始值：材质 `kind:"expression"` 提供 `expression` 字符串；渐变提供 `stopsExpression` 时可省略 `stops` 或传 `[]`（读出为 `[]`）；阴影、辉光与扫字高亮保留静态 `color` 并可提供 `colorExpression`。表达式源码上限 **2048 个 UTF-16 code units**。
- `styles.patch` 与 `styles.restore` 支持 **54 条 wire 路径**（对应 **49 个持久属性**，`color` 与 `colorExpression` 共用槽位不能同批写入），`value:null` 可清除 `colorExpression`。
- `GET /api/v1/project-sessions/{id}/resolved-style`（合同 **1.72.0** 扩展）：
  - 返回 `definition`（保留原始未求值表达式的权威有效定义）、`style`（按当前上下文求值后的样式，失败槽位静态回退）、`evaluationDiagnostics`（必填数组，每项 `{propertyPath, code, message}`，无错误时为 `[]`）、`hasExpressions` 与有序 `effectivePerformers`。
  - 演唱者标注变化导致已有表达式求值失败时，读取仍返回 200 并通过 `evaluationDiagnostics` 报告（如 `NonFiniteNumber`）；含表达式的 `styles.patch` 会在受影响的实际行/词元上下文上预检，引入新错误时返回 422 并保留原修订，已有错误可逐属性修改或通过 `styles.restore` 恢复继承。
- `POST /api/v1/style-expressions/evaluate`：接收 `source`、`expectedResult`（`"color"`|`stops`）与可选 `scenarios`（省略/`null` 用无/单/双/三人预设情境，空数组返回空结果；最多 8 个情境、每情境最多 16 个 RGBA 颜色；请求体 ≤ 32 KiB，超限 413）。200 返回 `valid`、`usesPerformer`、根级 `diagnostics`（含 UTF-16 `offset`/`length`）及逐情境 `results`（色标可折叠成纯色时设置 `foldedToSolid:true` 与 `color`）。

### 30.3 工坊、模板归档与固定快照另存

- `TemplatePreviewSessionRequest` 与 GPU 流 `templateSource` 支持 `simulatedPerformers`：`mode` 为 `none`（0）、`solo`（1）、`duet`（2）、`trio`（3）或 `custom`（1..16），省略 `colors` 使用对应预设配色（`custom` 默认三人配色）；`default-v1` 仅支持无演唱者。
- `.mktpl` 模板归档预检遇 `schemaVersion` 不匹配时返回 422、`code:"commandRejected"`、`failureCode:"TemplateVersionMismatch"`、`field:"schemaVersion"`。
- **固定快照另存模板（合同 1.73.0）：** 另存选区/应用时，客户端可结合同一精确工程修订下的 `resolved-style.definition`（保留原始表达式）、`GET .../preset-applications/{applicationId}/snapshot`（返回工程固定完整定义及 `kind:"project"` 包引用）与 `GET .../preset-applications/{applicationId}/recipes`（提供 `effectiveEnabled` 与 `effectiveParametersJson`）构造 `FullTemplateDefinitionDto`，通过 `POST /api/v1/template-libraries/personal/commands`（`create` + `definitionFormat:"full"`）保存为个人模板。

## 31. 本机 MCP 工程授权

### 31.1 GUI 管理授权

桌面版和本地浏览器版共用以下接口。GUI 先从 `GET /api/v1/capabilities` 的 `features` 确认 `mcp.grants`。支持 `mcp.userRequests` 时才能应答用户操作请求。五个接口均使用 §1.1 的客户端 Bearer 和 `X-Mako-Client-Id`，拒绝查询参数。调用者由服务端认证确定，授权只覆盖该客户端已打开的一个工程会话。

| 请求 | 输入 | 成功响应 |
| --- | --- | --- |
| `GET /api/v1/mcp/status` | 无正文 | 200 `McpStatusResponse`，列出当前客户端仍有效的 `grants` |
| `POST /api/v1/mcp/grants` | `McpCreateGrantRequest`，必填 `projectSessionId`、布尔值 `allowEdit` 和 §1.2 的 `metadata` | 201 `McpCreateGrantResponse`，含授权摘要 `grant`、本机地址 `endpoint` 和专用凭证 `token` |
| `POST /api/v1/mcp/grants/{id}/pause` | `McpPauseRequest`，必填布尔值 `paused` 和 §1.2 的 `metadata` | 200 `McpStatusResponse`，返回设置后的授权列表 |
| `POST /api/v1/mcp/grants/{id}/respond` | `McpUserResponseRequest`，必填 `pendingRequestId`、`accept`、`metadata` | 200 `McpStatusResponse`，仅用户接受分享草稿时要求 `draftId` 与 `expectedDraftRevision` |
| `DELETE /api/v1/mcp/grants/{id}` | 路径中的 `id` 为 `grantId`，无正文 | 200 `McpStatusResponse`，返回撤销后的列表。重复撤销、目标不存在或归属其他客户端时均不改变授权 |

每份可编辑授权最多挂起一个 `pendingRequest`，只含 `requestId`、`projectRevision` 与 `action`。拒绝不会改变工程或权限。接受时须核对工程修订。对于 `new`、`open`、`recent`、`recover`、`close`，应答只暂停写入，由 GUI 保留既有的未保存检查、关闭、文件选择与恢复选择。用户取消后需主动恢复写入。原工程关闭即失去授权。对于 `shareDraft`，必须已允许库写入，服务核对草稿归属及精确修订，再把选定草稿加入本授权。分享不更换草稿拥有者。

创建可传整数 `port`（1024–65535）。初始默认 27643，省略时使用已记忆的端口。端口冲突返回 409，字段 `port`，不得静默切换。`McpStatusResponse.port` 返回活动或上次保存的端口。GUI 与 MCP 分别监听，只有 MCP 端口提供 `/mcp`。

两种响应均含 `protocolVersion: "1"`。摘要 `McpGrantDto` 只含 `grantId`、`projectSessionId`、`allowEdit`、`attached`、`expiresAtUtc`、`checkpointCount`、`paused`、`local`、`allowLibrary`、`allowNetwork`、`allowSave`、`allowImportDirectory` 和可选的 `pendingRequest`、`lastEditRevision`、`endpoint`、`activeRoundId`（当前 Agent 制作轮，暂停时仍可能存在）。只有签发响应返回凭证。创建回执可按 §1.2 重试，重放旧回执不会恢复已失效的授权。GUI 用状态查询确认当前授权和绑定情况。

工程不可见时创建返回 404。只读工程申请编辑授权返回 403 `readOnlySession`。每个工程会话最多一份有效编辑授权，重复申请返回 409 `sessionConflict`。每客户端最多同时保有 8 份有效授权，超限返回 429 `resourceQuotaExceeded`。

用 `grantId` 设置本客户端可编辑授权的暂停状态。只读授权返回 403 `readOnlySession`，目标不存在、失效或属于其他客户端返回 404 `sessionNotFound`。`paused: true` 阻止开始新轮、提交编辑和结束本轮，保留绑定和读取权限。`paused: false` 恢复写入。两种操作都不延长租约或授权期限。

`lastEditRevision` 记录此授权最近一次成功改变工程后的修订，使用非负十进制字符串。没有成功改动时省略。空操作、失败和重放旧回执不更新此值。只有与当前工程修订相等时才能据此识别最新编辑来源。

创建请求的 `local`、`allowLibrary` 均默认为 false。启用 `allowLibrary` 需要 `mcp.authoring` 能力及 `allowEdit: true`，只读请求此权限返回 400。每个宿主最多一份有效的本机免令牌授权，重复申请返回 409 `sessionConflict`。

独立凭证授权自签发起最多有效 4 小时。免令牌模式的 `expiresAtUtc` 为 `DateTimeOffset.MaxValue`，表示有效期随会话结束。主动撤销、工程会话关闭、GUI 客户端租约到期或宿主退出都会使授权失效。恢复已过期的 GUI 租约不会重新激活旧凭证。

若支持 `mcp.localFiles`，可编辑授权允许使用本次独立的临时投递目录。桌面用户可另选文件目录。原生对话框通过私有桌面通道的 `mcpImport` 用途为当前 GUI 客户端签发独立的目录句柄。`POST /api/v1/mcp/grants` 可选传 `importDirectoryHandleId`，要求 `allowEdit=true`。同一客户端仅保留最新选择，签发成功消费句柄，同一操作重试返回原回执。只读工程句柄、保存句柄和目录导入句柄不能混用。用户选择的绝对路径不会发给 Agent。仅 Agent 的 `localFiles.inboxPath` 提供独立临时目录路径。文件导入仍需通过制作轮、修订、库权限和资源配额检查。

### 31.2 同机 Agent 连接

Agent 使用创建回执中的完整 `endpoint` 连接当前宿主的 Streamable HTTP 端点 `/mcp`。该端点独立处理 MCP 消息，不计入 `/api/v1` 的 OpenAPI 清单。GUI 身份与 Agent 身份不能互换。

- 独立凭证模式只通过 `Authorization: Bearer <token>` 传递私密令牌，禁止放入 URL、日志或工程。错误或失效的凭证返回 401，禁止回退到免令牌模式。
- 宿主声明 `mcp.local` 且用户显式设置 `local: true` 时，创建回执的 `token` 为空字符串，授权摘要也会提供 `endpoint`。Agent 必须完全省略 Authorization。没有免令牌授权时返回 401。此模式不区分本机进程，开启期间其他本机进程也可行使这份授权。携带任何 Origin 或 Sec-Fetch-Site 的免令牌请求返回 403。

后端校验本机连接、Host 和可选的 Origin，不为 `/mcp` 开放浏览器 CORS。查询参数或 `X-Mako-Client-Id` 请求头会被拒绝（400）。Host 或 Origin 不受允许时返回 403。

Agent 先调用 `mako_attach` 取得当前授权的 `bindingId` 和工程修订。此时摘要中的 `attached` 才变为 true，它表示已绑定，不代表存在持续连接。后续工具携带同一 `bindingId`，由后端定位授权的工程。用 `mako_status` 获取最新修订，按 `expectedRevision` 调用 `mako_project_read`，修订冲突后重新获取状态。调用 `mako_detach` 会撤销该授权，再次协作需要 GUI 重新签发。

`mako_describe` 可在只读或可编辑授权下查询工程内编辑命令。省略 `commandType` 时列出命令名，指定时返回对应的 OpenAPI `schema` 和可达的 `components.schemas`。与 `mako_edit` 共用 `ProjectEditDtoInput.oneOf` 的范围。没有模板库权限时排除 `presetApplications.apply` 和 `presetApplications.update`。暂停期间可查询命令，实际写入仍受授权状态及工程修订约束。

## 32. 工程审片

### 32.1 查看轮次与快照

能力 `mcp.review` 下的接口均按 §1.1 使用 GUI 身份和工程会话归属检查，拒绝查询参数。独立 MCP 凭证或本机免令牌授权不授予这些接口的访问权。

- `GET /api/v1/project-sessions/{id}/collaboration` 返回 200 `CollaborationResponse`，含当前工程修订及从新到旧的 `rounds`。每轮包含轮次标识、工程与审片修订、状态、意见和回复。新轮使用 `preview`（不可变快照 ID、源指纹、画布、帧率、帧数、时长及音轨标志）。兼容记录可带 `film`。两者互斥。提交只需保存工程输入与资源，无需先完成视频编码。
- `GET /api/v1/project-sessions/{id}/collaboration/previews/{artifactId}/frames/{frameIndex}` 仅按本工程轮次取帧。成功返回 200 `image/png`，不携带 GUI 令牌到媒体 URL。当前修订可直接使用画面预览流。
- `GET /api/v1/project-sessions/{id}/collaboration/media/{artifactId}` 按工程读取指定成片。完整读取为 200，单段 Range 为 206，媒体类型为 `video/mp4` 或 `video/webm`。非法或多段 Range 返回 416，无正文。此路径只发布 GET。成片描述中的 `durationUs` 和 `sizeBytes` 是十进制字符串。

### 32.2 批注和决策

`POST /api/v1/project-sessions/{id}/collaboration` 严格接收 `ReviewChangeRequest`。每次携带 `roundId`、`expectedReviewRevision`、`action` 与 §1.2 的 `metadata`。成功后返回 200 和最新的 `CollaborationResponse`。重放回执不会重复决策，成功响应重新读取工程审片状态。

| 操作 | 业务字段和行为 |
| --- | --- |
| `start` | 以 UUID 格式的新 `roundId`、`expectedReviewRevision="0"` 和当前 `expectedRevision` 发起画面批注。制作中应先暂停接管。不得覆盖未提交的意见 |
| `draft` | 全量替换 `notes` 并保存可选 `feedback`。空数组清除批注。整体反馈最多 4000 字符 |
| `submit` / `approve` | 提交意见或批准已保存的草稿，无额外业务字段 |
| `align` / `reopen` | 对齐到当前工程修订或重新开启已批准的轮次。必须提供当前工程的 `expectedRevision` |

每轮最多 100 条批注。每条包含 1～96 字符的 `annotationId`、1～2000 字符的 `text`、`intent`（`change` 或 `approve`）与 `scope`（`project`、`line`、`region` 或 `application`）。工程内目标 ID 每项 1～256 字符。行级批注需要 `branchId` 和 `lineId`，这两个字段总是成对出现。提供 `tokenId` 时也需要这一对 ID。可附带 `nodeId`、`clipId` 辅助定位。应用级批注需要 `applicationId`，给出 `recipeId` 时也必须给出 `applicationId`。

区间批注同时给出 `frameIndex` 和 `endFrameIndex`，两个端点都包含在内。后端按所属轮次验证 `0 ≤ frameIndex < endFrameIndex < frameCount`。单帧不传末帧。

区域批注必须有 `region`。提供矩形时必须给出 `frameIndex`，也可以仅定位到某帧。帧号以零为起点，小于对应的 `preview.frameCount` 或 `film.frameCount`。矩形按有效画面归一化，`x`、`y` 非负，`width`、`height` 大于零，右边界和下边界均不超过 1。

非法输入返回 400，身份门禁失败返回 401 或 403，目标不存在返回 404，修订过时或操作与当前状态冲突返回 409。
