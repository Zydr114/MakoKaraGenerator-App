# P3 手测 · SDK 2.4.0 局部纹理与连续参数

清单保持 `packageVersion: 3`，选择 `sdkVersion: "2.4.0"` 或更新的兼容版本。下列探针可以在 DevKit 中独立运行。

## 用三个颜色通道检查纹理和扫字

1. 运行 `mkfx init LocalProbe --template graph --flat`。改清单版本，保留 `image.graph`，在根 `requires` 追加 `graph.space.local`、`shader.stdlib.v1`、`sweep.ink`。
2. 在 `graphs/local-probe.graph.json` 把两处输入和 `bounds` 的 `space` 都改成 `line`。在 `shaders/local-probe.sksl` 文件第一行加 `#include <mako/math>`，保留模板中的声明和合成计算，仅替换最后的 return。

```sksl
return half4(outRgb * (0.25 + 0.75 * clamp(half3(mako.glyphUV.x, mako.lineUV.x, mako.sweepProgress), 0.0, 1.0)), outAlpha);
```

3. 运行 `mkfx refresh LocalProbe`、`mkfx check LocalProbe --compile --strict`、`mkfx verify LocalProbe --backend vulkan`。普通和透明背景均应有变化像素。预览时选一行有明确起止的多字文本，减弱原模板的辉光以看清边缘。
4. 红色在每个字簇从左到右增强，绿色贯穿整行，蓝色随演唱增强。叠加平移、旋转或网格弯曲，观察颜色分界是否仍贴着字走。将 `glyphUV` 改成 `screenUV` 作对照，红色渐变应固定在画布上。倒拖到同一时间点，比较结果。
5. 删掉 `graph.space.local` 后刷新并检查，应拒绝准入。改为不存在的模块或拼错自动字段也应得到源文件诊断。

## SkSL 速查

- `shader.stdlib.v1` 允许独占一行的内置模块引用与自动输入。可用 `math`（saturate01、remap、rotate2D）、`noise`（noise、fbm、voronoi、curlNoise）、`sdf`（sdCircle、sdBox、sdSegment、smoothUnion）、`color`（rgbToOklch、oklchToRgb、colorRamp、coverageToColor）、`lighting`（normalFromHeight、fresnel、matcap）、`easing`（easeInQuad、easeOutCubic、easeInOutExpo）、`uv`（toUV、fromUV、mirrorUV）。禁止自定义文件路径。无需在 program.json 再声明自动 uniform。
- `graph.space.local` 用于图，`material.localUV` 用于材质。空间可选 `canvas`、`node`、`line`、`token`，须与真实绑定目标相容。颜色输入仍按画布像素采样。下列字段都带 `mako.` 前缀。
- `localUV / glyphUV / lineUV / screenUV` 分别按目标、字簇墨迹框、整行与屏幕归一化。框外值可以越界。多个墨迹框重叠时按投影顺序后写覆盖，未命中区域回落到参考逆矩阵。需要精确轮廓时同时使用覆盖输入。
- `lineLocal / tokenLocal / glyphLocal` 是相对参考框左上角的源像素。另有 `canvasPx / originalPosition / projectedPosition / targetSize / inkBounds / fontSize / visualIndex / clusterCount / seed`。无独立词元的目标沿用目标参考框。
- `time` 单位为秒。`revealProgress` 从本次装载到开唱归一化，无提前展示时为 1。`exitProgress` 按本实例退出时长计算，正常显示为 0。`singingProgress` 跟随演唱。
- `sweep.ink` 开放 `sweepProgress / sweepSpeed / sweepDirection / sweepDistance / sweepCoverage / sweepAge`。行用整行时间，词元用真实分段。年龄按秒计，未到达时为负，最多 16 段。扫字位置遮罩仍需与实际覆盖相乘。
- `coverage / fillCoverage / strokeCoverage` 分别读取唯一匹配的目标区域、字形、描边覆盖输入。缺少或歧义会报错。

## 不查表地逐目标改参数

`graph.params.dynamic` 允许在 Declare 通过 `c.Resources.Graph("tint")` 或 `c.Resources.Material("ink")` 取得资源。可传固定 ParameterValues。用节点 ID 与字段名取 `Float / Float2 / Float3 / Float4 / Color / Texture` 槽，资源与槽都可放进 PreparedEffect。纹理槽选择已声明的包内图像。

