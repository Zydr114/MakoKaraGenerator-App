# 取样、编排与实景验证

在项目根目录激活本地工具链。将 S 设为实际 Skill 路径，例如 `S="$PWD/.agents/skills/mkfx-pv-direction"`，在 DevKit 源码根目录则用 `S="$PWD/skills/mkfx-pv-direction"`。示例使用 Bash 和 Python 3.10+。Windows 可用 `py -3` 和对应的本地路径。用新目录或文件保存结果，避免覆盖原片、工程或已有结果。

| 脚本 | 输入与产出 | 按需准备的依赖 |
|---|---|---|
| [scan_pv.py](../scripts/scan_pv.py) | 本地视频 → 时码拼图、帧差与 BPM 候选 | FFmpeg、ffprobe、numpy、Pillow |
| [score.py](../scripts/score.py) | 演出表 → C# 选段函数和边界时间 | Python 标准库 |
| [letterpress.py](../scripts/letterpress.py) | 手绘中心线 → 三层 SVG 和 PNG、字格索引，可用 `--glyph-set ID` 生成 SDK 字形集描述 | rsvg-convert、Pillow |
| [make_font.py](../scripts/make_font.py) | 同一份中心线 → 单色 TTF | fonttools、skia-pathops |
| [probe_type.py](../scripts/probe_type.py) | [字体扩展检测](typography.md) → 编译记录及像素对照 | mkfx，渲染另需 Vulkan、Pillow 和样例字体 |
| [overlay.py](../scripts/overlay.py) | 透明预览和原片 → 对应片段的 MP4 | FFmpeg（含 libx264）、ffprobe |

在独立 Python 环境里可用 `python3 -m pip install numpy Pillow fonttools skia-pathops` 安装全部 Python 依赖。外部命令需要能从 PATH 调用。制字和制版共用的输入见[美术决策与示例](direction.md)。脚本可分别使用，缺某个工具时说明未完成的检查。

## 看片与选点

```bash
python3 "$S/scripts/scan_pv.py" "$PV" .build/pv-wide --step 2
python3 "$S/scripts/scan_pv.py" "$PV" .build/pv-cut --start 30.17 --end 31 --step .07 --width 400 --no-audio
```

PV 指向用户提供的本地文件。第二条仅为示例，换成该片实际的候选时段。建议整曲先用 1–3 秒间隔，打开所有时间表图，再选转场、代表性重音和构图最忙的位置局部加密。秒数是目标取样网格，帧率和可变时间戳可能造成重复或取到相邻帧。需要严格核对先后时再按原帧 PTS 解码。

`scan.json` 记录片长、原分辨率、采样时刻、局部 RGB 帧差峰值和节奏候选。闪白或镜头摇动也会出现峰值。脚本用正向频谱变化的自相关估计循环，不提供完整拍点或逐字打轴。半速、倍速和切分音要结合唱句核对。可对变速段分别取样。长片优先分段分析；不分析声音时用 --no-audio。无音轨或不足四秒时没有 BPM 候选。

## 保存演出表

将观察和决定写成可编辑文件，放在包外。下面是演示格式，不要继承它的时码或分段名。

```json
{
  "durationMs": 30000,
  "cues": [
    {"atMs":0,"act":"Verse","observation":"低声独白，人物位于右下","decision":"左侧短行，游标只走细线"},
    {"atMs":12450,"act":"Call","observation":"纸印落下，音节密集","decision":"外框回弹，底字保持读序"},
    {"atMs":20100,"act":"Verse","decision":"复用主歌轮廓，尾句减去装饰"}
  ]
}
```

```bash
python3 "$S/scripts/score.py" path/to/score.json .build/cues
```

脚本检查 0 起点、整数毫秒、区间顺序和标识符，输出 `PvScore.cs` 与切点前后检查时间 `boundaries.json`。只将时间、片段范围与 act 转成代码，其他创作意图由作者落实。按需要合入控制器文件，或将源文件列入包清单后刷新。示例调用 `PvScore.At(line.TimeRange.Value.StartUs, offsetMs)`，先确认 TimeRange 非空。源时刻正好等于切点时归新段，范围外返回 PvAct.Outside，调用方在文字和装饰两阶段均跳过该行，保留宿主原样。不要把时间表强行套给译文或独立声部。只有时轴偏移的一版可共用表，重剪版要重新标记。

### 单独设计原片中的片段

例，43–54 秒。设顶层 `sourceStartMs: 43000` 和 `durationMs: 11000`，cues 的 atMs 从片段内的 0 开始。整片时可以省略 sourceStartMs。At 的第二个参数始终是**原片零点在工程中的时间**，完整原片从工程零点开始就传 0；剪掉前 43 秒、片段从工程零点开始则传 −43000，不要重复加片段起点。边界表的 sourceTimesMs 已换回原片时钟，定位工程时再加原片零点。outsideTestsMs 用于逻辑检查，负时间不传给解码器。

默认按开唱取半开区间。42.9 秒开唱、43.3 秒才结束的行由上一段完整负责。片段单独出片且要承接这种首句时，明确把该行绑定到首个状态、保留原有字进度，避免在切点重新入场。53.9 秒开唱的行按原状态唱完，不按当前时间突然截断。

## 实景试叠

依据配套作者技能的 CLI 场景规范制作 verify.json。保留正式工程时轴用于最终跟唱验证。使用 customLines 试片时注明逐字时长由 DevKit 均分。选择确实跨过首音、读到音中和句末的采样，最好包含切点两侧。把预览起点设为工程时间，且确保输出覆盖退场。

```bash
mkdir -p .build/proof
mkfx preview "$PACKAGE" --scenario "$SCENARIO" --variant "$VARIANT" --transparent --size 1280x720 --fps 30 --format png-seq --json -o .build/proof/png > .build/proof/render.json
python3 "$S/scripts/overlay.py" "$PV" .build/proof/render.json .build/proof/check.mp4 --zero-ms 0
```

替换工程路径、场景和变体。选择匹配原片比例的偶数画布。脚本读取实际起点、帧率、尺寸和帧数，按 `工程起点 − 原片零点偏移` 定位，合成后复核帧数。若工程加 2 秒黑场，包内偏移和 --zero-ms 同为 2000。双布局报告传 --layout single 或 double，移动过序列时传 --frames。默认不带音频；需要听原片节奏且已获授权时可用 --audio 带入原片对应片段。负起点、片末越界、尺寸不匹配应先改试片区间或画布。

检查原片、叠片、透明序列的相同时间点，主动打开关键帧，别只看退出码。要比较动作速度，用相同歌词、相同参数、不同句长分别渲染，独立留出完整的入退场窗口。必要时再做相邻无间隙换句测试。展示拼图可对透明序列裁边再排列，画面合成工具不代替实际 MKFX 求值。
