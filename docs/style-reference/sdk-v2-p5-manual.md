# P5 手测 · SDK 2.6.0 临时材质层、浮点表面与字形光照

清单使用 `packageVersion: 3` 与 `sdkVersion: "2.6.0"`。以下两个包可在同一行叠加，分开检查颜色、边缘和重放。

## 临时材质层 · LayerProbe

运行 `mkfx init LayerProbe --template controller --flat`。改版本，将根 `requires` 换成 `["material.layer.transient"]`，将首个导出的 `outputs` 替换为以下数组。

```json
[{"id":"ink","kind":"StyleModulation","target":"tokenFamily","requires":[],"dependsOn":[]}]
```

将 `src/LayerProbe.cs` 替换为下面的代码。

```csharp
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.V2;

public sealed record LayerState : PreparedEffect;
public sealed class LayerProbe : IPureKaraokeEffect
{
    public PreparedEffect Declare(DeclareContext source) => new LayerState();
    public void Evaluate(in TextFrame frame, PreparedEffect data, TextOutput output)
    {
        var ink = MaterialValue.Solid(new ColorRgba(1, .1, .05, 1));
        foreach (var token in frame.Geometry)
        {
            var layer = output.AddMaterialLayer(token.WithRuby, TextState.Both, MaterialPart.Fill, ink);
            output.SetLayerBlendMode(layer, BlendMode.Normal);
            output.SetLayerOpacity(layer, (frame.TimeUs % 1000000) / 1000000d);
        }
    }
}
```

1. 执行 `mkfx refresh LayerProbe`、`mkfx check LayerProbe --compile --strict` 与 `mkfx verify LayerProbe --backend vulkan`。选白字黑边，比较同一秒的 0.1 s 与 0.9 s。填充应该逐渐变红，原有描边保持不变。
2. 把 Both 换成 Sung，应只染已唱部分。恢复 Both，再挂一个不同颜色的独立实例。切换先后顺序观察 Normal 叠色。禁用其中一项，另一项保留。全部禁用后原样式应恢复。
3. 在透明输出放大细边缘，检查几何覆盖只应用一次。对照同一时刻的顺播、拖回与导出，避免把上一帧的层带到下一帧。

支持目标 tokenFamily、baseToken、textMark。部位是 Fill、Stroke、Stroke2、Stroke3、Stroke4。混合模式是 Normal、Add、Screen、Multiply、Overlay、SoftLight。层句柄仅在所属实例本次求值有效，不进入工程样式库。可传 MaterialValue，也可用 [P3](sdk-v2-p3-manual.md) 的 MaterialResource。SetLayerUniform 需 material.uniform，用类型化槽还需 graph.params.dynamic。

## 浮点发光和法线 · LightProbe

用 `mkfx init LightProbe --template graph --flat` 生成图。调整版本，在根 `requires` 中保留 `image.graph`，加上 `graph.surface.float`、`graph.nodes.v2`、`material.glyphSdf` 和 `shader.stdlib.v1`。

1. 在 `graphs/light-probe.graph.json` 把第二个输入的 source 从 SungCoverage 改成 GlyphCoverage，保持 id 不变。给 compose 节点加 `"format":"RGBA16F"`。在 nodes 末尾加下面的节点，并把图的 output 改为 `"node:light"`。

```json
{"id":"light","op":"Emission","input":"node:compose","intensity":1.5,
 "bounds":{"expandPx":0,"maxExpandPx":0,"maxSampleOffsetPx":0},"edge":"transparent"}
```

2. 在 `shaders/light-probe.sksl` 中仅替换末尾的 return，保持原有 uniform 和颜色计算。

```sksl
float3 n = mako.glyphNormal;
float edge = 1.0 - smoothstep(0.0, 4.0, abs(mako.glyphDistance));
float light = clamp(0.5 + 0.5 * n.x, 0.0, 1.0);
return half4(outRgb * half3(0.2 + edge * light, 0.25 + 0.6 * light, 0.5), outAlpha);
```

3. 执行 `mkfx refresh LightProbe`、`mkfx check LightProbe --compile --strict`、`mkfx verify LightProbe --backend vulkan`。选有孔洞的字，对照外缘和内缘。把 n.x 换成 -n.x，亮暗方向应对调。将 intensity 从 1.5 调至 0.5，比较普通与透明输出。高亮的中间值允许超过 1，最终显示受输出格式限制。

## 数据与采样

- `graph.surface.float` 支持 RuntimeShader 的 format 和 resolutionScale。后者可选 0.25、0.5、1、2、4，最终输出须为 1。图的最后一步必须满足颜色合成要求。
- `color` 是线性预乘 RGBA16F，`coverage` 使用 alpha。原始数据按 `distance/scalar` 的 R、`vector2` 的 RG、`normal` 的 RGB 读取，保留负值，不做颜色转换或预乘。可选 R8（覆盖）、R16F（单通道数据）、RG16F（最多两通道数据）、RGBA16F。program.children 的 type 与节点 outputType 必须匹配。R16F 是逻辑格式，在 CPU 上以 RG16F 存储，在 Vulkan 上以 RGBA16F 补齐，按实际分配计费。
- `material.glyphSdf` 提供 `mako.glyphDistance / glyphGradient / glyphNormal`。要求图中有唯一可用的 GlyphCoverage。显式采样用 `sampleGlyphDistance(uv)`、`sampleGlyphGradient(uv)`、`sampleGlyphNormal(uv)`、`sampleCoverage(uv)`。UV 对应捕获目标框，直接字段读取当前画布点。只有引用相关数据才生成纹理。自动距离场使用 Jump Flood 近似，内部为负、外部为正，截断到 ±32 逻辑像素。
- 反例可用缺失覆盖输入、错接标量与向量、最终节点降采样或少报采样偏移，均应被拒绝。

