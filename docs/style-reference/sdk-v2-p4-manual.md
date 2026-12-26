# P4 手测 · SDK 2.5.0 变形链与自由绘制

在版本 3 的清单中使用 `sdkVersion: "2.5.0"` 或更新的兼容版本。下列两组测试可以分开做，再叠加 P3 的局部颜色探针。

## 变形与反查

用 `mkfx init WaveProbe --template controller --flat` 创建控制器，设置 SDK 版本。把根 `requires` 换为 `["geometry.deformer"]`，将首个导出的 `outputs` 换为以下数组。

```json
[{"id":"family","kind":"VisualTransform","target":"tokenFamily","requires":[],"dependsOn":[]}]
```

使用下面的 `src/WaveProbe.cs`，依次运行 `mkfx refresh WaveProbe`、`mkfx check WaveProbe --compile --strict` 与 `mkfx verify WaveProbe --backend vulkan`。选择含宽字与注音的词元，观察波峰随时间移动以及第二步水平剪切。

```csharp
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.V2;

public sealed record WaveState : PreparedEffect;
public sealed class WaveProbe : IPureKaraokeEffect
{
    public PreparedEffect Declare(DeclareContext source) => new WaveState();
    public void Evaluate(in TextFrame frame, PreparedEffect data, TextOutput output)
    {
        foreach (var token in frame.Geometry)
        {
            TextTarget target = token.WithRuby;
            output.AppendDeformer(target, Deform.Wave(6, .04, frame.TimeUs / 400000d));
            output.AppendDeformer(target, Deform.Shear(.15, 0));
        }
    }
}
```

- 在同一时刻交换两次调用的顺序，对照波峰与基线。拖到另一时间再拖回，重复画面应一致。叠加 [P3 色彩探针](sdk-v2-p3-manual.md)，确认红色贴字、扫字与纹理不分离。
- `geometry.deformer` 支持 `VisualTransform` 的 tokenFamily、baseToken、cluster 与 textMark。每层先取最后一次 SetWarp，再按实例与调用顺序追加变形，最后应用仿射。SetWarp(null) 仅清旧网格。变形以目标 AdvanceBounds.Center 为原点，直接构造映射时采用全局原点。
- `Wave` 沿 Y 起伏，频率为弧度/像素，初相为弧度。`Bend` 的曲率以弧度/像素计，要求 `|k*x| < π` 且 `1-k*y > 0`。`Twist` 自中心向外衰减。`Bulge / Pinch` 要求正半径与非负强度。`Shear` 要求两系数乘积小于 1。
- `FollowPath` 要求单条非零轮廓，按弧长比例定位。Continuous 连续弯折并延伸端点切线，Rigid 整体与切线对齐。`CageGrid` 保留网格定义域。`Displace(Deform.CurlField(.005, 14), 1)` 用 CPU 采样确定性场，频率为正，单位为格/像素。
- `Evaluate` 看到基础几何，`EvaluateVisuals` 的 `FinalGeometry` 可查组合结果。将局部中心经 MapPoint 映射再 TryMapBack，应还原原始点位。超出 advance 与 ink 联合范围、奇异或多解时返回 false。MapNormalAt 返回单位法线，GetLocalScale 给出两轴长度，GetLocalRotation 给出 X 轴角度（弧度），ProjectBounds 给出画布轴对齐框。
- 组合链最多 32 步（含世界矩阵），共享 65,536 顶点预算。用 `Deform.Bend(1)` 替换波浪测试折叠，应有 `InvalidDeformerFold` 诊断。网格越界与细分超限分别报 `WarpOutsideDomain`、`WarpGeometryBudgetExceeded`。

## 自由绘制手测 · DrawProbe

这个控制器在画布左上角画一排色块和线段。它只使用程序生成的几何，适合先验证包声明、图层顺序和顶点预算，再把位置换成歌词的最终坐标。

### 建包与声明

执行 `mkfx init DrawProbe --template controller --flat`。保留入口类型 `DrawProbe` 和 `packageVersion` 3，将 `manifest.json` 中的 `sdkVersion` 改为 `"2.5.0"`。把根级 `requires` 和 `exports[0].outputs` 分别替换为下面两个数组。

```json
["visuals.dynamicPath", "visuals.mesh2d", "visuals.instances", "visuals.polyline", "visuals.ribbon", "visuals.layers.extended"]
```

```json
[
  {"id":"cap","kind":"Overlay","target":"canvas","requires":["visuals.dynamicPath","visuals.layers.extended"],"dependsOn":[]},
  {"id":"quad","kind":"Overlay","target":"canvas","requires":["visuals.mesh2d"],"dependsOn":[]},
  {"id":"copies","kind":"Overlay","target":"canvas","requires":["visuals.instances"],"dependsOn":[]},
  {"id":"line","kind":"Overlay","target":"canvas","requires":["visuals.polyline"],"dependsOn":[]},
  {"id":"band","kind":"Overlay","target":"canvas","requires":["visuals.ribbon"],"dependsOn":[]}
]
```

