# SDK 2.9.0 手测 · 本体替换、碎散与快门

对照[新增 API](sdk-v2-p8-api.md)与[完整作者参考](script-sdk-v2.md)。包格式仍为 3。工程只接受 Schema 39，不提供 v38 自动迁移。复盘时请新建工程或使用单独生成的测试工程。

## 碎光

使用 DevKit 的 `mkfx verify examples/resonance/Shards --backend vulkan --only-contact-sheet -o .local/shards`。示例与 CLI 分处不同工作树时，把示例路径替换为绝对路径。默认变体是 1920×1080 两行歌词，注音变体使用日语预设与自己的行时刻。预览与导出均可观察变化。

1. 将控制器 `shards` 挂到工程，或选取一行。第一行结束前 800 ms 开始碎散，行隐藏后继续保留 400 ms。每帧直接计算年龄。碎片沿用表面本身的颜色和可见透明度，字孔不应被填满。
2. 将 verify.json 的 `canvas.motionBlur.enabled` 设为 false 后重跑。默认变体在 10.000 s 的 24 片应与原字逐像素相等。10.400 s 能看见分离，10.950 s 仍有碎片，11.200 s 不再有旧副本。分别看普通和透明画面，比较原有辉光、字孔与邻字。
3. 启用快门后再查看同一组时刻。检查边缘是否沿真实运动方向展开。曝光中心在 11.200 s 时，早于该时刻的子样本仍可能含有旧副本。若需要硬切，在 Declare 中声明 `DeclareCut(11_200_000)` 和 `geometry.history`，确认旧副本完全消失。
4. 加入第二个替换包，令它只接管已申请行中一个底字。应报告 `ReplacementConflict`，原包仍能接管邻字和剩余注音。试着漏交一个获权目标，确认 `MissingReplacement` 会中止整帧。未获权、重复提交、跨装载使用表面或超出预算也应失败。

## 贯穿镜头与跳转

验收夹具位于 Rendering.Tests 的 `P8CompositeShotTests` 与 `P8CompositeExposureTests`。夹具用三个独立的包执行入场、金属扫字及左右两片分离。行 AB 带注音 ab，行 CD 同槽接替。这个镜头与 24 片的碎光示例分别复核时间和画面。

| 歌曲时刻 | 关闭快门时的预期 |
| --- | --- |
| 9.050 s | 第一行处于 300 ms 入场中 |
| 10.000 s | 碎散开始，位移为零 |
| 10.800 s | 旧行隐藏并进入退场，新行使用不同装载身份 |
| 10.950 s | 碎散年龄 950 ms，左片平移 −95 px，材质参数 amount 取 0.5475，新行 Y 偏移 15 px |
| 11.200 s | 旧副本消失，仅保留新行 |

先直接请求 10.950 s，再请求 11.200、10.800、10.000、10.950 s。重新打开工程，从第二段首帧重取。关闭快门比较中心时刻，开启快门比较完整曝光的透明像素。在 backend 目录执行 `MAKO_GPU_SMOKE=1 dotnet test tests/MakoKaraGenerator.Rendering.Tests --filter "FullyQualifiedName~P8Composite|FullyQualifiedName~Replacement|FullyQualifiedName~Shutter"`。生产 SDK 脚本宿主要求 Vulkan。CPU 测试在 Skia 层消费同一类准备帧。

## 工程与单次导出

HTTP 1.77.0 的 settings.motionBlur 读取当前值。工程默认关闭，180°、8 样本、均匀分布。启用时一次提交完整命令。

```json
{
  "type": "composition.setMotionBlur",
  "motionBlur": {
    "enabled": true,
    "shutterAngle": 180,
    "sampleCount": 8,
    "samplePattern": "Uniform"
  }
}
```

- 预览和导出继承工程配置。保存再打开，验证取值和撤销重做。单次导出在创建任务请求顶层传同形的 `motionBlur` 覆盖，检查 `exportInput.motionBlur` 以及随后工程修订与预览保持原值。前端高级设置面板另行安排。
- 角度范围为 0 到 360，样本数为 1 到 16 的整数。关闭、0° 或 1 样本走单时刻绘制。30 fps、180° 的完整曝光宽约 16.667 ms。先按工程首尾和显式切镜裁剪，再在等宽区间的中点取样，量化至微秒并合并重复时刻。切点属于右边的镜头。
- 每个时刻独立求值并在线性预乘 RGBA16F 上累积整帧。中途取消或任一子样本失败都不得发布半成品。透明确认可使用静音 ProRes 4444 导出。导出分段、换句和一般装载变化均不构成全局切镜。