以下为已有图和材质的控制器片段。假设二者的 `probe` 节点都有 float uniform `amount`，在 Declare 中分别保存 `g.Float("probe","amount")`、`m.Float("probe","amount")`。图声明 `ImageGraph/line`、`image.graph`、`image.graph.weight`。材质声明 `StyleModulation/tokenFamily`、`style.fill`、`material.uniform`。

```csharp
double t = (f.TimeUs % 1_000_000) / 1_000_000d;
foreach (var line in f.LineLoads)
{
    var graph = output.AppendGraph(line.Target, d.G, .5);
    graph.Set(d.Strength, t);
}
foreach (var token in f.Geometry)
{
    output.SetFill(token.WithRuby, TextState.Both, d.M.Value);
    output.BindMaterial(token.WithRuby, MaterialSlot.UnsungFill, d.M).Set(d.Ink, t);
    output.BindMaterial(token.WithRuby, MaterialSlot.SungFill, d.M).Set(d.Ink, 1 - t);
}
```

比较同一时刻已唱和未唱区域，强度应相反。给另一行设置独立权重，第一行应保持不变。绑定句柄只属于本次 Evaluate，不能存入准备结果。将另一个资源的同名槽交给当前绑定应报错。旧版 BindGraph 与 SetMaterialUniform 保留。

## 新增公开 API 签名

已有类型只列新增成员。完整签名见 [SDK 参考](script-sdk-v2.md)。

#### ResourceCatalog

```text
sealed class ResourceCatalog
  method GraphResource Graph(string exportId, ParameterValues? parameters = null)
  method MaterialResource Material(string exportId, ParameterValues? parameters = null)
```

#### UniformValue

```text
sealed class UniformValue
  property ImageHandle? Image { get; }
```

#### UniformValueKind

```text
enum UniformValueKind
  value Texture = 7
```

#### CapabilityNames

```text
static class CapabilityNames
  field const string GraphParamsDynamic = "graph.params.dynamic"
  field const string GraphSpaceLocal = "graph.space.local"
  field const string MaterialLocalUV = "material.localUV"
  field const string ShaderStdlibV1 = "shader.stdlib.v1"
```

#### ColorSlot

```text
sealed class ColorSlot
```

#### Float2Slot

```text
sealed class Float2Slot
```

#### Float3Slot

```text
sealed class Float3Slot
```

#### Float4Slot

```text
sealed class Float4Slot
```

#### FloatSlot

```text
sealed class FloatSlot
```

#### GraphResource

```text
sealed class GraphResource
  property GraphHandle Handle { get; }
```

#### MaterialResource

```text
sealed class MaterialResource
  property MaterialHandle Handle { get; }
  property MaterialValue Value { get; }
```

#### ShaderBindingHandle

```text
sealed class ShaderBindingHandle
  method void Set(ColorSlot slot, ColorRgba value)
  method void Set(Float2Slot slot, Vector2 value)
  method void Set(Float2Slot slot, double x, double y)
  method void Set(Float3Slot slot, double x, double y, double z)
  method void Set(Float4Slot slot, double x, double y, double z, double w)
  method void Set(FloatSlot slot, double value)
  method void Set(TextureSlot slot, ImageHandle image)
```

#### ShaderResource

```text
abstract class ShaderResource
  method ColorSlot Color(string nodeId, string name)
  method Float2Slot Float2(string nodeId, string name)
  method Float3Slot Float3(string nodeId, string name)
  method Float4Slot Float4(string nodeId, string name)
  method FloatSlot Float(string nodeId, string name)
  method TextureSlot Texture(string nodeId, string name)
  property ParameterValues Parameters { get; }
```

#### ShaderSlot

```text
abstract class ShaderSlot
  property string Name { get; }
  property string NodeId { get; }
```

#### TextOutput

```text
sealed class TextOutput
  method ShaderBindingHandle AppendGraph(TextTarget target, GraphResource graph, double weight = 1)
  method ShaderBindingHandle BindMaterial(TextTarget target, MaterialSlot slot, MaterialResource material)
  method void SetGraphWeight(ShaderBindingHandle binding, double weight)
```

#### TextureSlot

```text
sealed class TextureSlot
```
