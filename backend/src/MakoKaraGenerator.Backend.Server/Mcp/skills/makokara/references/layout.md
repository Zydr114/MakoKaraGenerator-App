# 读取工程、布局与样式

所有 `mako_project_read` 都使用同一组 `bindingId`、`expectedRevision`，每次指定一个 `view`。读到版本冲突后重新获取工程摘要并重读相关视图。先定位后修改，优先保留已有对象和用户设置。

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
