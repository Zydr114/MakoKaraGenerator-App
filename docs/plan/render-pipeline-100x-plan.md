# 渲染管线（导出 + 预览流）极限性能优化计划（目标 10×–100×+）

> **基线分支**：基于 `origin/main`（`8a4ed023`）切出 `perf/render-pipeline-100x`。
> **已确认决策**：
> 1. **删除无意义重复校验**：直接移除导出后 `ffprobe -count_frames` 全片重解码、重复 3–4× 全文件 SHA-256、非必要大视频临时整文件复制、压缩音频全轨 PCM 解码数采样点、以及每次编辑 2× 扫全部署目录算 SHA-256（保留进程隔离、PID/密钥鉴权与 `Quarantine` 故障隔离边界）。
> 2. **导出管线目标推进至 Step 5B**：覆盖 GPU Compute NV12 + 异步 Staging Ring（5A）以及全显存零拷贝直连硬件编解码（5B：Linux Vulkan DMA-BUF→VAAPI/NVENC、Windows Vulkan→D3D11/NVENC/AMF/QSV）。
> 3. **保持全场景 `RgbaF16` 线性渲染架构**：**不启用**纯 sRGB 8-bit 渲染快路径，避免破坏线性色彩空间架构与引入分支漂移。
> 4. **分阶段渐进交付**：按 Phase 0 → Phase 5 顺序执行，每个逻辑步骤通过编译与测试验证后立即独立 `git commit`。

---

## 1. 目标拆解与物理边界

| 维度 | 当前基线 | 目标预期 | 提速倍数 |
|---|---:|---:|---:|
| **预览编辑→首帧延迟（非纯色编辑）** | 1,000–3,500 ms | **15–40 ms** | **30×–150×** |
| **预览编辑→首帧延迟（纯色差量）** | 350–500 ms | **10–25 ms** | **20×–40×** |
| **V2 粒子场景单帧 CPU 准备** | 50–300+ ms | **0.5–3 ms** | **20×–100×** |
| **预览连续播放单帧耗时（重特效 1080p）** | 25–150+ ms | **< 1–3 ms** | **20×–50×+** |
| **1080p60 导出吞吐（视频背景 + 重特效）** | ~5–25 fps (+30~90s 前后置) | **400–1,500+ fps 等效** | **25×–100×+** |
| **Web / 静态 HTTP 预览** | 2 FPS / 1.5–4s | **30–60 FPS / <80 ms** | **15×–30×** |

> **边界说明**：
> - 预览连续播放 FPS 上限受显示器刷新率（60/120/144 Hz）约束，核心目标是把单帧端到端管线耗时压低至 `<1–3 ms`。
> - 纯 CPU 透明导出（`prores_ks` 10-bit 4444）受单软件编码器算力上限约束，主要通过空白/静态帧跳过、GPU 直出 Straight Alpha 与新增高速透明预设提速。

---

## 2. 源码级 Top 12 核心瓶颈审计

