# 图效果、SkSL 与材质

[SDK v2 首页](README.md) · [章节目录](script-sdk-v2.md) · [签名速查](08-api-signature-index.md)

编写图和着色器，选择采样空间，处理覆盖率与透明输出。

[完整的材质文件组合](#161-完整的材质文件组合) · [图字段与节点](#162-图字段与节点) · [图输入](#163-图输入) · [程序、uniform 与 child](#164-程序uniform-与-child) · [合成、旁路与 fallback](#165-合成旁路与-fallback)

## 16. 图、shader 与材质包格式

图可以处理文字图像、区域覆盖和背景，也可以直接生成填充或描边材质。一个最小材质包由清单、图 JSON、程序 JSON 和 SkSL 组成。

### 16.1 完整的材质文件组合

在包参数表中定义：

```json
{"id":"amount","type":"number","label":"强度","default":0.5,"min":0,"max":1}
```

在 `exports` 中加入：

```json
{
  "id":"ink",
  "kind":"material",
  "name":"流动墨色",
  "graph":"graphs/ink.json",
  "parameters":["amount"],
  "regions":["fill","stroke"],
  "coverageMode":"unmasked",
  "fallback":{"kind":"solid","color":"#3380CCFF"},
  "outputs":[{
    "id":"color","kind":"ImageGraph","target":"region",
    "requires":[],"dependsOn":[],
    "bypass":{"kind":"materialFallback","mapping":"identity"}
  }]
}
```

清单的 `files` 分别登记 `graphs/ink.json` 为 `graph`、`shaders/ink.program.json` 为 `shaderProgram`、`shaders/ink.sksl` 为 `shader`，按[快速开始](01-manifest-and-basics.md#13-更新摘要并使用)更新摘要。其余根字段沿用包格式，`emitters` 为空、`lineExit.durationUs` 为 0。

`graphs/ink.json`：

```json
{
  "graphVersion":1,
  "id":"ink",
  "inputs":[],
  "parameters":["amount"],
  "nodes":[{
    "id":"paint",
    "op":"RuntimeShader",
    "program":"shaders/ink.program.json",
    "children":{},
    "uniforms":{"amount":"parameter:amount","timeSeconds":"host:timeSeconds"},
    "outputType":"color",
    "bounds":{"expandPx":0,"maxExpandPx":0,"maxSampleOffsetPx":0},
    "edge":"transparent"
  }],
  "output":"node:paint",
  "anchorMode":"ColorOnly",
  "bounds":{"space":"canvas","source":"targetRegion","maxExpandPx":0},
  "composite":{"mode":"sourceOver"}
}
```

`shaders/ink.program.json`：

```json
{
  "programVersion":1,
  "source":"shaders/ink.sksl",
  "profile":"skia-raster-3.119.4-v1",
  "uniforms":[
    {"name":"amount","type":"float"},
    {"name":"timeSeconds","type":"float"}
  ],
  "children":[]
}
```

`shaders/ink.sksl`：

```sksl
uniform float amount;
uniform float timeSeconds;
half4 main(float2 p) {
    float wave = 0.5 + 0.5 * sin(p.x * 0.04 + timeSeconds * 3.0);
    float3 rgb = mix(float3(0.2, 0.5, 0.8), float3(1.0, 0.8, 0.3), wave * amount);
    return half4(rgb, 1.0);
}
```

包级 `shaderProfile` 使用 `skia-ganesh-3.119.4-v2`，程序 JSON 的 `profile` 使用 `skia-raster-3.119.4-v1`，分别填写上述值。SkSL 颜色输出使用已乘 alpha 的 RGBA；半透明输出写成 `half4(rgb * alpha, alpha)`。

`coverageMode: "unmasked"` 提交预乘颜色，宿主乘一次字形覆盖率。着色器再乘一次会让细笔画变淡。`"masked"` 提交已覆盖的颜色和可选替换蒙版，二者均须位于实际绑定区域内。依赖 `BackgroundMedia` 的材质在透明输出时可触发 `TransparentBackgroundDependency` 并改用清单里的 `fallback`。请单独验收回退外观。

`sweepDistance` 在演唱完成后仍相对于扫字终点计算。移动高光可以乘 `1.0 - smoothstep(0.9, 1.0, sweepProgress)` 使其在末尾淡出。`targetSize` 跟随实际目标，可能包含排版空白。跨字连续的图案请使用行坐标 `lineUV` 或 `lineLocal`，并按输入声明相应能力。

### 16.2 图字段与节点

[SDK 2.6 的 20 个内置图节点](guide-material-layers-and-lighting.md)给出参数、输入类型、最大偏移和分辨率限制。材质导出也可用于实例私有的临时层，按两态分别混色。

把上一节图用于独立的整行图效果时，可在 `exports` 加入以下对象，并在包级 `requires` 加入 `image.graph`：

```json
{
  "id":"ink-graph",
  "kind":"graph",
  "name":"整行流动墨色",
  "graph":"graphs/ink.json",
  "parameters":["amount"],
  "bindingKinds":["project","branch","lines","clips","node"],
  "outputs":[{
    "id":"image","kind":"ImageGraph","target":"line",
    "requires":[],"dependsOn":[]
  }]
}
```

图使用的全部参数 ID 同时列入该导出的 `parameters`。

图根的必需字段为：`graphVersion`、`id`、`inputs`、`parameters`、`nodes`、`output`、`anchorMode`、`bounds`、`composite`。按需要加入 `bypassInput`。当前文字图与组图使用 `anchorMode: "ColorOnly"`。

`output` 和节点输入使用 `input:<id>` / `node:<id>` 引用。图内节点构成有向无环关系。图的 `parameters` 与导出的参数引用共同覆盖实际使用的参数。

| 节点 `op` | 专用字段 |
| --- | --- |
| `RuntimeShader` | `program`、`children`、`uniforms`、`outputType`（`color` / `coverage`）。2.6 还支持 `format`、`resolutionScale` 与 `distance`、`scalar`、`vector2`、`normal` 输出 |
| `Blur` | `input`、`sigmaPx`（非负数值或 `parameter:<numberId>`） |
| `Mask` | `color`、`coverage` |
| `Transform` | `input`、`matrix: [a,b,c,d,tx,ty]`、`outputBounds: [left,top,right,bottom]` |
| `Blend` | `foreground`、`background`、`mode`（`sourceOver` / `plus` / `multiply`） |

所有节点还包括 `id`、`bounds`、`edge`。`edge` 取 `transparent`、`clamp`、`repeat`。节点边界完整格式：

```json
{"expandPx":0,"maxExpandPx":0,"maxSampleOffsetPx":0}
```

`expandPx` 也可写为 `"ceil(3 * parameter:blurPx)"` 这一形式，系数为非负数；`maxExpandPx` 声明该节点的最大外扩，`maxSampleOffsetPx` 声明最大采样偏移。

图根 `bounds` 为 `{"space":"canvas","source":"targetRegion","maxExpandPx":0}`；空间可取 `token`、`line`、`node`、`canvas`，与输入的 `space` 一致。Transform 的 `outputBounds` 与 C# `Rect2` 均使用左、上、右、下四条边的位置。

### 16.3 图输入

| `source` | `type` | 内容 |
| --- | --- | --- |
| `TargetColor` | `color` | 捕获目标图像 |
| `GlyphCoverage`、`StrokeCoverage`、`SungCoverage`、`TargetRegionCoverage` | `coverage` | 字形、描边、已唱部分或目标区域覆盖 |
| `BackgroundMedia` | `color` | 背景媒体 |
| `BackdropBelow` | `color` | 实际下层合成结果 |
| `BackgroundColor` | `color` | 工程底色 |
| `ResourceImage` | `color` | 包图片，另写 `resource` 路径 |

目标图像输入的完整例子：

```json
{
  "id":"original",
  "source":"TargetColor",
  "type":"color",
  "availability":"required",
  "backgroundRequirement":"none",
  "space":"canvas",
  "capture":{
    "includeRuby":true,
    "includeStroke":true,
    "includeShadow":true,
    "includeGlow":true,
    "includeDescendantGroups":false,
    "includeOwnedOverlay":false,
    "region":"fillAndStroke"
  }
}
```

每个输入都填写 `availability`（`required` / `optional`）、`backgroundRequirement`（`none` / `media` / `opaqueCanvas`）及 `space`。背景来源按实际需要选择背景要求；`BackgroundMedia` 使用 `media` 或 `opaqueCanvas`。

`TargetColor` 和各类 coverage 输入填写 `capture`。其中 `includeGlow` 省略时为 `true`，其余列出的捕获字段均填写。`region` 可为 `fill`、`stroke`、`fillAndStroke`、`materialRegion`。

可根据枚举参数选择来源，例如 `"source":"parameter:mode"`，配合 `"choices":{"media":"BackgroundMedia","below":"BackdropBelow"}`；`choices` 覆盖该枚举的全部选项，只把选项映射到来源名。任一候选需要 `capture` 或 `resource` 时，在这个输入对象中填写一份共享的对应字段。

### 16.4 程序、uniform 与 child

[SDK 2.4 的模块、自动输入与类型化槽](guide-local-textures-and-uniforms.md)按实际目标绑定，自动输入无需手写 uniform。[SDK 2.6 字形距离场](guide-material-layers-and-lighting.md)以唯一的 GlyphCoverage 为源。

程序 JSON 有 `programVersion: 1`、`source`、`profile`、`uniforms`、`children` 五个根字段。uniform 名和 child 名共用唯一名字集合，使用 ASCII 标识符。每个 uniform 写 `name`、`type`，定长数组另写正整数 `arrayLength`。

| uniform 类型 | 图中可用绑定 |
| --- | --- |
| `float` | 数值、`parameter:<numberId>`、`host:timeSeconds` |
| `int` | Int32 整数、范围位于 Int32 内的 integer 参数、boolean 参数 |
| `color` | `{r,g,b,a}`、color 参数 |
| `float2` | 二数数组、`host:canvasSize` |
| `float3` / `float4` | 三数 / 四数数组 |
| `matrix3x3` | 按行排列的九数数组 |
| 定长数组 | 完整的字面量值；向量和矩阵数组按标量展开，颜色数组使用颜色对象 |

程序和 SkSL 按名称、类型、数组形状及长度对应。颜色写作 `layout(color) uniform float4 name;` 或相应 `half4`。child 在程序中声明 `{"name":"image","type":"color"}` 或 `coverage`，2.6 起可声明匹配的原始数据类型。在图节点的 `children` 中绑定对应表面引用，SkSL 使用 `uniform shader image;` 读取。

### 16.5 合成、旁路与 fallback

常用合成为 `{"mode":"sourceOver"}`。需要替换被覆盖的下层时用 `{"mode":"replaceCoveredBackdrop","coverage":"input:coverage"}`，指定 coverage 表面。

图效果存在活动背景依赖时，给图根设置 `bypassInput: "input:original"`，并给导出输出设置：

```json
{"kind":"graphInput","input":"input:original","mapping":"identity"}
```

这里的 `original` 是 `required`、`backgroundRequirement: "none"` 的直接 `TargetColor` 输入。材质输出使用 `{"kind":"materialFallback","mapping":"identity"}`。

不透明输出中，必需背景媒体缺席时，图采用原图旁路，材质采用 `fallback`；可选背景媒体输入使用工程底色。透明输出中，存在活动背景依赖时，图采用原图旁路，材质采用 `fallback`，这一规则也适用于 optional 输入。预览、测量和导出按同一规则记录对应诊断。

材质 fallback 纯色格式为 `{"kind":"solid","color":"#RRGGBBAA"}`。渐变格式如下，颜色使用八位十六进制 RGBA：

```json
{
  "kind":"gradient",
  "gradient":{
    "kind":"Linear","angleDegrees":0,
    "centerX":0.5,"centerY":0.5,"radiusX":0.5,"radiusY":0.5,
    "coordinateSpace":"Line","colorSpace":"LinearRgb","huePath":"Shorter",
    "stops":[{"offset":0,"color":"#FF0000FF"},{"offset":1,"color":"#0000FFFF"}]
  }
}
```

渐变选项与[文字样式](03-text-geometry-style-and-exit.md#94-渐变)一致，JSON 枚举按示例大小写填写。
