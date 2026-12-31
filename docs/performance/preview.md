# 连续预览性能诊断

## 复测口径

基线为 `origin/main` 的 `22f0930a`。在 Linux x64、Ryzen AI 9 H 365、Radeon 880M、RADV 26.3.3 上，以 .NET 10 Release 运行真实 Host 与独立 Worker。三个样本均为 1920×1080 视频背景工程，使用各自原有的包、字体与帧率。下文按「メイド」「無意識」「ハル」简称区分。

在仓库根目录执行，`PROJECT` 指向待测的本地工程。只对自己信任的工程启用此测试。

```bash
cd backend
dotnet build MakoKaraGenerator.slnx -c Release -m:3 -p:MakoMediaPresentationEnabled=false
MAKO_PREVIEW_TRANSPORT=shm MAKO_PREVIEW_BENCH_API=vulkan \
  MAKO_PREVIEW_BENCH_PROJECT="$PROJECT" MAKO_PREVIEW_BENCH_ROUNDS=5 \
  dotnet test tests/MakoKaraGenerator.Backend.Hosting.Tests -c Release \
  --no-build --no-restore --filter 'FullyQualifiedName~PreviewStreamBenchmarkTests' \
  --logger 'console;verbosity=detailed'
```

- 每轮在独立临时目录解包，使用空的脚本编译缓存，按会话已托管的方式持有视频。脚本构建和启动独立 Worker 均纳入首次建流，排除工程文件解包、音频预处理、HTTP、Electron 与显示器呈现。
- 所有样本在暂停状态测量。首次建流定位在 30 秒，随后依次跳至 45、20、65、10、80、30 秒，再轮换歌词全局不透明度、合成底色，最后排空旧流并在原 Worker 上重新建池。底色修改保留视频源。
- 每个 `PREVIEW_BENCH` 记录中，`captureMs` 为捕获与固定输入准备耗时，`readyMs` 为起点至建立输出或热更新确认的累计耗时，`totalMs` 到收到匹配输入代次、时间与控制序号的 SHM 帧。跳转从发出控制包计时。SHA-256 在停止计时后、归还对应帧租约前读取。三者不可相加。
- 本基准使用 1080p BGRA SHM 以便无损校验；实际 Linux 桌面默认 DMA-BUF，不应混用两类结果。所有计时为本机观测，不作为 CI 的绝对阈值。

## 已定位的重复工作

1. 三个工程都携带需要外置的图片或字体。每次换源时 Host 重新发布所有包文件、落盘并重新读取验证，即使包对象、清单和修订均未变。新目录还会改变固定输入字节，使相同输入的脚本租约复用失效。已有的纯色差量不覆盖这些工程。
2. 原桌面诊断按进程和输出池 epoch 查找 Worker 分段数据。热替换保持 epoch，可能将建流时的旧耗时标到后续编辑上。分段数据须同时匹配输入代次；旧版报告只可引用 Host 侧耗时与端到端时间。

## 测量修正与基线

`--stages` 现在区分 `pid`、`epoch`、`generation`。Worker 在每代会话准备和该代首次成功渲染时分别发送一条限长的数值记录。热替换中 `factory` 还包括旧帧退场与进入安全切换点的等待。重复或无法匹配的记录留空。开启 `--verify-single-worker` 时，`hot-replace` 要求保留输出池，`replace` 要求更换输出池，两者都要求进程相同且输入代次恰好加一。分段遥测只用于诊断，不作为 Worker 可信凭证。

下表为首次未插桩基线，单位 ms。冷建为每份工程单次冷启，跳转为上述六次的中位数，其他为五次中位数。每个工程均收到并读取 22 个有效帧。

| 工程 | 冷建首帧 | 跳转 | 不透明度更新 | 底色更新 | 同规格重建 |
| --- | ---: | ---: | ---: | ---: | ---: |
| メイド | 4638.3 | 416.9 | 677.3 | 334.6 | 831.1 |
| 無意識 | 4429.5 | 332.1 | 414.2 | 225.7 | 572.6 |
| ハル | 4315.0 | 347.6 | 306.4 | 202.7 | 675.6 |

## 热更新复用已验证的效果资源

从前述测量中可以看到，不透明度更新在 Host 固定输入只用约 32、55、58 ms，Worker 更换输入却占 566、351、231 ms。代码路径中，`CompiledEffectPackage` 的只读验证结果按编译服务实例缓存；每次解开脚本授权都会构造新的 `FixedScriptArtifactProvider`，使同一包仍反复解码图片、检查图和材质、验证脚本入口。

保留同流上次成功的只读提供者。本代仍完整读取私有封包及文件，验证部署、预算、清单、SHA-256 和授权。只有包 ID 与修订逐项相同、两代编译身份和预算相同、全量产物键、入口、PE、PDB、诊断都相等且无失败编译时，才传入同一提供者。新一代重新构建实例、绑定、几何和媒体租约；切包、改源码、失败编译或结束会话时不复用。全量换源仅在连续预览正常排空、确认同 Worker 后保留这一代。