将 `DrawProbe/src/DrawProbe.cs` 全部替换为以下代码。示例把固定网格保存在不可变准备记录中，在 `EvaluateVisuals` 阶段输出五个批次。

```csharp
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.V2;
using System.Collections.Immutable;

public sealed record DrawProbeState(Mesh2D Quad, Path2 Cap,
    ImmutableArray<Affine2> Copies, ImmutableArray<Point2> Line, ImmutableArray<Point2> Band) : PreparedEffect;

public sealed class DrawProbe : IPureKaraokeEffect, IPureVisualEffect
{
    public PreparedEffect Declare(DeclareContext source)
    {
        var rect = new Rect2(10, 10, 30, 30);
        var quad = Mesh.Grid(rect, 1, 1, new ColorRgba(1, 0, 0, 1));
        var cap = new Path2Builder().MoveTo(new(20, 10))
            .LineTo(new(30, 10)).LineTo(new(30, 30)).LineTo(new(20, 30))
            .Close().Build();
        return new DrawProbeState(quad, cap,
            [Affine2.Translation(30, 0), Affine2.Translation(60, 0)],
            [new(100, 20), new(120, 20)], [new(130, 20), new(150, 20)])
        {
            VisualOutputs = [
                new(new("cap"), VisualPrimitiveKind.DynamicPath, VisualLayer.Foreground, 5),
                new(new("quad"), VisualPrimitiveKind.Mesh2D, VisualLayer.AboveText, 4),
                new(new("copies"), VisualPrimitiveKind.Instances, VisualLayer.BehindText, 8),
                new(new("line"), VisualPrimitiveKind.Polyline, VisualLayer.AboveText, 2),
                new(new("band"), VisualPrimitiveKind.Ribbon, VisualLayer.AboveText, 4)
            ]
        };
    }

    public void Evaluate(in TextFrame frame, PreparedEffect data, TextOutput output) { }

    public void EvaluateVisuals(in VisualFrame frame, PreparedEffect data, VisualOutput output)
    {
        var plan = (DrawProbeState)data;
        var quad = plan.Quad;
        output.DrawPath(new("cap"), plan.Cap, new(0, 1, 0, 1));
        output.DrawMesh2D(new("quad"), quad);
        output.DrawInstances(new("copies"), quad, plan.Copies);
        output.DrawPolyline(new("line"), plan.Line, 6, ColorRgba.White);
        output.DrawRibbon(new("band"), plan.Band, 6, ColorRgba.White);
    }
}
```

```sh
mkfx refresh DrawProbe
mkfx check DrawProbe --compile --strict
mkfx verify DrawProbe --backend vulkan --no-images
```

### 观察与复盘

在 App 中导入并绑定到工程，保留包指定的图层，关闭其他效果。用深色背景，先让歌词避开左上角。预览放大后沿逻辑坐标 Y = 20 检查以下位置，坐标原点在画布左上角。

| 操作 | 预期结果 |
|---|---|
| 依次看 X = 15、25、50、80、110、140 | 红、绿、红、红、白、白。第一个正方形右半边被绿色前景覆盖，两个副本仍全红。最后两段均为 6 像素宽的白色平端线 |
| 把歌词移到这一排色块上，开启粗描边 | 两个副本在文字下方，第一个方块、白线和绿色前景在文字上方。即使代码先写出绿色路径，它仍覆盖红色网格 |
| 将项目中该效果的层强制设为文字下方 | 所有批次都改用全局文字下方，绿色路径不再拥有前景优先级。恢复包指定图层后复测 |
| 将 `copies` 的顶点上限从 8 改成 7，刷新并重新验证 | 两个四顶点实例共需 8 个顶点。帧求值报告 `VisualOutputBudgetExceeded`。恢复为 8 后重新验证 |
| 仅从 `cap` 的输出声明移除 `visuals.layers.extended` | 该输出失去前景插入权限。根级声明仍保留时，宿主在声明校验阶段报告 `UndeclaredPackageOutput` |

### 八档插入点

五种动态绘制方法都从同名 `VisualOutputDeclaration` 读取层。除 `BehindText`、`AboveText` 外，清单根级和该输出的 `requires` 均需包含 `visuals.layers.extended`。所有批次使用最终画布逻辑坐标。传入目标只选择插入位置，图元坐标不会再乘一次行或组矩阵。

