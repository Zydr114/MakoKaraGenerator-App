# 状态管理与后端接口交互规范

本文档深入说明前端的无第三方状态库响应式架构、应用级/工程级 Store 划分与生命周期、`src/client/` 通信基础设施的可靠性设计，以及 `src/protocol/` 与后端冻结合同的对齐规范。

---

## 1. 轻量响应式状态架构

前端不依赖 Redux、Zustand 或 MobX，而是围绕 [`src/client/observable.ts`](../../src/client/observable.ts) 提供的轻量原语 **`ObservableValue<T>`** 与 [`src/editor/ui/hooks.ts`](../../src/editor/ui/hooks.ts) 中的 React 桥接 Hooks 构建单向数据流：

- **`ObservableValue<T>`**：支持 `get()`、`set()`、`subscribe(listener)`，纯 TypeScript、零框架依赖，使所有 Store 均可在 Node 环境下直接做 Vitest 单元测试。
- **`useObservable(obs)` / `useObservableSelector(obs, selector)`**：基于 React `useSyncExternalStore` 订阅 Store 状态切片，避免无关字段变化引发整页重渲染。
- **后端权威原则（Server-Authoritative）**：工程数据（歌词、编排、样式、演唱者、设置）**以 `Backend.Server` 为唯一权威**，前端 Store 不做乐观本地改写，而是按服务端返回的 `projectRevision` 单调替换读模型缓存。

### Store 生命周期与职责矩阵

所有核心 Store 在 [`src/editor/App.tsx`](../../src/editor/App.tsx) 与 [`src/editor/connection.ts`](../../src/editor/connection.ts) 中按**两级生命周期**管理：

| 作用域 | Store / 实例 | 源码位置 | 核心职责 |
| --- | --- | --- | --- |
| **模块级单例** | `client`（`MakoClient`） | `editor/connection.ts` | 全局唯一后端连接门面 |
| **模块级单例** | `renderDevice`（`RenderDeviceStore`） | `editor/preview/render-device.ts` | CPU / Vulkan 渲染设备探测、偏好持久化与后端切换 |
| **模块级单例** | `ThemeStore` | `editor/theme/theme-store.ts` | 界面风格、明暗模式、色彩强度和各风格的强调色 |
| **工作区** | `useWorkspaceSizes` | `editor/workspace/useWorkspaceSizes.ts` | 按[主题和页面](theme-layout.md)记忆栏宽、时间轴高度、浮窗、侧栏固定和快捷面板状态 |
| **应用级（跨工程存活）** | `TemplateLibraryStore` | `editor/library/template-library-store.ts` | 独立 `.mktpl` 样式模板库读写、分组与导入导出 |
| **应用级（跨工程存活）** | `ComponentLibraryStore` | `editor/library/component-library-store.ts` | 已安装 `.mkfx` 效果包与脚本配置库管理 |
| **应用级（跨工程存活）** | `AuthorDraftStore` | `editor/library/author-draft-store.ts` | 作者草稿、源码修订、编译/300 帧工坊体检与采纳 |
| **应用级（跨工程存活）** | `TemplateThumbnails` | `editor/library/template-thumbnails.ts` | 样式库试样缩略图视口懒加载与缓存 |
| **应用级（跨工程存活）** | `MarketStore` | `editor/market/market-store.ts` | 在线效果市场目录拉取、分面筛选、本地收藏与 SHA-256 安装 |
| **工程级（随 `EditorSession` 启停）** | `EditorSession` | `editor/session/editor-session.ts` | 工程摘要、全部歌词分支行缓存、选区协调、命令发送与按需刷新 |
| **工程级（随 `EditorSession` 启停）** | `AudioController` | `editor/audio/audio-controller.ts` | 音频解码缓冲、保调变速播放、硬件时钟偏移与声学分析协调 |
| **工程级（随 `EditorSession` 启停）** | `OrchestrationStore` | `editor/orchestration/orchestration-store.ts` | 画面结构树、槽位/片段/前奏与几何测量缓存 |
| **工程级（随 `EditorSession` 启停）** | `AppearanceStore` | `editor/appearance/appearance-store.ts` | 六目标静态样式、上下文解析样式（`resolved-style`）、预设应用与配方覆写 |
| **工程级（随 `EditorSession` 启停）** | `ExportStore` | `editor/export/export-store.ts` | 导出预检、硬件编码器选项、MDX-Net 多音轨调性矩阵与导出任务跟踪 |

> 当工程关闭或 `client` 触发 `reset`（如后端进程重启）时，工程级 Store 通过 `useProjectStore` 自动 `dispose()` 并释放资源。

---

## 2. `src/client/` 通信基础设施与可靠性设计

[`MakoClient`](../../src/client/mako-client.ts) 是前端访问后端的唯一门面，内部组合了 6 个核心基础设施组件：

```mermaid
flowchart LR
    Store["EditorSession / 各业务 Store"] --> Mako["MakoClient 门面"]
    Mako --> Session["ClientSession<br/>(登记 / Resume / 心跳)"]
    Mako --> Queue["ProjectCommandQueue<br/>(每工程 FIFO 串行发送)"]
    Mako --> Watcher["JobWatcher<br/>(SSE + GET 权威收敛)"]
    Mako --> SSE["EventStream + sse-parser<br/>(断线重连 / resync)"]
    Session --> Transport["HttpTransport<br/>(Bearer + Receipt + Clock)"]
    Queue --> Transport
    Watcher --> Transport
    Transport --> Clock["ServerClock<br/>(服务端时间偏移校正)"]
    Transport --> Server["Backend.Server (/api/v1/*)"]
    SSE <--> Server
```

