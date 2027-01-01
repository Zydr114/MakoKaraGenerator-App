# `mkfx` CLI 与 `verify.json` 完整配置规范（含内置测试工程时间轴）

本文面向 SDK 2.10.0。先用 `mkfx doctor --json` 确认本地 SDK，再用 `mkfx api` 离线核对接口。配置中的时间用毫秒，渲染报告的 `timeUs` 与 SDK 帧时间用微秒。

---

## 1. 隔离目录约定

```text
<EffectName>/
├── package/            # 纯净 SDK v2 包目录（仅此目录被打进 .mkfx；禁止放入 verify.json 或市场元数据）
│   ├── manifest.json
│   ├── README.md
│   └── src/ ...
└── verify.json         # 可选：声明式验收与预览配置（执行 mkfx verify/preview <EffectName> 时自动探测）
```

> 若直接传入展开包目录（`<dir>/manifest.json`），CLI 也完全支持，可通过 `--scenario <path>` 显式指定 `verify.json`。直接传入名为 `package` 的目录时也会查找上一级的 `verify.json`。找不到场景时按 `manifest.json` 导出推导变体。

---

### 1.1 离线 API 查询

```bash
mkfx api RequestReplacement --json
mkfx api TextOutput.RequestReplacement --exact
mkfx api TextTarget
mkfx api visuals.replacement --json
mkfx api Mesh.FragmentsPadded --json
mkfx api BeatClock.Phase --exact --json
```

支持类型名、成员名、`类型.成员` 或能力名，忽略大小写。精确匹配类型会展开直接成员，查询能力名可定位 `CapabilityNames` 常量。默认先尝试精确匹配，无结果时尝试子串匹配。自动化流程可用 `--exact` 限制精确匹配。查无结果时退出码为 1。

读取 `sdkVersion` 和 `results[]`，按声明类型和 `signature` 区分重载。方法结果提供 `returnType` 与 `parameters`，用 `parameters[].fullType` 核实完整类型名，可选参数的默认值见 `parameters[].defaultValue`。有声明提示时，`contract.requires` 列出共同能力，`contract.outputs[]` 列出每种输出的 `kind`、`target` 与对应的 `requires`。根据实际写入目标选择声明。查不到 `contract` 时，按 [SDK 专题](../../../../docs/style-reference/README.md) 核对，不能据此推断无须声明能力。

**最低 API**　结果中的 `apiRequirement` 是仅供包顶层 `requires` 声明的必需项。`BeatClock.Phase` 的 `contract.requires` 为空，仍需 `sdk.api.2.10.r1`。在已有清单中合并所需条目，保留原有读写权限。以下片段适用于同时使用 `BeatClock` 和 `line.opacity` 的控制器。

```json
{
  "sdkVersion": "2.10.0",
  "requires": ["sdk.api.2.10.r1", "line.opacity"]
}
```

输出声明只放实际写入所需的权限。不要将 `sdk.api.2.10.r1` 写到输出或 `optionalRequires` 中。原版 2.10 接口（例如 `Mesh.FragmentsPadded`）无需此项。

`check --compile`、`verify` 与默认 `pack` 在 C# 编译成功后按源码中的 SDK 符号核对顶层声明。缺少修订时，`MKFX2101` 指出首处引用的位置和需加入的标记。普通模式报告警告，`--strict` 返回退出码 1 并在写入归档前停止。仅检查清单的 `check` 和 `pack --no-compile` 跳过此分析。`refresh` 只刷新摘要。打包后可用 `mkfx inspect dist/MyFx.mkfx --json` 的 `requires` 核对归档内容。

例如 `TextOutput.RequestReplacement(TextTarget target)` 返回 `void`。整行接管要求 `visuals.textSurface`、`visuals.replacement` 以及 `VisualTransform/line`。按 `contract.manifestExample` 合并清单时保留包内实际入口和其他导出。申请后在 `EvaluateVisuals` 中按 `frame.Replacements.GrantedTargets` 逐项提交。结合 [留边切片示例](../../../../docs/style-reference/guide-padded-fragments.md) 和 `mkfx api VisualOutput.ReplaceWithMesh` 核对提交签名。

