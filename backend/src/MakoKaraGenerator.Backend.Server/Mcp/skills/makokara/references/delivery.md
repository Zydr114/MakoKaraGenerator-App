# 素材、任务与交付

先用 `mako_status` 核对用户选定的工程、修订和本轮状态。用 `mako_capabilities` 的 `summary` 查看权限和上传限制，按需查 `renderBackends`、`analysis`、`validation`、`export`。仅在用户要求时保存、下载或正式导出。审片本身不需要导出视频。

## 上传与独立编辑

每次制作写入都传 `bindingId`、`roundId`、`expectedRevision` 和唯一的 `operationId`。同一请求重试时保持参数不变。以下读取均需 `bindingId`。

1. 使用 `mako_asset_import` 导入已获准的素材。每次传 `bindingId`、`roundId`、`expectedRevision`、`operationId` 和用途 `kind`。普通素材为 `lyrics`、`audio`、`image` 或 `video`。`mkfx`（默认）、`templateArchive`、`authorResource`、`audioModel` 另需库权限。单文件不超过 64 MiB，音频模型不超过 128 MiB，同时受部署配额限制。
   - 本地文件优先。读取 `mako_status` 的 `localFiles`，通过正常文件复制把副本放入 `inboxPath`，传 `relativePath:"demo.mkfx"`。避免重名和覆盖。用户另选了专用目录且 `workspace=true` 时可直接传 `directory:"workspace",relativePath:"dist/demo.mkfx"`。只读普通文件，不能传绝对路径、链接或上级路径。两种方式均可加 `expectedSha256` 校验，省略 `fileName`、`base64` 和分块参数。导入后核对返回的摘要，只清理自己放入投递目录的副本。重试原操作会取原回执，重建文件需新操作 ID。
   - 仅当本地路径不可用而客户端能可靠编码时，使用不含目录的 `fileName` 和逐块独立编码的 `base64`。每块解码后最多 384 KiB。非末块 `final=false`，续传用返回的 `uploadId` 和字节 `offset`，每块用新操作 ID。不要在对话中复述二进制。
   - `mako_asset_read` 支持 `metadataOnly=true` 读取摘要，或从 `offset` 分块回读本授权上传的素材。
2. 导入歌词前用 `mako_lyrics_import_plan` 检查格式、编码、分支和损失。核对原打轴的保留方式。切勿把上传当作已导入。
3. 用 `mako_describe({bindingId,commandType})` 查参数。`standaloneCommandTypes` 中的命令单独交给 `mako_command` 的 `command` 字段。`lyrics.importAsset`、`audio.replaceAsset` 和 `composition.setBackgroundAsset` 引用相应用途的 `assetId`。`audio.clear` 会移除工程音频。
4. 提交后按返回的 `projectRevision` 继续。`history.undo` 和 `history.redo` 只作用于本轮中 Agent 连续产生的修改。核对 `round.undoSteps`、`round.redoSteps` 和 `round.headRevision`。若用户已编辑，停下来核对，不能自动回退用户操作。

## 分析与视频

- `mako_job_start` 指定 `kind=analysis` 发起音频分析，按需用 `mako_job_read` 的 `result` 或 `content` 读取。应用时通过 `mako_command` 提交 `audio.analysis.apply`，仅引用本次授权的 `analysisJobId`。分析完成不自动改变打轴。
- `mako_audio_models` 查看可用模型。具备库权限时，`mako_audio_model_write` 可以用 `action=register` 登记 `model`，用 `action=import` 将上传的 ONNX `assetId` 对应到 `modelId`。`action=download` 须另有 `allowNetwork`，仅用内置可下载模型的标识。不要自定义下载地址。
- 先检查设备、格式、时长和磁盘预算。配置多轨时先用 `mako_audio_plan` 检查 `audioMatrix` 及输出文件数。`mako_job_start` 的 `kind=validation` 验证工程，`kind=export` 才正式渲染。按任务传 `format`、`quality`、`videoEncoder`、`includeAudio`、`renderBackend`、`audioMatrix` 和 `verificationMode`。
- `mako_job_read` 传 `jobId`。`view=status` 查看 `job.state`、进度和 `canCancel`。诊断用 `diagnostics` 分页，导出预览用 `preview`。需要取消时用 `mako_job_cancel` 传 `bindingId`、`jobId` 和新 `operationId`，再核对终态。
- 成功后用 `view=result` 读 `report`。完整验证或导出报告可用 `view=report` 分块读取。导出文件用 `view=content`，多个文件分别指定 `report.audioMatrix.files` 清单中的 `fileName`。在用户允许的目标目录保存，避免覆盖已有文件。按 `nextOffset` 读到 `final=true`，逐块解码，核对长度和 SHA-256。不要把二进制块打印到聊天。

## 保存与歌词交付

- 用户批准后，若工程仍是最新获批修订，允许省略 `roundId` 执行保存、导出、验证及歌词导出。仍须有编辑授权且未暂停。核对 `review.state` 和实际修订。不要为交付而重开制作轮。
- 仅在 `allowSave=true` 时，通过 `mako_job_start` 的 `kind=save` 保存到用户选择的位置。不能传路径或句柄。等到成功后核对 `savedProjectRevision` 和 `isDirty`。若位置发生变化，由用户重新授权。
- `mako_lyrics_export` 先传 `action=plan`、`format` 和 `branchId`。全分支可用 `scope=document`、`format=ttml.project` 并省略分支。核对损失后用 `action=export`、`planId`、`acceptLosses` 和新操作 ID。存在用户未允许的损失时停止。通过 `mako_lyrics_export_read` 按 `exportId` 分块取回。
