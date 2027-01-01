# 同帧检查与输出验证

## 按目的选择工具

- 当前工程使用 `mako_frame`，给 `bindingId`、`expectedRevision` 和 `timeUs`。可指定 `width`、`height`、`transparent` 和 `renderBackend`。宽高各 1 至 1920，保持工程比例。SDK v2 动效使用可用的 Vulkan GPU 环境。
- 尚未应用的模板使用 `mako_template_preview`，指定目标及库、模板各自的修订。候选预览不会应用模板或移动用户播放头。
- 已送审历史用 `mako_review_frame`，给原轮 `roundId`、`artifactId` 和从 0 开始的 `frameIndex`。不要把当前工程帧当作历史证据。

## 验证变化

1. 用真实歌词选取句前、起唱、扫字中段、换行、重叠和退场时刻。微秒值用无前导零的十进制字符串。按帧采样时，帧起点是 `floor(frameIndex × 1000000 × fpsDenominator / fpsNumerator)`。
2. 在相同时间、尺寸、背景和渲染设备下，对比修改前、模板候选和应用后帧。查看 MCP `content` 中的 image 块，核对 `structuredContent` 中的来源修订、检查结果和诊断。不要把 base64 输出到对话。审片给出 `timeUs` 时原样用它定位当前工程。
3. 制作轮中可调用 `mako_validate`，传 `bindingId`、`roundId`、`operationId`、`expectedRevision`，可选 `framesPerOutput` 和 `renderBackend`。用 `mako_validation_read` 和返回的 `jobId` 查询普通、透明输出的验证结果。确认验证对应当前修订。工程验证从第 0 帧开始连续取样，默认每种输出 3 帧，指定段落用 `mako_frame`。失败时报告具体诊断，不把编译成功等同于画面通过。
4. 向用户简述主要变化、已检查时间和未覆盖部分。若需审片，直接提交当前修订的快照即可。