### 2.1 `ClientSession`（认证、续期与重启识别）

- **启动握手**：先调用 `GET /api/v1/health/live` 校验 `hostInstanceId` 与 bootstrap 一致；若 `IdentityStore` 存在同 `hostInstanceId` 的历史身份，优先尝试 `resumeClientId + resumeToken` 恢复，失败再走新登记。
- **自动心跳**：按服务端下发的 `tokenExpiresAtUtc` 与 `leaseExpiresAtUtc` 动态计算心跳间隔（最小 `5s`），定期调用 `POST /api/v1/clients/{id}/heartbeat` 续期。
- **防多标签互踢与重启检测**：
  - 遇到 `401 unauthorizedClient` 时，通过 `UNAUTHORIZED_RESUME_COOLDOWN_MS = 60_000ms` 冷却期防止复制标签页互相轮换令牌陷入死循环；
  - 检测到 `409 hostRestarted` 或恢复失败时，将连接状态置为 `hostRestarted` / `needsRegistration`，清空在途队列并发出 `reset` 事件通知 UI 回到安全态。

### 2.2 `HttpTransport`、`ServerClock` 与幂等重试

- **自动注入认证与回执头**：自动附加 `Authorization: Bearer <accessToken>`、`X-Mako-Client-Id`、`X-Mako-Host-Instance-Id`；对有副作用请求生成唯一 `requestId` 并通过 `ServerClock`（以响应内 `serverTimeUtc` 校正本地时钟漂移）计算合法的 `validUntilUtc`。
- **安全重试与未知结果语义**：
  - 仅在网络瞬断或可恢复错误时使用**完全相同的 `requestId` 与载荷**重试（命中后端 `ClientRequestReceiptStore` 幂等重放）；
  - 若请求已发出但连接中断且无法确认服务端是否落盘，抛出 `OutcomeUnknownError`，绝不擅自换新 `requestId` 重发造成重复执行，而是引导上层重新读取权威状态。

### 2.3 `ProjectCommandQueue` 与 `EditorSession` 精确修订刷新

- **每工程 FIFO 队列**：`ProjectCommandQueue` 按 `projectSessionId` 串行发送工程命令，`expectedRevision` 与 `requestId` 均在队列轮到该命令执行时才确定（连续入队两条命令时，第二条自动使用第一条执行后的最新修订），并在发送前支持调用 `guard(currentRevision)` 防止过时 UI 目标套用到更新的修订。
- **增量感知与单飞刷新（Single-Flight）**：
  - `EditorSession` 收到 `ProjectCommandResponse` 或 SSE `project.changed` 后，检查 `changeSet.areas`：
    - 若仅涉及 `orchestration` / `presetApplications` / `performers`（`OWN_READ_AREAS`）且无行变更，则仅更新摘要，由对应页面 Store 自行按修订刷新；
    - 若涉及歌词内容或时间变化，则通过单飞循环以精确 `expectedRevision` 分页重读 `/lyrics/branches`、`/lyrics/window` 与 `/settings`（若读取期间修订再次前进触发 `409 revisionConflict`，最多自动重试 `READ_ATTEMPTS = 20` 次直至收敛）。
  - 刷新完成后按 `reconcileSelection` 与 `SelectionHint` 无缝修复当前选区，保证打轴连打或撤回后光标不丢失。

### 2.4 `EventStream`（SSE）与 `JobWatcher`

- `EventStream` 使用带认证头的 `fetch` 流配合 `sse-parser.ts` 解析服务端事件，自动携带 `Last-Event-ID` 断线续传；
- 收到 `resync.required` 时立即触发全量状态重同步（`GET /api/v1/clients/{id}/state`）；收到 `client.expired` 时触发 `ClientSession` 恢复后重连；
- `JobWatcher` 将 SSE `job.progress` / `job.terminal` 事件与兜底 `GET /api/v1/jobs/{id}` 结合，确保导出、验证、音频分析与作者编译任务的进度与终态始终准确收敛。

---

## 3. `src/protocol/` 协议契约与编码规范

1. **与后端冻结合同零漂移**：
   - `frontend/src/protocol/*.ts` 必须与 `backend/web/openapi.json`、`backend/web/api-index.md` 严格一致；
   - 单元测试 `frontend/test/unit/contract.test.ts` 会直接对照 `backend/web/` 冻结产物校验命令列表、路由与关键枚举，任何不匹配都会在 `pnpm --dir frontend run test:unit` 中立即暴露。
2. **Int64 与微秒精度规范（`src/protocol/int64.ts`）**：
   - 修订号（`Revision`）、微秒时间戳（`Micros`）、事件序号（`eventSeq`）与预览帧序号在 HTTP 传输中为**十进制字符串**，前端统一使用 `int64.ts` 提供的 `isNewerRevision`、`nextSequence` 等 `BigInt` 安全工具进行比较与递增，严禁直接按 JS `number` 做算术比较；
   - 对于仍为 JSON Int64 number 的旧摘要字段（如 `composition.outputDurationUs`），使用 `assertSafeJsonInteger` 防护精度丢失。
3. **统一中文错误映射（`editor-session.ts`）**：
   - 所有后端错误均先通过 `BackendError` 解析 `failureCode ?? code`，经 `FAILURE_TEXT` / `ANALYSIS_FAILURE_TEXT` 映射为面向用户的可读中文提示；未知错误回退展示后端 `message`，绝不把原始 `message` 当作程序分支条件。