### 1.2 验证场景与导出

用 `mkfx check MyFx --compile --strict` 检查清单与源码。声明 `cluster.opacity` 的控制器需要 `StyleModulation/cluster` 输出，`line.opacity` 对应 `StyleModulation/line`。这两个目标的仿射变换仍使用 `VisualTransform`。`timeline.events.v2` 是只读查询。

`verify` 默认执行全部场景变体，可用 `--variant 名称1,名称2` 筛选。`preview` 默认选择首个变体，用 `--variant 名称` 切换。省略 `variants` 时，CLI 根据导出和能力推导场景。显式编写 `variants` 时，只有列表中的变体可用。分段注音事件需要实际的时间数据，切换预览位置不会制造事件。

## 2. 内置测试工程预设（`fixture.preset`）与精确时间轴

`verify` 默认使用 1280×720、30 fps，默认字号为 104 px。`preview` 默认输出 640×360、30 fps，可用 `--size` 和 `--fps` 调整。两者固定使用同一份资源圆体 700。日语预设采用 `Resource Han Rounded J`，中文预设采用 `Resource Han Rounded SC`。

预览默认让白色与逐字上下粉紫渐变在唱前、唱后互换，保留两层描边，不加辉光。验证使用独立的基准配色。测试材质包时请检查挂载的槽位，避免将预览自带的描边或渐变误判为包的效果。

### 2.1 默认 `tori` 场景

内置《鳥よ》（nayuta & 凋叶棕）的三行春日向歌词。两种布局分别将第一处演唱起点平移到 2000 ms，保留原字时长、分段注音、字与注音的归属关系。无须提供外部歌词文件。默认带注音，设置 `"ruby": false` 可检查无注音效果。

| 布局 | 歌词与演唱区间（ms，右端不含） | 默认拼图取样（ms） | 默认封面时刻（ms） |
| --- | --- | --- | --- |
| `double`（默认） | 前两句交错，左上第 1 句 2000–4460，右下第 2 句 4460–7370 | 2220、3200、4240、4640、5480、7060 | 3850 |
| `single` | 第 3 句居中，2000–7830，末尾句号占 7820–7830 | 2220、2920、3740、5120、6480、7520 | 5050 |

双行的右下句会提前显示。检查入场用 `RevealTimeUs`，检查换句可在 `timesMs` 中选取 `[4410, 4460, 4510]`。自动拼图默认分为两组三列，每组上行普通画面、下行透明画面，相同时间上下对齐。若 `lineExit.durationUs` 大于零，双行移除 4640 ms、单行移除 2920 ms，在末句结束后追加一个退场点。其偏移取退场时长的一半与 300 ms 中的较小值。显式 `timesMs` 覆盖自动取样。在根据导出自动生成的场景中，额外的 `with-ruby` 变体会取多段注音各段的中点。

默认视频从 1800 ms 播至末句结束加退场时长，再留 150 ms。改变布局后希望沿用自动窗口时，省略 `variants[].preview` 中的时间字段。命令行传入 `--start` 或 `--duration` 时，默认用片段中点作封面。`--cover-time` 接受场景中的绝对时刻，如 `3.85s`。视频封面取可用帧，实际时刻见 `coverTimeMs`。只需指定时刻的图片可用 `--format webp`。

布局按 `--layout`、`variants[].layout`、`fixture.layout`、场景默认值的顺序选择。`both` 为每个所选变体生成双行和单行两套结果，复用相同的参数和种子。显式旧歌词预设和 `customLines` 没有指定布局时沿用原有排版，报告中为 `auto`。选择布局不会替换这些场景的歌词或重排字时轴。

### 2.2 兼容场景 `ja-standard`

未指定布局时，共 6 行日语歌词，每行 6 字，每字 **500 ms**，无前置准备/前奏，**每行的 `RevealTimeUs` 等于行起点，`HideTimeUs` 等于行终点**（启用 `lineExit` 后，`ExitReplica` 在 `[HideTimeUs, HideTimeUs + lineExit.durationUs)` 期间继续渲染）：

