# Electron 歌词打轴性能基线与优化建议

2026-12-22 在 `dev/sdk-v2-enhance` 的 `0a6aa76d`（产品 0.125.0）上采样。`perf/lyrics-timing` 从 `origin/main` 的 `d8b6d543` 分出。两个提交的 `frontend/src` 和 `desktop/main.cjs` 一致，未在新分支重新跑分。

**优先缩小单次选拍和打拍触发的 React 更新范围。** 100 行工程暂停时按一次 J，1,400 个字块组件累计执行 8,400 次。播放中连打 12 次，两轮普通采样均出现 24 个超过 50 ms 的动画回调间隔，10 行对照组只出现 1 个。

最初反馈来自 Windows、1130G7、16 GB 内存的轻薄本。本次在 Linux 上复现了前端主线程阻塞。尚无反馈机器的追踪，Windows 图形驱动、功耗限制、内存压力及其他进程的影响仍待测量。

## 实测结果

环境为 Linux x64、Ryzen AI 9 H 365、Electron 45.2.1 生产构建。编辑器视口 1024 × 1098 CSS 像素，DPR 1.25，未设置 CPU 降速。使用默认打轴模式、波形视图、12 秒时间窗，关闭固定播放头。仅打开歌词页。

### 播放中连打 12 次

| 轮次 | 行 / 字块 | 窗口 ms | 间隔数 | P95 ms | 最大 ms | 超过 50 ms | 主线程任务 / 脚本 ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| short-base | 10 / 140 | 3613 | 444 | 21.4 | 77.7 | 1 | 1689 / 978 |
| long-base | 100 / 1400 | 3653 | 227 | 63.9 | 177.4 | 24 | 2932 / 2067 |
| repeat-base | 100 / 1400 | 3656 | 252 | 64.9 | 89.8 | 24 | 2810 / 2055 |
| long-trace（开启追踪） | 100 / 1400 | 3675 | 235 | 68.0 | 101.7 | 23 | 3026 / 2132 |

- 在每个 `requestAnimationFrame` 回调入口读取 `performance.now()`，取相邻差值。间隔反映主线程调度，不能直接换算为 GPU 丢帧数或按键到屏幕呈现的延迟。任务与脚本耗时取 CDP `Performance.getMetrics` 中 `TaskDuration` 和 `ScriptDuration` 的阶段差值，二者有重叠。
- 两次 100 行普通采样的静置 P95 分别为 7.1、7.3 ms。纯播放结果波动较大，首轮最大间隔 341.8 ms，复测 2.8 秒仅收到 33 次回调，最大间隔 1001.1 ms。追踪轮纯播放最大间隔 9.8 ms。未记录完整的窗口可见性变化，纯播放异常原因未定，后续需单独复测。
- `long-trace` 仅用于归因。12 个 `keydown` 的 `EventDispatch` 各耗时 56.065–70.058 ms，包含分派期间执行的微任务。另有 12 次歌词窗口读取，全部为 `offset=0&limit=1`。局部回读仍伴随大范围界面更新。

### 暂停时单次操作

独立使用 V8 Precise Coverage 统计函数调用次数，避免把插桩耗时混入上表。100 行工程暂停，选中第三行首字，依次观察静置、右方向键和 J。每段分别读取并重置计数。组件函数执行次数和最终 DOM 修改次数是不同指标。

| 操作 | 会话 patch | Workspace | LyricsStageCanvas | StageTokenBlock | 波形底层 repaintBase |
| --- | ---: | ---: | ---: | ---: | ---: |
| 静置 | 0 | 0 | 0 | 0 | 0 |
| 右方向键一次 | 1 | 2 | 1 | 1400 | 1 |
| J 一次 | 8 | 8 | 6 | 8400 | 6 |

## 优化顺序与验证方法

以下为待验证方案。每步用相同素材和窗口条件复测，分别记录调用次数、帧间隔和修订数。

