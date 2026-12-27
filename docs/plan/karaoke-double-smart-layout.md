# 「卡拉 OK 双行」智能布局

已实施。适用于「画面编排 → 快速布局 → 卡拉 OK 双行」。工程 Schema 40，HTTP 合同 1.79.0，沿用 SDK v2。

## 轮换与分段

在「画面编排」选中歌词来源，在「来源 → 自动分段」调整「停唱阈值」和「段首提前」。两项以秒为单位，默认分别为 8 和 0。自动分段只影响轮换调度，手动片段、歌词行与原始打轴保持不变。关闭后，轮换会按原有片段连续进行，长间奏也可能提前显示下一句。

连续演唱 A、B、C、D 时，双行预设默认使用「调度 → 保留到 → 槽位替换或段尾」。以下示例使用默认的半程预显，两槽均空闲时从上槽开始。

| 时刻 | 上槽 | 下槽 |
| --- | --- | --- |
| A 刚唱完，B 正在唱 | A 已唱完 | B 演唱中 |
| B 唱到一半，C 预显 | C 待唱 | B 演唱中 |
| D 演唱中 | C 已唱完 | D 演唱中 |
| D 唱完，随后停唱 8 秒或更久 | 空 | 空 |
| 下一段首句开始显示 | 新段首句 | 空 |

- 逐字时间完整时按演唱时间计算空档，重叠演唱以最晚的唱完时刻为准。停唱达到阈值就分段，清屏时刻是上一段唱完的瞬间。
- 间奏后默认在首句起唱时显示。设置「段首提前」或前奏提示后，取二者较早的时刻，最早从上一段唱完时开始。提前量不改变同段第二句及后续句的预显规则。
- 修改打轴或分段后，上下槽可能变化。需要同步更新短句位置时，再次套用智能布局。相同几何的双行预设会保留自定义调度。
- [分段判定](../../backend/src/MakoKaraGenerator.Core/Projects/LyricParagraphResolver.cs)和[槽位调度](../../backend/src/MakoKaraGenerator.Core/Projects/SlotSequenceAnimationProfile.cs)共用前奏的演唱时钟。布局只负责显示和隐藏，出入场动效由效果包控制。

## 1. 套用与微调

智能布局默认勾选。短句向中间收拢，保留左上、右下的交错位置，减少演唱时连续换行的视线移动。可以套用到整个独立计时的逐字歌词来源，也可以在时间轴上选择一段连续歌词。

| 操作 | 范围内每句的水平偏移 `OffsetXRatio` |
| --- | --- |
| 勾选智能布局并套用 | 根据实测行宽与实际槽位重算。尚未进入显示计划的句子保留原值，打轴后可再次套用 |
| 取消勾选并套用 | 全部归零，包括未打轴行。恢复上槽左对齐、下槽右对齐，无需测量 |
| 手动微调后再次套用 | 按开关覆盖水平偏移，包括手动设置的值 |
| 修改字体、歌词、画布、时间轴或分段 | 保留已写入的偏移。需要重新排版时再次套用 |

单句微调只改 X，保留垂直偏移、旋转、缩放及其他行属性。范围外保留原微调、槽位和显示时钟。套用后仍可在画布拖动或通过「本句微调」编辑。调度独立决定每句的上下槽归属与显示时间。

## 2. 视觉中心与行宽

[双行预设](../../backend/src/MakoKaraGenerator.Application/BasicLayoutPreset.cs)的两种模式共用基础槽位。已有布局保留已保存的几何，主动重新套用才使用新坐标。其他预设、手动创建的槽位与样式库试样不变。

| 槽位 | 锚点 | 基础 X | 基础 Y（距画布顶部） | 智能布局的短句中心 X |
| --- | --- | ---: | ---: | ---: |
| 上槽 | `LeftCenter` | 5% | 68% | 35% |
| 下槽 | `RightCenter` | 95% | 85% | 65% |

设 `w` 为静态实测行宽与同坐标系父参考宽度的比值。上槽左端为 `max(0.05, 0.35 - w / 2)`，下槽右端为 `min(0.95, 0.65 + w / 2)`。行宽达到 60% 时，两句刚好触及各自的外侧边距。更长的句子固定该侧边缘，朝另一侧延伸。

