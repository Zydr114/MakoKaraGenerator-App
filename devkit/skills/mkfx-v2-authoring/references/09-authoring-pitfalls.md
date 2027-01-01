# SDK v2 实战编写经验与避坑指南

本文档汇总了在真实 Vulkan GPU 渲染与工坊准入验证中沉淀的核心模式，供编写复杂控制器、注音分离、逐字退场及混合图效果包时查阅。

---

## 1. 纯度分析器与分配成本（`MKV2001`–`MKV2009`）

`mkfx check --compile --strict` 会把 `MKV2008` / `MKV2009` 提示视为失败。通过检查的工厂和辅助方法仍可能分配对象，应在目标帧率、文本规模和快门采样数下测量。

在 `sdk2-purity-18` 下可以直接用 `new Mesh2D(vertices, indices)` 封装已准备好的不可变数组。固定单动作的 `ImmutableArray<Affine2> moves = [motion]` 与 `ImmutableArray.Create(motion)` 均可用。显式数组、展开表达式和不受控的构造仍会诊断。`SetStrokes` 和 `SetClusterStrokes` 可直接传入最多四个预建 `StrokeValue`。逐字复用同一组描边时，尽量把数组转换移出目标循环。

切片覆盖与 `TextSurfaceParts` 分开处理。示例见 [SDK 2.10 留边切片](../../../../docs/style-reference/guide-padded-fragments.md)。连续换句时按 `BindingId` 区分装载并用 `ParentId` 匹配同槽接替。若绑定单行但需要预知下一句，选择 `branch` 或 `project` 订阅。不要为每次换句自动执行 `DeclareCut`，它会同时影响全局快门和历史几何。

1. **限制非局部写入（`MKV2003`）**
   - SDK 2.3 的字形与扫字查询可用 `out var` 或 `out _`。可变的 `Path2Builder` 只在局部使用，准备结果保存构建好的 `Path2`。
   - `dict.TryGetValue(k, out var v)` 会直接报 `MKV2003` → 改写为 `dict.ContainsKey(k) ? dict[k] : fallback`。
   - `var (a, b) = Helper(...)` 同样会触发 `MKV2003` → 定义轻量 `readonly record struct` 承接多返回值。
2. **热路径资源全部前移至 `Declare` 预建（消除 `MKV2008` / `MKV2009`）**
   - 预建不可变查找表：`ImmutableDictionary<TokenId, ulong>`（确定性随机种子）、`ImmutableDictionary<RubyId, ImmutableArray<RubySegmentSpan>>`（注音分段表）。
   - 对于随动画进度变化的 `GlowValue` 或 `BindGraph` 绑定参数，在 `Declare` 预建 32~64 档量化 `ImmutableArray<GlowValue>` / `ImmutableArray<GraphBindingValue>`，在 `Evaluate` 按下标 `O(1)` 读取，避免重复构造这些对象。
   - 热路径空数组写 `ImmutableArray<T>.Empty`，不写 `[]`；遍历几何与行装载使用索引 `for` 循环，避免 LINQ、委托闭包与临时 `List`/`Dictionary`。
3. **同行错峰**
   - 优先使用 `frame.Text.Select().InLoad(load.Line.BindingId).BaseOnly().WithInk().IndependentOnly().InVisualOrder()` 获取整形单元。用 `Stagger.CenterOut(units.Length)` 计算从中心向外的次序，再用 `Window.Fit` 压缩到本次装载窗口。
   - 需要按词元错峰时，可按 `token.BindingId` 筛选并对比 `AdvanceBounds.Center.X`（坐标相近时用帧内序号 `j < i` 破平）统计 `rank` 与 `count`。单行字符通常在几十以内，以索引循环减少临时集合，并天然隔离正常行与 `ExitReplica`。

---

## 2. 目标粒度、可逆矩阵与模拟 3D 翻折

| 目标类型 | 取得方式 | 支持操作 | 限制 / 注意事项 |
| :--- | :--- | :--- | :--- |
| `TokenFamilyTarget` | `token.WithRuby` | 仿射、透明度、两态外观（填充/描边/阴影/辉光/扫字）、`BindGraph`、材质参数 | 连带主字与关联 Ruby 一同变换 |
| `BaseTokenTarget` | `token.BaseOnly` | 仿射、透明度、两态外观、扫字、材质参数 | 仅作用于主字，关联 Ruby 保持原位 |
| `TextClusterTarget` | `cluster.Target` | 仿射、网格、2.2 起支持 `MultiplyOpacity` | 仿射和网格声明 `VisualTransform/cluster`。透明度声明 `cluster.opacity` 与 `StyleModulation/cluster`。不可写 `SetGlow`、`AddGlow`、`SetFill` 或 `SetStrokes` |
| `LineTarget` | `load.Target` | 仿射、图、2.2 起支持 `MultiplyOpacity` | 透明度声明 `line.opacity` 与 `StyleModulation/line`，同时作用于基础字与注音。绑定单个词元时不能写整行 |

