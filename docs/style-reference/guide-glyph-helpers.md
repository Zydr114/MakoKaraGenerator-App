# 读取字簇、扩展手绘笔画与按行安排动画

[SDK v2 首页](README.md) · [文字几何与退场](03-text-geometry-style-and-exit.md) · [歌词混排](guide-token-typography.md)

这些工具适用于包含本次扩展的 SDK 2.10.x。在清单顶层 `requires` 加入 `sdk.api.2.10.r1`。查询源文本和计算路径、时钟本身无需额外读写权限。绘制或修改目标时仍须声明对应能力。

## 从实际字簇读取文本

`frame.Text.GetClusterText(cluster.Target)` 以宿主整形后的完整单元读取源字符串。底字的偏移从整行起算，注音从所附的 RubyRun 起算。超出本次装载、绑定范围或没有有效文本映射时返回 `null`。该查询与 `frame.Text` 一同在本次文字求值结束时失效。

```csharp
foreach (var cluster in frame.Text.Select().BaseOnly().WithInk().IndependentOnly().InSourceOrder())
{
    if (frame.Text.GetClusterText(cluster.Target) == "ゅ")
        output.AppendTransform(cluster.Target, Affine2.Translation(0, 3));
}
```

此片段需要 `cluster.affine` 以及指向 `cluster` 的 `VisualTransform` 输出。「ちゅ」共用一个词元时，如果整形结果有两个独立字簇，只会下移第二个。连字或组合字符可跨越多个 UTF-16 单元，直接匹配整段文本即可。读取文本不会分割演唱时间。

## 用中心线画字

```csharp
var centerline = new Path2Builder()
    .MoveTo(new(12, 23)).QuadTo(new(42, 12), new(79, 24))
    .MoveTo(new(16, 49)).CubicTo(new(4, 81), new(48, 88), new(86, 70))
    .Build();
var ink = GlyphStroke.Expand(centerline, 16, GlyphStrokeCap.Round, StrokeJoin.Round);
var bounds = new GlyphOutline(ink).Bounds;
```

- `width` 是路径坐标中的完整笔宽。端帽可选 `Butt`、`Square`、`Round`。单点笔画使用后两种端帽会得到方点或圆点，平切单点没有面积。
- `join` 可选 `Round`、`Bevel`、`Miter`。尖角长度超过半笔宽的 `miterLimit` 倍时转为斜切，默认四倍。
- 闭合中心线生成方向相反的内外轮廓。交叠或回折处使用 `PathFillRule.NonZero` 填充，保留独立笔画。需要布尔并集或无交叉的三角网格时应先在制字工具中整理轮廓。
- `tolerance` 默认 0.05，同时用于中心线和圆弧的细分。输出沿用 `Path2Builder` 的 65,536 条命令和细分段上限。固定笔画建议在 `Declare` 中构造并以 `Path2` 保存。

## 在真实预读窗口内入场

下面的控制器按行开唱时刻选取抬升高度。固定 128 BPM 只改变抬升幅度，重音来自歌词时轴。清单使用 `lines` 绑定，在清单顶层 `requires` 声明 `sdk.api.2.10.r1`、`line.opacity`、`token.affine`、`line.exit`，设置 `lineExit.durationUs` 为 240000。两个输出分别为 `StyleModulation/line` 和 `VisualTransform/tokenFamily`。

```csharp
using System;
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.V2;

public sealed record Cues(BeatClock Clock, SectionMap<double> Height) : PreparedEffect;

public sealed class Bounce : IPureKaraokeEffect<Cues>
{
    public Cues Declare(DeclareContext source) => new(
        new BeatClock(128),
        new SectionMap<double>(4, [(30_100_000, 8), (45_200_000, 12)]));

    public void Evaluate(in TextFrame frame, Cues data, TextOutput output)
    {
        double phase = data.Clock.Phase(frame.TimeUs, beatsPerCycle: 4);
        foreach (var load in frame.LineLoads)
        {
            var line = frame.Content.GetLine(load.Line.LineId);
            var windows = LineAnimationWindow.Fit(load, line, enterUs: 320_000,
                exitUs: 240_000, settleUs: 60_000, minimumEnterUs: 50_000);
            double alpha = windows.Enter.Normalize(frame.TimeUs)
                * (1 - (windows.Exit?.Normalize(frame.TimeUs) ?? 0));
            output.MultiplyOpacity(load.Target, alpha);
            double height = data.Height.ForLine(line, data.Clock.OriginUs);
            foreach (var token in frame.Presentations.TokensInBinding)
            {
                if (token.BindingId != load.Target.BindingId ||
                    frame.Text.Get(token.WithRuby)?.CanTransformIndependently != true) continue;
                double lift = height * SingingEnvelope.Pulse(token.Performance);
                output.AppendTransform(token.WithRuby,
                    Affine2.Translation(0, -lift * (1 + .2 * Math.Sin(Math.Tau * phase))));
            }
        }
    }
}
```

`LineAnimationWindow.Fit` 的时长单位均为微秒。入场从实际揭示时刻起算，扣除开唱前预留的 `settleUs`。剩余时间不到 `minimumEnterUs`、缺少行时间或没有预读时，入场在揭示时刻立即完成。可选的 `attackUs` 与 `releaseUs` 分别从行首起算和到行末结束，均限制在源行时长内，缺少行时间时 `Attack` 与 `Release` 为空。退场 `Exit` 仅在隐藏后存在，最长为当前实例声明的寿命。

`SingingEnvelope.Pulse` 计算 `sin(π × 进度) × min(1, 音长 / fullDurationUs)`。默认 160000 微秒达到完整幅度，设为零可关闭短音衰减。只接受正在演唱的词元或注音片段。整行进度、缺失时间及已唱完的音均返回零。

`BeatClock.BeatAt` 返回相对零点的连续拍数，`Phase` 返回指定拍数周期内的相位，范围为 [0, 1)。`SectionMap<T>` 接收起点严格递增的不可变数组，边界属于新段。可用 `At(timeUs, originUs)` 显式按时间换段，也可用 `ForLine(line, originUs)` 让预读行和退场副本各自保留起唱时的选择。零点前的相位正常循环，首段之前或行时间缺失时使用分段表的默认值。放入准备记录的 `T` 必须递归只读。
