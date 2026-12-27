# P2 手测 · SDK 2.3.0 字形轮廓与扫字

清单使用 `packageVersion: 3`，`sdkVersion: "2.3.0"`。以下查询在控制器的 `Evaluate` 中执行，坐标均为写入变形前的排版逻辑像素。只读查询不需要新增输出。

| 能力 | 新入口 | 手测关注点 |
|---|---|---|
| `geometry.outline` | `frame.Shapes.TryGetOutline` 与 `GetStatus` | 真实整形单元的轮廓、方向、孔洞与不可用原因 |
| `sweep.ink` | `frame.Sweep.Get(target)` 与 `GetInkSpans` | 真实演唱前沿与已填充笔画的交集 |
| 无额外能力 | `Path2Builder`、`Path2`、`Contour`、`GlyphOutline` | 自建路径、弧长、采样、变换与填充规则 |

## 可视探针

用 `mkfx init InkProbe --template controller --flat` 建包。保留入口类型 `InkProbe`，将清单根级 `requires` 和控制器的 `outputs` 分别换成以下两个数组，按上文升 SDK。整个源码替换为下方示例。

```json
["geometry.outline", "sweep.ink", "cluster.opacity"]
```

```json
[{"id":"ink","kind":"StyleModulation","target":"cluster","requires":["cluster.opacity"],"dependsOn":[]}]
```

```csharp
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.V2;

public sealed class InkProbe : IPureKaraokeEffect
{
    public PreparedEffect Declare(DeclareContext source) => PreparedEffect.Empty;

    public void Evaluate(in TextFrame frame, PreparedEffect data, TextOutput output)
    {
        foreach (var unit in frame.Text.Select().IndependentOnly().InVisualOrder())
        {
            if (!frame.Shapes.TryGetOutline(unit, out var outline)) continue;
            var sweep = frame.Sweep.Get(unit.Target);
            if (!sweep.IsAvailable || outline.TotalLength == 0) continue;
            var strokes = sweep.GetInkSpans(unit);
            double opacity = strokes.Length == 0 ? .18 : strokes.Length == 1 ? .55 : 1;
            output.MultiplyOpacity(unit.Target, opacity);
        }
    }
}
```

执行 `mkfx refresh InkProbe`、`mkfx check InkProbe --compile --strict` 和 `mkfx verify InkProbe --backend vulkan --no-images`。在 App 中导入并绑定到工程，先关闭其他效果，再逐项对照。

| 输入与操作 | 预期 |
|---|---|
| 选用有轮廓的字体，给单个 O 或 口 打轴，慢拖前沿经过中线 | 切过上下两段笔画时全亮，侧边单段为 55%，未扫到笔画时为 18%。中心孔洞不计入墨迹 |
| 同一词元放入多个字，附加分段定时注音，中间留停顿 | 只亮当前前沿命中的单元。停顿时 `InGap` 为真且 `Speed` 为零。独立定时的注音按自己的片段前进 |
| RTL 演唱路径与共享连字 | 向左推进时 `Direction` 为 −1。共享连字保留整形归属，探针跳过不可独立单元，可通过归属字族取交点 |
| 空格、彩色位图字、缺字及没有有效打轴的字 | 空格、无矢量轮廓和缺字分别检查 `Whitespace`、`NoVectorOutline`、`MissingGlyph`。无有效时间或路径时检查 `IsAvailable`，探针保持原外观 |
| 先顺播、再跳回同一微秒，切换透明导出 | 相同输入、时刻与输出模式下结果可复现。退场副本使用原装载几何，不重复起唱 |

`TryArrivalTime` 返回标准前沿第一次抵达该点的歌曲微秒，`TryAge` 为当前微秒减到达时刻，可为负。查询结果为 `false` 时不要使用输出值。已扫过侧的有向距离为负。默认覆盖为硬切换，`featherPx` 控制线性过渡宽度。

## 路径单测

在 `Declare` 中用局部构建器建立路径，准备记录只保存不可变的 `Path2`。下例总长 70，半程点为 (30, 5)。

```csharp
var path = new Path2Builder().MoveTo(new(0, 0))
    .LineTo(new(30, 0)).LineTo(new(30, 40)).Build();
var mid = path.SampleByLength(path.Length * .5);
```

`Sample` 和 `Trim` 使用 [0, 1] 归一化弧长。不同轮廓之间不补线。圆弧按弧度给出扫角，画布 Y 向下时正角为顺时针。默认细分误差为 0.05 逻辑像素，命令和细分段数各最多 65,536。空路径采样抛出异常，单点返回原点位与零方向。填充规则支持非零绕数和奇偶，切边不产生有长度的笔画区间。

## 新增公开 API 签名

已有类型只列新增成员。完整签名见 [SDK 参考](script-sdk-v2.md)。

#### CapabilityNames

```text
static class CapabilityNames
  field const string GeometryOutline = "geometry.outline"
  field const string SweepInk = "sweep.ink"
```