[一次性排版](../../backend/src/MakoKaraGenerator.Application/BasicLayoutOperation.Alignment.cs)将相对于锚点的水平偏移写入 [LyricLocalTransform](../../backend/src/MakoKaraGenerator.Core/Projects/LyricLocalTransform.cs)，不与原 X 累加。

```csharp
double shift = smartAlignment ? Math.Max(0, .30 - w / 2) : 0;
double targetX = isUpperSlot || shift == 0 ? shift : -shift;
```

下表假设两行等宽且未旋转。实际排版对每行独立计算，不需要配对。

| 行宽占比 | 上槽偏移 | 下槽偏移 | 上句水平范围 | 下句水平范围 |
| ---: | ---: | ---: | ---: | ---: |
| 10% | +25% | −25% | 30% – 40% | 60% – 70% |
| 30% | +15% | −15% | 20% – 50% | 50% – 80% |
| 60% | 0% | 0% | 5% – 65% | 35% – 95% |
| 80% | 0% | 0% | 5% – 85% | 15% – 95% |

## 3. 预演、测量和历史

1. [快速布局弹窗](../../frontend/src/editor/orchestration/QuickLayoutDialog.tsx)仅为双行预设传入 `smartAlignment`。改动开关、范围或预设后，旧回执失效。预演和套用使用同一组参数。旧客户端省略该字段时保留全部单句微调，显式 `null` 无效。详见 [G18 快速布局合同](../../backend/docs/architecture/backend-api.md#g18-basic-layout)。
2. [BasicLayoutOperation](../../backend/src/MakoKaraGenerator.Application/BasicLayoutOperation.cs)先生成候选展示树并处理片段拆分和引用映射。布局已匹配时复用原容器。根据候选工程的[实际显示计划](../../backend/src/MakoKaraGenerator.Core/Projects/LyricDisplaySchedule.cs)确定槽位，跨片段选区也沿用各句的实际上下槽。
3. [受管 Worker](../../backend/src/MakoKaraGenerator.Backend.Hosting/WorkerProcessProxy.SlotWidths.cs)按请求一次性批量测量，用[同一套 Skia 排版](../../backend/src/MakoKaraGenerator.Rendering.Skia/SkiaSceneGeometry.SlotWidths.cs)处理包内字体、有效样式、字距、注音、内联前奏、宽度限制和单句缩放。忽略已有平移、旋转与动态效果。无需读取背景、音频或渲染 PNG。每批上限为 20,000 行、200,000 个正文及注音 UTF-16 代码单元，Worker 消息有效载荷最多 16 MiB，测量期限为 20 秒。
4. [工程会话](../../backend/src/MakoKaraGenerator.Backend.Hosting/ProjectSession.cs)在写锁外测量，重新取得写锁后核对修订和工程身份。仅当存在变化且用户套用时，布局和微调才共同写入一条历史。预演以 `wouldChange` 报告差异，`changed` 只表示实际修改。取消、测量失败、超限或过期修订均不写入部分结果。

## 4. 回归入口

- [应用层测试](../../backend/tests/MakoKaraGenerator.Application.Tests/BasicLayoutAlignmentTests.cs)覆盖双中心、60% 临界值、跨片段调度、未打轴行、重复套用、旧工程及保存重开。
- [渲染测试](../../backend/tests/MakoKaraGenerator.Rendering.Tests/SlotLineWidthTests.cs)与 [Worker 测试](../../backend/tests/MakoKaraGenerator.Backend.Hosting.Tests/WorkerSlotWidthTests.cs)对照实际播放帧和包内字体的测量结果。
- [HTTP 测试](../../backend/tests/MakoKaraGenerator.Backend.Server.Tests/SmartLayoutTransportTests.cs)覆盖预演、应用、撤销重做、批量编辑和缺少 Worker 时的行为。
- [弹窗测试](../../frontend/test/unit/quick-layout-dialog.test.tsx)与 [Electron 编排冒烟](../../frontend/scripts/orchestration-smoke.mjs)检查开关、预演失效、实际墨迹中心与恢复靠边的结果。
