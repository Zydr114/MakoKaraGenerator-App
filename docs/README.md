# MakoKaraGenerator-App 开发者文档总索引

本目录面向参与 **MakoKaraGenerator-App** 研发与维护的开发者，提供从系统全局架构、子系统深度设计、HTTP API 合同到 `.mkfx` 特效 SDK 的完整技术参考。

> **当前代码基线**　产品版本 `v0.127.0` · 工程 Schema `v43` / 歌词 Schema `v22` / 模板库 Schema `v11` · HTTP 协议 `v1` / API 合同 `1.96.0`（125 个路径、141 个显式方法、812 个 schema、109 种工程命令）。

---

## 1. 按子系统快速导航

| 领域 | 入口文档 | 核心内容 |
| --- | --- | --- |
| **系统全局** | [系统整体架构与全局视角](architecture/system-overview.md) | 顶层子系统划分、桌面/浏览器双模式进程拓扑、端到端数据流与任务调度、构建/CI/打包架构、跨子系统协作规范 |
| **渲染性能** | [重特效工程性能阶段报告](performance/README.md) | 桌面编辑、时间轴、预览流、单帧、导出与硬件对照 |
| **后端（.NET 10）** | [后端开发者文档索引](../backend/docs/README.md) | 19 个 `.csproj` 分层依赖、单写者会话与异步任务队列、受管 Worker 与 GPU 备用池调度、Skia/Vulkan 渲染管线、HTTP API 完整规范与持久化存储 |
| **前端（React 19 + TS）** | [前端开发者文档索引](../frontend/docs/README.md) | 严格依赖分层边界、无外部 Router 的 7 页状态路由、轻量 `ObservableValue` 状态管理、`MakoClient` 通信与协议契约、歌词/声学/预览/导出核心链路 |
| **歌曲信息与字幕** | [制作片头、角标和片尾署名](song-info-and-stack.md) | 字段引用、相对时间、模板与 MKFX 效果、行内混排与 Stack 排版 |
| **原生桥接（C++）** | [GPU 预览原生库 README](../native/gpu-preview/README.md) | Linux Vulkan DMA-BUF 共享纹理与 Electron N-API Broker（`gpu_preview_broker.node`）、跨平台 SHM 桥接（`shm_bridge.node`） |
| **HTTP API 冻结合同** | [API 冻结清单](../backend/web/api-index.md) · [执行合同](../backend/web/api-contract.md) · [前端调用速查](../backend/web/frontend-workflows.md) | 唯一真值源：`openapi.json`、`examples.json`、`contract-manifest.json` |
| **开发守则** | [AGENTS.md](../AGENTS.md) | 分支模型、发版流程、架构边界、常用构建测试与合同校验命令 |

---

## 2. 专题架构与规范文档

### 2.1 根目录 `docs/` 现有专题文档

- [本机 Agent 连接与工程共编](makokara-mcp.md)说明如何配置原生 MCP 和内置 Skill、免令牌重连、上传效果包、应用模板、纯 MCP 写包、区间批注、上一轮对比、工程交接与批准后交付。[MkfxDevKit](../devkit/README.md)提供独立 CLI 与两份 Skill。
- [MakoKara MCP 开发方案](plan/makokara-mcp.md)与[接入调研和复现实验](plan/makokara-mcp-research.md)说明同机 Agent 共编、逐轮恢复、画面批注和 MkfxDevKit 独立分发的设计与验收计划。
- [统一波形编辑器](plan/unified-waveform.md)说明当前轨叠加、下方多轨对照、自动分行、跨页选区和桌面验收方法。
- [「画面」工作区设计提案](plan/picture-workspace.md)梳理编排与外观共用的选区、预览、属性和时间轴，并列出组件复用边界与验证方法。
- [卡拉 OK 双行智能布局](plan/karaoke-double-smart-layout.md)涵盖短句视觉中心、行宽测量、选区与单句微调。
- **桌面连续预览流**：[桌面连续预览流 v1 合同与架构](architecture/gpu-preview-stream-v1.md) — `/api/v1/gpu-preview-streams` 身份授权、`dma-buf` / `shm` 传输协商、三槽帧生命周期、硬预算与故障隔离（Quarantine）。
- **可编程特效引擎（SDK v2）**：
  - [MKFX SDK v2 实现地图](architecture/mkfx-sdk-v2.md) — 从 `.mkfx` 安装包、Roslyn 编译与纯度分析到 `Declare → Evaluate → EvaluateVisuals` 帧合成与像素落盘的维护者导览。
  - [SDK v2 作者参考](style-reference/README.md) · [章节目录](style-reference/script-sdk-v2.md) · [类型与成员签名](style-reference/08-api-signature-index.md) · [规模与诊断](style-reference/07-limits-and-diagnostics.md)