| 行 ID | 文本 | 行时间（ms） | 单字时间（每字 500ms） |
| :--- | :--- | :--- | :--- |
| `line-0` | `朝の光浴びて` | `2000 .. 5000` | `朝`(2000-2500) `の`(2500-3000) `光`(3000-3500) `浴`(3500-4000) `び`(4000-4500) `て`(4500-5000) |
| `line-1` | `青い空見上げ` | `5000 .. 8000` | `青`(5000-5500) `い`(5500-6000) `空`(6000-6500) `見`(6500-7000) `上`(7000-7500) `げ`(7500-8000) |
| `line-2` | `風の声を聞く` | `8000 .. 11000` | `風`(8000-8500) … |
| `line-3` | `君と歩く道に` | `11000 .. 14000` | `君`(11000-11500) … |
| `line-4` | `夢の花が咲く` | `14000 .. 17000` | `夢`(14000-14500) … |
| `line-5` | `明日へ続いて` | `17000 .. 20000` | `明`(17000-17500) … |

**常用精确采样时刻 `timesMs` 推荐**：
- **行入场刚显现**：`2100`（`+100ms`）、`2250`（`+250ms`）
- **行中段演唱（第 3 字「光」中点）**：`3250`
- **行尾末字（「て」尾部）**：`4900`
- **行退场副本（`ExitReplica`，当 `lineExit > 0`）**：`5200`（`line-0` 隐藏后 `+200ms`，同时 `line-1` 入场中）、`5500`（`+500ms`）、`5900`（`+900ms`）
- **后续正常行**：`6400`（`line-1` 第 3 字「空」）

### 2.3 其他兼容场景

| `preset` 名称 | 歌词与特性 |
| :--- | :--- |
| `ja-ruby` | 基于 `ja-standard`，为 `line-0` 自动附加 3 种 Ruby：`朝`→分段 `あ`(2000-2250)+`さ`(2250-2500)、`光`→未分段 `ひかり`（测兜底切片）、`浴`→单段 `あ`(3500-4000)。也可在 `ja-standard` 变体设 `"ruby": true` 叠加 |
| `zh-workshop` | 6 行中文歌词（`晨光照亮天际`、`微风拂过耳畔`…，时间同上 `2000..20000ms`），使用资源圆体 SC。开启 `"ruby": true` 时附加拼音注音 `chén` / `guāng` |
| `repeated-chorus` | 基于 `ja-standard`，将第 0~4 行第 2 字统一替换为 `光`（分别在 `2500/5500/8500/11500/14500ms` 达到第 1~5 次重复），专用于验证 `TimelineIndex` 重复词素递进效果 |

### 2.4 官方工坊 300 帧准入场景（`mkfx verify --workshop`）

`--workshop` 直接复用 App 内正式工坊验证场景（**1920×1080 @ 30fps，5 秒，150 帧普通 + 150 帧透明**）：
- 2 行日文歌词（含注音）：`桜舞う夜空`（`1200..2700ms`，含 `800ms` 前奏 LeadIn）与 `光る未来`（`2700..4200ms`），附带真实 `AudioFeatureAnalyzer` 分析音频与棋盘格背景。
- 编写效果时务必确保 `0ms` 起点、前奏提前揭示、`1200..4200ms` 演唱交错与 `4200..5000ms` 退场缓冲均零异常、零 Error 诊断。

场景变体与工坊分两步执行。`--layout both` 会展开验证场景，工坊的固定试样仍按选定导出与槽位执行一次。DevKit 的 `--workshop` 沿用 App 试样的歌词、配色和背景，固定使用资源圆体 J 700。可分别查看 `variants[].font` 和 `workshop[].font` 确认地区字形。

工坊默认选择首个导出，材质选择首个兼容槽位。`--all-exports` 遍历导出。`--all-material-slots` 在每个选定的材质导出上分别验证所有兼容槽位。也可重复使用 `--material-slot` 或传逗号列表，指定每个选定材质都支持的槽位。两种选槽模式互斥，均需 `--workshop` 并至少选中一个材质导出。未知名称、空项或不兼容的槽位会报错。

