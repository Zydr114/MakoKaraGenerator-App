# 导出性能复测

## 真实工程片段

`RealProjectExportBenchmarkTests` 使用临时目录解包工程，保留原始快照与背景，在指定的绝对帧号开始渲染。仅编码计划缩短为指定帧数，输出从零开始计时。成片使用无音轨 H.264 MP4、Standard 编码质量与 Final 渲染质量。结束后另用 FFprobe 解码计数，断言分辨率、帧数、无掉帧和无占位帧，最后清理临时文件。这个基准覆盖导出库、底层渲染、视频解码和编码，不含宿主与 Worker 传输、音轨、预览 JPEG 和额外解码校验耗时。预览采样默认开启。

在有 FFmpeg、FFprobe、工程所需字体和脚本运行时依赖的机器上，从仓库根目录运行下列命令。Linux 原生 DMA-BUF 库若放在非默认目录，可指定 `MAKO_GPU_EXPORT_LIB`。

```bash
cd backend
dotnet build tests/MakoKaraGenerator.Backend.Worker.Tests -c Release -p:MakoMediaPresentationEnabled=false
MAKO_EXPORT_BENCH=1 MAKO_REAL_PROJ_PATH="/path/to/example.mkgproj" \
MAKO_EXPORT_START_FRAME=4110 MAKO_EXPORT_FRAMES=240 \
dotnet test tests/MakoKaraGenerator.Backend.Worker.Tests -c Release --no-build --no-restore \
  --filter 'FullyQualifiedName~RealProjectExportBenchmarkTests' --logger 'console;verbosity=detailed'
```

| 工程 | 起始帧 | 工程时间 | 帧率 |
| --- | ---: | ---: | ---: |
| メイドノココロハ アヤツリドール | 4110 | 68.5 s | 60 |
| 無意識レクイエム | 5250 | 175 s | 30 |
| ハルハコブネ | 8670 | 144.5 s | 60 |

在输出中查找 `EXPORT_BENCH`。对照实验须固定工程、起点、帧数、质量、驱动、供电和后台负载，记录实际 `RenderDeviceName`、`RenderLanes` 和 `EncoderSettings`。

- `totalFps` 按整次导出计算，包含运行时会话建立、效果编译、封装、报告探测与资源释放。
- `steadyFps` 取前四分之一帧上报之后至封装完成的平均吞吐，包含编码队列排空。短片中启动和尾部耗时占比较高。
- `cpuPercent`、`gpuPercent` 来自进度采样，是剩余片段内各进度点的系统总 CPU、最忙 GPU 的均值，空值代表未获得样本。采样频率低，无法单独代表导出进程或视频编码单元占用。
- `gpuPreviewRequests` 仅计零拷贝通道向渲染器请求预览回读的次数，`previewCount` 为交付到预览回调的次数。
- `MAKO_REAL_PROJ_BACKEND` 默认为 `vulkan`。可用 `MAKO_EXPORT_ENCODER` 指定 `auto`、`software`、`nvenc`、`vaapi` 等编码器，`MAKO_EXPORT_PARALLELISM` 传递最大并发度，`MAKO_EXPORT_BENCH_PREVIEW=0` 关闭采样。未显式指定的行为与正常导出一致。

## 重复预览读回和主线程格式转换

基线 `22f0930a` 的 Vulkan DMA-BUF 导出在返回第一张预览前仍允许整个并行窗口申请采样。メイド片段从 4110 帧开始，120 帧、4 路、VAAPI，申请了 39 次 1920 × 1080 BGRA 回读，只交付 5 次。单张约 7.91 MiB，重复回读还迫使绘制线程等待 GPU。普通 FFmpeg 管道则在有序写帧循环中同步把 NV12 或直乘 BGRA 转成预乘 BGRA。

修复使零拷贝通道一次仅预约一个帧号，先前帧返回不会清除后面帧的预约。采样帧返回后按原来的 350 ms 间隔再次预约。普通管道只复制原始像素，格式转换与宿主通知共用后台消费者，队列容量保持一张，覆盖后归还缓冲区。编码输入、成片画质、采样像素格式均保持原值。

同一段复测时申请与交付均为 5 次，减少 34 次整帧回读（约 269 MiB）。单次稳态吞吐从 49.16 到 50.95 FPS，含初始化的整段从 17.61 到 16.11 FPS。这个结果只能确认冗余回读已消除，整段速度受一次性准备时间影响。

## CPU 光栅输出的 NV12 转换

原路径先把已在内存中的 BGRA 表面复制到临时数组，再逐个 2×2 像素组执行整数 BT.601 转换。1080p 每帧临时复制约 7.91 MiB。现在在设备锁内直接使用紧密排列的 raster 表面，无法直接读取时保留原回读路径。AVX2 实现每次处理两行各 16 像素，对 2×2 原色只做一次舍入。非 AVX2 和尾部像素使用相同的标量公式。

Ryzen AI 9 H 365，Release，固定种子 102674 的随机 BGRA 数组，以基线整数循环和新转换器分别处理同一帧。预热 8 次之后每轮处理约 5000 万像素。四轮 1080p 为 3.05–3.15 → 0.26–0.27 ms，4K 为 12.14–12.52 → 1.91–2.12 ms。这里只计转换内核，未包含渲染和编码。测试用随机像素、黑白、原色和非 16 对齐尺寸逐字节核对，另设 `DOTNET_EnableAVX2=0` 验证标量回退。

## Linux DMA-BUF 的等待位置

原生 `CopyLaneSlot` 刚向 Vulkan 队列提交复制就同步等待 fence，然后才把图像交给异步编码线程，渲染通道在这段时间无法准备下一帧。同一设备的下一次绘制已经通过同一队列和图像屏障排在复制之后。

将等待与重置移到 VAAPI 消费者读取该槽位之前，保留 VPP 完成同步。取消或提交失败遗留的复制在复用和销毁前排空，槽位不能在两个所有者之间重复释放。原先托管层在成功交给编码器后仍可能因文件上限抛错，调用方会把该槽位误认作未提交；现将该检查前移，保留最终产物的独立大小校验。原生检查对 120 帧的交替亮度、静帧复用、顺序与 NV12 颜色逐帧核验。
