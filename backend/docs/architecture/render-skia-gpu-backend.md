# Skia 渲染管线与 GPU 后端架构

本文记录当前代码基线（`0.123.0`）下 `MakoKaraGenerator.Rendering.Skia` 的三层渲染结构、显式 CPU / Vulkan 设备选择、共享设备与表面所有权、提交与回读路径、GPU 歌词分区裁切，以及测试与运行入口。连续桌面预览流协议与宿主生命周期见 [GPU 预览流 v1 合同](../../../docs/architecture/gpu-preview-stream-v1.md)，对外 HTTP 接口边界见 [backend-api.md](backend-api.md)。

## 1. Skia 渲染的三层架构

`MakoKaraGenerator.Rendering.Skia` 将原本集中的渲染管线拆分为三层，职责与代码分布如下：

| 层 | 核心类型与文件 | 职责边界 |
|---|---|---|
| 几何 | `SkiaSceneGeometry`（[SkiaSceneGeometry.cs](../../src/MakoKaraGenerator.Rendering.Skia/SkiaSceneGeometry.cs) 及 `SkiaSceneGeometry.*.cs`） | 整行整形、注音与文字标记布局、场景帧与逐行/逐元素测量、描边/阴影/辉光外扩量；实现 `ILineGeometryProvider`，仅持有 `SkiaTextLayoutEngine` 与 `SkiaSceneGeometry.LayoutCache`，不依赖渲染设备或中间表面预算 |
| 对象计划 | `SkiaRenderPipeline.ObjectRenderPlan`（[SkiaRenderPipeline.ObjectPlan.cs](../../src/MakoKaraGenerator.Rendering.Skia/SkiaRenderPipeline.ObjectPlan.cs)） | 图像效果场景里单个对象（整行或文字标记）本帧的纯数据执行计划：部件清单（`ObjectPartStep`）、图执行序列（`ObjectGraphStep`）、材质实际区域（`TargetRegion`）、图目标框（`GraphTargets`）、工作框（`WorkBounds`）、下层来源（`ObjectBelowSource`）与层组装方式（`ObjectLayerAssembly`） |
| 绘制 | `SkiaRenderPipeline`（[SkiaRenderPipeline.cs](../../src/MakoKaraGenerator.Rendering.Skia/SkiaRenderPipeline.cs) 及 `SkiaRenderPipeline.*.cs`） | 背景、叠加图元（`BehindText` / `AboveText`）、歌词直绘（`DrawLyrics`）、图像效果场景调度与执行（`DrawImageEffectScene`）、CPU 回读（`Render` → `RenderFrame`）以及双阶段连续预览写入（`RenderToPreview` → `PreviewRenderFrame`） |

**几何与绘制的关系。** `SkiaRenderPipeline` 内部持有一个 `SkiaSceneGeometry` 实例，在同一份布局上完成绘制，并将 `ILineGeometryProvider` 调用转发给它。脚本求值需要几何时，由 [ProjectRenderSessionFactory.cs](../../src/MakoKaraGenerator.Runtime.Hosting/ProjectRenderSessionFactory.cs) 为效果会话创建共享同一 `LayoutCache` 与设备同步锁（单路时）的 `SkiaSceneGeometry`；因为 `SkiaTextLayoutEngine` 持有 native 字体对象、不可跨线程使用，整形与绘制须在同一同步锁内序列化执行。

**单帧绘制与图像效果调度。** `DrawSceneToSurface` 依次绘制清屏底色（透明输出时不画背景层）、背景媒体、文字下方叠加图元（`BehindText`）、歌词本体及文字上方叠加图元（`AboveText`）。当 `PreparedRenderFrame` 不含 `Materials`、`BaseMaterials`、`ImageEffects` 或 `GroupOpacities` 时走直绘 `DrawLyrics`；否则走 `DrawImageEffectScene`，按场景是否存在组图或需要前缀解析的 `Below` 输入选择调度器：

- **遗留调度**（`DrawIsolatedScene`，[SkiaRenderPipeline.GroupIsolation.cs](../../src/MakoKaraGenerator.Rendering.Skia/SkiaRenderPipeline.GroupIsolation.cs)）：按绘制顺序逐对象画到目标表面，组透明度使用临时表面隔离；需要下层时在对象开始前对目标表面截取快照（`ObjectBelowSource.DestinationSnapshot`）。
- **前缀调度**（`DrawGroupCompositionScene`，[SkiaRenderPipeline.GroupComposition.cs](../../src/MakoKaraGenerator.Rendering.Skia/SkiaRenderPipeline.GroupComposition.cs)）：由 `CaptureSceneBackdrop`（[SkiaRenderPipeline.SceneBackdrop.cs](../../src/MakoKaraGenerator.Rendering.Skia/SkiaRenderPipeline.SceneBackdrop.cs)）开启前景前缀；对象不直接写入目标表面，而是向调度器导出闭合层（前景与擦除量），下层输入按属主从前缀惰性解析（`ObjectBelowSource.CompositionPrefix`）。