| `VisualLayer` | 绘制调用的 `target` | 插入时机 |
|---|---|---|
| `BehindText` | 省略 | 背景之后，全场文字之前 |
| `BehindGroup` | `GroupTarget` | 指定组首个实际绘制的后代之前 |
| `BehindLine` | `LineTarget` | 指定整行之前 |
| `BetweenStrokeAndFill` | `LineTarget` | 基础字描边之后，基础字填充、注音之前。参与该行的共同透明度合成。图已经融合的部件按融合后的最高层位绘制 |
| `AboveLine` | `LineTarget` | 指定整行与注音之后 |
| `AboveGroup` | `GroupTarget` | 指定组末个实际绘制的后代之后 |
| `AboveText` | 省略 | 全场文字之后 |
| `Foreground` | 省略 | 常规画布输出全部完成后 |

组和行的输出跟随插入点所在的隔离、透明度与裁剪范围。没有实际绘制后代的组没有插入点。目标须来自本帧 `frame.FinalGeometry.Lines` 或 `Groups`。给画布层传目标、给局部层漏传目标或使用失效装载均会触发 `InvalidVisualTarget`。

要复测中间层，给 `quad` 的输出补上扩展层能力，把其声明改用 `VisualLayer.BetweenStrokeAndFill`，再用下方两行替换原来的 `DrawMesh2D` 调用。用一行白字、黑色粗描边覆盖左上角的红块。红块应挡住交叠处的黑边，白色填充仍可见。切到 `BehindLine` 时黑边可见，切到 `AboveLine` 时红块覆盖填充。测试组层时改用 `frame.FinalGeometry.Groups` 中具有可见后代的目标。

```csharp
if (frame.FinalGeometry.Lines.Length > 0)
    output.DrawMesh2D(new("quad"), quad, frame.FinalGeometry.Lines[0].Target);
```

### 生成器、资源与限制

- `DrawPath` 对应 `DynamicPath`，接受闭合 `Path2`，支持非零绕数和奇偶填充。闭合时重复的起点也计入顶点数。固定 SVG 仍走 `DrawPaths`。
- `DrawMesh2D`、`DrawRibbon`、`DrawInstances` 可在声明时绑定本包固定修订的 `ImageHandle`。纹理 UV 以左上为原点，归一化到单位方形。白色顶点保留纹理颜色。实例按传入顺序绘制，每个矩阵都必须可逆。
- `Mesh2D` 由 `Vertex2(Position, UV, Color)` 和每三个下标一组的三角形索引组成。每个网格最多 65,535 个顶点、393,210 个索引。越界下标、非有限坐标、后端单精度下退化的三角形都会失败。
- `DrawPolyline` 使用平端、圆角连接。`DrawRibbon` 和 `Mesh.Ribbon` 的 U 沿累计弧长归一化，V 横跨带宽，采用平端和斜接，斜接外伸最多一个带宽。输入 2～32,767 个点，相邻点不能重合，原地折返应拆开。
- `Mesh.Grid`、`Mesh.Circle`、`Mesh.Ring`、`Mesh.Ribbon`、`Mesh.FromPath` 可复用同一网格构造接口。圆与圆环默认 48 段。`FromPath` 支持带孔的闭合轮廓，最多 2,048 条边，交叉边须先拆开。`Slice.Horizontal`、`Vertical`、`Grid` 返回矩形分片，`Slice.Radial` 从指定弧度开始顺时针等分圆面，最多 4,096 片。
- 同一实例每帧只能写一次同名批次。示例共用 23 个顶点，实例按全部副本收取顶点和索引开销。声明上限、工程帧绘制项预算与累计字节预算同时生效，透明项同样计费。单张精灵可用 `DrawSprite`，沿用 `visuals.sprites`、`VisualPrimitiveKind.Sprites` 和原有两档 `OverlayLayer`。

## 新增公开 API 签名

已有类型只列新增成员。完整签名见 [SDK 参考](script-sdk-v2.md)。

#### GeometrySample

```text
sealed class GeometrySample
  method Rect2 ProjectBounds(Rect2 bounds)
  method Vector2 GetLocalScale(Point2 point)
  method Vector2 MapNormalAt(Point2 point, Vector2 normal)
  method bool TryMapBack(Point2 canvasPoint, out Point2 localPoint)
  method double GetLocalRotation(Point2 point)
```

#### TextGeometryMapping

```text
sealed class TextGeometryMapping
  method bool TryMapBack(Point2 canvasPoint, out Point2 localPoint)
```

#### TextGeometryMapping.Deformer

```text
sealed class TextGeometryMapping.Deformer
  property bool IsIdentity { get; }
```

#### CapabilityNames

```text
static class CapabilityNames
  field const string GeometryDeformer = "geometry.deformer"
  field const string VisualsDynamicPath = "visuals.dynamicPath"
  field const string VisualsInstances = "visuals.instances"
  field const string VisualsLayersExtended = "visuals.layers.extended"
  field const string VisualsMesh2D = "visuals.mesh2d"
  field const string VisualsPolyline = "visuals.polyline"
  field const string VisualsRibbon = "visuals.ribbon"
```