| 排名 | 瓶颈描述 | 核心代码位置 | 量级影响 |
|---:|---|---|---|
| 1 | **导出时 `SharedVideoFrameProvider` 被绕过**：`backgroundResolverFactory != null` 导致最多 6 个 lane 各起一个 CPU FFmpeg 进程重复解码 100% 整片视频 | `backend/src/MakoKaraGenerator.Runtime.Hosting/ProjectRenderSessionFactory.cs`, `backend/src/MakoKaraGenerator.Backend.Worker/ProjectRuntimeInput.cs` | 视频背景导出 **3×–10×** 减速 |
| 2 | **导出后 `ffprobe -count_frames` 全片 CPU 重解码 + 3–4× 全文件 SHA-256 + 预复制大视频 + 压缩音频全轨 PCM 解码 + 强制音频重编码** | `backend/src/MakoKaraGenerator.Backend.Worker/StaticExportTask.cs`, `backend/src/MakoKaraGenerator.Media/FfmpegMediaProbe.cs`, `backend/src/MakoKaraGenerator.Backend.Hosting/ProjectSession.RuntimeInput.cs` | 每次导出增加 **10s–120s+** 固定开销 |
| 3 | **GPU 同步 `ReadPixels` + 无压缩 raw BGRA 管道 (500MB–2GB/s) + FFmpeg CPU `swscale` + 再 PCIe 上传 HW 编码器** | `backend/src/MakoKaraGenerator.Rendering.Skia/SkiaRenderPipeline.cs`, `SkiaRenderBackend.cs`, `backend/src/MakoKaraGenerator.Export/FfmpegCommandLine.cs` | 硬锁 1080p/4K 导出吞吐天花板（**3×–10×**） |
| 4 | **无边界全屏 `RgbaF16` `SaveLinearLayer()` + 全屏高斯模糊**：描边/阴影/辉光（含 `PerCluster`）/Lead-in 均传 `Bounds = null` | `backend/src/MakoKaraGenerator.Rendering.Skia/SkiaColorSpaces.cs`, `SkiaRenderPipeline.TextPainting.cs`, `SkiaOverlayRenderer.Glow.cs` | 模糊与离屏渲染像素量放大 **10×–20×**（**3×–15×** 光栅减速） |
| 5 | **V2 粒子每帧求解 5s 窗口内已死亡粒子 + 查缓存前打穿 8-entry 几何缓存 + `BigInteger` GCD 二分** | `backend/src/MakoKaraGenerator.Scripting/Execution/FrameEffectHost.V2Particles.cs`, `FrameEffectHost.V2Anchors.cs`, `Particles/V2/CompiledParticleSchedule.Read.cs` | 粒子场景单帧准备 **10×–100×** 减速 |
| 6 | **每次编辑冷启探测 Worker + 两次全目录部署 SHA-256 + 拆池销毁全套 GPU/媒体资源** | `backend/src/MakoKaraGenerator.Backend.Server/PreviewBackendService.cs`, `backend/src/MakoKaraGenerator.Backend.Hosting/GpuStreamWorkerSession.cs`, `GpuDeploymentIdentity.cs` | 编辑首帧延迟高达 **1,000–3,500 ms** |
| 7 | **`TimelineProjection` $O(N_{\text{tokens}} \cdot N_{\text{lines}})$ 风暴 + 每帧 3–4× 全曲扫描（`PlaybackProjection` & `SourceMaterialCatalog`）** | `backend/src/MakoKaraGenerator.Scripting/Projection/TimelineProjection.cs`, `Rendering.Abstractions/PlaybackProjection.cs`, `Core/Projects/SourceMaterialCatalog.cs` | 会话加载慢 **5×–30×**，每帧白烧数 ms CPU/GC |
| 8 | **逐实例独立 `AssemblyLoadContext` 重新 JIT + 零内存包缓存** | `backend/src/MakoKaraGenerator.Scripting/Loading/ScriptModule.cs`, `Execution/FrameEffectHost.Pure.cs`, `Loading/CompiledEffectPackage.cs` | 逐行模板场景重载慢 **5×–20×** |
| 9 | **文字每 pass 重建 `SKPath`（0% Ganesh 缓存命中）+ 粒子/精灵零合批（逐精灵新建 SkSL Shader 与 ColorMatrix）** | `backend/src/MakoKaraGenerator.Rendering.Skia/SkiaTextLayoutEngine.cs`, `SkiaOverlayRenderer.Sprites.cs`, `SkiaOverlayRenderer.AtlasSprites.cs` | 文本与粒子光栅化慢 **2×–20×** |
| 10 | **预览连续流同步停顿与轮询**：DMA-BUF 每帧 `vkQueueWaitIdle` + 新建 CommandBuffer + 双边 2ms 轮询；SHM 每帧 `gl.getError()` 同步 GPU stall + 主线程 2× memcpy；每帧新建销毁 16.6MB F16 表面；60–120Hz React 全量重渲染 | `native/gpu-preview/gpu-preview.cc`, `Backend.Worker/GpuNativeChannel.cs`, `desktop/gpu-preview/dma-buf-poller.cjs`, `preload.cjs`, `SkiaRenderPipeline.cs` | 预览帧时间与掉帧率放大 **3×–10×** |
| 11 | **多路导出 `PrepareAsync` 全局串行 + 6× 独立 `VkDevice` 争抢 + 零静态帧去重** | `backend/src/MakoKaraGenerator.Runtime.Hosting/ProjectRenderSession.cs`, `backend/src/MakoKaraGenerator.Export/VideoExporter.cs` | 限制多核与 GPU 吞吐上限（**2×–8×**） |
| 12 | **作者草稿/验证模式（`graphPixelChecks: true`）逐节点同步回读 + `ReadOwnedImagePixels` 对 F16 100% miss** | `backend/src/MakoKaraGenerator.Rendering.Skia/SkiaRenderBackend.cs`, `CompiledImageGraph.Drawing.cs` | 草稿实时预览慢 **3×–10×** |

---

## 3. 分阶段实施路线图

### Phase 0：自动化性能基准套件与回归门禁
- 构建离线可复现基准套件（输出结构化 JSON + 关键帧 SHA-256 像素基线），覆盖：
  1. `S1` 基础纯色歌词单帧与导出吞吐；
  2. `S2` 描边 + 阴影 + 辉光 + Ruby + 渐变复杂样式场景；
  3. `S3` V2 连续/爆发粒子密集场景（验证单帧 `PrepareAsync` 与端到端 FPS）；
  4. `S4` 视频背景（多 lane 导出 + 预览缩放）；
  5. `S5` 导出前后置开销拆解（含音频探测/哈希/后校验）与预览单帧 `RenderToPreview` 耗时。
- 每次提交前后均记录基线与优化后数据对比，确保像素一致与真实收益。

### Phase 1：高杠杆“止血”修复（预计综合 5×–20×）
- **1A. 修复导出视频背景 6× 重复解码与冗余拷贝**：
  - 让授权视频源同样接入 `SharedVideoFrameProvider`，多 lane 导出只启动 1 个有序预取解码器；
  - 优化 `VideoBackgroundFrameSource.Copy`（以单次整块 `Buffer.MemoryCopy` 取代逐行 `Marshal.Copy`）与 `SkiaBackgroundFrameController`（双缓冲不可变位图消除每帧整帧复制）；
  - 允许 Vulkan 预览在 `target < source` 且无像素精确源捕获时按目标尺寸整数缩放解码。