- **连字安全**：写入单字或字簇前，务必检查 `geometry.BaseGeometry.CanTransformIndependently` 与 `cluster.Geometry.CanTransformIndependently`，跳过共享字簇可避免 `UnsupportedGlyphPartition`。
- **可逆矩阵下限**：`new Affine2(a, b, c, d, tx, ty)` 在 `float32` 精度下必须可逆；缩放系数必须夹取正下限（如 `>= 0.05`），切勿直接缩至 `0` 导致 `InvalidTransform`。
- **模拟 3D 翻折投影**：在 `TokenFamilyTarget` 上使用 `Rx(rx) * Ry(ry) * Rz(rz)` 的正交 2D 投影：
  - `a = s * (cosY * cosZ)`、`c = s * (-cosY * sinZ)`
  - `b = s * (sinZ * cosX + cosZ * sinY * sinX)`、`d = s * (cosZ * cosX - sinZ * sinY * sinX)`
  - 矩阵行列式为 `s² * cosX * cosY`，经过 `±90°` 时须对 `cosX` 与 `cosY` 各自保留符号并夹取绝对值下限（如 `>= 0.05`）。
- **曲线过冲夹取**：若允许 `CurveValue` 过冲做弹性回弹，位置/缩放插值可保留过冲，但传给 `MultiplyOpacity` 或颜色 Alpha 的值仍须 `Math.Clamp(..., 0.0, 1.0)`。

---

## 3. 行级入场、逐字退场与 `ExitReplica`

1. **行入场基准时刻**：行显现时（含前奏或双槽位提前揭示）直接读取 `load.RevealTimeUs`。也可在订阅范围内用 `frame.Indexes.Presentations.Get(token.BindingId)` 读取装载时刻；尚未轮到入场的字必须显式调用 `output.MultiplyOpacity(token.WithRuby, 0.0)`，否则会提前静止显示。
2. **退场完成持续写零透明**：某字退出完成（`u >= 1.0`）后，同行后续字仍在演唱期间**必须持续调用 `output.MultiplyOpacity(token.WithRuby, 0.0)`**，绝不可 `continue` 跳过（跳过会导致宿主按默认不透明度 `1` 将该字重新闪现出来）。
3. **句尾最后字续播**：在 `manifest.json` 中声明 `"lineExit": {"durationUs": 1500000}`（上限 `3_000_000` us）并加入 `"line.exit"` 能力。进入 `TextLinePhase.ExitReplica` 阶段后，读取 `load.HideTimeUs ?? presLoad?.HideTimeUs ?? frame.TimeUs` 与 `load.ExitDurationUs` 接续退场；无单字定时的元素可兜底使用 `load.ExitProgress`。
4. **超长行时序自适应**：若 `(count - 1) * staggerUs + charUs` 超过行可见时长（`HideTimeUs - RevealTimeUs`）或 `load.ExitDurationUs`，应按比例等比压缩单字时长与错峰间隔，防止行尾字符被截断。

---

## 4. 主字与注音（Ruby）分离控制及兜底切片

- `TextFrame.Presentations.TokensInBinding` 的 `Performance` 仅代表主字，不包含注音分段定时。
- 在 `Declare` 中遍历 `source.Content.Ruby` 的 `Segments`，按顺序累加 `Text.Length` 构造 `[Utf16Start, Utf16End)` 与 `TimeRange?` 查找表。
- 在 `Evaluate` 中按 `cluster.Utf16Start` 定位分段；若分段未独立定时或单分段含多个字簇，按字簇 `AdvanceBounds.Width` 占比（零宽则按序号均分）对主字/分段 `TimeRange` 做连续无重叠时间切片，即可让未定时注音也逐个自然响应。

---

## 5. 混合 `controller` + 局部 `BindGraph` 与 SkSL 坑点