两条调度路径共用同一个对象入口 `DrawSceneObject`（[SkiaRenderPipeline.ObjectPlan.Execute.cs](../../src/MakoKaraGenerator.Rendering.Skia/SkiaRenderPipeline.ObjectPlan.Execute.cs)）。无图、无材质且不在组合导出中的对象直接走 `DrawOriginalObject`；其余对象先经 `BuildObjectPlan` 分步生成只读计划（基本计划 → 区域收紧 `TightenObjectRegions` → 工作框定稿 `FinishObjectWorkBounds` → 部件清单 `PlanObjectParts` → 判空 `MarkKnownEmptyParts` → 相邻无历史层合并 `MergeAdjacentSourceLayers`），再由 `ExecuteObjectPlan` 按计划分配对象状态、捕获或执行材质、按序执行图并合成输出。

## 2. 显式设备选择（CPU / Vulkan）

设备配置定义在 [SkiaRenderBackend.cs](../../src/MakoKaraGenerator.Rendering.Skia/SkiaRenderBackend.cs) 中：

`SkiaRenderBackendOptions.FromEnvironment()` 读取环境变量 `MAKO_RENDER_BACKEND`（也可由调用方显式传入 `renderBackend` 参数并通过 `SkiaRenderBackendOptions.Parse` 解析）：

| `MAKO_RENDER_BACKEND` | 行为 |
|---|---|
| 未设置或 `cpu` | 创建 `CpuSkiaRenderDevice`，使用 Skia CPU 光栅表面 |
| `vulkan` | 创建 `VulkanSkiaRenderDevice`，通过 SharpVk 建立 Vulkan `Instance`、`PhysicalDevice`、`Queue`、`Device` 与 Skia Ganesh `GRContext` |
| 其他值 | 立即抛出 `InvalidOperationException`，拒绝未知后端 |

**显式语义与选卡策略。** Vulkan 为显式选择，若 Vulkan 实例、物理设备、队列、`GRContext` 或 GPU 表面创建失败，工厂直接抛出带原始内部异常的 `InvalidOperationException`，**绝不静默回落 CPU**。`VulkanSkiaRenderDevice.SelectGpuIndex` 仅接受包含 graphics queue 的 GPU，按 `DiscreteGpu` > `IntegratedGpu` > `VirtualGpu` 优先级排序，明确拒绝 `Cpu`/软件光栅与未知类型设备。

**Vulkan API 版本与 DMA-BUF 扩展门禁。**

- 普通离线渲染或仅启用 SHM 传输时，`Instance` 与 `GRSharpVkBackendContext.MaxAPIVersion` 请求 Vulkan 1.0（`0x00400000u`）。
- 当通过 `SkiaRenderBackendOptions` 启用连续预览且 `PreviewTransportSelector` 解析为 `PreviewTransportKind.DmaBuf` 时，仅允许 Linux x64 平台，并强制要求物理设备支持 Vulkan 1.2（`0x00402000u`）及全部五项扩展：`VK_KHR_external_memory_fd`、`VK_EXT_external_memory_dma_buf`、`VK_EXT_image_drm_format_modifier`、`VK_EXT_queue_family_foreign`、`VK_EXT_physical_device_drm`，同时在初始化前校验 `GpuPreviewNative.AbiVersion() == GpuPreviewNative.Version`；不满足时抛出带稳定错误码的 `GpuPreviewException`。

## 3. 共享设备、表面与生命周期

[ProjectRenderSessionFactory.cs](../../src/MakoKaraGenerator.Runtime.Hosting/ProjectRenderSessionFactory.cs) 在创建 [ProjectRenderSession](../../src/MakoKaraGenerator.Runtime.Hosting/ProjectRenderSession.cs) 时按 `maxConcurrency` 建立一组 `RenderLane`（非连续预览时 CPU 最多 8 路、Vulkan 最多 6 路；`enableGpuPreview: true` 时固定 1 路，并可接管预热持有的 `RuntimeGpuPreparation` 设备）。每条 lane 内部创建或接管一个 `ISkiaRenderDevice`，并将同一实例共享给：

