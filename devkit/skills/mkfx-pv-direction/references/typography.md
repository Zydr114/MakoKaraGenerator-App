# 字形决策与 SDK 2.10 混排扩展

## 先确认哪一套工具真的能运行

用 `mkfx api TextOutput.SetGlyphFace --exact --json` 等命令核对实际使用的接口。结果含 `apiRequirement` 时，在清单顶层 `requires` 加入 `sdk.api.2.10.r1`，并单独声明所需的读写权限。这个修订标记不能放在输出声明中。缺失时，`mkfx check --compile --strict` 会给出 `MKFX2101` 并阻止通过。

同为 SDK 2.10.0 的不同构建可能支持不同能力。当前 DevKit 已包含混排、字簇样式、手绘字面与扫字扩展。若旧工具报告 `PackageCapabilityUnsupported`，请使用与目标 App 匹配的构建，或保留旧包的原有方案。下文 `$S` 指向本技能目录。输出路径放在包外，用新目录。

```bash
mkfx --version
mkfx doctor --json
mkfx api ITokenTypographyEffect --exact --json
mkfx api TypographyOutput.Set --exact --json
mkfx api TextFrame.GetTypography --exact --json
mkfx api TextOutput.SetFontFamily --exact --json
mkfx api VisualFrame.TryGetDrawnOutline --exact --json
mkfx api ResourceCatalog.GetFont --exact --json
mkfx api ResourceCatalog.GetGlyphSet --exact --json
mkfx api TextOutput.SetGlyphFace --exact --json
mkfx api VisualOutput.DrawSweptSprite --exact --json
python3 "$S/scripts/probe_type.py" .build/type-check
```

[TypeProbe](../assets/TypeProbe/package/src/TypeProbe.cs) 和 [清单](../assets/TypeProbe/package/manifest.json) 是独立测试夹具，不要随用户的作品挂载。脚本支持 `--cli /path/to/mkfx` 和 `--compile-only`。项目使用不同构建时可分配不同的 MKFX_CACHE_DIR，避免相同 SDK 号误用旧缓存。API 索引、编译引用、实际 App 与 Worker 都可能有不同步的情况。索引未收录时仍可做严格编译。编译通过只表明该编译工具可接受，目标宿主仍需核对。

小样用 96 px 行中的独立「星」，静态 142 px Noto Serif CJK JP，唱到时改 Noto Sans CJK JP。同一时刻对比静态与动态两组，2.75、3.25、3.75 秒分别在重音前、中、后。查看 comparison.png 和 difference.json，差异应集中在中间采样的「星」，首尾逐像素相同。两种字体需能解析且有可见差别。无差异时先检查所选字体、绑定和时轴。不要仅用 changedPixels 判断换字体，它也可能来自字号变化。

实际遇到过两类兼容情况。旧 2.10 工具可能报 PackageCapabilityUnsupported。部分旧 DevKit 配新后端时，CheckCommand 把所有 StyleModulation/cluster 误当作透明度写入，提示缺少 cluster.opacity。检查实际写入和工具版本，优先换用匹配的检查器。不要把这一误报当作换字体的必需权限。工具不支持时继续使用兼容的工程字或手绘方案，说明未验证的新能力。若用户要求新接口专用包，区分目标构建与已验证的兼容版本，不静默重写已有包。

## 选择阶段

| 设计需要 | 做法 | 根能力和输出 |
|---|---|---|
| 改变字位宽度、字号，允许整行重排 | 实现 ITokenTypographyEffect.ConfigureTypography，按源 Token 调用 TypographyOutput.Set，可单独设置 family 或 fontSizePx | token.typography，StyleModulation / baseToken，在输出也声明 |
| 核对静态字号和字体回退 | TextFrame.GetTypography(clusterTarget)，检查 null 与 ResolvedFamilyName | typography.read，只读 |
| 演唱中换字形且保持原有占位 | 对独立、带墨迹的底字字簇调用 TextOutput.SetFontFamily，下一帧不写即恢复静态字形 | cluster.font，StyleModulation / cluster，在输出也声明 |
| 让描迹跟随本帧实际字体 | EvaluateVisuals 内用 VisualFrame.TryGetDrawnOutline。失败时跳过轮廓装饰 | geometry.outline，只读。另声明所用绘制输出 |

静态阶段在 Declare 读取几何之前，提供源 Token、参数、种子。没有播放时刻和待求解几何。源 Token 自带的可空 TimeRange 仅代表它自己的时间。若整行要用同一外观，优先按行绑定、已知行信息或固定映射选择，避免逐 Token 跨切点误换。没有源行开唱信息时把全行选段留给帧阶段。静态字号是正数画布像素，同一 Token 只能共享声明。后写可按属性覆盖，检查冲突诊断。不要无条件覆盖手调字族。

动态换字体保留原字位、字号、基线、注音锚点和扫字路径，实际墨迹仍可能越界。宽字应在静态阶段先留空间。原静态轮廓与 GetTypography 不反映当前动态字形。TryGetDrawnOutline 返回变换前的逻辑坐标，放到画布还要应用正确映射。检查字体缺字、连字、标记、竖排、字距、行尾裁切和注音。包内字体需有分发权，文件角色为 `font`。可用 `source.GetFont` 或 `source.Resources.GetFont` 按包内路径和集合索引取句柄，再用 `SetFont` 写入静态排版或帧内字簇。按名称选字体时使用内部字体族名。仅系统安装的字体不保证在交付环境可用。

## 保留原生扫字的手绘字

1. 通过 `frame.Text.GetClusterText(unit.Target)` 匹配完整源字簇，筛选独立底字。没有对应素材时保留原字。
2. 用 `GlyphStroke.Expand` 将中心线扩为闭合轮廓，交给 `GlyphShape.FromPath`。有分层图集时用 `GlyphShape.FromGlyphSet`，用 `GlyphLayer.Behind` 放底壳，用 `GlyphLayer.Above` 放高光或只在 `SweepRegion.Sung` 出现的纹理。在 `Declare` 预建字面。
3. `SetGlyphShape`、`SetGlyphFace` 保留原排版和扫字关系。只需分别着色时使用 `SetClusterFill` 和 `SetClusterStrokes`。演唱时钟仍归所属词元，不要把单词的时长按字符数均分。
4. 用 `DrawSwept*` 给外部装饰按真实前沿裁切。用 `DrawAttached*` 在字位旁绘制随动挂件。按实际调用声明能力。对旧构建可采用下面的回退方案。

## 旧构建的手绘回退

工程字体和混排解决大多数日常字位，手绘适合独特的轮廓、局部高光与装饰字。只有匹配单字、可独立变换、具有可用的字格和进度，且注音能安全处理时才替换。优先采用目标 SDK 支持的本体接管方式，按实际获权结果绘制。若采用原字透明加精灵的方案，在文本与晚期阶段共享严格一致的可绘制条件，确保关掉游标和装饰后仍有字，避免叠字、空洞和双重透明。无法保证就保留原字形。

在最终几何里取字格三个角，映射出二维仿射。用字内 ProgressPath 从已唱比例求局部切点，裁图时同时缩放和偏移目标子矩形，避免两片分别撑满原字格。只有仿射几何才适用三点法。遇到网格弯曲或投影时改用对应映射或原生字体。新字形的墨迹覆盖和原进度路径可能不同，需单独看扫色过渡。

若可访问同版 App 源树，继续核对 `docs/style-reference/guide-token-typography.md`、`backend/src/MakoKaraGenerator.Scripting.Abstractions/V2/Typography.cs` 与 `backend/tests/MakoKaraGenerator.Rendering.Tests/V2TypographyPackageTests.cs`。
