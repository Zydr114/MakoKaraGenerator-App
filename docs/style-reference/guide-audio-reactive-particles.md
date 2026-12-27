# 音画联动与粒子

[SDK v2 首页](README.md) · [SDK 2.7 接口签名](08-api-signature-index.md#2018-sdk-27-新类型及扩展成员) · [能力名速查](01-manifest-and-basics.md#33-能力名速查)

版本使用 `packageVersion = 3`、`sdkVersion = "2.10.0"`。使用旧版 PrismLab 示例集时，先按[迁移步骤](README.md#migration)更新样例，运行其中的 `examples/resonance/Tide`，携带 1080p 普通和注音测试配置。

## 复现「潮汐」

在包含 `examples/resonance` 的目录中使用 DevKit。仅安装 CLI 时需另行准备示例包。

```sh
mkfx check examples/resonance/Tide
mkfx verify examples/resonance/Tide --backend vulkan --only-contact-sheet
mkfx preview examples/resonance/Tide --variant ruby --transparent --format webp --cover-time 2.51s
```

1. 选择带主音轨的项目，将 `tide` 控制器挂到项目或一行。DevKit 场景提供 120 BPM 合成分析轨，第 4、32、128 频点有值。2.02 s 和 2.51 s 处字族上浮，2.26 s 或 2.86 s 回落。注音跟随基础字，字孔保持透明。
2. 在 3.52 → 2.26 → 3.88 → 2.26 秒之间跳转，比较同一时刻。切到半尺寸预览，比较运动方向和细节。重新打开工程重试。无音频时显示静态双色扫字，有效静音时低频为零。
3. 与已有入场、金属扫字叠加，在普通输出和透明 ProRes 输出中分别渲染同一区间。关闭导出音频或只导出部分时间，不应改变文字的运动相位。看首尾不足一跳的音轨、切换主音轨和取消后重试。
4. 为 `cursor` 发射器配置 `Source = EmitterSource.GlyphInterior()`，选有孔字符「回」。比较 `Attachment.DetachAtBirth` 与 `FollowTarget`，消失后前者继续飞行，后者默认停止，`HoldLastAnchor` 可沿用最后有效映射。换成 `SweepInk()` 后，前沿落在字孔或停顿时不凭空产生墨点。节拍源放在 `Particles.Rhythm`，使用清单的 `burst` 发射器及 `audio.rhythm`。

## 时间与单位

`Audio.Mix` 读取授权主音轨，和导出混音矩阵无关。48 kHz 单声道每 960 个样本得到一跳。以跳起点为中心做 2048 点周期 Hann 窗，边界补零。原生 1025 个频点是单侧线性幅度，第 k 个中心为 k × 48000 / 2048 Hz。RMS、绝对峰值和带符号波形首样本使用该跳的真实 PCM，尾部不以补零稀释。按半开时间区间向左取样。对数或 Mel 频带以相邻中心作三角加权。起音来自正向谱通量，稳定间隔才建立节拍估计，歌词换句和导出分段不重置事件身份。

`audio.spectrum` 开放 Mix，`audio.rhythm` 开放 Rhythm，分别检查 Availability，旧四标量保留原状态。在 Declare 中预烘 Band、Smooth、Delay、AttackRelease、Integral 等，保存为准备记录中的 Signal。单实例限 8 个频带、64 个节点和 8 MiB。用 Sample(timeUs) 直接查询，越界或不可用返回空。

图输入需 `audio.gpuTexture` 和 `graph.surface.float`。声明 `AudioSpectrum` 或 `AudioSpectrogram`，类型 `scalar`，无 capture。宽度 1025，高度分别为 1 与 64。SkSL 读取 `history.eval(float2(bin + 0.5, ageHop + 0.5)).r`，第 0 行为当前跳，每行向前回看 20 ms。越界行填零，缺失必需轨明确报错。按半精度比较数据，不能当作颜色做伽马转换。完整包沿用 Vulkan 准入，CPU 可复测基础图输入和粒子几何。

几何发射需要 `particles.sources.v2`，非画布空间及附着另加 `particles.attachment`，同时在画布输出声明相应能力。轮廓、字内和扫字沿用各自的轮廓和扫字能力。独立路径和网格使用画布坐标，绑定真实字簇时跟随装载。出生、寿命与轨迹查询均用歌曲时钟。