1. **绑定范围对齐**：同时导出 `controller` 与 `graph` 时，`graph.bindingKinds` 必须覆盖 `controller.bindingKinds` 全集，否则在绑定到 `tokens` 等范围时会触发 `PackageBindingNotAllowed`。
2. **局部 `BindGraph`（如逐字 `Blur`）防裁切同行其余文字**：
   - 仅对行内部分 `tokenFamily` 绑定纯 `Blur` 图（不含 `Transform` 节点）时，宿主区域收紧会把整行 `WorkBounds` 缩到已绑图字族并集，裁掉同行右侧未退出字符。
   - **标准解法**：在 `tokenFamily` 图末尾串联一个单位 `Transform` 节点（`id: "fit"`），并在 `Declare` 通过 `GraphTransformValues` 将其 `outputBounds` 显式设为 `new Rect2(0, 0, source.CanvasSize.X, source.CanvasSize.Y)`（`mkfx init --template hybrid` 已内置该完整范式）。
3. **Blur 外扩与透明输出**：
   - `Blur` 节点 `bounds.expandPx` 必须声明 `"ceil(3 * parameter:sigmaParam)"`，且 `maxExpandPx`、`maxSampleOffsetPx` 及图根 `bounds.maxExpandPx` 均须覆盖 `3 * max(sigma)`。
   - SkSL 接收清单 `color` 参数时必须写 `layout(color) uniform float4 ...;`，并输出**预乘 Alpha** 颜色 `half4(rgb * alpha, alpha)`。
   - 依赖 `BackgroundMedia` / `BackdropBelow` 的材质必须声明 `fallback`（纯色或 `LinearRgb` 渐变，`#RRGGBBAA`）以及 `outputs[].bypass = {"kind": "materialFallback", "mapping": "identity"}`，确保透明导出时平滑回退且零 Error。

---

## 6. SDK 2.10 复合效果最小可运行骨架（`IPureVisualEffect` + `RevealTimeUs` 入场 + `ExitReplica` 退场 + 晚期画布绘制）

先用 `mkfx init VisualSample --template visual --flat` 生成兼容模板。保留模板的 `sdkVersion` 为 `"2.10.0"`，按下节替换控制器的 `outputs`、包级 `requires` 和 `lineExit`，再用 6.2 的代码替换模板源码。保留根级参数与控制器参数声明。执行 `mkfx refresh VisualSample` 和 `mkfx check VisualSample --compile --strict` 检查。

### 6.1 `manifest.json` 关键字段对齐

```json
"outputs": [
  { "id": "transform", "kind": "VisualTransform", "target": "tokenFamily", "requires": [], "dependsOn": [] },
  { "id": "style", "kind": "StyleModulation", "target": "tokenFamily", "requires": [], "dependsOn": [] },
  { "id": "rings", "kind": "Overlay", "target": "canvas", "requires": ["visuals.segments"], "dependsOn": [] },
  { "id": "bubbles", "kind": "Overlay", "target": "canvas", "requires": ["visuals.dots"], "dependsOn": [] }
],
"requires": ["token.affine", "token.opacity", "style.glow", "line.exit", "visuals.segments", "visuals.dots"],
"lineExit": { "durationUs": 1100000 }
```

- 每个 `Overlay` 输出的 `id` 必须与 `Declare` 中 `PreparedEffect.VisualOutputs` 的 `OutputId` 一一对应，且在 `EvaluateVisuals` 中**每次调用仅能提交一次**对应输出（空批次传 `ImmutableArray<T>.Empty`，避免 `DuplicateOverlayBatch`）。
- 画圆环/波纹时可使用 `VisualPrimitiveKind.Segments`（`Segment` 是 `struct`，折线闭合成圆环）或 `VisualPrimitiveKind.Dots`（`Dot` 是 `struct`）；注意 `Trail` 是 `sealed class`（每条 `new Trail(...)` 会触发 `MKV2008` 分配警告，严格 `--strict` 模式优先用 `Segment` / `Dot`！）。

### 6.2 C# 示例与常用构造函数速查

