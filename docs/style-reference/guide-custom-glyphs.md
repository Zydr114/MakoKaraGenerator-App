# 让手绘字沿原歌词扫色

[SDK v2 首页](README.md) · [字簇两态填充与描边](guide-cluster-style.md) · [字形集与包内字体](guide-glyph-resources.md) · [笔画与时间工具](guide-glyph-helpers.md)

例如，歌词「ちゅ」只有一段时间，作者希望「ゅ」使用自己的字形，唱到时才露出一层亮片。先按原歌词排版，再把手绘轮廓交给对应的独立底字。宿主保留原始字距、基线、注音锚点和演唱进度。两字继续共用同一条扫字路径。

## 选择入口

| 手中已有的素材 | 入口 | 字形颜色 |
| --- | --- | --- |
| 闭合矢量轮廓 | `GlyphShape.FromPath` | 由填充决定，支持非零和奇偶填充规则 |
| 未闭合的中心线 | `GlyphStroke.Expand` 后调用 `FromPath` | 端帽、连接方式和笔宽只影响轮廓 |
| 一张 PNG 或图集的一格 | `GlyphShape.FromMask` | 以 Alpha 遮罩上色、乘色或保留原色 |
| 多个字共用一组分层图集 | `GlyphShape.FromGlyphSet` | 每层独立指定颜色模式，复用该字的裁片与度量 |
| 可直接使用的字体文件 | [`GetFont` 和 `SetFont`](guide-glyph-resources.md) | 继续使用字体整形和文字样式 |

## 不带外部资源的示例

将控制器入口设为 `PaintKana`。下面用两笔画出「こ」，再给已唱部分加一条细线。静态轮廓在 `Declare` 中构造一次。只画字身时可直接调用 `output.SetGlyphShape(unit.Target, data.Face.Body)`，并从清单与输出中删去 `cluster.glyphLayers`。

包级 `requires` 与控制器 `outputs` 分别使用下面的数组。

```json
["sdk.api.2.10.r1", "cluster.glyph", "cluster.glyphLayers"]
```

```json
[{"id":"hand","kind":"StyleModulation","target":"cluster","requires":["cluster.glyph","cluster.glyphLayers"],"dependsOn":[]}]
```

```csharp
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.V2;

public sealed record Kana(GlyphFace Face) : PreparedEffect;

public sealed class PaintKana : IPureKaraokeEffect<Kana>
{
    public Kana Declare(DeclareContext source)
    {
        var pen = new Path2Builder()
            .MoveTo(new(22, 23)).QuadTo(new(49, 16), new(75, 24))
            .MoveTo(new(18, 56)).CubicTo(new(11, 81), new(58, 84), new(82, 73))
            .Build();
        var body = GlyphShape.FromPath(GlyphStroke.Expand(pen, 15), unitsPerEm: 100);
        var line = GlyphShape.FromPath(GlyphStroke.Expand(pen, 3), unitsPerEm: 100, offsetY: -3);
        var shine = GlyphLayer.Above(line, new(1, .98, .78, .85), SweepRegion.Sung);
        return new(new GlyphFace(body, [shine]));
    }

    public void Evaluate(in TextFrame frame, Kana data, TextOutput output)
    {
        foreach (var unit in frame.Text.Select().BaseOnly().WithInk().IndependentOnly().InSourceOrder())
            if (frame.Text.GetClusterText(unit.Target) == "こ")
                output.SetGlyphFace(unit.Target, data.Face);
    }
}
```

## 图集与分层

制作四层艺术字时，可用 `GlyphLayer.Behind(shell)` 放底壳，字身用 `body` 的 Alpha，`GlyphLayer.Above(shine)` 放常亮高光，`GlyphLayer.Above(foil, coverage: SweepRegion.Sung)` 放已唱烫金。各层在自己所在的前后分组里按数组顺序叠放。底壳位于字身填充之下。字身采用包材质时，装饰独立合成，材质与字形覆盖输入只取字身。要让烫金只出现在前沿附近，可改用 `SweepRegion.Front` 和 `widthPx`。独立挂件、局部裁切与羽化见[随字装饰与扫字遮罩](guide-sweep-attachment.md)。

- `FromMask` 的 `source` 为归一化的左、上、右、下边界。默认使用整张图。字身绘制框 `designBounds` 使用设计单位，默认从原点到一 em 正方形。为外扩描边或高光留出透明边，避免采到邻格。
- `unitsPerEm` 默认 1。横向字身中心对齐原字位中心，纵向按 `baseline` 对齐原基线，默认基线为字身的 88%。偏移向右、向下为正，`scale` 接受 0.001 到 16。字面可伸出字位，排版不会自动避让。
- `Mask` 只使用透明度。`Multiply` 保留原图明暗并乘上画笔颜色。`Original` 使用原色并保留透明度调制。需要由包材质着色时使用 `Mask`。位图描边基于 Alpha 膨胀，尖角形状与矢量描边可能有差别。
- 一个字面包含一个字身和至多八个装饰层。单次求值写入和全帧最终字面分别限制为 262,144 个计费单位。每个矢量点计 1，每个位图裁片计 64，每层另计 16，每次写入另计 1。推荐在声明阶段预建常用字面，逐帧只查表。

## 目标、覆盖与回退

`GetClusterText` 返回整形单元对应的完整源文本，组合字符或连字都可能包含多个 UTF-16 单元。跨词元共享的单元不可独立换字。字形集未命中时跳过写入即可保留原字。对同一字位同时指定字面和动态字体时，显式字面优先。下一帧没有字面写入时恢复该帧选择的字体。

静态几何仍描述原始排版。晚期 `VisualFrame.TryGetDrawnOutline` 可取得替换后的矢量字身，位图没有可供查询的矢量轮廓，返回 `false`。位图绘制框会包含透明留白。如需粒子沿笔画运动，优先保留矢量字身。

清单继续使用包格式 3 和 SDK 2.10.x。请在包级和同一个字簇输出里显式声明需要的写入能力。旧版 2.10 宿主无法使用新增接口。分发前核对目标 App、Worker 和 DevKit 能力，保留旧包供尚未更新的用户使用。