#### CurlField

```text
sealed class CurlField
  method Vector2 Sample(Point2 point)
  property double Frequency { get; }
  property uint Seed { get; }
```

#### Deform

```text
static class Deform
  method static TextGeometryMapping.Deformer Bend(double curvature)
  method static TextGeometryMapping.Deformer Bulge(Point2 center, double radius, double strength)
  method static TextGeometryMapping.Deformer CageGrid(GridWarp grid)
  method static TextGeometryMapping.Deformer Displace(CurlField field, double strength)
  method static TextGeometryMapping.Deformer FollowPath(Path2 path, PathDeformationMode mode = 0, double progress = 0.5)
  method static TextGeometryMapping.Deformer Pinch(Point2 center, double radius, double strength)
  method static TextGeometryMapping.Deformer Shear(double x, double y)
  method static TextGeometryMapping.Deformer Twist(double angle)
  method static TextGeometryMapping.Deformer Wave(double amplitude, double frequency, double phase = 0)
  method static CurlField CurlField(double frequency, uint seed = 0)
```

#### Mesh

```text
static class Mesh
  method static Mesh2D Circle(Point2 center, double radius, int segments = 48, ColorRgba? color = null)
  method static Mesh2D FromPath(Path2 path, ColorRgba? color = null, PathFillRule fillRule = 0)
  method static Mesh2D Grid(Rect2 bounds, int columns, int rows, ColorRgba? color = null)
  method static Mesh2D Ribbon(ImmutableArray<Point2> points, double width, ColorRgba? color = null)
  method static Mesh2D Ring(Point2 center, double innerRadius, double outerRadius, int segments = 48, ColorRgba? color = null)
```

#### Mesh2D

```text
sealed class Mesh2D
  ctor (ImmutableArray<Vertex2> vertices, ImmutableArray<int> indices)
  field const int MaximumIndices = 393210
  field const int MaximumVertices = 65535
  property ImmutableArray<Vertex2> Vertices { get; }
  property ImmutableArray<int> Indices { get; }
```

#### PathDeformationMode

```text
enum PathDeformationMode
  value Continuous = 0
  value Rigid = 1
```

#### Slice

```text
static class Slice
  method static ImmutableArray<Rect2> Grid(Rect2 bounds, int columns, int rows)
  method static ImmutableArray<Rect2> Horizontal(Rect2 bounds, int count)
  method static ImmutableArray<Rect2> Vertical(Rect2 bounds, int count)
  method static ImmutableArray<Path2> Radial(Point2 center, double radius, int count, double startRadians = 0)
```

#### TextOutput

```text
sealed class TextOutput
  method void AppendDeformer(TextTarget target, TextGeometryMapping.Deformer value)
```

#### TextWrite.Deform

```text
sealed class TextWrite.Deform
  property TextGeometryMapping.Deformer Value { get; }
```

#### Vertex2

```text
struct Vertex2
  ctor (Vector2 Position, Vector2 UV, ColorRgba Color)
  property ColorRgba Color { get; init; }
  property Vector2 Position { get; init; }
  property Vector2 UV { get; init; }
```

#### VisualLayer

```text
enum VisualLayer
  value AboveGroup = 6
  value AboveLine = 5
  value AboveText = 4
  value BehindGroup = 0
  value BehindLine = 1
  value BehindText = 2
  value BetweenStrokeAndFill = 3
  value Foreground = 7
```

#### VisualOutput

```text
sealed class VisualOutput
  method void DrawInstances(OutputId id, Mesh2D mesh, ImmutableArray<Affine2> transforms, TextTarget? target = null)
  method void DrawMesh2D(OutputId id, Mesh2D mesh, TextTarget? target = null)
  method void DrawPath(OutputId id, Path2 path, ColorRgba color, PathFillRule fillRule = 0, TextTarget? target = null)
  method void DrawPolyline(OutputId id, ImmutableArray<Point2> points, double width, ColorRgba color, TextTarget? target = null)
  method void DrawRibbon(OutputId id, ImmutableArray<Point2> points, double width, ColorRgba color, TextTarget? target = null)
  method void DrawSprite(OutputId id, Sprite sprite, OverlayLayer layer)
```

#### VisualOutputDeclaration

```text
sealed class VisualOutputDeclaration
  ctor (OutputId id, VisualPrimitiveKind primitive, VisualLayer layer, int maxVertices, ImageHandle? texture = null)
  property ImageHandle? Texture { get; }
  property VisualLayer? Placement { get; }
  property int MaxVertices { get; }
```

#### VisualPrimitiveKind

```text
enum VisualPrimitiveKind
  value DynamicPath = 5
  value Instances = 9
  value Mesh2D = 6
  value Polyline = 8
  value Ribbon = 7
```