- 该 lane 的 `SkiaRenderPipeline`（主画布及 `_reusableOutputSurface`）；
- `CompiledPackageGraphExports.CompileWithDevice` 生成的包图与材质图资源；
- 图节点光栅化、场景捕获、组隔离与图像效果中间表面；
- 连续预览端口管理器 `PreviewPortSessionManager`（`DmaBufPreviewPort` 或 `ShmPreviewPort`）。

`SkiaRenderPipeline` 通过 `ownsDevice` 控制是否拥有设备；在会话工厂中 `ownsDevice` 为 `false`，由 `ProjectRenderSession.ReleaseLanesAsync` 在释放 `source`、管线、图资源和预算后统一释放每条 lane 的设备。独立创建的 `SkiaRenderPipeline` 或图产物通过 [SkiaRenderDeviceLifetime.cs](../../src/MakoKaraGenerator.Rendering.Skia/SkiaRenderDeviceLifetime.cs) 做引用计数：返回的图结果或捕获表面持有租约，直到创建者与最后一个存活产物都释放后才销毁底层设备。

并发控制上，`ProjectRenderSession` 通过 `_prepareGate` 串行化帧语义求值（`source.PrepareAsync`），再通过有界 `Channel<RenderLane>` 调度空闲 lane 完成绘制；单条 lane 内由 `_device.SynchronizationRoot` 保护排版、绘制、提交与回读。

表面创建接口统一为 `ISkiaRenderDevice.CreateSurface(SKImageInfo)`：

- `CpuSkiaRenderDevice` 调用 `SKSurface.Create(SKImageInfo)`；
- `VulkanSkiaRenderDevice` 调用 `SKSurface.Create(GRContext, true, SKImageInfo)`。

标准输出像素格式为 `BGRA8888` 预乘 Alpha；当帧内包含材质、基础字材质、图像效果、组透明度或特定叠加图元批次（`NeedsSrgbColorSpace`）时附带 `SkiaColorSpaces.Srgb`。

## 4. 提交、回读与双阶段预览输出

- **提交**：`VulkanSkiaRenderDevice.FlushAndSubmit` 依次执行 `surface.Flush()`、`_context.Flush()` 与同步 `_context.Submit(true)`。对于同一设备上的中间快照采样，可使用 `SubmitWithoutWait`，由 Ganesh 跟踪绘制依赖直至最终读回或交付时提交。
- **像素回读**：需要将图像交给 CPU 中立 `RenderFrame`、诊断或像素检查时，渲染路径显式调用 `ISkiaRenderDevice.ReadPixels` 或 `ReadOwnedImagePixels`，不假设 `SKImage.PeekPixels()` 可直接访问 GPU 内存。其中 `ReadOwnedImagePixels` 针对同设备仍存活的自有 `Bgra8888` + `Premul` + `sRGB` 图像，在尺寸匹配且目标未指定其他颜色空间时，于 `Flush` + `Submit(true)` 后以 `imageInfo.WithColorSpace(colorSpace)` 直接 `image.ReadPixels`，避免额外的 `ToRasterImage` 中间拷贝；外借图像或需颜色转换的请求沿用 `ReadPixels` 光栅路径。
- **双阶段连续预览**：`SkiaRenderPipeline.RenderToPreview` 直接面向 [IPreviewPort](../../src/MakoKaraGenerator.Rendering.Skia/IPreviewPort.cs) 执行 `BeginFrame` → 绘制 → `Commit`，输出 `PreviewRenderFrame`：
  - `DmaBufPreviewPort`（[DmaBufPreviewPort.cs](../../src/MakoKaraGenerator.Rendering.Skia/DmaBufPreviewPort.cs) + [VulkanGpuFramePool.cs](../../src/MakoKaraGenerator.Rendering.Skia/VulkanGpuFramePool.cs)）：在 Linux x64 Vulkan 下经原生库执行一次同设备 GPU blit（含 BottomLeft 到 TopLeft 的 Y 翻转），不经过 CPU 像素回读；
  - `ShmPreviewPort`（[ShmPreviewPort.cs](../../src/MakoKaraGenerator.Rendering.Skia/ShmPreviewPort.cs) + [WindowsShmBacking.cs](../../src/MakoKaraGenerator.Rendering.Skia/WindowsShmBacking.cs) / `LinuxPosixShmBacking`）：跨平台支持 Vulkan 与 CPU 设备，通过回读写入三槽共享内存池。

## 5. Vulkan Interop 与清理细节

