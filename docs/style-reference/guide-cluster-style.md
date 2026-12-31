# 让同一 Token 里的字簇使用不同颜色和描边

[SDK v2 首页](README.md) · [能力名速查](01-manifest-and-basics.md#33-能力名速查) · [字形轮廓与扫字](guide-glyph-outline-and-sweep.md)

把「喜欢」放在一个 Token 里，两字共用一段演唱时间。未唱时都是深蓝色，扫字前沿经过「喜」时露出红色，经过「欢」时露出绿色。两字的注音保持原色。整个效果只写字簇的两态外观，打轴、排版、扫字方向和前沿位置由宿主处理。

## 声明能力

这是 SDK 2.10.x 的增量。清单使用 `packageVersion: 3`、`sdkVersion: "2.10.0"`，App、Worker 和编译工具都需要支持 `cluster.style`。将包级 `requires` 和控制器的 `outputs` 分别设为下面两个数组。示例多声明了 `typography.read`，用于跳过没有真实排版数据的前奏标记。

```json
["sdk.api.2.10.r1", "cluster.style", "typography.read"]
```

```json
[{"id":"paint","kind":"StyleModulation","target":"cluster","requires":["cluster.style"],"dependsOn":[]}]
```

仅调用两个字簇写入接口时，保留包级 API 修订标记，在包级和对应输出显式声明 `cluster.style`。旧包将此能力列在 `optionalRequires` 时仍走原有回退。原来的 `SetFill`、`SetStrokes` 保留原有目标范围和权限检查。

## 编写控制器

入口类型填 `ClusterPaint`。这里按整行整形单元序号的奇偶交替配色。以独立的「喜欢」一行为例，两个底字的序号是 0 和 1。

```csharp
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.V2;

public sealed record Palette(StrokeValue Rim) : PreparedEffect;

public sealed class ClusterPaint : IPureKaraokeEffect<Palette>
{
    public Palette Declare(DeclareContext source) => new(new StrokeValue(2, MaterialValue.Solid(ColorRgba.White)));

    public void Evaluate(in TextFrame frame, Palette data, TextOutput output)
    {
        var blue = MaterialValue.Solid(new(.08, .16, .38, 1));
        var red = MaterialValue.Solid(new(1, .22, .14, 1));
        var green = MaterialValue.Solid(new(.10, .76, .45, 1));
        foreach (var unit in frame.Text.Select().BaseOnly().WithInk().IndependentOnly().InSourceOrder())
        {
            var target = unit.Target;
            if (frame.GetTypography(target) is null) continue;
            output.SetClusterFill(target, TextState.Unsung, blue);
            output.SetClusterFill(target, TextState.Sung, target.UnitIndex % 2 == 0 ? red : green);
            output.SetClusterStrokes(target, TextState.Both, data.Rim);
        }
    }
}
```

改为 `RubyOnly()` 可仅给注音配色。去掉 `BaseOnly()` 则同时选择底字和注音。每个注音串有自己的 `UnitIndex`，目标身份还包含 `RubyId`、源 Token、装载和真实绘制单元。使用当前帧给出的 `unit.Target`。跨 Token 的共享连字或无法精确归属的单元不能独立写入。一个整形单元可以包含多个字符。

## 覆盖与预算

- 底字字簇依次继承字族和 Base 的最终外观，注音字簇直接继承字族。字簇只替换明确写入的状态和属性。不同实例写同一目标、状态及属性时，按实例顺序后写生效并记录冲突。下一帧没有写入时重新继承。
- `SetClusterFill(target, state, material)` 支持纯色、渐变和当前包导出的填充材质。`SetClusterStrokes(target, state, params StrokeValue[] strokes)` 由内向外整表替换 0 到 4 层描边，也可使用包导出的描边材质。不传描边参数会清空该状态的描边。
- `TextState.Both` 展开为两次写入。同一字簇每次求值及全帧跨实例合成各有 256 次材质写入上限。填充计一次，描边逐层计数，空表也计一次。覆盖旧值仍计费，并与其他图及材质写入共享标量和字节预算。
- 包材质按真实单元捕获。相邻字、底字和注音可在同一槽使用不同材质。材质参数随 `MaterialValue.PackageExport` 传入。按字簇设置额外的 uniform、阴影或辉光不在这两个接口的范围内。字簇透明度另用 `cluster.opacity`。
