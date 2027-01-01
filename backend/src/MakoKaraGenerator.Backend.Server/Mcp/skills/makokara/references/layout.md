# 读取工程、布局与样式

所有 `mako_project_read` 都使用同一组 `bindingId`、`expectedRevision`，每次指定一个 `view`。读到版本冲突后重新获取工程摘要并重读相关视图。先定位后修改，优先保留已有对象和用户设置。

接手已有工程先读 `view=overview`。`projectStyleOverrides` 是工程手动覆盖，`branches` 列出各分支布局与逐行变换数量，`applications` 列出模板目标。检查截断标记，按 `nextOffset` 翻阅非默认的 `lineTransforms`。已有偏移时不要只调槽位就假设所有行都对齐。用 `measurements` 在代表时点核对几何，按需针对单句调整。

| 任务 | 视图与检查 |
| --- | --- |
| 了解构图 | `settings` 读画布、帧率、背景、时长，`branches` 读主分支和翻译关系，`lyrics` 带 `branchId` 分页读行与词元 |
| 排查位置 | `orchestration` 看节点、容器与片段成员，`geometry` 按 `nodeId` 核对几何，`linePresentation` 和 `lineLocalTransform` 带 `branchId`、`lineId` |
| 查样式来源 | `resolvedStyle` 指定目标及对应 ID，`colors` 和 `performers` 查看配色与演唱者 |
| 查已用模板 | `applications` 找到 `applicationId`，再读 `snapshot` 和 `recipes` |

## 在保留打轴的前提下改画面

- 按唱句密度、长句宽度、主副声部和背景主体先选取几帧基准。检查主歌词与翻译、注音的相对位置。先改整体布局，再处理局部例外。
- 单行移动可查 `orchestration.setLineLocalTransform`，读已有偏移、旋转与缩放。以下是 `edits` 中的一项，示范从默认变换向上移动。实际修改时应合并原变换并换成已读取的 ID。

```json
{
  "type": "orchestration.setLineLocalTransform",
  "branchId": "<branchId>", "lineId": "<lineId>",
  "transform": { "offsetXRatio": 0, "offsetYRatio": -0.04, "rotationDegrees": 0, "scale": 1 }
}
```

- 多行拥挤时，先查 `orchestration.setLayoutSettings`、`orchestration.setNodeGeometry` 的 schema。容器负责几何、可见行数、冲突和显隐调度。入退场、逐字运动和透明度随时间变化交给效果组件或模板。
- 字体、颜色、描边等用 `styles.patch` 的 `targets` 和 `changes` 定向覆盖。需要恢复继承时查 `styles.restore`。只改当前应用中的参数可查 `presetApplications.patchRecipeOverride`，无需改写共享库。
- 读回解析后的样式与几何，再用 `mako_frame` 对比最密集的片段、段落交接与长句末端。注意透明底和实际背景下的对比度、裁切与逐字可读性。

## 修改前排查

以下 `mako_project_read` 视图都需 `bindingId` 和最新 `expectedRevision`。

- `view=style` 读 `baseline`、`local`、`staticHierarchy`。`view=resolvedStyle` 读模板与手动覆盖叠加后的静态值和逐属性来源，不包含脚本绘制。两者省略目标都读工程。分支用 `branchId`，行再加 `lineId`，字再加 `tokenId`；节点用 `nodeId`，片段用 `branchId` 和 `clipId`。也可明确传 `targetKind` 与对应的 ID。
- 模板应用或更新的 `mako_edit` 回执含 `styleDiagnostics`。`shadowed` 表示别的层实际胜出，`sameValue` 表示同值覆盖，`applied` 表示直接生效。`properties` 含模板值、实际值及来源。`nested` 只抽查下级模板；截断或核验不可用时按新修订回读目标行。需改为跟随模板时，先查 `styles.restore` 的 schema，只对本轮自己创建或用户明确同意移除的属性恢复继承。保留其他手动设置。
- `measurements` 传十进制微秒字符串 `timeUs` 获取指定时点的几何，省略时间则测量布局。按 `offset` 和 `limit` 分页，比较元素与画布的边界。`history` 查看撤销状态，`resources` 分页核对资源摘要。
- `fonts` 可按 `family` 片段筛选。再用 `mako_evaluate({bindingId,expectedRevision,kind:"font",text,family})` 检查实际文本回退和缺字。`kind=styleExpression` 则传 `source`、`expectedResult`（color 或 stops）与可选 `scenarios`，检查表达式在不同演唱者组合下的结果。
- `waveform` 返回 `waveform` 状态。可用时用 `waveformPeaks` 配合 `waveformId`、`level`、`offset`、`limit` 读每桶的最小和最大振幅，最多 256 桶。波形不能替代已打好的歌词时间。
