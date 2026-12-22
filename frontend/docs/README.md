# 前端开发者文档索引（`frontend/docs/`）

本目录收录 **MakoKaraGenerator-App** 前端应用（React 19 + TypeScript + Vite 8）的整体架构、严格依赖边界、状态管理与路由设计、后端接口交互协议以及核心编辑/声学/预览渲染链路参考。

> **当前基线**：React `19.3.0` · TypeScript `7.0.2` · Vite `8.3.4` · Vitest `5.0.4` · 协议合同 `1.75.0`。

---

## 1. 架构文档目录

| 文档 | 适用主题 |
| --- | --- |
| [前端整体架构、模块划分与开发规范](architecture/frontend-overview.md) | 严格依赖分层与 `dependency-boundaries.test.ts` 自动化门禁、目录与模块职责全景、7 页无外部 Router 状态导航、Vite 双入口构建、同源代理、许可证合规门禁与测试体系 |
| [状态管理与后端接口交互规范](architecture/state-and-protocol.md) | 轻量 `ObservableValue` 响应式架构、应用级/工程级 Store 生命周期、`MakoClient` 门面、`ClientSession` 认证续期、`ProjectCommandQueue` 串行队列、`EventStream` SSE 重同步、`JobWatcher` 与 `src/protocol/` 零漂移约束 |
| [核心编辑、音频声学与预览渲染链路](architecture/core-pipelines.md) | 歌词三模式打轴/编辑/全文快编、多语种分词与注音、Web Audio/Signalsmith Stretch WASM 保调变速、Web Worker 声学时间轴、编排/外观/样式库工坊/在线市场、桌面 GPU/SHM 与静态 PNG 双轨预览、多音轨视频导出 |

---

## 2. 跨子系统关联文档

- **系统全局视角**：[系统整体架构与全局视角](../../docs/architecture/system-overview.md) · [全仓库文档总索引](../../docs/README.md)
- **后端 API 合同（唯一真值源）**：
  - [冻结 API 清单（`backend/web/api-index.md`）](../../backend/web/api-index.md)
  - [执行合同（`backend/web/api-contract.md`）](../../backend/web/api-contract.md)
  - [前端调用速查（`backend/web/frontend-workflows.md`）](../../backend/web/frontend-workflows.md)
  - [后端 HTTP API 完整规范](../../backend/docs/architecture/backend-api.md)
- **桌面连续预览流**：[桌面连续预览流 v1 合同与架构](../../docs/architecture/gpu-preview-stream-v1.md)
- **开发守则与常用命令**：[AGENTS.md](../../AGENTS.md)