- **1B. 删除无意义导出前后置重复校验、重解码与冗余复制**：
  - 导出后校验改 `ffprobe -count_frames` 为 `-count_packets`（消除全片 CPU 重解码）；
  - 移除 `StaticExportTask` 重复 3× 音频 SHA-256 与全轨 PCM 解码数采样点（`CountCompressedSamplesAsync`），条件满足时恢复 `-c:a copy`；
  - 移除导出视频的重复全文件 SHA-256（仅在必要处保留单次流式/最终校验，消除导出后 3 次重读整片）；
  - 缓存 `HardwareEncoderProbe` 进程间/宿主级结果并消除重复探测；背景大视频优先采用硬链接/只读安全引用避免整文件临时复制。
- **1C. 修复 V2 粒子每帧灾难性开销（粒子场景 20×–100×）**：
  - 对未读取死亡列表的效果先跳过 `DeathUs <= timeUs` 的死亡粒子再求解锚点与运动学；
  - `ResolveV2Source` 先对齐 120 Hz 并查 `V2FinalAnchorMemo`，命中后完全跳过 `_sourceGeometry.GetSceneFrame`；
  - 缓存已求解的连续发射出生时间并用 `Int128` 快速路径替代热循环 `BigInteger.GreatestCommonDivisor`。
- **1D. 消除预览流高频低级阻塞**：
  - SHM `preload.cjs` 移除生产模式每帧同步 `gl.getError()`；
  - `SkiaRenderPipeline.RenderToPreview` 复用 `_reusableLinearPreviewSurface`（消除每帧 16.6 MB F16 表面创建销毁；SHM 直接从 F16 `ReadPixels` 写入省一次全屏 Blit）；
  - 解耦 `GpuPreviewController` 每帧 `drawn` 时间码与 React 全树重渲染（按 rAF/低频更新 UI）；
  - 消除 `GpuStreamSession` 双重 `Task.Run` 与事件等待循环内 `CTS`/`List` 分配。

### Phase 2：CPU 准备层、时间线投影与脚本引擎重构（准备 & 重载 10×–30×）
- **2A**：`PlaybackProjection.Sources` 仅遍历 `scene.Lines`；折叠 `PreparedRenderFrame.With*` 链式构建为单次终态构建并消除所有 `.Single(...)` $O(T^2)$ 扫描；`SourceMaterialCatalog.CollectForRuntime` 按 `ProjectSnapshot` `CWT` 缓存并跳过 null `StyleOverride`；缓存 `LyricDisplayScheduleBuilder.Build`；消除 `LyricSampler` 内循环分配。
- **2B**：`TimelineProjection.AddDisplay` 剔除不改变行显隐的 token 时间戳；全曲只构建一次 `PureSourceIndexes` 与 `TimelineIndex` 共享切片视图。
- **2C**：相同 `ArtifactHash` 的多实例共享同一 `ScriptModule` / `AssemblyLoadContext`；引入内存级 `CompiledEffectPackage` 缓存消除编辑重载磁盘锁与重复校验。
- **2D**：多路导出解除纯 SDK v2 `PrepareAsync` 的全局串行 `_prepareGate`；多 lane 共享线程安全 `LayoutCache`（`_ruby` 改 LRU）。

### Phase 3：Skia GPU / CPU 光栅化深度加速（单帧绘制 5×–30×，全程保持 `RgbaF16`）
- **3A**：全部 `SaveLinearLayer()` 传入精确紧致外扩 `Bounds`（`InkBounds + stroke + shadow + 3σ`），将全屏 F16 离屏层与全屏 2-pass 高斯模糊像素数砍掉 80%–95%。
- **3B**：按 `(ShapedLine, drawUnitRange)` 缓存不可变组合 `SKPath` 保持稳定 `GenerationID` 恢复 Ganesh 路径缓存；在像素一致前提下为实色填充引入 `SKTextBlob` 快路径。
- **3C**：粒子与精灵全量合批（`DotBatch`/`SegmentBatch` → `DrawVertices`/`DrawPoints`；`SpriteBatch`/`AtlasSpriteBatch` → `DrawAtlas`/`DrawVertices`，干掉逐精灵 SkSL 与 `ColorMatrix` 分配）。
- **3D**：29 个宿主 SkSL 改 `static readonly Lazy`；Vulkan 预上传 `PackageGraphImages` + 启用 `GRContextOptions.PersistentCache`；CPU 后端分桶表面内存池；缓存 `SkiaGradientFactory`；收紧 `GroupCompositionBounds` 与消除 `ApplyMaterialCoverage`/`SceneCompositionPrefix.Fork` 冗余拷贝；修复 `ReadOwnedImagePixels` 支持 `RgbaF16` 并优化草稿 `graphPixelChecks`。

