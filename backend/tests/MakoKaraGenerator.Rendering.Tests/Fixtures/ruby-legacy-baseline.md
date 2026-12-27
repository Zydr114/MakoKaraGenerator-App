# 无时间注音绘制基线

`ruby-legacy-baseline.json` 是 P5 的固定比较输入，不在测试运行时生成。

SDK v2.1 P0 将内部合成切换为线性预乘 RGBA16F 后，使用同一 CPU 探针更新了
36 帧的 BGRA 和 PNG 哈希。逐项对照确认基础字、注音几何与绘制单元身份均未变化。
下文保留最初建立基线时的来源记录。

- 旧绘制来源：`39e4586^:src/MakoKaraGenerator.Rendering.Skia/SkiaRenderPipeline.Ruby.cs`。
- Git blob：`490719d70c6542ff8b0b7e3b32f1724fe70d7851`。
- 旧文件 SHA-256：`576a84e334766cd686c86747bd04fabe18567cb693f315a37f85a02f27806ce3`。
- 固定字体：Noto Sans CJK SC；实际字体数据 SHA-256
  `b76b0433203017ca80401b2ee0dd69350349871c4b19d504c34dbdd80541690a`。
- P5 原金样 SHA-256：`501e003b09e374d9b5dbe36791b69c65c90a5add3667dced72bd500c286a7c83`。

生成时在 `artifacts/ttml-p5/legacy-probe/renderer` 独立建立同名渲染项目：引用当前
Core、Text、Rendering.Abstractions，编译当前 Skia 的其余源文件，只将 Ruby 文件替换为上述
Git blob。输出完全位于 artifacts，没有覆盖源码或正常 bin/obj。随后通过
`RubyLegacyBaselineProbe.Capture()` 收集 3 种完整注音（假名、组合音标与拉丁连字、ZWJ
emoji）、6 个基础 token 时刻、普通与透明模式，共 36 帧。

每项固定 BGRA SHA-256、PNG SHA-256、基础 Advance/墨迹/矩阵、族和注音世界角点以及绘制单元
身份。当时的生产渲染器通过同一探针与固定输入逐项比较，证实本次注音分段改造对这些旧无时间
注音画面的像素、PNG 和几何零差。该证据仅比较旧 Ruby 绘制算法与当前算法；不是对整个旧版本
工程的重新构建或跨系统字体一致性保证。

2026-10-18：隔离旧算法构建零警告/错误；当前比较及 timed ruby 测试 10/10 通过，TRX 位于
`artifacts/ttml-p5/timed-ruby-legacy-baseline.trx`。

连续缩放修复后，普通字形使用无 hinting 的轮廓绘制。用同一 CPU 探针与上述同一字体
更新了 36 帧基线，当前 SHA-256 为
`85d14ffbb046d5bce0d2f84c4e401a2a4c0bd4b4272b6116c6385be8f4757b8d`。
修复前的分支基线位于 `166d25a`，SHA-256 为
`e58c963ef11732ca7c91b494d0539956edd668b21bda2be2ce707e54058b050d`。
逐帧对照中，假名与拉丁注音的纵向墨迹边缘变化 0.5 px，Emoji 几何相同。
各帧的基础字宽度、世界矩阵、绘制单元身份相同。测试仍逐帧比较固定几何及非 Emoji 的 BGRA、PNG 哈希。
