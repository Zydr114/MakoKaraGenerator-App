# 字形轮廓与扫字

[SDK v2 首页](README.md) · [SDK 2.3 接口签名](08-api-signature-index.md#2014-sdk-23-新类型) · [能力名速查](01-manifest-and-basics.md#33-能力名速查)

清单使用 `packageVersion: 3`，`sdkVersion: "2.10.0"`。以下查询在控制器的 `Evaluate` 中执行，坐标均为写入变形前的排版逻辑像素。只读查询不需要新增输出。

| 能力 | 新入口 | 观察要点 |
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

## 按路径长度采样

在 `Declare` 中用局部构建器建立路径，准备记录只保存不可变的 `Path2`。下例总长 70，半程点为 (30, 5)。

```csharp
var path = new Path2Builder().MoveTo(new(0, 0))
    .LineTo(new(30, 0)).LineTo(new(30, 40)).Build();
var mid = path.SampleByLength(path.Length * .5);
```

`Sample` 和 `Trim` 使用 [0, 1] 归一化弧长。不同轮廓之间不补线。圆弧按弧度给出扫角，画布 Y 向下时正角为顺时针。默认细分误差为 0.05 逻辑像素，命令和细分段数各最多 65,536。空路径采样抛出异常，单点返回原点位与零方向。填充规则支持非零绕数和奇偶，切边不产生有长度的笔画区间。
