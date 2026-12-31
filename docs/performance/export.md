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

上述 120 帧复测中，移到编码线程等待后为 56.87 FPS，整段 17.97 FPS，预览申请和交付均为 5 次。该数字为单次实机观测，不能将整段差异都归因于 fence。

## 非零拷贝导出的 Vulkan 同步读回

Windows 的 NVENC、AMF、QSV 和跨平台软件编码均使用 FFmpeg 管道。Linux 的 VAAPI 原生 DMA-BUF 通道另有适用条件。基线在非零拷贝时逐帧调用 Skia `ReadPixels`，渲染通道要在提交和读回都完成后才能准备下一帧。1080p NV12 每帧 3,110,400 字节，60 FPS 单向约 178 MiB/s。独显还需考虑设备至主机读回和编码器再次上传的同步开销。

新路径仅用于不透明、可按 RGBA8 打包的 Vulkan NV12 并行导出。每个绘制通道复用一张打包图像和两个 CPU 可读槽位。复制操作与绘制在同一队列上按屏障排序，提交后即可准备下一帧。每个槽位单独等待 fence、复制结果并归还，确保输出顺序和像素独立。取消后仍等待写入结束，失败的 fence 禁止复用。无法获得可缓存且一致的映射内存、设备不支持、检查帧、静态缓存帧等保留同步回读。可设置 `MAKO_EXPORT_DISABLE_ASYNC_READBACK=1` 作对照。

Linux Radeon 880M 设置 `MAKO_EXPORT_DISABLE_GPU_ZEROCOPY=1`，在同一 FFmpeg VAAPI 管道下测试メイド 4110 帧起点。下表是按配置各跑一次的结果。另用两张像素不同的测试帧交错提交，逐字节核对同步与双缓冲读回，覆盖长时间占用第一槽位、取消、回调异常与继续复用。

| 帧数 | 绘制通道数 | 稳态 FPS 同步 → 异步 | 整段 FPS 同步 → 异步 |
| ---: | ---: | ---: | ---: |
| 180 | 2 | 37.23 → 42.38 | 18.78 → 22.34 |
| 180 | 4 | 50.35 → 54.29 | 18.75 → 24.40 |
| 180 | 6 | 43.60 → 45.84 | 20.82 → 17.67 |
| 240 | 4 | 41.28 → 48.03 | 17.46 → 19.24 |

机器有其他后台负载，特别是 6 路异步样本的系统 CPU 均值达到 80%，不宜据此认定在所有机器上 4 路最快。这里验证的是通用读回路径。尚未在 Windows RTX 4060 Laptop 实测，无法从 880M 核显数据推断独显的驱动、传输或编码收益。

## Windows 混合显卡与 RTX 4060 Laptop 的排查

代码可确认的风险有三项。第一，Vulkan 在有图形队列的设备中优先独显，其次核显。原先 FFmpeg 在 Windows 上始终按 NVENC、AMF、QSV 的探测顺序选择，混合厂商机器可能把绘制和编码分给不同设备。现把实际绘制设备的 PCI 厂商 ID 传给自动选择器，同厂编码器通过当前格式的实编码探测时优先使用。不可用或身份未知时仍按原探测结果选择，显式选择保持原值。Vulkan 和 FFmpeg 的设备编号不能直接互用，因此没有强制传入编号。同厂多卡也无法仅凭厂商 ID 确认物理设备一致。

第二，选择自动编码器并显式指定编码速度时，现有界面和宿主约定使用软件编码。保留该设置语义。对照硬编时保持默认速度，核对实际 `h264_nvenc` 或 `hevc_nvenc`。第三，Windows 不经过 Linux 的 DMA-BUF 通道，独显仍要回读和上传。上面的异步化只能部分重叠等待。

Windows 可在后端目录用 PowerShell 复测有字幕的同一片段。以下示例保留工程的效果与背景，比较回读和并发度，先运行上面的 Release 构建。

```powershell
$env:MAKO_REAL_PROJ_PATH = "D:\path\to\example.mkgproj"
$env:MAKO_EXPORT_BENCH = "1"
$env:MAKO_EXPORT_START_FRAME = "4110"
$env:MAKO_EXPORT_FRAMES = "240"
$env:MAKO_EXPORT_ENCODER = "auto"
foreach ($lanes in 2,4,6) {
    $env:MAKO_EXPORT_VULKAN_LANES = "$lanes"
    foreach ($disable in 1,0) {
        $env:MAKO_EXPORT_DISABLE_ASYNC_READBACK = "$disable"
        dotnet test tests/MakoKaraGenerator.Backend.Worker.Tests -c Release --no-build --no-restore --filter "FullyQualifiedName~RealProjectExportBenchmarkTests" --logger "console;verbosity=detailed"
    }
}
```

