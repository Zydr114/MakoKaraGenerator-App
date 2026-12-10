# 多音轨批量导出

## 在导出页使用

1. 在含音频的工程中打开「导出视频」，保持「含音轨」开启，再进入「配置多音轨与调性」。可以套用场景预设，也可以按行选配方、按列选 −12 至 +12 半音。原调原唱直接使用工程音源。
2. 「留和声伴奏」混合伴奏与和声，「纯伴奏」只使用伴奏，「弱导唱」同时混合伴奏、和声与主唱。「混音微调」用百分比和 dB 显示增益。和声初始为 85%，建议从 70%–90% 试调，0% 表示静音。
3. 在「模型管理」下载所需模型，或分别导入 `UVR-MDX-NET-Inst_HQ_3.onnx` 和 `UVR_MDXNET_KARA_2.onnx`。自定义模型先登记单个模型的参数 JSON，填写本地文件完整 SHA-256 并省略 `downloadUrl`，再导入模型。 [模型参数示例](../../backend/src/MakoKaraGenerator.Backend.Hosting/Audio/audio-models.json)
4. 单文件模式下，在矩阵或「输出清单」用星标指定默认轨，并在清单中调整顺序。桌面端的「多个视频到目录」会在开始导出时打开目录选择器，成片写入按工程名创建的子目录。同名目录已有文件时，应用创建带编号的新目录。FFmpeg 缺少 `rubberband` 时仍可选择原调。

## 架构与执行顺序

视频继续由现有固定工程输入、任务调度与受控 Worker 渲染。多音轨任务先计算所需分离阶段、stem 与调性，再准备音频，渲染一次无声画面，最后复制编码流封装。普通导出沿现有入口运行。

模型与分离缓存位于宿主持久状态目录，开发部署仍由 `.local/` 管理。模型以 SHA-256 寻址，通过下载或导入获得。安装包只包含参数 JSON 与推理运行库。

导出页复用 ExportStore、React Aria 控件、现有字体与深色 MD3 语义色。矩阵按配方排列行，调性排列列，和声及导唱通过增益滑块调整。任务继续通过现有事件流报告进度并支持取消。

后端一次发布所有独立 MP4 或 MOV，Electron 流式读取并校验各视频后写入选定目录。单文件模式把全部所选音轨写入同一个 MP4 或 MOV。

## 推理与音频

MDX-Net 采用 44.1 kHz 双声道、1024 hop、周期 Hann STFT 和反射居中补齐。模型参数包括 NFFT、频率维度、时间维度、补偿与主输出类型。分块使用 Hann 重叠相加并归一化，次级 stem 直接由混音减去主输出获得。

Stage 1 的 Instrumental 输出对应 Inst，残差对应 FullVocals。Stage 2 处理 FullVocals，其 Instrumental 输出对应 Backing，残差对应 Lead。Vocals 主输出则反向映射。

规划器仅在和声与主唱实际增益不等时调用 Stage 2。升降调原唱对 Inst 与 FullVocals 各变调一次，原调音轨直接使用已准备的源音频或分轨。

Windows 使用官方 ONNX Runtime DirectML 包，macOS/Linux 使用官方 CPU 包。Windows 尝试 DirectML，macOS 尝试 CoreML，EP 初始化失败时创建全新的 CPU session 并记录日志。CPU 推理线程限制在 1 至 8，控制对桌面交互的影响。

非零调性使用 `rubberband`，人声设 `formant=preserved`，伴奏设 `formant=shifted`。整轨连续 DSP 后恢复精确采样长度，配方混音后按全轨峰值统一衰减至最多 -1 dBFS。音频填充和裁剪到视频有理帧计划，延续现有导出时长约定。

同一输入的分离缓存按音源与模型身份复用。一次任务中，相同分轨和调性的变调结果共用，等价配方共用已验证的音频编码流。Worker 验证无声视频，最终封装检查流数量、视频包数及音轨时长。

## 验证

Linux 使用真实曲目的片段验证了两阶段分离和仅安装 HQ 3 的三轨组合。多音轨 MP4、透明 MOV 和独立视频通过了解码、采样数、峰值、音轨标题与文件身份检查。独立视频的编码画面哈希一致，多音轨文件按指定顺序封装并保留唯一默认音轨。使用隔离配置可复现分离中取消及模型 SHA-256 错配拒绝。 [HTTP 验证脚本](../../scripts/multitrack-audio-export-http.py)

Linux Electron 验证了弹窗布局、模型管理、默认轨、顺序和配置应用。只导入 HQ 3 后，经原生目录选择器将「原唱 −3、原唱原调、纯伴奏原调」写成 3 个独立 MP4。每个视频均可完整解码，含 60 帧画面与单音轨，文件 SHA-256 与报告一致，三个视频的编码画面哈希一致。目录单元测试覆盖防覆盖和文件校验失败后的清理。Windows 便携工具配方固定 Rubber Band 3.3.0，已交叉编译并链接其静态库。Windows 便携包仍需在原生环境执行打包测试，DirectML 和 CoreML 仍需实机验证。

## 依赖与来源

ONNX Runtime 1.24.4 使用 MIT 许可证。Windows x64 原生资产来自 DirectML 包，Linux/macOS 原生资产来自 CPU 包。MathNet.Numerics 5.0.0 使用 MIT 许可证，提供受管 FFT，支持 5120、6144、7680 等 MDX FFT 尺寸。

模型元数据按本机模型的 UVR 尾部 MD5 匹配上游参数，并使用完整 SHA-256 验证实际文件。模型发行与许可证由其提供方管理。

- [ONNX Runtime DirectML](https://onnxruntime.ai/docs/execution-providers/DirectML-ExecutionProvider.html)
- [ONNX Runtime CoreML](https://onnxruntime.ai/docs/execution-providers/CoreML-ExecutionProvider.html)
- [UVR 模型元数据](https://raw.githubusercontent.com/TRvlvr/application_data/main/mdx_model_data/model_data.json)
- [FFmpeg rubberband](https://ffmpeg.org/ffmpeg-filters.html#rubberband)
