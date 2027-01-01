# 与用户协作审片

## 交给用户

1. 在当前制作轮核对修订与检查结果。调用 `mako_round_publish`，给 `bindingId`、`roundId`、`operationId`、`expectedRevision`。可附 `summary` 和 `evidence` 说明变化或取样时间。无需撰写报告。不要事先调用 `mako_round_end`。
2. 成功即进入 `pending`，返回 `preview`。这是带帧计划的送审工程快照，保存 `roundId`、`projectRevision` 和 `preview.artifactId`。无需等待视频导出。告知用户可在 GUI 画面页展开「批注」，停在目标帧、框选区域、输入意见并提交。等待用户通知，避免轮询和继续写入。
3. 用户也可在 GUI「暂停接管」，用「批注当前画面」主动发起审片。看到 `paused` 或待审状态就让出写入权。草稿仅供人类编辑，不能把空的意见列表解读为同意。用户提交或完成协作后，重新核实当前状态。

## 用户说已审片后

- 先 `mako_status` 再 `mako_review_read({bindingId,roundId})`。核对 `state`、`needsReconcile`、`submittedReviewRevision`、`feedback` 与 `notes`。`pending` 时说明仍未提交。`approved` 时停止，重新打开由用户决定。`submitted` 后核对 `total`，需要翻页时固定已提交意见修订，传 `offset` 和 `limit` 取完所有批注。注意保留项与整体意见。若需对齐，等待用户在 GUI 核对版本。若仍暂停，等待用户恢复写入。
- 每条批注用 `annotationId` 关联。保留 `frameIndex`、`timeUs`、归一化区域 `x/y/width/height` 和提供的对象 ID。区域相对实际画幅，原点在左上。按 `branchId`、`lineId`、`tokenId`、`nodeId`、`clipId`、`applicationId` 或 `recipeId` 定位，不能仅按行号猜测。无帧的整体意见不强行绑定到第 0 帧。
- 含 `endFrameIndex` 的批注覆盖从 `frameIndex` 到 `endFrameIndex` 的闭区间。`timeUs`、`endTimeUs` 分别是两端帧的起始微秒。至少检查两端和区间内的代表帧，也要检查区间外的过渡。同一时刻跨轮对比须按各自的帧率换算，时间超过上一轮长度时不要假造画面。
- 对有帧批注，调用 `mako_review_frame({bindingId,roundId,artifactId,frameIndex})` 读取原快照，`artifactId` 取该轮 `preview.artifactId`。历史视频记录可用 `film.artifactId`。用 `mako_frame` 在相同 `timeUs` 对照当前工程，特别检查前后过渡、保留项和用户圈选区域。
- 用户允许继续且版本已对齐时，`mako_round_begin` 除常规字段外再带原轮 `parentRoundId` 和已提交的 `submittedReviewRevision`。新修改使用新 `roundId`。逐条调用 `mako_review_reply` 时传被批注的原轮 `roundId`、`submittedReviewRevision`、`annotationId`、`text`、`bindingId` 和新 `operationId`，可附 `evidence`。如实说明已修改、保留或无法验证的内容。复核后再送审。
