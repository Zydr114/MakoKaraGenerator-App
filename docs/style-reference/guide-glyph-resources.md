# 在效果包里指定字体文件并使用分层字形图集

[SDK v2 首页](README.md) · [静态混排与动态换字](guide-token-typography.md) · [读取完整字簇](guide-glyph-helpers.md)

假设一行中有一个 `AB` 词元。平时用包内常规字体排版，唱到这个词元时，`A` 换成手绘字，`B` 换成同族的粗体文件。手绘字有彩色底壳、可扫色的主体和仅在已唱区域出现的高光。整个过程沿用原有的演唱时间、字位和注音锚点。

示例需要支持下列增量的 SDK 2.10.x 宿主与编译工具。资源读取只写进包级 `requires`。写入权限同时写进包级及对应控制器输出的 `requires`。旧包的 `optionalRequires` 保持回退行为。

| 需要的操作 | 包级能力 | 控制器输出 |
| --- | --- | --- |
| 按包内路径和字面索引读取字体 | `resources.fontHandle` | 无 |
| 按字形集 ID 读取映射和图层 | `resources.glyphSet` | 无 |
| 指定静态排版字体 | `token.typography` | `StyleModulation` / `baseToken` |
| 本帧替换字体 | `cluster.font` | `StyleModulation` / `cluster` |
| 本帧替换手绘字 | `cluster.glyph` | `StyleModulation` / `cluster` |
| 增加字面装饰层 | 另加 `cluster.glyphLayers` | `StyleModulation` / `cluster` |

## 准备资源

将有分发权的常规、粗体字体放进 `fonts/normal.ttf` 和 `fonts/heavy.ttf`。准备三张带透明通道的 512 × 256 PNG，分别保存为 `art/body.png`、`art/shell.png` 和 `art/shine.png`。按每格 128 × 128 像素切成四列两行，三张图的字符顺序和位置一致。每格中心留 100 × 100 像素给字身，四边各留 14 像素容纳伸出字身的部分。只想试 `AB` 时，三张图都只需画左上第一格的 `A`。

将下列内容保存为 `art/tea.json`。图层路径从包根目录起算。格号 `cell` 从零开始，自左向右、逐行向下。`glyphs` 的键匹配完整字簇，区分大小写，不做 Unicode 归一化。只有在整形结果把 `ffi` 作为一个独立字簇时才能命中该键。

```json
{
  "glyphSetVersion": 1,
  "id": "tea",
  "unitsPerEm": 100,
  "baseline": 88,
  "atlas": { "columns": 4, "rows": 2, "padding": 14 },
  "layers": {
    "body": "art/body.png",
    "shell": "art/shell.png",
    "shine": "art/shine.png"
  },
  "glyphs": {
    "A":   { "cell": 0 },
    "ゆ":  { "cell": 1 },
    "ゅ":  { "cell": 2, "offsetX": 1, "offsetY": 6, "scale": 0.8 },
    "ffi": { "cell": 7, "baseline": 90 }
  }
}
```

`unitsPerEm` 是一个字身的设计单位数。所有距离都使用同一设计单位，向右和向下为正。`baseline` 从字身顶边起算，默认是字身的 88%，每个字可以单独指定。`padding` 是图格内每边的留白，默认 0。每字的 `offsetX`、`offsetY` 默认 0，`scale` 默认 1。调整这些值不改变字位。

## 编写控制器

将以下内容保存为 `src/TeaType.cs`。静态排版在 `ConfigureTypography` 中完成。`GlyphSet.Entries` 按描述文件中的声明顺序列出完整字簇。在 `Declare` 中预建字面表，逐帧只处理正在演唱且能独立绘制的底字。

```csharp
using System.Collections.Immutable;
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.V2;

public sealed record Art(FontHandle Heavy, ImmutableDictionary<string, GlyphFace> Faces) : PreparedEffect;

public sealed class TeaType : IPureKaraokeEffect<Art>, ITokenTypographyEffect
{
    public void ConfigureTypography(TypographyContext source, TypographyOutput output)
    {
        var normal = source.GetFont("fonts/normal.ttf");
        foreach (var token in source.Tokens)
            output.SetFont(token.Id, normal, 64f);
    }

    public Art Declare(DeclareContext source)
    {
        var faces = ImmutableDictionary.CreateBuilder<string, GlyphFace>();
        foreach (var glyph in source.Resources.GetGlyphSet("tea").Entries)
        {
            var body = GlyphShape.FromGlyphSet(glyph);
            var shell = GlyphShape.FromGlyphSet(glyph, "shell", GlyphColorMode.Original);
            var shine = GlyphShape.FromGlyphSet(glyph, "shine", GlyphColorMode.Original);
            faces.Add(glyph.Text, new GlyphFace(body, [
                GlyphLayer.Behind(shell),
                GlyphLayer.Above(shine, coverage: SweepRegion.Sung)
            ]));
        }
        return new(source.Resources.GetFont("fonts/heavy.ttf"), faces.ToImmutable());
    }

    public void Evaluate(in TextFrame frame, Art data, TextOutput output)
    {
        var units = frame.Text.Select().BaseOnly().WithInk().IndependentOnly()
            .WherePhase(TextSingingPhase.Current).InSourceOrder();
        foreach (var unit in units)
        {
            var text = frame.Text.GetClusterText(unit.Target);
            if (text is null) continue;
            if (data.Faces.ContainsKey(text))
                output.SetGlyphFace(unit.Target, data.Faces[text]);
            else
                output.SetFont(unit.Target, data.Heavy);
        }
    }
}
```