### Phase 4：预览流“热更新”编辑与零停顿传输（编辑延迟 30×–150×）
- **4A**：消除 `EnsureProfileAsync` / `PrepareRenderBackendAsync` 冷启探测 Worker；删除编辑期 `GpuDeploymentIdentity.Read()` 双次全目录哈希（改为启动校验）；实现 Host↔Worker In-Place `update-input` 热更新（不 detach、不断 socket、不拆 3 槽池、不重做时钟校准），按内容哈希常驻背景媒体解码器与已编译 GPU 资源。
- **4B**：DMA-BUF 每槽预分配 `VkCommandBuffer` + `VkFence` 取代 `vkQueueWaitIdle`、缓存 `vkGetMemoryFdKHR`、探索池级持久导出 FD 复用、以 `epoll`/`uv_poll_t` 干掉双边 2ms 轮询；SHM 使用 `napi_create_external_arraybuffer` 消除 Main 线程第一次全帧 `memcpy` 并解耦流控。
- **4C**：Web 静态预览去除 250ms 轮询与 2 FPS 硬限，保持 Worker 常驻，支持高速 WebP/JPEG 与二进制帧流推送。

### Phase 5：GPU 端到端全显存零拷贝导出管线（5A → 5B，导出终极 10×–100×）
- **5A**：单 `VkDevice` + 多帧在途异步 Staging Ring（取代 6× 独立 `VkDevice` 争抢）；CPU 导出放开核心数上限；实现确定性帧指纹静态帧跳过与静态背景脏区合成；Vulkan Compute 直接输出 **NV12（体积降 62.5%）** + 进程内/高速编码彻底消除 CPU `libswscale`。
- **5B（终极零拷贝）**：
  - **硬件视频背景解码零拷贝直通**：Linux VAAPI/DMA-BUF 与 Windows D3D11VA/NVDEC/Win32 External Memory 直接导入 Vulkan 纹理。
  - **GPU-to-GPU 直连硬件编码**：Linux Vulkan External Memory / DMA-BUF → VAAPI (`h264_vaapi`/`hevc_vaapi`/`av1_vaapi`) 或 CUDA/NVENC；Windows Vulkan Win32 External Memory → D3D11 / NVENC / AMF / QSV，像素全程不离显存。
  - **透明导出专项**：GPU 输出直通 Straight Alpha + 空白透明帧跳过 + 可选高速透明预设。

---

## 4. 实施进展与实测记录

### Phase 0 基线（`8a4ed023`，Debug build，20 核 CPU + AMD Radeon 880M RADV Vulkan，1920×1080@60fps）

| 场景 | CPU 基线 | Vulkan 基线 | 参考帧 SHA-256（CPU / Vulkan） |
|---|---:|---:|---|
| `S1_BasicSolidExport` (120 帧) | 2940.92 ms (**40.80 fps**) | 1780.23 ms (**67.41 fps**) | `abdace9a...` / `f26a9e54...` |
| `S2_RichStyledSingleFrames` (描边+阴影+辉光+Ruby) | 347.12 ms/帧 (**2.88 fps**) | 47.87 ms/帧 (**20.89 fps**) | `deac9484...` / `d2fa74d2...` |
| `S3_V2Particles` (`PrepareAsync` / 端到端) | **51.01 ms** / 113.61 ms (8.80 fps) | **51.12 ms** / 83.45 ms (11.98 fps) | `e74a49a6...` / `1a136095...` |
| `S4_VideoBackgroundWorkerExport` (120 帧 + MP3) | 5674.36 ms (**21.15 fps**) | 3024.03 ms (**39.68 fps**) | `2dfb5bc4...` / `50965a9d...` |
| `S5_PreviewShmStreamFrames` (SHM 40 帧) | 337.24 ms/帧 (**2.97 fps**) | 9.42 ms/帧 (**106.16 fps**, capture 7.12 ms) | — |

> 完整原始 JSON 保存在 `.local/render-perf-bench/bench-phase0-baseline-{cpu,vulkan}-*.json`。

### Phase 1 实测对比（`phase1-final`，同环境 Debug build，1920×1080@60fps）

| 场景 | Vulkan Phase 0 | Vulkan Phase 1 | Vulkan 提速 | CPU Phase 0 | CPU Phase 1 | CPU 提速 |
|---|---:|---:|---:|---:|---:|---:|
| `S1_BasicSolidExport` (120 帧) | 1780.23 ms (67.41 fps) | **760.43 ms (157.81 fps)** | **2.34×** | 2940.92 ms (40.80 fps) | **2605.60 ms (46.05 fps)** | **1.13×** |
| `S2_RichStyledSingleFrames` | 47.87 ms (20.89 fps) | **10.03 ms (99.67 fps)** | **4.77×** | 347.12 ms (2.88 fps) | **329.30 ms (3.04 fps)** | **1.05×** |
| `S3_V2Particles` `PrepareAsync` | 51.12 ms (19.56 fps) | **4.05 ms / P50 3.82 ms (246.65 fps)** | **12.6×** | 51.01 ms (19.60 fps) | **2.81 ms / P50 2.41 ms (356.49 fps)** | **18.2×** |
| `S3_V2Particles` 端到端单帧 | 83.45 ms (11.98 fps) | **7.52 ms (133.06 fps)** | **11.10×** | 113.61 ms (8.80 fps) | **69.63 ms (14.36 fps)** | **1.63×** |
| `S4_VideoBackgroundWorkerExport` (2s 视频背景 + MP3) | 3024.03 ms (39.68 fps) | **1325.09 ms (90.56 fps)** | **2.28×** | 5674.36 ms (21.15 fps) | **4292.42 ms (27.96 fps)** | **1.32×** |
| `S5_PreviewShmStreamFrames` (40 帧) | 9.42 ms (106.16 fps) | **9.73 ms (102.78 fps)** | 持平（另消除每帧 16.6MB 表面分配、生产 `gl.getError()` 与 60-120Hz React 重渲染） | 337.24 ms (2.97 fps) | **328.92 ms (3.04 fps)** | **1.03×** |