```csharp
using System;
using System.Collections.Immutable;
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.V2;

public sealed record VisualSampleData(
    double PeakScale,
    ImmutableArray<GlowValue> GlowTable) : PreparedEffect;

public sealed class VisualSample : IPureKaraokeEffect<VisualSampleData>, IPureVisualEffect<VisualSampleData>
{
    private static readonly OutputId RingsOut = new("rings");
    private static readonly OutputId BubblesOut = new("bubbles");

    public VisualSampleData Declare(DeclareContext source)
    {
        // 在 Declare 预建 GlowTable，避免 Evaluate 逐帧分配 MKV2008
        return new VisualSampleData(source.Parameters.GetNumber("peakScale"), ImmutableArray<GlowValue>.Empty)
        {
            VisualOutputs =
            [
                new VisualOutputDeclaration(RingsOut, VisualPrimitiveKind.Segments, OverlayLayer.BehindText),
                new VisualOutputDeclaration(BubblesOut, VisualPrimitiveKind.Dots, OverlayLayer.AboveText),
            ],
        };
    }

    public void Evaluate(in TextFrame frame, VisualSampleData data, TextOutput output)
    {
        var tokens = frame.Presentations.TokensInBinding;

        for (int i = 0; i < tokens.Length; i++)
        {
            var token = tokens[i];
            var load = frame.GeometryIndex.GetLineLoad(token.BindingId);
            if (load is null) continue;

            if (load.Phase == TextLinePhase.ExitReplica)
            {
                double exitP = Math.Clamp(load.ExitProgress, 0.0, 1.0);
                output.MultiplyOpacity(token.WithRuby, Math.Clamp(1.0 - exitP, 0.0, 1.0));
                output.AppendTransform(token.WithRuby, Affine2.Translation(18.0 * exitP, 14.0 * exitP));
                continue;
            }

            // 按本次真实装载时钟淡入上浮。
            double enterU = Animation.Enter(frame.TimeUs, load.RevealTimeUs, durationMs: 350);
            if (enterU < 1.0)
            {
                double ease = Ease.OutCubic(enterU);
                output.MultiplyOpacity(token.WithRuby, ease);
                output.AppendTransform(token.WithRuby, Affine2.Translation(0.0, 18.0 * (1.0 - ease)));
            }
        }
    }

    public void EvaluateVisuals(in VisualFrame frame, VisualSampleData data, VisualOutput output)
    {
        // 关键：局部 Builder 必须直接在局部变量声明处直接初始化（切勿用 nullable + ??= 延迟赋值，否则触发 MKV2003！）
        var tokens = frame.FinalGeometry.Presentations.TokensInBinding;
        var geoms = frame.FinalGeometry.Tokens;
        var rings = ImmutableArray.CreateBuilder<Segment>();
        var dots = ImmutableArray.CreateBuilder<Dot>();

        for (int i = 0; i < tokens.Length; i++)
        {
            var token = tokens[i];
            if (!token.Performance.IsCurrent || token.Performance.Progress is not { } progress)
                continue;

            for (int g = 0; g < geoms.Length; g++)
            {
                if (geoms[g].WithRuby != token.WithRuby) continue;
                Point2 center = geoms[g].BaseGeometry.MapPoint(geoms[g].BaseGeometry.AdvanceBounds.Center);
                double r = 20.0 + 48.0 * progress;
                ColorRgba col = new(0.45, 0.92, 0.95, Math.Clamp(1.0 - progress, 0.0, 1.0));
                const int segs = 24;
                for (int s = 0; s < segs; s++)
                {
                    double a0 = s * (Math.PI * 2.0 / segs);
                    double a1 = (s + 1) * (Math.PI * 2.0 / segs);
                    rings.Add(new Segment(
                        new Point2(center.X + Math.Cos(a0) * r, center.Y + Math.Sin(a0) * r),
                        new Point2(center.X + Math.Cos(a1) * r, center.Y + Math.Sin(a1) * r),
                        2.0, col));
                }
                dots.Add(new Dot(new Point2(center.X, center.Y - r * 0.5), 3.0, col));
                break;
            }
        }

        output.DrawSegments(RingsOut, rings.Count == 0 ? ImmutableArray<Segment>.Empty : rings.ToImmutable(), OverlayLayer.BehindText);
        output.DrawDots(BubblesOut, dots.Count == 0 ? ImmutableArray<Dot>.Empty : dots.ToImmutable(), OverlayLayer.AboveText);
    }
}
```