## 缩放、换句与叠加复测

1. 保持工程画布为 1920×1080，在 1920×1080、1280×720 和 960×540 三档预览同一帧。选带注音、空格和字孔的行。用距离场画细边时，字缝应透出背景，注音与正文之间不应连成实色块。距离以逻辑像素计，寻找最近边缘时按实际纹素对齐。
2. 给原字叠加逐字淡入淡出，在透明输出中检查换句。原始 `GlyphCoverage` 表示几何覆盖，不能代表当前可见度。需要跟随原字透明度时，可用 `TargetColor` 的 alpha 调制字面，用 `Mask(TargetColor, GlyphCoverage)` 的模糊结果生成外辉。检查已经完全淡出的字及其外辉是否消失。
3. 同时挂载逐字双色临时层和整行光照图。用带注音的长行测试 1080p，保留默认 512 MiB 会话预算，分别停在扫字中段和换句处，来回拖动。检查字边没有裁切、没有异常残影，确认预览没有报告 `ImageSurfaceBudgetExceeded`。纯色和渐变临时层复用成员捕获范围，包内自定义材质仍保留图采样所需的工作范围。

## graph.nodes.v2 的 20 个节点

公共字段为 id、op、input、edge、bounds。表中参数直接写在节点顶层。偏移上限应覆盖半径、偏移向量长度或位移强度绝对值。字段使用静态常量。

| 操作 | 参数与检查重点 |
| --- | --- |
| Bloom、ExtractBrightness、Emission | 分别为 threshold/intensity/radiusPx、threshold、intensity。看亮部是否保留 |
| Downsample、Upsample | 半密度与恢复全密度，降采样的最大偏移至少 1 |
| DirectionalBlur、RadialBlur、ZoomBlur | 方向用 angleDeg，后两者用 center 数组。三者都有 radiusPx |
| ChromaticAberration、Vignette | 前者用 offsetPx 二元数组，后者用 center、radiusPx、strength（0～1） |
| Displacement、VectorDisplacement | map 引用 scalar 或 vector2，scalePx 控制位移。标量沿 X，向量长度限制到 1 |
| ColorRamp、ColorMatrix、LUT3D | 起止色 startColor/endColor 各四分量。matrix 为行优先 4×5。lut 引用边长 size 为 2～64 的色表，蓝色切片横排成 N²×N |
| Dilate、Erode | 覆盖输入和输出，radiusPx 为 1～16 的整数 |
| DistanceField | 覆盖转有符号距离，maxDistancePx 为 1～64 的整数，maxSampleOffsetPx 至少同值 |
| Gradient | inputType 为 distance 或 scalar，输出 vector2 |
| NormalFromHeight | inputType 为 distance、scalar 或 vector2，strength 为 0～64。与 Gradient 一样，中心差分偏移至少 1，已给向量时可为 0 |

## 新增公开 API 签名

已有类型只列新增成员。完整签名见 [SDK 参考](script-sdk-v2.md)。

#### BlendMode

```text
enum BlendMode
  value Add = 1
  value Multiply = 3
  value Normal = 0
  value Overlay = 4
  value Screen = 2
  value SoftLight = 5
```

#### CapabilityNames

```text
static class CapabilityNames
  field const string GraphNodesV2 = "graph.nodes.v2"
  field const string GraphSurfaceFloat = "graph.surface.float"
  field const string MaterialGlyphSdf = "material.glyphSdf"
  field const string MaterialLayerTransient = "material.layer.transient"
```

#### MaterialLayerHandle

```text
sealed class MaterialLayerHandle
  method void Set(ColorSlot slot, ColorRgba value)
  method void Set(Float2Slot slot, Vector2 value)
  method void Set(Float2Slot slot, double x, double y)
  method void Set(Float3Slot slot, double x, double y, double z)
  method void Set(Float4Slot slot, double x, double y, double z, double w)
  method void Set(FloatSlot slot, double value)
  method void Set(TextureSlot slot, ImageHandle image)
```

#### MaterialPart

```text
enum MaterialPart
  value Fill = 0
  value Stroke = 1
  value Stroke2 = 2
  value Stroke3 = 3
  value Stroke4 = 4
```

#### TextOutput

```text
sealed class TextOutput
  method MaterialLayerHandle AddMaterialLayer(TextTarget target, TextState state, MaterialPart part, MaterialValue material, BlendMode blendMode = 0, double opacity = 1)
  method MaterialLayerHandle AddMaterialLayer(TextTarget target, TextState state, MaterialPart part, MaterialResource material, BlendMode blendMode = 0, double opacity = 1)
  method void SetLayerBlendMode(MaterialLayerHandle layer, BlendMode blendMode)
  method void SetLayerOpacity(MaterialLayerHandle layer, double opacity)
  method void SetLayerUniform(MaterialLayerHandle layer, string nodeId, string name, UniformValue value)
```

#### TextWrite.MaterialLayer

```text
sealed class TextWrite.MaterialLayer
  property MaterialValue Material { get; }
  property BlendMode BlendMode { get; }
  property MaterialPart Part { get; }
  property TextState State { get; }
  property double Opacity { get; }
  property int Id { get; }
```