- **性能基线与演进规划**：
  - [歌词切分与注音优化计划（纯词典与可选 CTC 音频辅助）](plan/lyrics-phonetics.md)
  - [Electron 歌词打轴性能基线与优化建议](lyrics-timing-baseline.md)
  - [预览延迟基线](preview-latency-baseline.md)
  - **[SDK v2 增强与优化计划](plan/mkfx-sdk-v2-enhancements.md)** · [后端治理后续计划](plan/backend-governance-followup.md) · 历史归档：[演进路线](plan/mkfx-sdk-roadmap.md) · [SDK v3 设计](plan/mkfx-sdk-v3-design.md) · [SDK v3 实施计划](plan/mkfx-sdk-v3-plan.md)
- **第三方许可声明**：
  - [音频处理（Signalsmith Stretch）](third-party/audio/README.md) · [内置 UI 字体（OFL-1.1）](third-party/fonts/README.md) · [分词与注音词典](third-party/phonetics/README.md)

### 2.2 后端专题文档（`backend/docs/`）

- [后端整体架构与模块职责](../backend/docs/architecture/backend-overview.md)
- [任务队列、会话并发与状态管理](../backend/docs/architecture/jobs-and-state.md)
- [Worker 进程架构与 GPU 调度交互](../backend/docs/architecture/worker-architecture.md)
- [Skia 渲染管线与 GPU 后端架构](../backend/docs/architecture/render-skia-gpu-backend.md)
- [当前后端 HTTP API 完整规范](../backend/docs/architecture/backend-api.md)
- [本机 MCP 工程授权](../backend/docs/architecture/backend-api.md#31-本机-mcp-工程授权)说明桌面与浏览器 GUI 如何管理授权、暂停写入并识别编辑来源，以及 Agent 如何通过独立凭证或本机免令牌模式连接同一后端的独立端口 `/mcp`。
- [工程审片](../backend/docs/architecture/backend-api.md#32-工程审片)涵盖快照读取、单帧与区间批注、提交与批准、修订冲突处理。

### 2.3 前端专题文档（`frontend/docs/`）

- [前端整体架构、模块划分与开发规范](../frontend/docs/architecture/frontend-overview.md)
- [状态管理与后端接口交互规范](../frontend/docs/architecture/state-and-protocol.md)
- [核心编辑、音频声学与预览渲染链路](../frontend/docs/architecture/core-pipelines.md)

---

## 3. 新开发者推荐阅读路径

1. **建立全局认知**：先读 [系统整体架构与全局视角](architecture/system-overview.md) 与 [AGENTS.md](../AGENTS.md)，理解双端运行模式、进程边界与核心守则。
2. **定位目标子系统**：
   - 改动领域模型、HTTP 接口、渲染或导出 → 阅读 [后端整体架构](../backend/docs/architecture/backend-overview.md) → [任务队列与状态管理](../backend/docs/architecture/jobs-and-state.md) → [Worker 与 GPU 调度](../backend/docs/architecture/worker-architecture.md)。
   - 改动编辑器页面、声学时间轴、注音或前端协议 → 阅读 [前端整体架构](../frontend/docs/architecture/frontend-overview.md) → [状态管理与接口交互](../frontend/docs/architecture/state-and-protocol.md) → [核心编辑与渲染链路](../frontend/docs/architecture/core-pipelines.md)。
3. **跨层修改必查**：凡涉及 `Backend.Contracts`、路由或读写模型字段，务必对照 [后端 HTTP API 规范](../backend/docs/architecture/backend-api.md) 与 `backend/tools/backend-api-contract/README.md` 完成合同冻结与双向回归测试。
