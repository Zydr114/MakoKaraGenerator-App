# 快速开始、清单与参数

[SDK v2 首页](README.md) · [章节目录](script-sdk-v2.md) · [签名速查](08-api-signature-index.md)

创建第一个控制器，选择 SDK 版本，声明能力，设置时间、坐标、颜色和参数。

[1. 快速开始](#1-快速开始) · [2. 时间、坐标、颜色与身份](#2-时间坐标颜色与身份) · [3. 包清单与能力声明](#3-包清单与能力声明) · [4. 参数、曲线与随机数](#4-参数曲线与随机数)

## 1. 快速开始

一个 C# 效果包至少包含 `manifest.json` 和一个 `.cs` 文件。下面的效果把正在演唱的字及其注音逐渐放大。

### 1.1 编写入口

保存为 `src/QuickStart.cs`：

```csharp
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.V2;

public sealed record QuickStartData(double PeakScale) : PreparedEffect;

public sealed class QuickStart : IPureKaraokeEffect<QuickStartData>
{
    public QuickStartData Declare(DeclareContext source)
        => new(source.Parameters.GetNumber("peakScale"));

    public void Evaluate(in TextFrame frame, QuickStartData data, TextOutput output)
    {
        foreach (var token in frame.Presentations.TokensInBinding)
        {
            if (!token.Performance.IsCurrent || token.Performance.Progress is not { } progress)
                continue;

            foreach (var geometry in frame.Geometry)
            {
                if (geometry.WithRuby != token.WithRuby ||
                    !geometry.BaseGeometry.CanTransformIndependently)
                    continue;

                double scale = 1 + (data.PeakScale - 1) * Curves.EaseOut(progress);
                output.AppendTransform(token.WithRuby,
                    Affine2.ScaleAt(scale, geometry.BaseGeometry.AdvanceBounds.Center));
            }
        }
    }
}
```

`WithRuby` 表示基础字与关联注音组成的字族。`Progress` 是当前字的演唱进度。围绕字框中心缩放时，使用与矩阵相同的局部坐标。

### 1.2 编写清单

保存为 `manifest.json`。其中 `sha256` 先保留空串，再执行下一步填入文件摘要。

```json
{
  "packageVersion": 3,
  "packageId": "example.quick-start",
  "name": "逐字放大",
  "version": "1.0.0",
  "sdkVersion": "2.10.0",
  "shaderProfile": "skia-ganesh-3.119.4-v2",
  "files": [
    {"path": "src/QuickStart.cs", "role": "csharp", "sha256": ""}
  ],
  "parameters": [
    {"id": "peakScale", "type": "number", "label": "最大比例", "default": 1.3, "min": 1, "max": 3}
  ],
  "exports": [
    {
      "id": "quick-start",
      "kind": "controller",
      "name": "逐字放大",
      "entryType": "QuickStart",
      "parameters": ["peakScale"],
      "bindingKinds": ["project", "branch", "lines", "tokens", "clips", "node"],
      "outputs": [
        {"id": "scale", "kind": "VisualTransform", "target": "tokenFamily", "requires": [], "dependsOn": []}
      ]
    }
  ],
  "requires": ["token.affine"],
  "lineExit": {"durationUs": 0},
  "emitters": []
}
```

### 1.3 更新摘要并使用

在含 `manifest.json` 的目录中执行以下 DevKit 命令。每次修改包内文件后都要更新 `files` 中的 SHA-256。

```bash
mkfx refresh .
mkfx check . --compile --strict
```

没有安装 DevKit 时，也可以用 Python 3 更新摘要，然后在 App 中进行编译和验证。

```bash
python3 - <<'PY'
from pathlib import Path
import hashlib
import json
manifest_path = Path("manifest.json")
manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
for item in manifest["files"]:
    item["sha256"] = hashlib.sha256(Path(item["path"]).read_bytes()).hexdigest()
manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
PY
```

在样式库中导入效果包，创建作者草稿，选择 GPU，编译并采用该源码修订。在试样中调整参数，再保存到效果组件库，供模板和工程使用。包文件可通过作者页下载为 `.mkfx`。

## 2. 时间、坐标、颜色与身份

### 2.1 时间

时间统一使用 `long` 整数微秒，`1_000_000` 微秒等于一秒。`frame.TimeUs` 是歌曲中的绝对时刻；动画应直接由这个时刻和固定输入计算。

`new TimeRange(startUs, endUs)` 表示半开区间 `[startUs, endUs)`：`startUs >= 0`，`endUs > startUs`。成员为 `StartUs`、`EndUs`、`DurationUs`、`IsValid` 和 `Contains(timeUs)`。例如 `[0, 1_000_000)` 在一秒整时已经结束。

可空时间或进度表示“尚无该项数据”。读取 `TimeRange?`、`Progress?`、`ProjectDurationUs` 时，先按可空值分支处理。粒子的 `BirthWindow` 另用两端都包含的区间，详见粒子一节。

### 2.2 坐标与矩阵

画布原点位于左上，X 向右，Y 向下；尺寸与图元位置使用逻辑像素。文字的字框、基线和 Warp 定义域使用目标局部坐标；通过几何对象的映射方法取得画布坐标。

| 类型 / 方法 | 用途 |
| --- | --- |
| `Point2(x, y)` | 一个位置 |
| `Vector2(x, y)`、`Vector2.Zero` | 位移、方向、速度或加速度；单位随字段规定 |
| `Rect2(left, top, right, bottom)` | 四条边的位置；提供 `Width`、`Height`、`Center` |
| `Affine2(a, b, c, d, tx, ty)` | 六分量仿射；`x' = a*x + c*y + tx`，`y' = b*x + d*y + ty` |
| `Affine2.Identity` | 恒等变换 |
| `Affine2.Translation(x, y)` | 平移 |
| `Affine2.ScaleAt(factor, pivot)` | 绕支点做正比例等比缩放 |
| `matrix.Map(point)` | 映射点 |
| `parent.Compose(child)` | 先应用 `child`，再应用 `parent` |
| `matrix.TryInverse(out inverse)` | 获取可用的逆矩阵，成功返回 `true` |

几何分量使用有限数值。`Rect2` 的右边界大于或等于左边界，下边界大于或等于上边界。变换使用可逆矩阵；恒等值写作 `Affine2.Identity`。

### 2.3 颜色

`new ColorRgba(red, green, blue, alpha)` 使用 sRGB 颜色，每个分量取 `[0,1]`，alpha 与 RGB 分开表示。`ColorRgba.White` 和 `ColorRgba.Black` 分别是不透明白色和黑色，`ColorRgba.Transparent` 为全透明黑色。

| 方法 | 用法 |
| --- | --- |
| `color.MultiplyRgb(factor)` | 按非负系数调整 RGB，保留 alpha。结果分量须位于 `[0,1]` |
| `color.WithAlpha(alpha)` | 保持 RGB，替换整个 alpha，取值范围为 `[0,1]` |
| `color.ScaleAlpha(factor)` | 按非负系数缩放 alpha，结果上限为 1 |
| `ColorRgba.Lerp(a, b, t)` | 分别对 sRGB 和 alpha 做线性插值，将 `t` 夹取到 `[0,1]` |
| `ColorRgba.MixOklch(a, b, t)` | 沿 OKLCH 最短色相路径插值，近无彩色端点借用另一端的色相，同时线性插值 alpha。将 `t` 夹取到 `[0,1]` |
| `color.ShiftHue(degrees)` | 按角度旋转 OKLCH 色相，支持负角度，无彩色保持原值 |
| `color.AdjustLightness(delta)` | 正值按剩余距离向白色提亮，负值向黑色压暗，幅度上限为 1 |
| `color.AdjustChroma(delta)` | 正值按剩余距离向 sRGB 色域边界增加彩度，负值按当前彩度比例去色，幅度上限为 1 |
| `color.ContrastColor(dark, light)` | 按 WCAG 相对亮度选对比度较高的候选色，比较时忽略 alpha，平局取 `dark` |

色相、明度和彩度调整保留 alpha。OKLCH 结果超出 sRGB 色域时，保持明度和色相并降低彩度。颜色构造、alpha 设置和上表中的运算参数均需要有限数值。

背景媒体统计中的 `LinearPremulMean` 使用线性、已乘 alpha 的颜色，详见媒体特征一节。

### 2.4 身份

| 身份 | 代表的对象 |
| --- | --- |
| `BranchId`、`LineId`、`TokenId`、`RubyId` | 源歌词分支、行、元素、注音 |
| `PerformerId` | 工程演唱者。身份按原始字符串进行 ordinal 比较，默认值无效 |
| `NodeId`、`ProgramId`、`ClipId`、`CueId` | 场景节点、显示程序、片段、前奏配置 |
| `BindingId` | 一次真实的展示装载 |
| `OccurrenceId` | 一次真实的源元素演唱 |
| `EventId`、`CursorTrackId` | 时间线事件、播放头轨道 |
| `EffectInstanceId` | 当前效果实例 |
| `EmitterId`、`OutputId` | 包声明的发射器与输出 |
| `DrawUnitId` | 一个真实字形绘制单元 |

这些类型大多提供 `Value` 与 `IsValid`。查询和输出时沿用宿主返回的身份；包中自行声明的发射器和输出使用清单中对应的名字。同一行可以有多个装载，每个装载各有 `BindingId`，而源歌词身份保持一致。

## 3. 包清单与能力声明

### 3.1 清单字段

| 字段 | 写法与含义 |
| --- | --- |
| `packageVersion` | `3` |
| `packageId`、`name`、`version` | 包 ID、显示名、包自身版本 |
| `sdkVersion` | 规范三段版本号。仅接受 `2.10.x`，建议使用 `2.10.0`。补丁号为十进制非负整数，不带多余前导零 |
| `shaderProfile` | `skia-ganesh-3.119.4-v2` |
| `files` | 文件条目：`path`、`role`、`sha256`；摘要为 64 位小写十六进制 |
| `parameters` | 全包参数定义 |
| `exports` | 一个或多个导出；导出 ID 在包内唯一 |
| `requires` | 全包必需的能力名 |
| `optionalRequires` | 2.1 起可选。同包控制器需提供通过静态校验的回退输出 |
| `lineExit` | `{"durationUs": 0}`；非零时声明 `line.exit` |
| `emitters` | 发射器定义；每项有 `id`、`kind`、`maxLifetimeUs` |
| `mediaQueries` | 背景媒体查询定义；由各导出显式引用 |

除 `mediaQueries` 与 `optionalRequires` 可按需省略外，表中其余根字段均填写；空集合写 `[]`，零退场写 `{"durationUs":0}`。JSON 对象使用本参考列出的字段，每个键出现一次。后文标为“加入”或“示意”的 JSON 是相应位置的片段。

文件路径为包内相对路径，采用 `/` 分隔。`manifest.json` 单独作为清单，其余分发内容列入 `files`。源码和资源按这一份文件集合及摘要共同确定版本。

| `files[].role` | 内容 |
| --- | --- |
| `csharp` | C# 源码 |
| `asset` | README 等一般附属文件 |
| `image` | 包图片 |
| `font` | 包字体文件，按字体内部的族名引用 |
| `svg` | SVG 源文件 |
| `svgResource` | SVG 使用描述文件 |
| `graph` | 图 JSON |
| `shaderProgram` | shader 程序描述 JSON |
| `shader` | SkSL 源码 |

### 3.2 三种导出

`controller` 导出由 C# 入口实现；`entryType` 为入口完整类型名。其 `parameters` 列出该导出使用的参数 ID，`bindingKinds` 列出可绑定范围，`outputs` 描述文字或画布输出。

`graph` 导出引用 `graph` 文件，由宿主按绑定范围应用图效果。`material` 导出也引用图，另用 `regions` 指定 `fill` / `stroke`，用 `coverageMode` 指定 `masked` / `unmasked`，并给出 `fallback` 基础外观。这两类导出可完全由 JSON 和 SkSL 编写。

绑定范围可为 `project`、`branch`、`lines`、`tokens`、`clips`、`node`。节点绑定还由实例配置选择是否包含后代。输出范围随绑定确定；读取时间线等源信息的范围由实例的读取配置确定。

| 输出 `kind` | 支持的 `target` | 用途 |
| --- | --- | --- |
| `VisualTransform` | `tokenFamily`、`baseToken`、`line`、`group`、`textMark`、`cluster` | 仿射与对应目标的 Warp |
| `StyleModulation` | `tokenFamily`、`baseToken`、`group`、`textMark`，2.2 起支持 `cluster` 和 `line` | 对应目标的透明度、外观、扫字或材质参数。组和行仅支持透明度。底字可声明静态排版，字簇可写透明度、字体、字面、两态填充与描边 |
| `ImageGraph` | `tokenFamily`、`line`、`group`、`textMark` | 图绑定 |
| `ImageGraph` | `region` | 材质导出 |
| `Overlay` | `canvas` | controller 的粒子与晚期图元 |

每项输出包括 `id`、`kind`、`target`、`requires` 和 `dependsOn`。当前可执行导出的 `dependsOn` 写作 `[]`。手动晚期绘制还需在 `Declare` 的 `VisualOutputs` 中声明相同的输出 ID、图元种类与图层。

### 3.3 能力名速查

**先确认最低 API，再声明读写能力。** 新包使用下表所列的 2.10.x 扩展 API 时，在顶层 `requires` 加入 `sdk.api.2.10.r1`。例如只用 `BeatClock` 配合行透明度时，包需要 `["sdk.api.2.10.r1", "line.opacity"]`，行输出只声明 `line.opacity`。API 修订标记不授予绘制权限，不能放进输出，`optionalRequires` 的回退也无法解决编译期类型缺失。

原版 API 仍可沿用现有清单。旧宿主会在读取包时拒绝未知的必需能力。使用新版 DevKit 运行 `mkfx check --compile --strict`，可在发布前发现遗漏的标记。

| 用途 | `requires` 中的能力名 |
| --- | --- |
| 仿射 | `token.affine`、`line.affine`、`group.affine`、`mark.affine`、`cluster.affine` |
| 透明度 | `token.opacity`、`group.opacity`，2.2 新增 `cluster.opacity`、`line.opacity` |
| 外观 | `style.fill`、`style.stroke`、`style.shadow`、`style.glow`、`style.wipe` |
| 临时光与阴影（2.1） | `style.glow.transient`、`style.shadow.transient` |
| 材质参数 | `material.uniform` |
| Warp | `token.warp`、`cluster.warp`、`mark.warp` |
| 时间线与退场 | `timeline.index`、`line.exit`，2.2 新增 `timeline.events.v2` |
| 粒子 | `particles.continuous`、`particles.burst` |
| 晚期绘制 | `visuals.dots`、`visuals.segments`、`visuals.trails`、`visuals.sprites`、`visuals.paths` |
| SVG | `resources.svg.vector`、`resources.svg.atlas` |
| 图 | `image.graph`、`image.graph.group`，2.1 新增 `image.graph.weight` |
| 背景特征 | `media.features` |

以下版本号记录各项能力首次引入的时间。当前所有包都使用 SDK 2.10.x。

| 引入版本 | 功能 | 新增能力 |
| --- | --- | --- |
| `2.3.0` | [字形轮廓与扫字](guide-glyph-outline-and-sweep.md) | `geometry.outline`、`sweep.ink` |
| `2.4.0` | [局部纹理与连续参数](guide-local-textures-and-uniforms.md) | `graph.params.dynamic`、`graph.space.local`、`material.localUV`、`shader.stdlib.v1` |
| `2.5.0` | [变形链与自由绘制](guide-deformation-and-drawing.md) | `geometry.deformer`、`visuals.dynamicPath`、`visuals.instances`、`visuals.layers.extended`、`visuals.mesh2d`、`visuals.polyline`、`visuals.ribbon` |
| `2.6.0` | [临时材质层与字形光照](guide-material-layers-and-lighting.md) | `graph.nodes.v2`、`graph.surface.float`、`material.glyphSdf`、`material.layer.transient` |
| `2.7.0` | [音画联动与粒子](guide-audio-reactive-particles.md) | `audio.gpuTexture`、`audio.rhythm`、`audio.spectrum`、`particles.attachment`、`particles.sources.v2` |
| `2.8.0` | [投影、文字表面与残影](guide-projection-and-afterimages.md) | `geometry.history`、`transform.25d`、`visuals.afterimages`、`visuals.textSurface` |
| `2.9.0` | [文字替换、碎散与快门](guide-text-replacement-and-shutter.md) | `visuals.replacement` |
| `2.10.0` | [留边切片](guide-padded-fragments.md) | 沿用 2.9 的权限 |
| `2.10.x` 扩展 | [歌词混排与动态换字体](guide-token-typography.md) | `token.typography`、`typography.read`、`cluster.font`。使用包级必需能力，两项写入还须列入对应输出 |
| `2.10.x` 扩展 | [字体与字形集](guide-glyph-resources.md) | `resources.fontHandle`、`resources.glyphSet` 只需包级必需能力。对应文件角色为 `font` 和 `glyphSet`，图集图片仍为 `image` |
| `2.10.x` 扩展 | [自定义字面](guide-custom-glyphs.md)与[字簇样式](guide-cluster-style.md) | `cluster.glyph`、`cluster.glyphLayers`、`cluster.style` 按需同时声明在包级与 `StyleModulation/cluster` 输出中。使用装饰层时同一输出须含前两项 |
| `2.10.x` 扩展 | [扫字与附着](guide-sweep-attachment.md) | `sweep.mask`、`visuals.attachment` 按需同时声明在包级与 `Overlay/canvas` 输出中。仍需对应的图元权限，读取扫字场需要 `sweep.ink` |
| `2.10.x` 扩展 | [字簇文本、笔画与时钟](guide-glyph-helpers.md) | 纯查询或计算仅需包级 API 修订标记。实际绘制或写入须声明对应权限 |

C# 中可用 `CapabilityNames` 的同值常量，`CapabilityNames.All` 列出全集。名称区分大小写。画布输出在自身的 `requires` 中同时列出所用能力；包级必需或可选能力覆盖各导出的声明。补丁号不扩大权限。

可选能力条目形如 `{"capability":"timeline.events.v2","fallback":{"kind":"authorBranch","outputs":["scale"]}}`。`scale` 必须是同一控制器中已声明的输出，回退集合包含完整依赖且只使用包级必需能力。两条分支均需通过检查。用 `frame.Source.HasCapability("timeline.events.v2")` 判断可用性，未获授权时只执行回退分支。

## 4. 参数、曲线与随机数

### 4.1 参数定义和读取

所有参数都有 `id`、`type`、`label`、`default`，可附 `unit`。`id` 区分大小写。数值上下限是参数可编辑的完整范围。

| `type` | `default` 的例子 | 读取方法与结果 |
| --- | --- | --- |
| `number` | `1.25` | `GetNumber(id)` → `double`；定义 `min`、`max` |
| `integer` | `8` | `GetInteger(id)` → `long`；定义 `min`、`max` |
| `duration` | `300000` | `GetDuration(id)` → `long` 微秒；定义非负 `min`、`max` |
| `boolean` | `true` | `GetBoolean(id)` → `bool` |
| `enum` | `"soft"` | `GetEnum(id)` → 选项 ID；另定义 `values` |
| `text` | `"Hello"` | `GetText(id)` → `string`，允许空串 |
| `color` | `{"r":1,"g":0.5,"b":0.2,"a":1}` | `GetColor(id)` → `ColorRgba` |
| `curve` | `{"kind":"easing","easing":"easeOut"}` | `GetCurve(id)` → `CurveValue` |
| `asset` | `"assets/spark.png"` | `GetAsset(id)` → 本包 `ImageHandle` |

枚举定义示例：

```json
{"id":"mode","type":"enum","label":"模式","default":"soft","values":[{"value":"soft","label":"柔和"},{"value":"sharp","label":"锐利"}]}
```

实例参数覆盖使用 JSON 对象，例如 `{"peakScale":1.6}`。键取当前导出 `parameters` 中的 ID，值使用该参数的原类型并位于其声明范围内；其余项采用清单默认值。`unit` 用于显示，数值仍按参数类型和原单位读取。`asset` 参数的默认值指向同包 `role: "image"` 文件。

参数类型与读取方法逐项对应。`ParameterValues.Ids` 返回按名字稳定排序的参数 ID。帧中可通过 `frame.Parameters` 读取；固定参数也可以在 `Declare` 中读取并保存为准备数据。

### 4.2 曲线

`CurveValue.Evaluate(progress)` 接受 `[0,1]` 进度。可用曲线如下：

| C# | 清单中的曲线值 |
| --- | --- |
| `new CurveValue.Easing(EasingKind.Linear)` | `{"kind":"easing","easing":"linear"}` |
| `new CurveValue.Easing(EasingKind.EaseOut)` | `{"kind":"easing","easing":"easeOut"}` |
| `new CurveValue.Easing(EasingKind.EaseInOut)` | `{"kind":"easing","easing":"easeInOut"}` |
| `new CurveValue.CubicBezier(new(.2, 0), new(.8, 1))` | `{"kind":"cubicBezier","first":[0.2,0],"second":[0.8,1]}` |
| `new CurveValue.ControlPoints([new(0,0), new(.5,.8), new(1,1)])` | `{"kind":"controlPoints","points":[[0,0],[0.5,0.8],[1,1]]}` |

`EaseOut` 为三次缓出，`EaseInOut` 为 `3p²−2p³`。贝塞尔控制点 X 位于 `[0,1]`；分段控制点 X 严格递增，首尾为 `(0,0)`、`(1,1)`。自定义控制点的 Y 可用于表现过冲；把结果用于透明度、尺寸等字段时，按该字段的数值范围转换。

便捷成员：`Curves.LinearCurve`、`Curves.EaseOutCurve`、`Curves.EaseInOutCurve`，以及 `Curves.EaseOut(progress)`。

### 4.3 自行构造参数集

给包材质或图传参时，使用对应的 `ParameterValue`：

```csharp
var parameters = new ParameterValues([
    new("strength", new ParameterValue.Number(0.8)),
    new("count", new ParameterValue.Whole(8)),
    new("enabled", new ParameterValue.Toggle(true)),
    new("mode", new ParameterValue.Choice("soft")),
    new("duration", new ParameterValue.Duration(300_000)),
    new("caption", new ParameterValue.Text("Hello")),
    new("tint", new ParameterValue.Color(new ColorRgba(1, 1, 1, 1))),
    new("curve", new ParameterValue.Curve(Curves.EaseOutCurve))
]);
```

图片参数使用 `new ParameterValue.Asset(imageHandle)`。空参数集为 `ParameterValues.Empty`。传入图或材质的参数集应完整对应那个导出的 `parameters`。

### 4.4 确定性随机

```csharp
uint bits = frame.Random.GetUInt32("spark", 10UL);
double unit = frame.Random.GetUnitDouble("spark", 10UL);
```

`unit` 位于 `[0,1)`。种子、实例、流键和下标一致时，结果一致；每次查询独立，可以按任意顺序调用。为颜色、散布、旋转等用途各取一个清楚的流键，并用稳定的源顺序或粒子来源序号作为下标。

### 4.5 SDK 2.2 动画与噪声

`Animation.Enter(timeUs, revealTimeUs, durationMs, delayMs)` 从 0 升到 1。`Exit` 从 1 降到 0。前两个时间参数为整数微秒，持续时间和延迟用毫秒，分别舍入到微秒，中点取偶。`Since` 返回非负微秒数，`Progress` 按起止微秒求钳制进度。

`new Window(startUs, durationUs).Sample(timeUs)` 返回 `Phase` 和 `Progress`。起点前为 `Waiting`，半开窗口内为 `Active`，终点起为 `Completed`。零时长在起点直接完成。`Normalize` 只取进度。

```csharp
var ranks = Stagger.CenterOut(units.Length);
var windows = new Window(load.RevealTimeUs, 500_000).Fit(ranks, 180_000, 40_000);
for (int i = 0; i < units.Length; i++)
    output.MultiplyOpacity(units[i].Target, Ease.OutCubic(windows[i].Normalize(frame.TimeUs)));
```

`Stagger` 返回每个单元对应的零基次序，单次最多 100,000 个单元。`Forward`、`Reverse`、`CenterOut`、`EdgesIn` 按下标排序，`ByPosition` 按有限坐标排序，同距按原序。`Random(count, frame.Random, "stream")` 使用固定随机流。`Fit` 对空集返回空数组，排布超过窗口时等比缩短持续时间和间隔，从绝对起点独立推导各边界。

`Ease` 输入范围为 [0, 1]。`OutBack`、`Elastic`、`Spring` 等可以过冲，写透明度前先用 `Math.Clamp(value, 0, 1)` 限幅。`MathEx` 提供插值、区间映射、平滑、往返、重复和脉冲。

`Noise` 使用显式坐标和可选的 `uint` 种子，例如 `Noise.Fbm(x, y, octaves: 4, seed: frame.Random.GetUInt32("noise", 0))`。分形噪声支持 1 至 16 层，每层坐标绝对值上限为十亿。`Curl` 返回二维向量，`Loop` 的相位周期为 1。改变求值顺序不会推进噪声状态。
