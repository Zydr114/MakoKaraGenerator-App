# 在一行中混排字体，并在演唱时换字形

[SDK v2 首页](README.md) · [能力名速查](01-manifest-and-basics.md#33-能力名速查) · [排版接口签名](08-api-signature-index.md#2021-sdk-210-扩展成员)

把「我喜欢你」拆成「我」「喜欢」「你」三个 Token，行样式设置为 72 px 黑体。这个示例把「喜欢」排成 96 px 宋体。唱到它时，两个字切换为 96 px 黑体，唱完恢复宋体。「你」的起点在整个播放过程中保持不变。

工程 Schema 43 可保存手动设置的 Token 字体和字号。效果包继续使用 SDK 2.10.x，已有包可原样使用。示例需要支持下列能力的 App、Worker 和编译工具。仅凭 `sdkVersion` 无法判断早期 2.10 宿主是否支持这些扩展。

| 需求 | 包级 `requires` | 控制器输出 |
| --- | --- | --- |
| 决定各 Token 占多少空间 | `token.typography` | `StyleModulation` / `baseToken`，输出的 `requires` 也写 `token.typography` |
| 读取静态排版使用的字体和字号 | `typography.read` | 无需新增输出 |
| 播放时在原字位换字体 | `cluster.font` | `StyleModulation` / `cluster`，输出的 `requires` 也写 `cluster.font` |

三个权限分别授予。只需动态换字体时，除包级 API 修订标记外仅需声明 `cluster.font`，省去静态接口和查询。把它们写进 `optionalRequires` 会继续执行旧包的回退分支。

## 编写控制器

把以下内容保存为 `src/Accent.cs`。示例用到 Noto Serif CJK SC 和 Noto Sans CJK SC。请确认运行环境有这两个字体，或改成可用的字体族名。

```csharp
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.V2;

public sealed class Accent : IPureKaraokeEffect, ITokenTypographyEffect
{
    public void ConfigureTypography(TypographyContext source, TypographyOutput output)
    {
        foreach (var token in source.Tokens)
            if (token.Text == "喜欢")
                output.Set(token.Id, "Noto Serif CJK SC", 96f);
    }

    public PreparedEffect Declare(DeclareContext source) => PreparedEffect.Empty;

    public void Evaluate(in TextFrame frame, PreparedEffect data, TextOutput output)
    {
        var units = frame.Text.Select().BaseOnly().WithInk().IndependentOnly()
            .WherePhase(TextSingingPhase.Current).InSourceOrder();
        foreach (var unit in units)
            if (frame.GetTypography(unit.Target) is { FontSizePx: >= 96f })
                output.SetFontFamily(unit.Target, "Noto Sans CJK SC");
    }
}
```

静态选择条件是完整 Token 的文本。若工程把「喜」和「欢」分成两个 Token，就要分别匹配。动态选择条件是正在演唱、具有独立墨迹且静态字号至少为 96 px 的底字字簇，因此也会作用于其他满足条件的字。

## 填写清单

保存为 `manifest.json`，按[更新摘要并使用](01-manifest-and-basics.md#13-更新摘要并使用)填入文件摘要，将效果绑定到目标歌词行。

```json
{
  "packageVersion": 3,
  "packageId": "example.token-typography",
  "name": "演唱时切换字体",
  "version": "1.0.0",
  "sdkVersion": "2.10.0",
  "shaderProfile": "skia-ganesh-3.119.4-v2",
  "files": [{"path": "src/Accent.cs", "role": "csharp", "sha256": ""}],
  "parameters": [],
  "exports": [{
    "id": "accent",
    "kind": "controller",
    "name": "演唱时切换字体",
    "entryType": "Accent",
    "parameters": [],
    "bindingKinds": ["lines"],
    "outputs": [
      {"id": "layout", "kind": "StyleModulation", "target": "baseToken", "requires": ["token.typography"], "dependsOn": []},
      {"id": "face", "kind": "StyleModulation", "target": "cluster", "requires": ["cluster.font"], "dependsOn": []}
    ]
  }],
  "requires": ["sdk.api.2.10.r1", "token.typography", "typography.read", "cluster.font"],
  "lineExit": {"durationUs": 0},
  "emitters": []
}
```

用包内字体时，把有分发权的字体文件加入 `files`，角色设为 `font`，更新摘要。本例的写入接口接收字体内部的族名。实际字形可能来自回退字体，可通过 `ResolvedFamilyName` 检查静态整形的结果。

动态替换同样会尝试字体回退。如果回退后仍有缺字，或同一个原字簇需要多款字体才能绘制，宿主会保留这个字簇原来的字形。按族名选择时无法区分同名文件。需要精确指定本包字面时可使用[包内字体句柄](guide-glyph-resources.md)。

## 区分静态排版和本帧绘制

`ConfigureTypography` 只接收输出绑定范围内的真实歌词元素。仅订阅整个工程不会扩大写入范围。绑定范围内没有歌词元素时，宿主会跳过这个入口。

只声明 `token.typography` 的排版效果不能应用到文本块。混合导出仍可通过 `cluster.font` 在字幕上逐帧换字体。字幕没有演唱时钟，所以上例的 `WherePhase(TextSingingPhase.Current)` 不会选中字幕。请改用符合字幕内容和显示时段的筛选条件。若同一模板还包含可用于字幕的外观或其他效果，宿主会保留整份模板及配方参数，只执行其中适用的部分。

1. 宿主先解析预设和手动样式，再按属性叠加控制器的静态声明。每次 `Set` 至少提供一个值。例如 `output.Set(token.Id, fontSizePx: 96f)` 只写字号。多个实例对同一装载重复指定同一属性时，按实例顺序后写生效，宿主记录 `ConfigureTypography` 阶段的 `PropertyOverride`。静态输出只参与本次渲染，不修改工程或打轴。
2. 所有静态声明在常规 `Declare` 读取布局之前确定。`TypographyContext` 提供源 Token、参数和种子，不能读取当前时间或待求解的几何。字体和字号参与整形及容器适配。同一 Token 的多个字共享声明，真实的可绘制边界由整形决定。
3. `GetTypography` 读取静态请求、实际回退族名、字号、字重、粗体与斜体。超出绑定或缺少字体信息时返回 `null`。本帧写入不改变查询结果。
4. `SetFontFamily` 只替换独立底字字簇。它保留原字号、字位、基线、注音锚点和扫字路径。新字形沿原字位水平居中，可以伸到相邻字位。一个连字替换成多个字形时仍共享原字位。避免对共享连字、注音或前奏标记写入。下帧没有写入时恢复静态字形。
5. 原有轮廓查询返回静态整形结果。若要在晚期绘制阶段沿换字体后的实际笔画作画，额外声明 `geometry.outline`，在 `EvaluateVisuals` 中调用 `frame.TryGetDrawnOutline(target, out var outline)`。结果使用变换前的布局逻辑坐标，无法提取时返回 `false`。