对照 `RenderDeviceName`、`ActualVideoEncoder`、`RenderLanes`、`steadyFps`、`totalFps`，另看任务管理器的 3D、Copy、Video Encode 引擎及 CPU 各核心。若 Vulkan 已选 RTX 且 Auto 已选 NVENC，按厂商选择不会改变结果。没有这台机器的驱动、功耗、传输及实测结果，不能认定编码器选择就是其反慢原因。

## 按资源预算和实测吞吐调整导出

原实现按逻辑处理器数量减二选上限，默认最多 4 个 Vulkan 设备，固定渲染窗口，FFmpeg 队列始终容纳 12 帧。不同画布、显存和编码器等待时间使用相同容量。4K BGRA 单帧在 `ArrayPool` 向上取整后占 32 MiB，仅 12 个排队帧便可能持有 384 MiB。

新策略分三步运行。阈值是可回归测试的资源估算，尚未经每种硬件标定。

1. 自动并行度首先取 CPU 可用逻辑核心、片长预算和主存预算的最小值，最多 16 路。估算每路固定 32 MiB 加每像素 24 字节，限制在 .NET 可用内存的四分之一以内，至少一条。Vulkan 首台设备再以每路 96 MiB 加每像素 32 字节、设备本地内存的五分之一估算容量。核显或显存未知时最多 4 路，至少 6 GiB 的独显最多 6 路。首次枚举结果同时决定各设备的 Ganesh 缓存预算。预览保持单设备。
2. 编码帧队列按像素格式和数组池桶大小分配 48–96 MiB 的预算，最多 12 帧、至少一帧。以 96 MiB 为例，1080p 保持 12 帧，4K NV12 为 6 帧，4K BGRA 为 3 帧。这是队列持有量估计，进程还包含绘制中的表面和其他缓存。
3. 自动模式最初使用全部可用窗口。首帧后按不少于 750 ms、12 帧且至少两倍当前窗口的样本观察有序输出。写队列阻塞超过 25% 时收缩待提交帧数，持续两期 CPU 或 GPU 达 95% 时也尝试减少竞争，后者最多回收一半。压力解除后逐步增大。试调后若吞吐下降超过 5%，回退并冷却五期。低占用下也每隔至少 30 秒试一次小窗口，实测提速至少 3% 才保留，以识别带宽争用等未反映在利用率上的瓶颈。显式 `MaxRenderParallelism` 和 `MAKO_EXPORT_VULKAN_LANES` 可固定并发策略。窗口收缩只暂停补入，先排空队列中的帧。已经建立的设备数仍由 `RenderLanes` 表示。

利用率是整机采样，缺失时仍可依据 FFmpeg 写入阻塞调整。原生零拷贝没有 stdin，依靠设备采样和有序帧吞吐。此控制器调节待处理帧数，无法保证所有场景都能跑满某个设备；不会更改渲染质量、编码预设、帧率或验证模式。单测覆盖 1–24 核、低内存、显存未知、独显和核显、4K/8K 输出、无性能计数器、持续占用、编码背压、吞吐退化撤销和手动限制。

## 跨进程导出的冷启动与收尾

`WorkerExportBenchmarkTests` 在真实工程的开头缩短输出时长，测量独立进程完整启动、脚本准备、Worker 内的画面和编码、JPEG 预览、快速包数验证、宿主的独立媒体完整性复核及临时产物发布。每轮重新启动 Worker，复用同一宿主和临时脚本编译缓存。工程解包、部署能力探测、HTTP、任务排队、音轨与最后的测试文件清理不计入 `totalMs`，部署能力探测单列 `probeMs`。短片开头可能尚未出现字幕，本测试用于查找启动和收尾成本，重特效吞吐使用前面的绝对时间片段。

须在同一提交下构建 Worker 与宿主测试，以便脚本 SDK 二进制身份一致。输出查找 `WORKER_EXPORT_BENCH`。阶段时间按宿主观察到的进度计，进度通道只保留最新消息，`firstObservedFrame` 标明实际收到的帧号，未收到的阶段可能为空。

```bash
cd backend
dotnet build src/MakoKaraGenerator.Backend.Worker -c Release -p:MakoMediaPresentationEnabled=false
dotnet build tests/MakoKaraGenerator.Backend.Hosting.Tests -c Release -p:MakoMediaPresentationEnabled=false
MAKO_EXPORT_WORKER_BENCH=1 MAKO_REAL_PROJ_PATH="/path/to/example.mkgproj" \
MAKO_EXPORT_FRAMES=60 MAKO_EXPORT_ROUNDS=2 \
dotnet test tests/MakoKaraGenerator.Backend.Hosting.Tests -c Release --no-build --no-restore \
  --filter 'FullyQualifiedName~WorkerExportBenchmarkTests' --logger 'console;verbosity=detailed'
```

在 `6483d693` 上，メイド开头 60 帧、880M、2 路、VAAPI，能力探测一次 993 ms。下表单位均为毫秒。两轮输出均为 478,483 字节，SHA-256 相同。