| 优先级 | 证据与代码入口 | 建议与回归检查 |
| --- | --- | --- |
| P0 | [歌词行和字块](../frontend/src/editor/lyrics/LyricsStageCanvas.tsx#L828) 给所有字块传入全局选区、当前拍和新建的回调，削弱 [StageTokenBlock 的 memo](../frontend/src/editor/lyrics/LyricsStageCanvas.tsx#L1010) | 稳定回调，按行复用未变数据，向字块传入自身选中和开拍状态。先验证同一行移动一拍时无关行不再执行，再检查跨行、注音分拍和多选。 |
| P0 | [Workspace](../frontend/src/editor/workspace/Workspace.tsx#L82) 订阅整个会话。[打拍](../frontend/src/editor/lyrics/beat-recorder.ts#L98) 后还有 [命令与回读](../frontend/src/editor/session/editor-session.ts#L509) 引起的多次状态更新 | 将待处理数、同步状态等订阅下移到实际消费者。保留按键时间戳、即时选拍和命令顺序。验证快速连打、L 收尾、撤回回听及失败恢复，无丢拍或重复提交。 |
| P1 | [歌词索引](../frontend/src/editor/lyrics/LyricsStageCanvas.tsx#L244) 随行数组重建，[播放循环](../frontend/src/editor/lyrics/LyricsStageCanvas.tsx#L317) 扫描所有字块与注音 | 分开处理结构变化与时间变化，增量更新受影响行。测量每帧访问量，验证跳转、倒退、循环、重叠行和无时间标点的扫字结果。 |
| P1 | [波形画布](../frontend/src/editor/timeline/AcousticStage.tsx#L280) 一次 J 重绘底层六次，[尺寸同步](../frontend/src/editor/timeline/canvas-dpr.ts#L59) 会读取布局 | 合并同帧重绘，区分底层和播放头的更新条件。评估复用尺寸观测结果，检查缩放、DPR 变化、拖动与固定播放头。 |
| P2 | 100 行工程一次性挂载了 1,400 个字块 | 若前述改动后大工程仍受 DOM 规模限制，再评估可视区域渲染，覆盖变高行、自动跟随、键盘导航和拖选。 |

## 如何复测

1. 在仓库根目录生成 240 秒、44.1 kHz 单声道 WAV 和两份 UTF-8 纯文本。每行 14 字，无时间标签。每轮从对应文件新建工程，确认初始修订为 0，默认拆分得到 140 或 1,400 个字块。

   ```bash
   mkdir -p .local/timing-fixture
   ffmpeg -n -loglevel error -f lavfi -i 'aevalsrc=0.00012*sin(2*PI*440*t)*sin(2*PI*2*t):s=44100:d=240' .local/timing-fixture/sample.wav
   node --input-type=module -e 'import {writeFileSync} from "node:fs"; for (const n of [10,100]) writeFileSync(`.local/timing-fixture/${n}.txt`,Array(n).fill("清晨的微风轻轻吹过远方的山坡").join("\n"))'
   ```

2. 启动隔离桌面会话。使用单独的测试工程，命名会话隔离配置，工程文件仍保存到新建对话框所示位置。

   ```bash
   node scripts/app.mjs desktop --session-name timing-perf --port 15381 --cdp-port 19381
   ```

3. 确认音频就绪，选中首行首字，移开按钮焦点。静置采样 1.4 秒，开始播放，等 550 ms 后采样纯播放 2.8 秒。保持播放，依次发送 `J K J K J K J K J K J L`，计划间隔 280 ms，末键后再采样 500 ms。确认最终修订为 12。复测时保持窗口前台可见，记录刷新率、缩放、电源模式和任何可见性变化。
4. 原采样通过 [connectPage](../scripts/gpu-preview-p3.mjs) 连接本机 CDP，使用 `Input.dispatchKeyEvent` 发送每个键的按下和释放。普通轮关闭追踪。另开一轮录制 Performance，在渲染进程主线程 `CrRendererMain` 对照 `keydown`、`RunMicrotasks`、React 的 `performSyncWorkOnRoot`、布局和样式计算。归因时不要把父子调用耗时相加。
5. 调用次数另测。启用 `Profiler.startPreciseCoverage`，设置 `callCount=true`、`detailed=false`，用 `Profiler.takePreciseCoverage` 分段读取。函数位置按同一生产包的 source map 还原。原采样的入口包与单独生成隐藏 source map 的入口包 SHA-256 相同。

### Windows 反馈机补测

退出已有实例，在便携版目录的 PowerShell 中运行以下命令。仅在本机采样期间开启调试端口，测完退出程序。

```powershell
.\MakoKaraGenerator.exe --remote-debugging-port=19381 --remote-debugging-address=127.0.0.1
```

在 Chrome 的 `chrome://inspect/#devices` 中配置 `127.0.0.1:19381`，选择 MakoKara 的 **inspect → Performance**。分别录制静置、纯播放、连打和滚动缩放。手动录制用于定位，比较精确时延时沿用上述 CDP 按键节奏。随追踪记录应用版本、歌词规模、屏幕刷新率和缩放、供电模式，以及卡顿是否只在打开工程后的几秒内出现。分享前检查工程路径、请求内容和截图等敏感信息。

## 数据与追踪

仓库保留[基线数据](lyrics-timing-baseline.json)。`runs` 中的 `idle`、`play`、`beat` 分别对应静置、纯播放、连打。`intervalMsAndCount` 为按间隔升序排列的 `[毫秒数, 次数]`，精度 0.1 ms。展开为长度 N 的序列后，P95 取从 0 开始的下标 `floor(0.95 × N)`。直方图不保留时间顺序。`traceKeydownMs` 按键序排列，`pausedCalls` 为单独测得的函数调用次数。

原始采样机的 `.local/timing-flame/` 保留以下文件，未随仓库分发。

- `timing.trace.json.gz` 包含静置、播放、连打三个阶段的 Chromium 追踪，已去除响应头并替换工程标识。
- `timing-12-keys.cpuprofile` 从上述追踪截取连打阶段约 3.55 秒的 V8 采样，函数名附源码位置。可在 DevTools Performance 面板导入，查看火焰图和调用树。