> 关键发现：实测揭示 Skia 直接对 `RgbaF16` 线性表面调用 `ReadPixels(Bgra8888 sRGB)` 会触发约 28–35 ms/帧的慢速色彩转换与双倍 PCIe 回读；先在 GPU/SkRasterPipeline 中 Blit 到复用的 `Bgra8888 sRGB` 表面再 `ReadPixels` 即可消除该瓶颈（同步使导出与桌面预览色彩转换路径完全一致），成为 Phase 1 在 Vulkan 上实现 2.3×–11.1× 跃升的关键突破。
> 完整原始 JSON 保存在 `.local/render-perf-bench/bench-phase1-final-{cpu,vulkan}-*.json`。

### Phase 2 + Phase 3 实测对比（`phase2-3-final`，同环境 Debug build，1920×1080@60fps）

| 场景 | Vulkan Phase 0 | Vulkan Phase 2+3 | Vulkan 累计提速 | CPU Phase 0 | CPU Phase 2+3 | CPU 累计提速 |
|---|---:|---:|---:|---:|---:|---:|
| `S1_BasicSolidExport` (120 帧) | 1780.23 ms (67.41 fps) | **814.72 ms (147.29 fps)** | **2.19×** | 2940.92 ms (40.80 fps) | **1571.19 ms (76.38 fps)** | **1.87×** |
| `S2_RichStyledSingleFrames` (描边+阴影+辉光+Ruby) | 47.87 ms (20.89 fps) | **7.53 ms / P50 7.35 ms (132.88 fps)** | **6.36×** | 347.12 ms (2.88 fps) | **49.32 ms / P50 49.74 ms (20.28 fps)** | **7.04×** |
| `S3_V2Particles` `PrepareAsync` | 51.12 ms (19.56 fps) | **2.91 ms / P50 2.36 ms (343.08 fps)** | **17.6× (P50 21.7×)** | 51.01 ms (19.60 fps) | **2.74 ms / P50 2.24 ms (364.77 fps)** | **18.6× (P50 22.8×)** |
| `S3_V2Particles` 端到端单帧 | 83.45 ms (11.98 fps) | **6.16 ms / P50 5.87 ms (162.33 fps)** | **13.55×** | 113.61 ms (8.80 fps) | **38.76 ms (25.80 fps)** | **2.93×** |
| `S4_VideoBackgroundWorkerExport` (2s 视频背景 + MP3) | 3024.03 ms (39.68 fps) | **1735.12 ms (69.16 fps)** | **1.74×** | 5674.36 ms (21.15 fps) | **3296.77 ms (36.40 fps)** | **1.72×** |
| `S5_PreviewShmStreamFrames` (SHM 40 帧) | 9.42 ms (106.16 fps, capture 7.12 ms) | **6.12 ms / P50 5.85 ms (163.45 fps, render 2.05 ms / capture 4.04 ms)** | **1.54×** | 337.24 ms (2.97 fps) | **52.63 ms / P50 51.39 ms (19.00 fps)** | **6.41×** |

> 关键发现与验证记录：
> 1. **SkiaSharp 3.119.4 `SKCanvasSaveLayerRec.Bounds` 陷阱**：直接向 `SKCanvasSaveLayerRec.Bounds` 传参会导致空离屏层；改用整数对齐 `ClipRect(snapped)` + `SaveLinearLayer()` 成功将所有描边/阴影/辉光/前奏离屏层与高斯模糊工作区收紧至真实文本外扩框，直接带来 CPU 豪华帧 **7.04×**、CPU SHM 预览流 **6.41×** 与 Vulkan SHM 预览流 **163.45 fps**（纯渲染仅 **2.05 ms**）的跃升。
> 2. **完整回归零失败**：`MakoKaraGenerator.Rendering.Tests` 1,889/1,889、`Scripting.Tests` 691/691、`Core.Tests` 1,797/1,797、`Export.Tests` 213/213、`Runtime.Hosting.Tests` 30/30 及全解决方案测试均全部通过，API 合同零漂移。
> 完整原始 JSON 保存在 `.local/render-perf-bench/bench-phase2-3-final-{cpu,vulkan}-*.json`。

### Phase 3E：PR #54（`f89198bd`）RGBA16F 材质中间表面预算回归专项修复与真实工程全曲 GPU 导出验证