填充名为 `unsungFill` 和 `sungFill`，`fill` 选择两者。描边从内到外为 `stroke`、`stroke2`、`stroke3`、`stroke4` 和 `sungStroke`、`sungStroke2`、`sungStroke3`、`sungStroke4`。**工坊参数 `stroke` 仅选择未唱首层**。兼容十个槽位的导出全部验证共 3,000 帧。混合包里的非材质导出仍单独验证一次。JSON 的 `workshop[]` 按导出、实际目标、材质槽位 `materialSlot` 记录结果，任一项失败都会使整个验证失败。

`materialSlot` 表示提交给 App 工坊的挂载槽位。已唱描边跟随未唱描边时，挂在未唱槽位的材质也可能出现在已唱区。需要隔离两态像素时，在场景变体中单独指定 `materialSlots` 为 `["unsungStroke"]` 或 `["sungStroke"]`，并核对两态各自的基准图。

```bash
mkfx verify MyMaterial --workshop --material-slot sungFill,stroke --material-slot sungStroke2 --json
mkfx verify MyPack --workshop --all-exports --all-material-slots --strict --no-images --json
```

---

## 3. `verify.json` 完整 Schema 参考

下面的配置适用于 `mkfx init MyFx --template visual`。省略 `exportId` 时使用包内首个导出。默认变体沿用自动取样，第二个变体在单行布局中检查亮底与指定时刻。将配置保存到 `MyFx/verify.json`。

```json
{
  "schemaVersion": 1,
  "canvas": {
    "motionBlur": { "enabled": false, "shutterAngle": 180, "sampleCount": 8, "samplePattern": "Uniform" },
    "width": 1280,
    "height": 720,
    "fps": 30
  },
  "fixture": {
    "preset": "tori",
    "layout": "double",
    "background": "midnight-silk",
    "font": "embedded",
    "fontSizePx": 104,
    "audioAnalysis": "none"
  },
  "variants": [
    {
      "name": "default",
      "mount": "instance",
      "binding": "project",
      "subscription": "project",
      "overrides": {},
      "seed": 7
    },
    {
      "name": "paper",
      "layout": "single",
      "background": "washi",
      "timesMs": [2220, 3740, 5120, 6480, 7520, 8100],
      "ruby": true,
      "preview": { "startMs": 1800, "durationMs": 7300, "coverMs": 5050 }
    }
  ]
}
```

### 字段速查

