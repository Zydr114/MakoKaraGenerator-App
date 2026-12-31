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
