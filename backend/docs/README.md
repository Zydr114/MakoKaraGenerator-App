# 后端开发者文档索引（`backend/docs/`）

本目录收录 **MakoKaraGenerator-App** .NET 10 后端的架构设计、模块职责、并发与任务调度、受管 Worker / GPU 交互、Skia 渲染管线以及完整 HTTP API 规范。

> **当前基线**：.NET `10.0.112`（`backend/global.json`） · 产品版本 `v0.125.0` · 工程 Schema `v38` / 歌词 Schema `v22` / 模板库 Schema `v11` · HTTP API 合同 `1.75.0`。

---

## 1. 架构文档目录

| 文档 | 适用主题 |
| --- | --- |
| [后端整体架构与模块职责](architecture/backend-overview.md) | 19 个 `.csproj` 分层依赖关系、各工程目录与核心类速查、HTTP 合同治理、`.mkgproj` 持久化与 Schema 约束、环境变量配置、媒体/导出/MDX-Net 与 Roslyn 脚本编译实现 |
| [任务队列、会话并发与状态管理](architecture/jobs-and-state.md) | `ClientRegistry` 认证与按需回收、`ClientRequestReceiptStore` 幂等回执、`ProjectSession` 单写者闸门与修订演进、`BackendJob` 状态机与 `BackendTaskScheduler` 三层配额、`ClientEventJournal` SSE 重放与资源租约 |
| [Worker 进程架构与 GPU 调度交互](architecture/worker-architecture.md) | 独立受管 `Backend.Worker` 隔离模型、stdin/stdout 帧协议与命令分发、`WorkerProcessProxy` / `WorkerBackend*Executor` 代理、`GpuWorkerPool` / `GpuWorkerSparePool` 预热备用池与连续预览流三方调度 |
| [Skia 渲染管线与 GPU 后端架构](architecture/render-skia-gpu-backend.md) | `SkiaSceneGeometry` / `ObjectRenderPlan` / `SkiaRenderPipeline` 三层结构、显式 CPU/Vulkan 选择、共享设备所有权、回读与双阶段预览、Vulkan Interop 与 GPU 歌词分区裁切 |
| [当前后端 HTTP API 完整规范](architecture/backend-api.md) | 公共传输规则、认证/回执/错误码、全部 116 条路径与 104 种工程命令的详细行为规范 |

---

## 2. 配套契约与工具文档

- **冻结 HTTP API 合同（唯一真值源）**：
  - [API 冻结清单（`backend/web/api-index.md`）](../web/api-index.md)
  - [API 执行合同（`backend/web/api-contract.md`）](../web/api-contract.md)
  - [前端调用速查（`backend/web/frontend-workflows.md`）](../web/frontend-workflows.md)
  - 机器规范：`backend/web/openapi.json`、`backend/web/examples.json`、`backend/web/contract-manifest.json`
- **构建与合同工具**：
  - [API 合同生成与校验工具（`backend/tools/backend-api-contract/README.md`）](../tools/backend-api-contract/README.md)
  - [独立后端发布与宿主工具（`backend/tools/backend-web-host/README.md`）](../tools/backend-web-host/README.md)
  - [Roslyn 脚本编译器说明（`MakoKaraGenerator.Scripting.Compiler/README.md`）](../src/MakoKaraGenerator.Scripting.Compiler/README.md)
- **原生媒体封装与呈现**：
  - [media-envelope README](../native/media-envelope/README.md) · [media-presentation README](../native/media-presentation/README.md)
- **跨子系统关联文档**：
  - [系统整体架构](../../docs/architecture/system-overview.md) · [桌面连续预览流 v1 合同](../../docs/architecture/gpu-preview-stream-v1.md) · [MKFX SDK v2 实现地图](../../docs/architecture/mkfx-sdk-v2.md)