- **Proc 地址解析**：`VulkanSkiaRenderDevice.Create` 将 SharpVk 托管句柄转为原始 `VkInstance` / `VkDevice` 指针提供给 `GRVkExtensions.Create` 与 `GRSharpVkBackendContext.GetProcedureAddress`；全局查询回落到动态加载的系统 Vulkan 库（Windows 为 `vulkan-1.dll`、macOS 为 `libvulkan.1.dylib`、Linux 为 `libvulkan.so.1`）导出的 `vkGetInstanceProcAddr`。
- **Linux Loader 解析**：`SharpVkNativeLoader` 在 Linux 下通过线程安全的 `Lazy<bool>` 安装 `NativeLibrary.SetDllImportResolver`，将 SharpVk 请求的 `libdl.so` 映射到 `libdl.so.2`。
- **确定性释放**：`DisposeCore` 与初始化失败回滚均通过 `SkiaNativeResourceCleanup.Run` 依次执行 `device.WaitIdle` → `GRContext.Dispose` → `GRSharpVkBackendContext.Dispose` → `GRVkExtensions.Dispose` → `Device.Dispose` → `Instance.Dispose` → `NativeLibrary.Free`；任意步骤异常不会中断后续资源释放，首个异常保留并把后续清理异常写入 `Exception.Data["VulkanCleanupFailures"]`。

## 6. 歌词分区的 GPU 裁切

在 Ganesh 后端下，非抗锯齿路径 `ClipPath` 的 `Intersect` 与 `Difference` 在半像素边界及嵌套 `SaveLayer` 结构下可能出现像素集合不互补（边界重复覆盖或空隙）。为此 [SkiaWipeRenderer.cs](../../src/MakoKaraGenerator.Rendering.Skia/SkiaWipeRenderer.cs) 中的 `ClipSungRegions` 与扫字过渡带逻辑按设备分支处理：

- **Vulkan GPU 路径**（`usesVulkanClip()` 为真）：将逻辑裁切路径按当前 `canvas.TotalMatrix` 变换到设备坐标，在 `canvas.DeviceClipBounds` 内调用 `SKRegion.SetPath` 固定整数像素集合，再以 `canvas.ClipRegion(pixels, operation)` 执行互补的 `Intersect` / `Difference`（过渡带模式下同样使用设备坐标 `SKRegion` 划分未唱 `covered` 差集、硬已唱 `hard` 与过渡带 `band`）。
- **CPU 光栅路径**：保持原有 `canvas.ClipPath(regions, operation, antialias: false)`。

## 7. 测试与运行入口

**GPU Smoke 与只读回读测试（需本机 Vulkan 硬件环境）：**

- [VulkanRenderDeviceSmokeTests.cs](../../tests/MakoKaraGenerator.Rendering.Tests/VulkanRenderDeviceSmokeTests.cs) 与 [VulkanOwnedImageReadbackTests.cs](../../tests/MakoKaraGenerator.Rendering.Tests/VulkanOwnedImageReadbackTests.cs) 使用 `[SkippableFact]`，默认跳过；仅在设置 `MAKO_GPU_SMOKE=1` 时执行真实 Vulkan 设备创建、surface 绘制、同步提交与 BGRA 回读断言：

```bash
MAKO_GPU_SMOKE=1 dotnet test \
  backend/tests/MakoKaraGenerator.Rendering.Tests/MakoKaraGenerator.Rendering.Tests.csproj \
  --no-restore -m:1 \
  --filter "FullyQualifiedName~VulkanRenderDeviceSmokeTests|FullyQualifiedName~VulkanOwnedImageReadbackTests"
```

（Linux 多 ICD 主机可按需指定 `VK_DRIVER_FILES` 锁定目标驱动 ICD，例如 RADV。）

**独立后端发布、运行与真机 HTTP 校验：**

- 发布与运行入口见 [backend-web-host/README.md](../../tools/backend-web-host/README.md)；启动独立服务或集成测试时可通过 `MAKO_RENDER_BACKEND=vulkan` / `cpu` 显式指定渲染后端。
- 跨平台真机 HTTP 探针见 [cross-platform-g1-http.py](../../../scripts/cross-platform-g1-http.py)，用于验证发布包在 CPU 与 Vulkan 下的静态 PNG、视频导出及 SDK v2 编译验证。

> **边界说明**：即使启用 `MAKO_RENDER_BACKEND=vulkan`，文本整形（`SkiaTextLayoutEngine`）、FFmpeg 媒体解码、以及常规 `RenderFrame` 导出回读仍运行在 CPU 侧；GPU 渲染不表示 GPU 视频硬件编码。