#### Contour

```text
sealed class Contour
  method PathSample Sample(double t)
  method PathSample SampleByLength(double distance)
  method Vector2 GetNormal(double t)
  method Vector2 GetTangent(double t)
  property bool IsClosed { get; }
  property ImmutableArray<Point2> Points { get; }
  property ImmutableArray<PathSegment> Segments { get; }
  property double Length { get; }
```

#### FrameShapes

```text
readonly ref struct FrameShapes
  method GlyphOutlineStatus GetStatus(TextClusterTarget target)
  method bool TryGetOutline(TextClusterGeometrySample cluster, out GlyphOutline? outline)
  method bool TryGetOutline(TextClusterTarget target, out GlyphOutline? outline)
```

#### GlyphOutline

```text
sealed class GlyphOutline
  ctor (Path2 path, PathFillRule fillRule = PathFillRule.NonZero)
  method Point2 NearestPoint(Point2 point)
  method bool Contains(Point2 point)
  method ImmutableArray<Point2> Intersections(Point2 start, Point2 end)
  method ImmutableArray<Point2> Intersections(PathSegment line)
  method ImmutableArray<InkSpan> GetInkSpans(Point2 start, Point2 end)
  method ImmutableArray<InkSpan> GetInkSpans(double x)
  method double DistanceTo(Point2 point)
  property Rect2 Bounds { get; }
  property PathFillRule FillRule { get; }
  property ImmutableArray<Contour> Contours { get; }
  property double TotalLength { get; }
```

#### GlyphOutlineStatus

```text
enum GlyphOutlineStatus
  value Available = 1
  value ExtractionFailed = 5
  value MissingGlyph = 4
  value NoVectorOutline = 3
  value Unavailable = 0
  value Whitespace = 2
```

#### InkSpan

```text
struct InkSpan
  ctor (Point2 Start, Point2 End)
  property Point2 Center { get; }
  property Point2 End { get; init; }
  property Point2 Start { get; init; }
```

#### Path2

```text
sealed class Path2
  ctor (ImmutableArray<Contour> contours)
  method Path2 Flatten(double tolerance)
  method Path2 Offset(double distance)
  method Path2 Reverse()
  method Path2 Transform(Affine2 matrix)
  method Path2 Trim(double start, double end)
  method PathSample Sample(double t)
  method PathSample SampleByLength(double distance)
  method ImmutableArray<PathSample> Resample(int count)
  property ImmutableArray<Contour> Contours { get; }
  property double Length { get; }
```

#### Path2Builder

```text
sealed class Path2Builder
  ctor ()
  field const int MaximumSegments = 65536
  method Path2 Build(double tolerance = 0.05)
  method Path2Builder ArcTo(Point2 center, double sweepRadians)
  method Path2Builder Close()
  method Path2Builder ConicTo(Point2 control, Point2 end, double weight)
  method Path2Builder CubicTo(Point2 control1, Point2 control2, Point2 end)
  method Path2Builder LineTo(Point2 end)
  method Path2Builder MoveTo(Point2 point)
  method Path2Builder QuadTo(Point2 control, Point2 end)
```

#### PathFillRule

```text
enum PathFillRule
  value EvenOdd = 1
  value NonZero = 0
```

#### PathSample

```text
struct PathSample
  ctor (Point2 Position, Vector2 Tangent, Vector2 Normal)
  property Point2 Position { get; init; }
  property Vector2 Normal { get; init; }
  property Vector2 Tangent { get; init; }
```

#### PathSegment

```text
struct PathSegment
  ctor (Point2 Start, Point2 End)
  property Point2 End { get; init; }
  property Point2 Start { get; init; }
  property double Length { get; }
```

#### SweepField

```text
readonly ref struct SweepField
  method bool TryAge(Point2 point, out long ageUs)
  method bool TryArrivalTime(Point2 point, out long timeUs)
  method ImmutableArray<InkSpan> GetInkSpans(TextClusterGeometrySample cluster)
  method ImmutableArray<InkSpan> GetInkSpans(TextClusterTarget cluster)
  method double Coverage(Point2 point, double featherPx = 0)
  method double Distance(Point2 point)
  property Point2 Position { get; }
  property SweepSegment? Segment { get; }
  property Vector2 Normal { get; }
  property Vector2 Tangent { get; }
  property bool InGap { get; }
  property bool IsAvailable { get; }
  property double Progress { get; }
  property double Speed { get; }
  property int Direction { get; }
```

#### SweepIndex

```text
readonly ref struct SweepIndex
  method SweepField Get(TextTarget target)
```

#### SweepSegment

```text
struct SweepSegment
  ctor (TimeRange TimeRange, double StartProgress, double EndProgress)
  property TimeRange TimeRange { get; init; }
  property double EndProgress { get; init; }
  property double StartProgress { get; init; }
```

#### TextFrame

```text
struct TextFrame
  property FrameShapes Shapes { get; }
  property SweepIndex Sweep { get; }
```
