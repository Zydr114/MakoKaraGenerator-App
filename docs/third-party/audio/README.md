# Signalsmith Stretch

编辑器使用 Signalsmith Stretch 1.3.2 的 Web Audio / WASM 发行包进行复调音乐保调变速。版权属于 Geraint Luff / Signalsmith Audio Ltd.，按 MIT 许可分发。Web 构建和桌面应用均附带 `licenses/audio/signalsmith-stretch-MIT.txt`。[上游项目](https://github.com/Signalsmith-Audio/signalsmith-stretch) · [许可证原文](./signalsmith-stretch-MIT.txt)

前端锁定该版本，并通过 pnpm 补丁为 ES 模块增加可选的 `skipInactiveProcessing`。编辑器在旁路和暂停时先完成输出淡出，再停用处理器。此选项使空闲 Worklet 在第一次停用时重置频谱历史，后续渲染量子直接输出静音。WASM 二进制沿用发行包内嵌版本。