| 字段 | 可选值 / 说明 |
| :--- | :--- |
| `schemaVersion` | 当前为 1 |
| `canvas.width`、`canvas.height`、`canvas.fps` | 正整数。设置验证画布和帧率 |
| `fixture.preset` / `variants[].preset` | `"tori"`（默认）、`"ja-standard"`、`"ja-ruby"`、`"zh-workshop"`、`"repeated-chorus"` |
| `fixture.layout` / `variants[].layout` | `"double"`、`"single"` 或 `"both"`。省略时见第 2.1 节 |
| `fixture.ruby` / `variants[].ruby` | 布尔值。`tori` 默认保留原注音，`ja-ruby` 始终添加示例注音 |
| `fixture.background` / `variants[].background` / `variants[].preview.background` | 第 3.1 节的纹理名、`solid` 或相对 `verify.json` 的本地图片路径 |
| `fixture.fontSizePx` | 验证字号，默认 104。预览宽度变化时按画布宽度缩放 |
| `variants[].name` / `variants[].exportId` | 变体名供 `--variant` 选择。`exportId` 使用清单内实际导出的 ID |
| `variants[].seed` | 无符号整数，默认 7。对照实验保持一致 |
| `fixture.font` | 兼容旧配置。可省略或写 `"embedded"`，其他非空值会提示并忽略 |
| `canvas.motionBlur` | 可选。verify 与 preview 均继承。默认关闭，角度 180°（0 到 360），8 个均匀样本（1 到 16），只支持 `Uniform`。若设置，使用上方 JSON 中的字段名。 |
| `fixture.audioAnalysis` / `variants[].audioAnalysis` | `"none"`（无音频分析，测 `fallbackBpm`）或 `"synthetic-120bpm"`（120 BPM 合成低频/脉冲音频分析） |
| `fixture.customLines` / `variants[].customLines` | 可选歌词数组（每项 `{text, startMs, endMs}`，按字均分单字时间）。**优先级**：变体显式 `customLines`（含显式 `null` 清空） > 变体显式 `preset`（自动忽略根 `fixture.customLines`，避免与 `ja-ruby` 等内置预设串行） > 根 `fixture.customLines` > 内置 `preset` |
| `variants[].mount` | `"instance"`（`controller` / `graph` 默认）或 `"material"`（`material` 默认） |
| `variants[].binding` | `"project"`（默认）、`"branch"`、`"lines"`、`"tokens"` |
| `variants[].subscription` | 仅实例可用。`project`（默认）、`branch` 或 `boundSources`。`binding` 决定写入目标，`subscription` 决定可读取的事件范围。 |
| `variants[].materialSlots` | 仅工程级材质可用。多个槽位同时挂载，基准图与效果图使用相同描边厚度和层数。沿用上方槽名，但**场景中的 `stroke` 兼容旧配置，表示两态首层**。精确指定未唱首层用 `unsungStroke`。场景 JSON 结果列出实际展开的 `materialSlots`。 |
| `variants[].overrides` | JSON 对象，覆盖 `manifest.json` 中的参数默认值（注意 `default` 变体建议保持 `{}`） |
| `variants[].timesMs` | 整数毫秒数组，决定 `mkfx verify` 渲染并拼进 Contact Sheet 的采样帧时刻 |
| `variants[].preview` | `startMs`、`durationMs`、`coverMs` 为起点、时长和绝对封面时刻，`background` 只影响预览 |

旧版 `--font` 和 `fixture.font` 中的外部文件或系统字体族会被忽略，无需复制字体。命令行会在标准错误和 `fontSource.warning` 中提示。`fontSource.kind` 固定为 `embedded`，`fontWeight` 固定为 `700`。自定义歌词按文本元素均分行时长。缺字时每个受影响的文本元素显示为一个 `□`，标准错误列出原字符及 Unicode 编号，源文件保持不变。

### 3.1 内置背景与旧名称

`--background` 优先级最高。预览依次读取 `variants[].preview.background`、`variants[].background`、`fixture.background`。验证跳过预览专用字段。报告的 `background` 给出实际使用的纹理名。相同纹理和尺寸可复用本地缓存。旧名称会加载新纹理，需要复现旧背景的像素时请传入原图文件。

命令行 `--background` 的相对路径优先按工作目录解析，兼容旧版场景目录，回退或重名时会提示实际采用的路径。

| 纹理 | 适用场景 | 接受的旧名称 |
| --- | --- | --- |
| `midnight-silk`（默认） | 深蓝绸缎与靛紫细褶，观察浅色字、发光范围和粒子 | `dark-stage` |
| `tide` | 青墨水纹与金色波线，观察折射、水波或透明变化 | `aurora-stage` |
| `ember` | 棕红铜箔与琥珀拉丝，查看暖色、金属和火焰效果 | `sunset-stage` |
| `halftone` | 莓紫网点，检查跃动与描边在细节背景上的辨识度 | `sakura-stage` |
| `washi` | 象牙和纸、朱日与金箔，检查深色字和亮底可读性 | `daylight-paper` |
| `optics` | 冷暖色带与标尺网格，检查色彩采样、折射和模糊边界 | `prism-studio`、`checkerboard`、`neon-stage`、`material-stage` |

`solid` 保留纯色底 `#141A2C`。透明拼图的棋盘衬底用于查看 Alpha，和普通画面的 `--background` 分开处理。

### 3.2 调试叠加层与同帧数据

