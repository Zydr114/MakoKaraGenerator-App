# 「卡拉 OK 双行」智能布局实施计划

状态为待实施，代码基线为 `main` 的 `c092fc01`。本次仅记录方案，工程 Schema、HTTP 合同和产品版本均未变更。

## 1. 用户操作与写入范围

在「画面编排 → 快速布局 → 卡拉 OK 双行」中增加默认勾选的「智能布局」。沿用「整个来源」和「时间轴连续选区」两种范围。用户点击套用时执行一次排版，之后仍可通过画布拖动或「本句微调」编辑每一句。

| 操作 | 范围内每句的水平偏移 `OffsetXRatio` |
| --- | --- |
| 勾选智能布局并套用 | 按实测行宽和所属槽位重新计算。短句向中央收拢，达到宽度阈值的行归零 |
| 取消勾选并套用 | 全部归零，恢复上槽左对齐、下槽右对齐。无需测量行宽 |
| 手动调整后再次套用 | 按当前开关覆盖原值，手动和自动产生的偏移同等处理 |
| 修改字体、歌词或时间轴 | 保留已有偏移。需要重排时再次套用 |

**单句微调只改 X。** 保留 `OffsetYRatio`、`RotationDegrees`、`Scale` 以及其他行属性。若原本没有微调且目标 X 为零，不创建记录。归零时不能直接清除整条微调。范围外的行保持原有微调、槽位及显示时钟。

不增加偏移来源标记、保护选项或覆盖确认。不开启段尾特例，不检测段落，不移动段尾句，也不改变显示调度。其他快速布局、手动新建的双槽序列和样式库试样保持原有行为。

## 2. 槽位与水平偏移

只修改 [BasicLayoutPreset.cs](../../backend/src/MakoKaraGenerator.Application/BasicLayoutPreset.cs) 中的 `KaraokeDouble`。两种模式使用相同的基础槽位。Y 是从画布顶部量起的槽位中心高度，独立于单句已有的 Y 偏移。

| 槽位 | 锚点 | X | 原 Y | 新 Y |
| --- | --- | ---: | ---: | ---: |
| 上槽 | `LeftCenter` | 5% | 60% | **68%** |
| 下槽 | `RightCenter` | 95% | 80% | **85%** |

旧工程打开时保持已保存的几何。用户主动重新套用后才采用新坐标。预设识别须区分新旧几何，避免旧坐标被当作已套用的新布局。

### 计算方法

按套用后实际生效的样式和槽位测量每句。复用 [Skia 字形与前奏测量](../../backend/src/MakoKaraGenerator.Rendering.Skia/SkiaSceneGeometry.LeadIn.cs)，计入正文、字距、注音、内联前奏占位和宽度限制后的缩放。使用槽位局部坐标中的静态排版宽度，排除既有平移和播放中的视觉效果。分母使用同一坐标系的父参考宽度，默认预设下等于画布宽度。

令 `w` 为实测宽度与参考宽度之比。以下公式适用于左右各留 5% 的基础锚点，计算结果直接写入 [LyricLocalTransform](../../backend/src/MakoKaraGenerator.Core/Projects/LyricLocalTransform.cs)，不与原 X 累加。

```csharp
double shift = smartAlignment ? Math.Max(0, 0.39 - 0.65 * w) : 0;
double targetX = shift == 0 ? 0 : (isUpperSlot ? shift : -shift);
```

上下槽向中央移动的方向相反。行宽达到参考宽度的 60% 时，移动量连续降为零。以下示例假设上下句等宽，未额外旋转。

| 行宽占比 | 上槽 X 偏移 | 下槽 X 偏移 | 上句中心 | 下句中心 |
| ---: | ---: | ---: | ---: | ---: |
| 10% | +32.5% | −32.5% | 42.5% | 57.5% |
| 30% | +19.5% | −19.5% | 39.5% | 60.5% |
| 60% | 0% | 0% | 35% | 65% |
| 80% | 0% | 0% | 45% | 55% |

## 3. 实施步骤

### 3.1 后端一次性排版

1. 在 [BasicLayoutOperation](../../backend/src/MakoKaraGenerator.Application/BasicLayoutOperation.cs) 现有预演流程中先确定候选布局，沿用片段拆分和未选行调度校验。若已符合预设，复用原容器，继续处理水平偏移。
2. 从候选工程的 [实际显示计划](../../backend/src/MakoKaraGenerator.Core/Projects/LyricDisplaySchedule.cs) 取得行 ID 和槽位。不能按选区内的奇偶序号推断上下槽，尤其要覆盖跨片段选区。
3. 智能模式通过测量接口批量取得所需行宽，复用 Skia 排版能力，保持 Application 与具体渲染实现解耦。避免逐句调用返回 PNG 的场景测量接口。经典模式直接遍历范围内全部行归零，包括没有显示时刻的行。
4. 按稳定行 ID 合并 X 偏移到现有 `LineOverrides`，统一校验候选工程。在 [ProjectSession](../../backend/src/MakoKaraGenerator.Backend.Hosting/ProjectSession.cs) 中将布局和微调作为同一条历史提交。预演只读，失败不写入部分结果。几何和偏移均未变化时不增加修订或历史。

### 3.2 命令与前端

- 在 `orchestration.previewBasicLayout` 与 `orchestration.applyBasicLayout` 中增加可选布尔字段 `smartAlignment`。新界面对 `KaraokeDouble` 显式传入开关值，其他预设省略。建议旧请求省略字段时沿用原有微调处理方式，只有显式传入 `false` 才执行归零。
- 在 [QuickLayoutDialog.tsx](../../frontend/src/editor/orchestration/QuickLayoutDialog.tsx) 更新示意图和开关。提示用户「开启时按行宽重算水平偏移，关闭时将水平偏移归零。垂直偏移、旋转和缩放保持不变。」
- 在 [前端布局模型](../../frontend/src/editor/model/orchestration.ts) 和 [编排状态管理](../../frontend/src/editor/orchestration/orchestration-store.ts) 中让预演与应用使用相同参数。切换开关后使旧预演失效。即使已识别为双行，也允许重算或归零，避免错误提示必定新建容器或应用无变化。
- 同步更新后端命令解析、合同生成工具和 [前端协议](../../frontend/src/protocol/orchestration.ts)，按仓库规范递增并冻结 API 合同。复用现有工程字段，无需新增工程 Schema 字段、逐帧定位逻辑或 SDK 接口。

## 4. 验收与回归

- [ ] 校验上下槽坐标和锚点。打开旧工程时原布局不动，重新套用后更新。其他预设和手动槽位不变。
- [ ] 覆盖短句、长短混排、60% 临界值、超长缩放、不同字体、注音和内联前奏。相同行宽在上下槽产生方向相反的偏移。
- [ ] 带手动 X、Y、旋转和缩放的行，开启时仅重算 X，关闭时仅将 X 归零。段尾句与普通句执行相同规则。
- [ ] 覆盖整个来源、连续选区和跨片段选区。选区外的偏移和调度保持不变。重复套用不累加偏移，不产生重复容器或空历史。
- [ ] 一次撤销或重做可恢复全部布局及微调。预演、取消、测量失败和过期修订均不修改工程。保存重开、预览与导出使用相同结果。
- [ ] 实施时运行后端构建与测试、前端类型检查与单元测试、根测试和编排冒烟测试。执行 `freeze.py --write` 后运行 `freeze.py --check` 和 `validate.py`，核对合同与前端协议。
