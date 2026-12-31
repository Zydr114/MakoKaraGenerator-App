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

## 扫字硬边裁剪

A 工程 180 帧 EventPipe 采样中，取进程启动后 5–10 秒的稳定区间，主绘制调用栈约 2614 ms，包含约 793 ms 的 `SKRegion.SetPath`。同一次硬边扫字中，Vulkan 在未唱与已唱两次绘制中分别将同一条路径变换到设备坐标，再转成整数区域。现在同一次调用只计算一次，两侧依然使用同一掩码的差集和交集。剪裁已空、拆侧捕获不需要的另一侧不再调用字形绘制。注音分段也在进入样式、描边和阴影前排除空区域。存在羽化时保留原来的双层混合过程。

新增旋转、分数位移、不连续区域的整数掩码对照测试，并验证空剪裁及仅请求单侧时的回调。启用 Vulkan 的扫字、注音、高亮和进度回归共 171 项通过。

### 逐字渐变和滤镜路径实验

逐单元着色时，当前绘制需要为每个字形重新拼接带绝对坐标的路径。实验将单元索引和精确原点纳入已有的 256 项路径缓存。合成字体和滤镜单测通过，但三份实测中没有得到稳定的整体提升，且部分 Vulkan 抽样与初测的整帧摘要不同。该实验未纳入实现，保留逐单元绘制和原有的普通路径缓存。后续优化需同时考察缓存淘汰、字形位置变化和整帧像素。