### 6.3 常用类型、帧字段与 SVG 约束速查
- **高频帧与演唱状态类型**（避免写 helper 方法时写错参数类型）：
  - `TokensInBinding` 元素类型为 `FrameToken`（非 `TokenPresentation`）：常用属性 `TokenId`（非 `Source.Id`）、`LineId`、`BindingId`、`WithRuby`、`BaseOnly`、`SourceText`、`Performance`（`PerformanceSample`）。
  - `PerformanceSample` 常用属性：`IsCurrent`、`IsSung`、`Progress`（`double?`）、`TimeRange`（`TimeRange?`，含 `StartUs`/`EndUs`）、`ElapsedUs`、`DurationUs`。
  - **`TextFrame` vs `VisualFrame` 关键差异**：`TextFrame` 提供 `frame.LineLoads`（含 `Phase == TextLinePhase.ExitReplica`、`ExitProgress`、`ExitDurationUs`），而 `VisualFrame` 与 `frame.FinalGeometry.Presentations` **没有 `LineLoads`**；在 `EvaluateVisuals` 中判断退场副本应读取 `frame.Indexes.Presentations.Get(token.BindingId)`，用 `pres?.HideTimeUs is { } hideUs && frame.TimeUs >= hideUs` 判定。
- **常用绘图与工具签名**：
  - `new Dot(Point2 position, double radius, ColorRgba color)`（`struct`）
  - `new Segment(Point2 start, Point2 end, double width, ColorRgba color)`（`struct`）
  - `new TrailPoint(Point2 position, double width, ColorRgba color)`（`struct`）
  - `new Trail(ImmutableArray<TrailPoint> points)`（`sealed class`，`--strict` 优先改用 `Segment`）
  - `new GlowValue(ColorRgba color, double opacity, double blurPx, double spreadPx = 0)`（`sealed class`，应在 `Declare` 预建查找表）
  - `frame.Random.GetUnitDouble(string streamKey, ulong index)`（返回 `[0, 1)` 确定性随机数）
  - `geom.BaseGeometry.MapPoint(Point2 localPoint)`（将字框局部坐标映射到画布世界坐标，自动跟随上游所有文字缩放/平移/网格变形）
  - `Curves` 静态类仅提供 `Curves.EaseOut(p)`、`Curves.LinearCurve`、`Curves.EaseOutCurve`、`Curves.EaseInOutCurve`。SDK 2.2 的缓入可直接调用 `Ease.InQuad(p)`，更多函数见[作者库](../../../../docs/style-reference/01-manifest-and-basics.md)
- **SVG 静态资源必守约束**：
  - `mako-svg-static-1` 校验严格：`<linearGradient>` / `<radialGradient>` **必须显式声明 `gradientUnits="objectBoundingBox"`（或 `"userSpaceOnUse"`）**，滤镜必须显式给出有限区域与 `filterUnits`，否则 `mkfx check --compile` 直接报 `PackageSvgSyntaxInvalid`。

---

## 7. 视觉变换支点、注音安全区与零分配平滑过渡

1. **缩放与斜切必须绕词元自身支点**：`AppendTransform(token.WithRuby, ...)` 作用在画布坐标系，直接传 `new Affine2(sx, 0, skewX, sy, tx, ty)` 会把行尾右侧字符大幅拉偏并导致碰字。必须先取 `pivot = geom.BaseGeometry.AdvanceBounds.Center`，以 `eTx = pivot.X + tx - sx * pivot.X - skewX * pivot.Y`、`eTy = pivot.Y + ty - sy * pivot.Y` 构造绕字心变换。制作修长斜体（如 `sx ≈ 0.89, sy ≈ 1.11, skewX ≈ -0.145`）时，适度收窄 `sx` 还能为前倾笔画留出安全字距。
2. **外围框架为注音预留上边距，描边按中小字号收口**：`LineGeometrySample.BaseGeometry.AdvanceBounds` 不含注音高度；取景角标、分屏线、水格等外围图形上边距建议预留 `top - 32..36px`（下边 `bottom + 16..18px`），避免压住平假名注音。明朝体等细笔锋字体在中小字号（如 72 px）下若外描边过粗（`> 5.5 px`）容易吞掉笔锋，常规保持内 `2.0..2.2 px`、外 `4.2..4.8 px` 即可兼顾亮底可读性与字形骨感。
3. **行内状态切换避免布尔硬切，用预建过渡表零分配渐变**：同一行中途需要切换风格（如桥段切镜）时，避免用 `time >= cutUs` 整行单帧硬切；改用连续 S 曲线 `mix ∈ [0, 1]` 并在 `Declare` 预建 16 档 `ImmutableArray<StrokeValue>` / `ImmutableArray<MaterialValue>`，或通过 `BindMaterial` 连续插值 SkSL uniform，即可在 `--strict` 零分配下平滑过渡。若仅强调单个关键意象字，优先用字簇接口（`SetClusterFill` / `SetClusterStrokes`）只变换该字，保持同行已唱文字稳定。
