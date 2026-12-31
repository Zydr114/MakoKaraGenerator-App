# 将装饰附着到字簇，沿真实演唱进度扫色

[SDK v2 首页](README.md) · [文字几何与扫字](03-text-geometry-style-and-exit.md) · [图元与 SVG](04-timeline-particles-visuals-svg.md)

本页介绍 SDK 2.10.x 的增量能力。一个词元可以包含多个字簇，例如整词只有一个时间块的两个假名。对每个字簇绘制一条下划线时，让演唱前沿先通过第一段，再通过第二段。旋转、斜切、网格变形或相机投影之后，下划线仍随字移动。

## 在 EvaluateVisuals 绘制两层下划线

下面的控制器不需要包内图片。底层是半透明白线，上层是带 2 像素羽化的粉色已唱区域。局部网格和路径都使用变形前的排版坐标。宿主统一完成映射，避免再次调用 `MapPoint`。

```csharp
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.V2;

public sealed record State : PreparedEffect
{
    public Path2 Unit { get; init; } = new Path2Builder()
        .MoveTo(new(0, 0)).LineTo(new(1, 0))
        .LineTo(new(1, 1)).LineTo(new(0, 1)).Close().Build();
}

public sealed class Underline : IPureKaraokeEffect, IPureVisualEffect
{
    public PreparedEffect Declare(DeclareContext source) => new State
    {
        VisualOutputs = [
            new(new("base"), VisualPrimitiveKind.Mesh2D, VisualLayer.AboveText, 4096),
            new(new("sung"), VisualPrimitiveKind.DynamicPath, VisualLayer.AboveText, 5120)]
    };

    public void Evaluate(in TextFrame frame, PreparedEffect data, TextOutput output) { }

    public void EvaluateVisuals(in VisualFrame frame, PreparedEffect data, VisualOutput output)
    {
        var sweeps = frame.Sweep;
        var line = ((State)data).Unit;
        foreach (var token in frame.FinalGeometry.Tokens)
        foreach (var unit in token.Clusters)
        {
            if (unit.Target.RubyId != null || unit.OwnerTokens.Length != 1) continue;
            var box = unit.Geometry.AdvanceBounds;
            if (box.Width <= 0) continue;
            var y = box.Bottom - 4;
            var rect = new Rect2(box.Left, y, box.Right, y + 3);
            output.DrawAttachedMesh2D(new("base"), unit.Target,
                Mesh.Grid(rect, 1, 1, new ColorRgba(1, 1, 1, .45)), GlyphAnchor.Layout);
            var sweep = sweeps.Get(unit.Target);
            if (!sweep.IsAvailable) continue;
            var path = line.Transform(new Affine2(box.Width, 0, 0, 3, box.Left, y));
            output.DrawSweptPath(new("sung"), path, new(1, .22, .55, 1),
                sweep, SweepRegion.Sung, featherPx: 2);
        }
    }
}
```

包的顶层 `requires` 包含以下能力。

```json
["sdk.api.2.10.r1", "sweep.ink", "sweep.mask", "visuals.attachment", "visuals.mesh2d", "visuals.dynamicPath"]
```

在控制器导出中将 `entryType` 设为 `Underline`，并声明下列 `outputs`。本例的顶点上限可绘制 1024 个四边形和 1024 条闭合矩形路径，实际还受工程全帧预算限制。

```json
[
  {"id": "base", "kind": "Overlay", "target": "canvas",
   "requires": ["visuals.mesh2d", "visuals.attachment"], "dependsOn": []},
  {"id": "sung", "kind": "Overlay", "target": "canvas",
   "requires": ["visuals.dynamicPath", "sweep.mask"], "dependsOn": []}
]
```

## 查询前沿与选择区域

`TextFrame.Sweep` 和 `VisualFrame.Sweep` 均需 `sweep.ink`。用 `Get(target)` 查询本次真实装载的行、字族、基础字或字簇。扫字场只在产生它的阶段和实例有效。向 `DrawSwept*` 传入同一次 `EvaluateVisuals` 的查询结果。

- 底字字簇共用所属词元的分段时钟。停顿时前沿保持原位，`InGap` 为真。已定时注音段使用自己的时间和路径，未定时注音沿用底字的分段时钟。跨词元共享的连字没有唯一前沿。
- `field.ProjectTo(rect)` 返回前沿通过该局部矩形的宽度比例。矩形宽度必须为正。右向左排版从右侧起算，区间外夹到 0 或 1。它按宽度计算，未统计笔画面积。
- `field.RegionCoverage(point, region, widthPx, featherPx)` 返回源空间点的遮罩强度。窄带总宽默认 2，须为正。每条边的线性过渡带默认 0，单位均为逻辑像素。
- 无演唱路径时 `IsAvailable` 为假，只有 `Full`、`Unsung` 可见。只有行定时时可显式选择行的扫字场，此时图元也使用行几何。

| SweepRegion | 保留的像素 |
| --- | --- |
| Full | 全部 |
| Sung | 已经唱过的一侧 |
| Unsung | 尚未唱到的一侧 |
| Front | 以前沿为中心，两侧各半个带宽 |
| BehindFront | 前沿后方一个带宽 |
| AheadOfFront | 前沿前方一个带宽 |

演唱前、结束后均不产生前沿窄带。遮罩作用在图元本身，原有图片裁片、SVG 颜色、网格 UV 和路径填充规则仍有效。

## 可用图元与附着模式

| 图元 | 扫字绘制 | 锚点绘制 | 图元及资源权限 |
| --- | --- | --- | --- |
| 图片 | `DrawSweptSprite` | `DrawAttachedSprite` | `visuals.sprites` |
| SVG 图集 | `DrawSweptAtlasSprite` | `DrawAttachedAtlasSprite` | `visuals.sprites`、`resources.svg.atlas` |
| SVG 矢量 | `DrawSweptVector` | `DrawAttachedVector` | `visuals.paths`、`resources.svg.vector` |
| 闭合路径 | `DrawSweptPath` | `DrawAttachedPath` | `visuals.dynamicPath` |
| 索引网格 | `DrawSweptMesh2D` | `DrawAttachedMesh2D` | `visuals.mesh2d` |

每个 `DrawSwept*` 输出还需 `sweep.mask`，每个 `DrawAttached*` 输出还需 `visuals.attachment`。包和同名输出都必须显式声明。使用文字前后的全局 `BehindText` 或 `AboveText` 层。同一输出内多次调用按提交顺序追加，全帧累计计费。不要在同一名字下混写旧的普通批次。不同名字仍按原有的输出顺序合成。

`DrawAttached*` 的目标可选当前绑定内的行、字族、基础字、字簇或文字标记。图元以 `GlyphAnchor.AdvanceCenter` 为默认原点，也可以选择 `InkCenter`、`Baseline` 或 `Layout`。显式 `clip` 使用相对于锚点的局部矩形。图元可以伸出排版框，但使用有界网格时，网格定义域必须覆盖要绘制的区域。

- `GeometryFollow.Position` 只移动锚点。
- `PositionRotation` 同时跟随锚点处的局部横轴方向，保持大小。
- `Affine` 在锚点处采样两个局部轴，保留缩放、斜切和反射。
- `Full` 是默认值，沿用文字渲染器的网格细分、变形器和 2.5D 裁剪投影。

扫字图元始终按 `Layout` 和 `Full` 映射。两种绘制默认继承对应目标的不透明度，包括上级组的透明度乘数。`DrawAttached*` 可设置 `inheritOpacity: false`，让装饰独立淡出。注意全局图元仍在文字前后合成，组图效果不会重新处理这些图元。
