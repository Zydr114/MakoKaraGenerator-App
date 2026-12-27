# 音频与背景媒体特征

[SDK v2 首页](README.md) · [章节目录](script-sdk-v2.md) · [签名速查](08-api-signature-index.md)

读取主音轨频谱和节拍，查询背景区域的颜色与亮度。

[音频](#171-音频) · [声明背景媒体查询](#172-声明背景媒体查询) · [查询坐标与时间](#173-查询坐标与时间) · [状态与固定输入](#174-状态与固定输入) · [统计字段](#175-统计字段)

## 17. 音频与背景媒体特征

### 17.1 音频

SDK 2.7 的主音轨接口见[音画联动示例](guide-audio-reactive-particles.md)。在 Declare 中调用 `source.Audio.Mix.Band(40, 140).AttackRelease(24, 140)`，将结果保存为准备记录的 `Signal<float>`。在 Evaluate 或 EvaluateVisuals 中调用 `signal.Sample(frame.TimeUs)`。用 `frame.Audio.Rhythm.Beats(startUs, endUs)` 读取半开区间内的稳定事件。分别声明 `audio.spectrum` 和 `audio.rhythm`。GPU 图的 `AudioSpectrum` 与 `AudioSpectrogram` 输入需 `audio.gpuTexture` 和 `graph.surface.float`。

旧四标量的状态与主音轨分析独立。旧接口如下。

`source.Audio` 与 `frame.Audio` 提供工程固定分析结果。

| 成员 | 内容 |
| --- | --- |
| `Availability` | 整份分析的状态 |
| `Revision?`、`DurationUs?` | 分析身份与真实音频时长 |
| `GetAt(timeUs)` | `AudioFeatureSample`，取该时刻左侧最近的真实分析点并保持其值 |
| `GetRange(range)` | `AudioFeatureRange`，返回时间戳落在半开范围内的真实分析点 |

状态为 `Available`、`NoAudio`、`NotAnalyzed`、`AnalysisFailed`、`OutsideRange`。`Available` 的采样带 `Values`；已分析静音为有效零值。

`AudioFeatureValues` 包含：`BassLevel`、`Pulse`、`BeatConfidence`（均 `[0,1]`），以及可空的 `BeatPhase`（`[0,1)`）。节拍相位尚无估计时为 `null`，置信度为 0。

```csharp
var sample = frame.Audio.GetAt(frame.TimeUs);
if (sample.Availability == AudioAvailability.Available && sample.Values is { } values)
{
    double pulse = values.Pulse;
    double bass = values.BassLevel;
}
```

`AudioFeatureSample` 有 `TimeUs`、`Availability`、`Values?`、`DiagnosticCode?`。范围结果有 `RequestedRange`、`AvailableRange?`、`Availability`、`Points`、`DiagnosticCode?`；点为 `AudioFeaturePoint(TimeUs, Values)`。请求部分越过真实音频时长时，整体状态为 `OutsideRange`，`AvailableRange` 和 `Points` 仍可描述相交部分。单点查询在 `t >= DurationUs` 时返回 `OutsideRange`。

### 17.2 声明背景媒体查询

背景查询先在清单根定义，再由导出引用。以下为两个位置的示意：

```json
{
  "mediaQueries":[{
    "id":"behind",
    "space":"canvasPixels",
    "window":{"kind":"literal","durationUs":300000}
  }],
  "requires":["media.features"]
}
```

controller 导出内加入：

```json
{
  "mediaQueries":[{
    "query":"behind",
    "fallback":{
      "pending":{"kind":"authorBranch","outputs":["stroke"]},
      "unavailable":{"kind":"authorBranch","outputs":["stroke"]},
      "noMedia":{"kind":"authorBranch","outputs":["stroke"]}
    }
  }]
}
```

把 `stroke` 换成该导出的完整输出 ID 集合；三个状态各覆盖全部输出。controller 使用 `authorBranch`，由作者代码按状态处理；graph / material 使用 `outputBypass`，按图旁路或材质 fallback 处理。

窗口也可写 `{"kind":"parameter","parameter":"window"}`，引用同包 duration 参数，且该参数列入导出的 `parameters`。窗口及参数的完整允许范围位于 0～2,000,000 微秒。

### 17.3 查询坐标与时间

`source.Media.GetId("behind")` 取得当前导出的查询 ID，可保存到准备数据。文字或晚期阶段调用：

```text
frame.Media.Sample(queryId, rect, projectTimeUs) → MediaFeatureSample
```

| `space` | 矩形范围与结果 |
| --- | --- |
| `sourceNormalized` | 旋转后源图的 `[0,1]²`；返回 `SourceValues` |
| `canvasPixels` | 画布逻辑像素范围；返回 `CanvasValues`，含媒体摆放、裁切、留边及工程底色 |

矩形为非空的 `Rect2(left, top, right, bottom)`，完整位于所选空间内。使用文字的世界墨迹范围查询背景时，可先将它与画布取交集，再采样。

窗口 0 取指定时刻对应的媒体帧；正窗口按 `[t−window,t)` 加权统计。歌曲开头窗口越过零的部分使用媒体首帧，尾部按工程的循环或末帧保持规则取值。静态图片在各时刻保持相同源内容。

### 17.4 状态与固定输入

`MediaFeatureSample.Input.State` 为：

| 状态 | 处理方式 |
| --- | --- |
| `Available` | 读取所选空间的统计值 |
| `Pending` | 本次固定输入的分析尚在准备中，执行作者的 pending 分支 |
| `Unavailable` | 按 `DiagnosticCode` 处理不可用分支 |
| `NoMedia` | 按 `NoMediaReason` 处理无媒体分支 |

后三个状态的统计值为 `null`。常用自适应描边可在 `Available` 时写入，在其他状态保留源描边。

| 使用场景 | 分析固定方式 |
| --- | --- |
| 工程预览 | 固定当时的可用性；分析未完成时可为 `Pending` |
| 作者与模板试样 | 最多等待 20 秒取得完整分析 |
| 正式验证、导出 | 等待完整分析结果后固定 |
| 透明输出 | `NoMedia`，原因为 `TransparentOutput` |

状态在同一次固定运行中保持一致；分析完成后重新固定预览输入即可使用新结果。

`MediaQueryCatalog` 有 `Profiles`、`Input?`、`GetId(declaredId)`。每个 profile 有 `Id`、`Space`、`WindowUs`。查询 ID 由当前目录取得，供该目录对应的固定输入使用。

### 17.5 统计字段

`MediaFeatureSample` 还提供 `Query`、`Rect`、`ProjectTimeUs`、`SourceValues?`、`CanvasValues?`。

`LinearPremulMean` 有 `R`、`G`、`B`、`Alpha`；它是线性且已乘 alpha 的均值，RGB 分量位于 `[0, Alpha]`。`MeanPremulY` 等字段统计的是已乘 alpha 的亮度。

| 结果类型 | 全部统计字段 |
| --- | --- |
| `SourceMediaFeatureValues` | `Mean`、`MeanPremulY`、`MeanSquaredPremulY`、`MeanAlphaTimesPremulY`、`MeanSquaredAlpha`、`PremulYVariance` |
| `CanvasMediaFeatureValues` | `Mean`、`MeanPremulY`、`MeanSquaredPremulY`、`PremulYVariance`、`IsOpaque` |

`MeanPremulY` 用于背景亮度判断，`PremulYVariance` 可衡量背景纹理变化。平方与交叉矩字段各自统计区域内对应值的均值，可用于计算透明图像合成后的亮度变化。源统计保留源透明度；画布统计按固定摆放和底色处理，`IsOpaque` 表示平均 alpha 恰为 1。

`Input` 的其他字段为 `InputRevision`、`MappingKey`、`ProfileDigest`、`SourceKey?`、`ArtifactHash?`、`DiagnosticCode?`、`NoMediaReason?`，可用于识别本次结果和显示状态说明。
