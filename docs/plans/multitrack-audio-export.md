# 多音轨批量导出

## 架构与执行顺序

视频继续由现有固定工程输入、任务调度与受控 Worker 渲染。多音轨任务先计算所需分离阶段、stem 与调性，再准备音频，渲染一次无声画面，最后复制编码流封装。普通导出沿现有入口运行。

模型与分离缓存位于宿主持久状态目录，开发部署仍由 `.local/` 管理。模型以 SHA-256 寻址，通过下载或导入获得。安装包只包含参数 JSON 与推理运行库。

导出页复用 ExportStore、React Aria 控件、现有字体与深色 MD3 语义色。矩阵按配方排列行，调性排列列，和声及导唱通过增益滑块调整。任务继续通过现有事件流报告进度并支持取消。

多个独立视频以 ZIP 一次下载，每个条目都是可独立播放的视频。单文件模式把全部所选音轨写入同一 MP4 或 MOV。

## 推理与音频

MDX-Net 采用 44.1 kHz 双声道、1024 hop、周期 Hann STFT 和反射居中补齐。模型参数包括 NFFT、频率维度、时间维度、补偿与主输出类型。分块使用 Hann 重叠相加并归一化，次级 stem 直接由混音减去主输出获得。

Stage 1 的 Instrumental 输出对应 Inst，残差对应 FullVocals。Stage 2 处理 FullVocals，其 Instrumental 输出对应 Backing，残差对应 Lead。Vocals 主输出则反向映射。

Windows 使用官方 ONNX Runtime DirectML 包，macOS/Linux 使用官方 CPU 包。Windows 尝试 DirectML，macOS 尝试 CoreML，EP 初始化失败时创建全新的 CPU session 并记录日志。CPU 推理线程限制在 1 至 8，控制对桌面交互的影响。

非零调性使用 `rubberband`，人声设 `formant=preserved`，伴奏设 `formant=shifted`。整轨连续 DSP 后恢复精确采样长度，配方混音后按全轨峰值统一衰减至最多 -1 dBFS。音频填充和裁剪到视频有理帧计划，延续现有导出时长约定。

## 依赖与来源

ONNX Runtime 1.24.4 使用 MIT 许可证。Windows x64 原生资产来自 DirectML 包，Linux/macOS 原生资产来自 CPU 包。MathNet.Numerics 5.0.0 使用 MIT 许可证，提供受管 FFT，支持 5120、6144、7680 等 MDX FFT 尺寸。

模型元数据按本机模型的 UVR 尾部 MD5 匹配上游参数，并使用完整 SHA-256 验证实际文件。模型发行与许可证由其提供方管理。

- [ONNX Runtime DirectML](https://onnxruntime.ai/docs/execution-providers/DirectML-ExecutionProvider.html)
- [ONNX Runtime CoreML](https://onnxruntime.ai/docs/execution-providers/CoreML-ExecutionProvider.html)
- [UVR 模型元数据](https://raw.githubusercontent.com/TRvlvr/application_data/main/mdx_model_data/model_data.json)
- [FFmpeg rubberband](https://ffmpeg.org/ffmpeg-filters.html#rubberband)