| 轮次 | 固定输入 | 宿主前置验证 | 调用执行器至首个事件 | 从开始至第 1 帧 | 封装开始至 Worker 返回 | 宿主发布 | 全程 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 首轮，编译 2 个脚本 | 478 | 101 | 3727 | 6712 | 456 | 8 | 7486 |
| 第二轮，编译缓存命中 | 105 | 141 | 2250 | 4852 | 437 | 1 | 5584 |

启动占整段绝大部分。检查发现宿主对已捕获运行输入先 `ValidateInput` 再 `ExecuteAsync`，两个入口都执行完整封包。代理还会重新读取包授权、解码同一来源，再串行启动 Worker 检查能力。接下来应复用已经过独立固定验证的同一输入，并允许无依赖的初始化重叠。尾部仍需完整验证，不能通过省略检查改善数字。

## 让多路 Vulkan 设备在 CPU 帧求值期间继续绘制

原来多设备导出先借 GPU 通道，再执行脚本、布局和准备，直到提交完才允许下一帧进入该通道。导出时各独立的布局对象还会争抢同一把互斥锁。现在多个设备也复用独立的 CPU 求值池，每个布局对象保持独占，跨实例的布局缓存仍自行同步。源创建与其余 Vulkan 设备的创建重叠，求值完成立即归还 CPU 槽。零拷贝路径按帧序获得绘制通道，允许并行绘制和有序提交，避免晚帧占尽早帧所需的 DMA-BUF 槽。退出时释放所有求值源并汇报每个失败。测试涵盖第 3 帧能在前 2 帧尚未提交时求值、失败回收、取消、单路及多路 GPU 顺序。

同一台 880M 强制 4 个设备，1080p60，含预览和真实编码。每行是分池前后连续运行的一对样本，启动缓存与负载会造成波动。

| 工程片段 | 路径 | 稳态 fps | 含会话启动与结尾 fps |
| --- | --- | ---: | ---: |
| メイド 68.5 s 起 180 帧 | VAAPI DMA-BUF | 55.10 → 57.39 | 22.35 → 21.61 |
| メイド同片段 | FFmpeg 管道 | 62.27 → 71.49 | 25.87 → 27.20 |
| レクイエム 175 s 起 120 帧 | VAAPI DMA-BUF | 28.18 → 29.58 | 13.68 → 14.55 |

新增可选 `MAKO_EXPORT_BENCH_RAW_HASH=1`，在交给 FFmpeg 前按帧序计算每个 NV12 平面的合并 SHA-256（强制管道且有额外开销，不能用于测速）。同一片段分池前后有 180/180 帧完全相同的运行，也发现极小的复跑差异。原始基线 `22f0930a` 自身两次运行也有 1/180 帧摘要不同。对比基线与两次分池结果各差 1 帧，在保存的第 120–154 帧中定位到单个亮度值差 10，坐标 (180,827)，色度一致。未观察到帧错序，不能声称多 GPU 通道下跨运行总是逐字节一致。

## 减少跨进程导出的重复封包，重叠脚本准备和设备检查

执行带固定媒体输入的单轨任务时，宿主先复制来源字节，逐字节核对归属、校验正式导出规则和动态封包预算，随后将同一份封包交给实际执行器。封包只能消费一次，原始数组后续变化不会影响它。多轨任务会重写输入，仍然在每次执行前分别验证。宿主准备脚本直接使用已核对的快照，避免再次读取固定包目录和解析快照。有包时同时启动本次真实 Worker 并核验运行能力，握手失败、编译超时和取消都等两个操作排空。组装与替换脚本输入时直接从已有的字节计算身份，去掉了两次只为读取标头和摘要的完整解包。

Worker 继续独立读取授权、检查链接、身份、内容和来源一致性。能力证明必须来自同一个进程。宿主仍然在发布前复核产物；没有改变最终编解码、预览、抽样校验或全解码验证策略。跨进程测试覆盖已验证封包一次性执行、原始可变来源被清空、准备期间超时、真实音视频、透明度、包及媒体输入的异常处理。

沿用上面 60 帧的独立 Worker 基准，在同一 `dfb998bf` 基础上只切换宿主及基准入口。三组冷、热各一次，第二组交换先后顺序，脚本缓存只在每组各版本内部共享。12 个产物均为 478,483 字节，SHA-256 相同。下表按版本取三次中位数，单位为毫秒。

| 场景 | 调用执行器至首个事件 | 从开始至第 1 帧 | 封装开始至 Worker 返回 | 任务全程 |
| --- | ---: | ---: | ---: | ---: |
| 冷编译两包 | 3787 → 2526 | 6170 → 4433 | 384 → 411 | 6974 → 5129 |
| 热编译缓存 | 1190 → 1447 | 3155 → 3652 | 464 → 377 | 3970 → 4462 |

冷启动的中位数提速约 1.36 倍，热启动未测得可靠收益。受共享机器负载影响，冷启动全程原始三对为 5935→5035、6974→5129、8700→10009，热启动对应为 3970→4462、3458→3313、5493→4704。二者均有反向波动，需结合更长片段判断。
