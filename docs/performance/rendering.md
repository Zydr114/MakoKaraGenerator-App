# 重特效渲染与随机定位

## 复现方法

以 `22f0930a` 为起点。使用同一个测试入口在两份代码上构建 Release，独占执行基准。只对信任的本地工程运行。基准会在测试进程中编译工程效果包，在临时目录解包原件，不向原件写回。

```bash
cd backend
dotnet build tests/MakoKaraGenerator.Backend.Worker.Tests -c Release -p:MakoMediaPresentationEnabled=false
MAKO_REAL_PROJ_BENCH=1 MAKO_REAL_PROJ_MODE=latency MAKO_REAL_PROJ_BACKEND=vulkan \
MAKO_REAL_PROJ_PATH="/path/to/project.mkgproj" MAKO_REAL_PROJ_START_US=68500000 \
dotnet test tests/MakoKaraGenerator.Backend.Worker.Tests -c Release --no-build --no-restore \
  --filter FullyQualifiedName~RealProjectMaterialBudgetBenchmarkTests --logger 'console;verbosity=detailed'
```

| 工程 | 起点 µs | 合成 | 视频背景 |
| --- | ---: | --- | --- |
| A メイドノココロハ アヤツリドール | 68500000 | 1080p60 | VP9 |
| B 無意識レクイエム | 175000000 | 1080p30 | AV1 |
| C ハルハコブネ | 144500000 | 1080p60 | VP9 |

- `Summary` 给出单路会话创建、指定时刻首次绘制、再预热 4 帧后顺序 90 帧（可设 `MAKO_REAL_PROJ_FRAMES`）和 12 次全曲非顺序跳转的耗时。渲染含视频背景、终稿效果、颜色转换和 BGRA 回读，单位毫秒。FPS 取平均延迟倒数。冷启动指进程内首次调用，不清空驱动着色器缓存。
- `Hashes` 依次为首帧、稳定段首／中／末和每个跳转点的完整 BGRA SHA-256。只比较同设备、同设置和同采样顺序的结果。哈希与日志均在计时外。
- `Timing` 是稳定段主机计时。准备含脚本，绘制含材质和图，读回包含等待 GPU 的时间。禁止把这些嵌套项直接相加。进程级分配量也包含后台线程。
- 这是离屏渲染基准。实际桌面使用 DMA-BUF 或共享内存，导出需另测[渲染与编码](export.md)。

## 初次采样

Ryzen AI 9 H 365，Radeon 880M，RADV Mesa 26.3.3，Linux x64，.NET 10.0.16。下表为初次观察，便于定位耗时。采样顺序与后续对照保持一致。

| 工程 | 单帧均值 ms | 准备 ms | 绘制 ms | 回读 ms | 每帧分配 MB | 跳转均值 ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| A | 35.28 | 4.98 | 17.18 | 11.02 | 2.50 | 410.58 |
| B | 61.42 | 4.85 | 28.84 | 24.61 | 6.21 | 368.81 |
| C | 68.57 | 16.40 | 27.27 | 22.41 | 11.96 | 387.47 |
