# 留边切片

[SDK v2 首页](README.md) · [SDK 2.10 接口签名](08-api-signature-index.md#2021-sdk-210-扩展成员) · [能力名速查](01-manifest-and-basics.md#33-能力名速查)

本例把一行文字从中间抬高 8 个画布逻辑像素。左右两半沿同一条竖边连接。两片的外边向外延伸，内部接缝保持在墨迹框中心。

## 入口与清单

运行 `mkfx init Bend --template controller --flat`。在 `Bend/manifest.json` 中保留包格式 3 和入口 `Bend`，确认 `sdkVersion` 为 `"2.10.0"`。将根级 `requires` 替换为 `["visuals.textSurface", "visuals.replacement"]`，把 `exports[0].bindingKinds` 改为 `["project"]`，再用以下数组替换 `exports[0].outputs`。

```json
[{"id":"stage","kind":"VisualTransform","target":"line","requires":["visuals.textSurface","visuals.replacement"],"dependsOn":[]}]
```

用以下代码替换 `Bend/src/Bend.cs`，在创建包的目录执行 `mkfx refresh Bend`。

```csharp
using System.Collections.Immutable;
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.V2;

public sealed class Bend : IPureKaraokeEffect, IPureVisualEffect
{
    public PreparedEffect Declare(DeclareContext source) => PreparedEffect.Empty;

    public void Evaluate(in TextFrame frame, PreparedEffect data, TextOutput output)
    {
        foreach (var line in frame.LineLoads)
            if (frame.GeometryIndex.Get(line.Target) is { DrawUnits.IsEmpty: false })
                output.RequestReplacement(line.Target);
    }

    public void EvaluateVisuals(in VisualFrame frame, PreparedEffect data, VisualOutput output)
    {
        foreach (var target in frame.Replacements.GrantedTargets)
        {
            var surface = frame.TextSurfaces.Get(target, TextSurfaceParts.All);
            var r = surface.Bounds;
            if (r.Width <= 0 || r.Height <= 0)
            {
                output.ReplaceWithMesh(target, Mesh.Grid(new Rect2(0, 0, 1, 1), 1, 1), surface);
                continue;
            }

            const double pad = 72;
            var sample = new Rect2(r.Left - pad, r.Top - pad, r.Right + pad, r.Bottom + pad);
            double slope = 16 / r.Width;
            var moves = ImmutableArray.Create(
                new Affine2(1, -slope, 0, 1, 0, slope * r.Left),
                new Affine2(1,  slope, 0, 1, 0, -slope * r.Right));
            var mesh = Mesh.FragmentsPadded(r, sample, 2, 1, moves);
            output.ReplaceWithMesh(target, mesh, surface);
        }
    }
}
```

## 验证与调整

1. 运行 `mkfx check Bend --compile --strict`，再运行 `mkfx verify Bend --workshop --strict --backend vulkan`。使用 `ja-ruby` 场景观察注音和共享字形。只接管实际获权的目标。
2. 在 App 给同一行配置 10 px 描边、32 px 偏移阴影和外发光。分别观察普通背景与透明输出。把 `sample` 暂时改为 `r` 即可对照原来的切片边界。
3. 本例的 `72` 只适用于这组样式。按描边累计宽度、斜接上限、阴影位移、扩张和约三倍模糊半径预留空间。考虑缩放、注音及已唱和未唱两态，也可为四边分别留量。更大留边会增加光栅化面积，不能恢复源捕获范围之外的像素。
4. 需要单独控制任意顶点和 UV 时，可将本地定长 Builder 的 `MoveToImmutable()` 结果传给 `new Mesh2D(vertices, indices)`。仅当 Count 等于 Capacity 时使用 `MoveToImmutable()`。非空三角形必须有效，坐标和 UV 转为单精度后仍须有限，顶点最多 65,535，索引最多 393,210。尽量在 `Declare` 中预建固定拓扑。
5. 相同脚本输入应产生相同绘制命令。复查快门差异时分开比较同会话重复、同序跨会话和乱序请求，关闭快门作对照，记录后端、驱动和编码前像素。不要把单次 PNG 哈希差异直接归因于脚本。

已移除 `Mesh.Fragments`。无留边切片使用 `Mesh.FragmentsPadded(bounds, bounds, columns, rows, transforms, opacities)`，两个边界相同即可保留单位 UV。UV 超出 0 到 1 的留边网格会实际采样纹理。需要在静止段逐像素还原原字时，跳过接管申请，或为已获权的非空目标提交 `Mesh.Grid(r, 1, 1)`。