`verify` 和 `preview` 使用 App 的帧检查投影。`--debug-overlay` 打开全部图层，`--debug-layers ruby,cursors` 仅显示指定层，支持逗号分隔或重复传参。

| 参数值 | 画面内容 | 适合排查 |
| --- | --- | --- |
| `clusters` | 词元和字簇的墨迹边界，共享或不可独立变换的字簇标出异常 | 字形分割、旋转支点、越界 |
| `ruby` | 注音轮廓与指向正文的归属线 | 注音错位、漏跟随 |
| `cursors` | 播放轨迹、当前位置、进度和来源 | 逐字进度和分段注音不同步 |
| `particles` | 本帧粒子出生点 | 粒子发射位置或时间错误 |
| `effects` | 效果实例对应的行范围和标签 | 效果挂载到了错误的行 |

```bash
mkfx verify MyFx --layout both --debug-overlay --json
mkfx preview MyFx --layout single --debug-layers clusters,ruby --format webp --cover-time 5050ms
mkfx preview MyFx --layout double --debug-layers cursors,effects --format webm --start 4s --duration 1s
```

调试叠加层绘制在导出的图像和视频上。`verify` 提前计算干净帧的 `changedPixels`，标记不会让未生效的效果通过像素检查。逐帧写图时，每张调试 PNG 旁都有同名 `.inspection.json`，内含 `timeUs`、`mode`、`layout` 与 `inspection`。图层选择只影响绘制，检查数据仍含原始投影。优先查看 `inspection.prepared` 和 `inspection.truncated`，再看 `tokens`、`lines`、`cursors`、`particles`、`effects` 与 `cost`。某帧没有活动播放头或出生点时，对应层可以为空。

- `--only-contact-sheet` 只保留拼图，包含显式选择的特写拼图，不写单帧和检查 JSON。
- `--no-images` 与调试叠加参数互斥。
- 调试时默认在正常输出目录下增加 `debug/`。显式 `-o` 直接使用指定的目录，为干净画面和调试画面分别选目录可防止重名覆盖。

### 3.3 Agent 读取输出的顺序

1. 解析 `--json` 的 stdout，进度和告警从 stderr 读取。先看退出码及 `ok`，准入失败先处理 `stage` 和 `package` 下的错误。
2. 验证报告逐项读 `variants[]`。按 `name` 与 `layout` 区分各套结果。先看 `contactSheetPath`（普通与透明画面对照）和 `focusSheetPath`（透明区域联合裁切特写）。再根据 `frames[].mode` 与 `timeUs` 定位 `imagePath`、`inspectionPath` 和 `diagnostics`。
3. 单布局预览从顶层取 `layout`、`background`、`coverPath`、`videoPath` 或 `sequenceDir`。双布局预览逐项读 `previews[]`。可选路径只在有对应输出时出现。默认验证目录为 `out/MyFx/`，预览目录为 `out/MyFx/preview/`。一次输出两种布局时会按 `double/` 和 `single/` 分目录。
4. 结合 `workshop[]` 核对工坊样本，再从 `pack --json` 的 `packages[].outputPath` 取归档路径，避免猜测文件名。

## 4. 常用命令

```bash
mkfx doctor --json
mkfx api RequestReplacement --json
mkfx init MyFx --template visual --id author.my-fx --name "我的效果"
mkfx refresh MyFx
mkfx check MyFx --compile --strict --json
mkfx verify MyFx --layout both --focus-sheet --json
mkfx verify MyFx --variant default --background optics --debug-overlay --json
mkfx preview MyFx --layout single --background washi --format webp --cover-time 5.05s -o out/MyFx/paper
mkfx preview MyFx --layout both --format webm --size 640x360 --fps 30 --json
mkfx verify MyFx --workshop --strict --json
mkfx pack MyFx --refresh --strict -o dist --json
mkfx inspect dist/MyFx.mkfx --json
```

在只读家目录或 CI 中，可用全局参数 `--cache-dir <目录>` 或环境变量 `MKFX_CACHE_DIR` 指定可写的参考集、背景和编译缓存目录。