**问题根因与像素差异排查**：
- 在 `滲色血界、月狂ノ獄 - nayuta.mkgproj`（1920×1080@30fps，10,455 帧）中，`token-blur` 图包含 `Transform` 节点导致对象工作框 `WorkBounds` 退回全画布加外扩 `2016×1176`。虽然 `metallic-foil` / `blood-stained-glass-material` 作者图已在紧致的 `TargetRegion (768×231)` 上执行，但 `ApplyMaterialCoverage` 仍按 `region.Descriptor.Bounds`（即 `state.Bounds = 2016×1176`）分配最终 RGBA16F 材质产物，使 24 张常驻材质层合计占用约 434 MiB，在第 682 帧（`22.733333s`）以 `523.46 MiB > 512 MiB` 触发 `ImageSurfaceBudgetExceeded`（全曲放宽预算下峰值最高达 `745.61 MiB`）。
- 直接收紧输入捕获框 `CaptureSceneMaterialRegion` 会改变 `DrawFill` 内 `SaveLinearLayer()` 与 `SkiaWipeRenderer` 的画布裁剪/栅格原点，且 `metallic-foil` 的 `bevel (Blur σ=5.0)` 与法线差分会放大微小边缘变化，导致部分帧像素漂移。

**实施改动（严格保留 RGBA16F、512 MiB 预算、SDK 兼容与原有视觉效果）**：
1. **`6bdc7e69` 按成员实际几何收紧最终材质产物存储**：`AddMaterial` 复用 `MemberOriginalCaptureBounds`，经 `ExecuteObjectMaterial` → `ExecuteMaterialShared` → `ApplyMaterialCoverage`（与 `MaterialFallback`）将最终存储框收紧至 `memberBounds ∩ regionBounds ∩ resultBounds`（无交集时在 `target` 内回退 1×1 透明像素框），输入捕获、着色器坐标、模糊网格与 Decal 采样语义以及 `ValidateInsideRegion` 越界像素校验保持 100% 不变；同步将 `MergeStrokeRings` 累加框收紧至输入表面并集。
2. **`adf8a8d7` 跳过未使用的材质 `TargetColor` 兜底表面捕获**：仅在图声明 `TargetColor` 输入或触发透明/缺媒体回退时分配并绘制包内兜底 RGBA16F 表面，消除每帧数十次无用整框 RGBA16F 分配与梯度填充。

**真实工程实测对比（`滲色血界、月狂ノ獄 - nayuta.mkgproj`，Vulkan + `h264_vaapi`，Debug build，1920×1080@30fps）**：

| 指标 | 优化前（原始 512 MiB） | 优化前（临时放宽 2048 MiB 对照） | 优化后（严格 512 MiB） | 变化 / 收益 |
|---|---:|---:|---:|---|
| **第 682 帧（`22.733333s`）表面峰值** | 失败 (`523.46 MiB > 512 MiB`) | `523.46 MiB` (`59 surf`) | **`136.71 MiB`** (`59 surf`) | **-73.9% (-386.75 MiB)** |
| **全曲 69 关键帧表面峰值（含第 683 帧）** | 失败 (`560.14 MiB > 512 MiB`) | `560.14 MiB` (`76 surf`) | **`136.71 MiB`** (`76 surf`) | **-75.6% (-423.43 MiB)** |
| **69 关键帧逐像素一致性（对比 2048 MiB 原实现）** | — | 像素对照基准 | **`69/69 EXACT` (`maxDelta = 0`, `changedPixels = 0`)** | **逐像素零差异** |
| **全曲 10,455 帧 GPU 导出表面峰值** | 第 682 帧失败 | `745.61 MiB` (`96 surf`) | **`291.32 MiB`** (`96 surf`) | **-60.9% (-454.29 MiB，余量 220.68 MiB)** |
| **全曲 10,455 帧 GPU 导出总耗时** | 失败 | `530.62 s` | **`476.10 s`** | **-54.52 s (-10.3%)** |
| **全曲 GPU 导出有效帧率（含 VAAPI 编码与音轨）** | 失败 | `19.70 fps` | **`21.96 fps`** | **+11.5%** |
| **失败帧数** | 触发 `ImageSurfaceBudgetExceeded` | `0` | **`0`**（10,455/10,455 全部成功） | **彻底修复预算回归** |

> 完整原始 JSON 保存在 `.local/render-perf-bench/real-proj-export-{before-relaxed,after-512mib}-vulkan-*.json`。

---

### Phase 4（桌面 DMA-BUF / SHM 预览加速，忽略 4C HTTP Web）+ Phase 5（5A + 5B 导出全管线加速）实测记录