`GetFont("fonts/normal.ttf")` 只选择当前包固定修订中的这个文件，即使系统或其他包里有同名字体也能区分。单字体文件用默认字面索引 0。集合文件可用 `GetFont("fonts/family.ttc", faceIndex: 1)` 选择第二个字面，越界会报错。句柄不能跨包或跨修订使用。字体缺字时，静态整形可回退到其他字体。动态换字无法完整绘制原字簇时保留原字形。

`GetGlyphSet("tea")` 用的是描述中的 `id`。缺字时示例尝试粗体，也可以直接 `continue` 保留原字。已知存在的键可用 `GetGlyph` 和 `GetLayer` 读取，可选图层用 `TryGetLayer`。图层的 `Image` 是包内图片句柄，`Source` 是包含留白的归一化裁片。

主体默认读取 `body` 并按 `GlyphColorMode.Mask` 使用透明度，颜色交给文字的填充与扫字。`Multiply` 会把图像颜色与当前颜色相乘，`Original` 保留原色。每个字面最多有八个装饰层。只需主体时可改用 `output.SetGlyphShape(unit.Target, data.Faces[text].Body)`，在声明阶段传入空装饰数组，并删去 `cluster.glyphLayers` 权限。

## 填写清单

保存为 `manifest.json`，按[更新摘要并使用](01-manifest-and-basics.md#13-更新摘要并使用)补齐各文件摘要。将本例绑定到工程后，静态字体作用于所有绑定的词元。

```json
{
  "packageVersion": 3,
  "packageId": "example.tea-type",
  "name": "分层手绘字",
  "version": "1.0.0",
  "sdkVersion": "2.10.0",
  "shaderProfile": "skia-ganesh-3.119.4-v2",
  "files": [
    {"path":"src/TeaType.cs","role":"csharp","sha256":""},
    {"path":"fonts/normal.ttf","role":"font","sha256":""},
    {"path":"fonts/heavy.ttf","role":"font","sha256":""},
    {"path":"art/tea.json","role":"glyphSet","sha256":""},
    {"path":"art/body.png","role":"image","sha256":""},
    {"path":"art/shell.png","role":"image","sha256":""},
    {"path":"art/shine.png","role":"image","sha256":""}
  ],
  "parameters": [],
  "exports": [{
    "id": "teaType",
    "kind": "controller",
    "name": "分层手绘字",
    "entryType": "TeaType",
    "parameters": [],
    "bindingKinds": ["project"],
    "outputs": [
      {"id":"layout","kind":"StyleModulation","target":"baseToken","requires":["token.typography"],"dependsOn":[]},
      {"id":"face","kind":"StyleModulation","target":"cluster","requires":["cluster.font","cluster.glyph","cluster.glyphLayers"],"dependsOn":[]}
    ]
  }],
  "requires": ["sdk.api.2.10.r1", "resources.fontHandle","resources.glyphSet","token.typography","cluster.font","cluster.glyph","cluster.glyphLayers"],
  "lineExit": {"durationUs": 0},
  "emitters": []
}
```

## 排查预检错误

- 各图层均须引用本包 `role=image` 文件。列数、行数各为 1 至 4096 的整数。图像宽高须能被对应的列数、行数整除。图集沿用包内图片的解码和内存限制。
- 描述版本省略时默认为 1。`unitsPerEm` 取 1 至 65536，`padding` 取 0 至一个字身。偏移和基线的绝对值不超过四个字身。`scale` 取 0.001 至 16，含两端。
- 每个字形集有 1 至 16 个命名层和至少一个字形。ID、图层名和字形键均须非空白，最长 256 个 UTF-16 单元，不能含控制字符。包内 ID 唯一，描述拒绝重复键和未知字段。
- 全包最多 128 个字形集，共计最多 65,536 个字形映射和 8 MiB 描述文件。工坊可编辑已授权的 `glyphSet` 文本文件，单文件编辑上限为 4 MiB。