**实施提交清单（`perf/render-pipeline-100x`）**：
1. **Phase 4A-1**（`05e2ac04`）：进程/实例级缓存 `EnsureProfileAsync`、`BackendRenderBackendConfiguration("cpu")`、`_cachedRuntimeInputCapabilities`，`GpuWorkerPool` 改用 `FileSystemWatcher` 事件失效取代每次编辑 2× 全目录 SHA-256，Worker 进程内常驻 `FfmpegVideoFrameProvider`、已校验视频元数据缓存与 `(PackageId, Revision)` 效果包内容缓存。
2. **Phase 4A-2**（`8b132e79`）：端到端 Host ↔ Worker `gpu-stream-update-input-v1` 原地热更新，保留活跃 3 槽 DMA-BUF/SHM 池、原生通道与 GPU 设备；包闭环与背景未变时零 GPU 重建原地热换脚本求值器，消费端平滑排空旧代帧（不 detach/re-attach）。
3. **Phase 4B**（`9618475f`）：DMA-BUF 预分配每槽 `VkCommandBuffer` + `VkFence` 取代 `vkQueueWaitIdle`，缓存 `vkGetMemoryFdKHR` 与池级导出 FD；Worker 与 Desktop Main 改用原生 `eventfd` + `poll()` / `uv_poll_t` 消除双边 2 ms 轮询；SHM 桥接层新增引用计数 `ShmMapping` + `viewSlot()`（`napi_create_external_arraybuffer`）消除主线程 8.3 MB `memcpy`。
4. **Phase 5A-1**（`dca17e65`）：Vulkan 导出改为单共享 `VkDevice` + 最多 8 路并行 CPU `PrepareAsync` 窗口；CPU 导出并行上限提升至 16 核；新增确定性静态帧指纹去重（含 0.5 s 扫字羽化边界保护）与空白透明帧直出。
5. **Phase 5A-2**（`b12116ae`）：新增 GPU 1-pass SkSL 打包 `PixelFormat.Nv12`（显存回读与管道吞吐降 62.5%，VAAPI 跳过 CPU `format=nv12`）、CPU BT.601 NV12 转换以及 Vulkan GPU Straight Alpha 直出（跳过 `AlphaFrameConverter` CPU 反预乘），并以 `IFastPixelFormatSupport` 精确门控。
6. **Phase 5B-1**（`b67c40e6`）：背景视频解码启用 VAAPI（Linux）/ D3D11VA（Windows）硬件解码，首帧失败时自动无缝回退软解。
7. **Phase 5B-2**（`bfbc4496`）：新增原生 Linux Vulkan DMA-BUF → VAAPI 零拷贝硬件编码桥接 `native/gpu-export/`（`libmako_gpu_export.so`），Skia 直接渲染 packed-NV12 至 `GRBackendRenderTarget`、`vkCmdCopyImage` 拷贝到线性 DMA-BUF 槽位、2-plane `DRM_PRIME_2` 零 CSC 导入 VAAPI 并经 `h264_vaapi` 直接封装 MP4（无 CPU 回读，支持静态帧显存复用与有音轨 `-c:v copy` 极速封装，不可用时显式回退 Step 5A NV12 管道）。

**基准测试对比（`phase4-5-final`，同环境 Debug build，20 核 CPU + AMD Radeon 880M RADV Vulkan，1920×1080@60fps）**：

| 场景 | Vulkan Phase 0 | Vulkan Phase 2+3 | Vulkan Phase 4+5 | Vulkan 累计提速 | CPU Phase 0 | CPU Phase 4+5 | CPU 累计提速 |
|---|---:|---:|---:|---:|---:|---:|---:|
| `S1_BasicSolidExport` (120 帧, `libx264`) | 1780.23 ms (67.41 fps) | 814.72 ms (147.29 fps) | **632.09 ms (189.85 fps)** | **2.82×** | 2940.92 ms (40.80 fps) | **1668.44 ms (71.92 fps)** | **1.76×** |
| `S2_RichStyledSingleFrames` (描边+阴影+辉光+Ruby) | 47.87 ms (20.89 fps) | 7.53 ms (132.88 fps) | **5.62 ms / P50 5.24 ms (177.85 fps)** | **8.52×** | 347.12 ms (2.88 fps) | **47.73 ms / P50 46.89 ms (20.95 fps)** | **7.27×** |
| `S3_V2Particles` `PrepareAsync` | 51.12 ms (19.56 fps) | 2.91 ms (343.08 fps) | **3.43 ms / P50 3.06 ms (291.81 fps)** | **14.9× (P50 16.7×)** | 51.01 ms (19.60 fps) | **2.73 ms / P50 2.30 ms (366.52 fps)** | **18.7× (P50 22.2×)** |
| `S3_V2Particles` 端到端单帧 | 83.45 ms (11.98 fps) | 6.16 ms (162.33 fps) | **5.94 ms / P50 5.74 ms (168.25 fps)** | **14.05×** | 113.61 ms (8.80 fps) | **36.67 ms (27.27 fps)** | **3.10×** |
| `S4_VideoBackgroundWorkerExport` (120 帧 + 1080p60 视频背景 + MP3 + Worker) | 3024.03 ms (39.68 fps) | 1735.12 ms (69.16 fps) | **1331.68 ms (90.11 fps)** | **2.27×** | 5674.36 ms (21.15 fps) | **5134.39 ms (23.37 fps)** | **1.11×** |
| `S5_PreviewShmStreamFrames` (SHM 40 帧) | 9.42 ms (106.16 fps) | 6.12 ms (163.45 fps) | **6.21 ms / P50 5.99 ms (161.04 fps, render 2.57 ms / capture 3.58 ms)** | **1.52×** | 337.24 ms (2.97 fps) | **56.75 ms / P50 47.61 ms (17.62 fps)** | **5.94×** |
| **原生零拷贝编码专项（`native/gpu-export/check-export.sh`，1080p@60fps 120 帧）** | — | — | **271 ms（442.0 fps，0 次 CPU 回读，YUV 逐像素精确匹配）** | **实机零拷贝验证通过** | — | — | — |

> **全量回归验收**：
> - 后端全解决方案 13 个测试工程 **8,621/8,621 通过**（0 失败），含实机 Vulkan `FastPixelFormatTests`（2/2）与 `GpuZeroCopyExportTests`（无音轨 + 预览采样 + `-c:v copy` 音轨封装 + 同帧 MAE < 4.0）。
> - 前端 `typecheck`、`test:unit`（**5,049/5,049**）、`build` 全部通过；桌面/根级 `pnpm run test:root`（**161/161**）全部通过。
> - API 合同检查 `freeze.py --check`（116 paths / 131 methods / 760 schemas）零漂移。
> - 原生测试全绿：`native/gpu-preview/check-api.sh`、`check-native.mjs`、`native/shm-preview/check-shm-bridge.mjs`（7/7）、`native/gpu-export/check-export.sh`（442.0 fps）。
> - 完整原始 JSON 保存在 `.local/render-perf-bench/bench-phase4-5-final-{cpu,vulkan}-*.json`。

### Phase 5B-3：多路 Vulkan DMA-BUF 零拷贝导出 + 独立异步 VAAPI 编码线程 + 空扫字侧材质跳过

**问题定位（真实工程实测回访）**：
- 在桌面端验证 Phase 5B-2 时，无字幕片段导出可达 100–150 fps，但出现复杂歌词后跌回 ~30 fps 且 GPU 占用不足基线一半。
- 对 3 个真实工程切片剖析（`MAKO_REAL_PROJ_MODE=profile-slice`）确认根本原因为 **1-lane 同步串行气泡**：无字幕帧 CPU `Draw` < 1 ms；出现复杂材质/效果包歌词后，单核 Skia 命令录制 + `ObjectRenderPlan` + 背景帧获取耗费 15–25 ms（此时 GPU 0% 空闲），紧接着同步等待 `vkWaitForFences` + `vaSyncSurface` + `h264_vaapi` 编码耗费 10–29 ms（此时 20 核 CPU 0% 空闲），导致 GPU 与 CPU 交替空闲。

**实施改动**：
1. **原生 ABI v2 多路零拷贝与异步编码线程（`native/gpu-export/`）**：升级至 `MKG_GPU_EXPORT_ABI_VERSION = 2`，支持 1–8 个独立 `VkDevice` 生产者 lane（每 lane 独立 `OPTIMAL` 暂存图与 2 个双缓冲线性 DMA-BUF 槽位，共享同一个 `VADisplay`）；各 lane 独立无锁完成 `vkCmdCopyImage` + `VkFence`，再由独立后台 `std::thread` 按严格 `pts` 顺序执行 ~0.2 ms VRAM NV12→NV12 VPP 拷贝、立即释放槽位回生产者，并与渲染完全并行运行 `h264_vaapi` + MP4 封装；同步在 `scripts/desktop-build.mjs` 中集成 Linux 自动构建。
2. **多路并行导出调度（`ProjectRenderSessionFactory` / `ProjectRenderSession`）**：导出会话恢复多路 Vulkan 通道（默认 `4` 路，经实测 `4 > 6 > 1`，可通过 `MAKO_EXPORT_VULKAN_LANES` 在 `[1..6]` 内覆写；预览会话维持 `1` 路）；各 lane 并行完成 `PrepareAsync` + `RenderToPackedNv12Target` + `FlushAndCopyLaneSlot` 后立刻释放 lane（不等待前一帧入队，消除队头阻塞），按严格 `pts` 入队并保留静态帧显存复用。
3. **生产路径零漂移跳过空扫字侧材质执行（`SkiaRenderPipeline`）**：在 `SkipKnownEmptyParts && !_graphPixelChecks && !transparentFallback` 生产配置下，保持 `captureBounds = state.Bounds` 不变，通过确定性扫字侧预判（`IsMaterialWipeSideDefinitelyEmpty`，严格排除注音/桥接/分段与动态羽化边界）与 `CaptureDrawProbe` 跳过完全未绘制的扫字侧材质图执行与 `ApplyMaterialCoverage`，直接复用共享空层。

**真实工程实测对比（同环境 Debug build，1920×1080@30fps，AMD Radeon 880M RADV）**：

| 真实工程（字幕段 60 帧切片） | 1-lane NV12 `RenderAsync` | 1-lane 同步 ZeroCopy（优化前） | 4-lane 多设备 ZeroCopy + 异步 VAAPI + 空侧材质跳过 | 相比 1-lane ZeroCopy 收益 |
|---|---:|---:|---:|---|
| `滲色血界、月狂ノ獄 - nayuta.mkgproj`（26 材质层 + 2× blur + 视频背景） | `13.0 fps` | `18.8 fps`（Draw 24.5 ms / GPU+Enc 28.7 ms 串行） | **`32.4–37.9 fps`** | **+72%–101%**（69/69 关键帧 `maxDelta = 0`，峰值表面 76 → 64） |
| `Meatball Submarine - Mili.mkgproj`（1080p 视频背景 + 8 效果包 + SVG） | `33.0 fps` | `38.5 fps`（BgAcq 6.0 ms + Draw 9.3 ms 串行） | **`48.9–55.4 fps`** | **+27%–44%** |
| `Magia - Kalafina.mkgproj`（1080p 样式字幕，无视频背景） | — | — | **无字幕 >3,000 fps / 有字幕 `238–410 fps`** | 静态帧显存复用 + 4 路并行拉满 |
