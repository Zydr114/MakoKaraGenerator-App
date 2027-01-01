# 前后端 API 执行合同

## 1.96.0 本机文件导入

支持 `mcp.localFiles` 的部署为编辑授权提供独立临时投递目录。GUI 可选传桌面原生选择器签发的单次 `importDirectoryHandleId`，仅用于本次编辑授权，不能使用工程或保存句柄。`McpGrantDto` 新增 `allowImportDirectory`，不包含句柄或用户选定路径。详见[授权行为](../docs/architecture/backend-api.md#311-gui-管理授权)。

## 1.95.0 用户处理工程切换和草稿分享请求

当部署支持 `mcp.userRequests` 时，授权摘要可含一个 `pendingRequest`。仅 GUI 可通过 `POST /api/v1/mcp/grants/{id}/respond` 接受或拒绝。工程接管会暂停写入，关闭与选择文件交给 GUI。分享草稿要求本授权有库权限，且用户指定的草稿和修订属于当前客户端。详见[行为合同 §31](../docs/architecture/backend-api.md#311-gui-管理授权)。

## 1.94.0 指定来源的联网权限

仅当 GUI 同时授权编辑、共享库与 `allowNetwork` 时才允许访问官方市场和内置音频模型源。能力标志为 `mcp.network`，默认关闭。授权不接受自定义 URL。

## 1.93.0 委托保存

工程保存权限默认关闭。支持 `mcp.save` 时，GUI 可在允许编辑的基础上单独开启 `allowSave`，使用当前工程保存位置，或传入用户选定的可写 `saveTargetHandleId`。未保存工程必须先选位置。目标不向 Agent 暴露，另存到其他位置后需重新授权。

## 1.92.0 区间批注

`ReviewNoteDto` 和对应输入增加可选 `endFrameIndex`。区间包含首末两帧，服务端按所属轮次校验 `0 ≤ frameIndex < endFrameIndex < frameCount`。省略末帧或输入为 null 时沿用单帧或无时间的意见。旧记录无需迁移。

## 1.91.0 本机固定端口与画面批注

GUI 通过 `POST /api/v1/mcp/grants` 的可选 `port` 指定本机监听端口。初始为 27643，允许 1024–65535。成功后使用实际返回的 `endpoint`。授权状态返回 `port` 和各授权可选的 `activeRoundId`。端口冲突时需明确改选。

`POST /api/v1/project-sessions/{id}/collaboration` 增加 `start`。新轮的 `preview` 固定工程输入，不依赖视频导出。通过 `GET /api/v1/project-sessions/{id}/collaboration/previews/{artifactId}/frames/{frameIndex}` 按需取得 PNG。旧 `film` 仍支持原有读取。批注可额外绑定词元、节点或片段，见[行为 §32](../docs/architecture/backend-api.md#32-工程审片)。

## 1.90.0 本机免令牌连接、模板库授权与工程审片

创建授权可选 `local` 与 `allowLibrary`，均默认 false。仅显式开启 `local` 时，授权摘要包含 `endpoint`，创建回执的 `token` 为 `""`，Agent 省略 Authorization。每个后端实例仅允许一个免令牌授权，任何能访问该本机端点的进程都可能使用此授权。已有 Bearer 模式保持可用。模板库与效果包权限要求同时启用 `allowEdit`。GUI 的 HTTP 身份验证保持不变。

`GET /api/v1/project-sessions/{id}/collaboration` 读取审片轮次，向同一路径 POST `ReviewChangeRequest` 保存整份草稿或对已保存版本作出决定，均返回 200 `CollaborationResponse`。读取成片使用 `GET /api/v1/project-sessions/{id}/collaboration/media/{artifactId}`，支持 MP4、WebM 和单段 Range。状态、版本检查和批注约束见[行为 §32](../docs/architecture/backend-api.md#32-工程审片)。

## 1.89.0 暂停 Agent 写入与标识编辑来源

`POST /api/v1/mcp/grants/{id}/pause` 使用 GUI 客户端认证，不接受查询参数。正文必须包含布尔值 `paused` 和操作回执 `metadata`。设置为 true 暂停当前授权的写入，false 恢复。成功返回 200 和更新后的 `McpStatusResponse`。目标不存在、失效或不属于此客户端返回 404，只读授权返回 403。此操作不改变绑定、读取权限或到期时间。

授权摘要 `McpGrantDto` 增加必填布尔值 `paused` 和可选的 `lastEditRevision`。只有此授权成功改动工程时才更新后者，值为该次提交后的十进制修订字符串。没有改动时省略字段。以当前工程修订和授权摘要中的修订精确匹配判断最近一次编辑的来源。

## 1.88.0 本机 MCP 授权

能力 `mcp.grants` 增加三个供 GUI 使用的授权管理接口。它们均要求已有客户端的 Bearer 与 `X-Mako-Client-Id`，不接受查询参数。独立的 `/mcp` 端点使用 Agent 专用的 Bearer 和 MCP 协议。两类凭证不可互换。

- `GET /api/v1/mcp/status` 返回当前客户端的 `grants` 数组。每条提供 `grantId`、`projectSessionId`、`allowEdit`、`attached`、`expiresAtUtc` 和 `checkpointCount`。摘要内外均不得包含凭证。
- `POST /api/v1/mcp/grants` 要求已有工程的 `projectSessionId`、显式布尔 `allowEdit` 和操作回执 `metadata`。成功返回 201，包含 `grant`、`endpoint` 和私密 `token`。创建授权不代表 Agent 已连接。只读工程申请写授权返回 403，同一工程重复申请有效写授权返回 409。
- `DELETE /api/v1/mcp/grants/{id}` 不带正文，幂等撤销本客户端授权并返回 200 和更新后的 `McpStatusResponse`。

授权管理不改变工程或模板库的持久化格式。产品、HTTP 协议和工程 Schema 版本保持不变。

## 1.87.0 歌词分支创建

`lyrics.addBranch` 需要 `name`、非主 `role`、`timingMode` 和 `animationPolicy`（`Karaoke` 或 `Static`），`language` 可省略或为 null。分支与显示程序一次提交、一次撤销，返回 `branchResult.selectedBranchId`。导入和追加的 `destination.kind=configuredBranch` 接收相同字段，行与配置一并提交，返回原有 `importResult`。旧目标和翻译命令行为不变。工程 Schema 仍为 43。

## 1.86.0 时间帧几何测量

能力 `orchestration.measurements.time-geometry-v1` 允许已提交工程请求 `mode=time`、`geometryOnly=true`。此时 `samplingProfile=time-geometry-v1`，`png` 和 `pngSha256` 必须同时显式为 null，几何仍为画布坐标。布局参考和编辑候选不支持此选项。省略或传 false 保持同帧 PNG 行为。HTTP 协议版本、产品版本和工程 Schema 保持不变。

响应预算仍为 2 MiB。图片导致的超限返回 413 和 `SceneMeasurementImageBudgetExceeded`，可缩小布局参考图后重试。定义或几何等超限继续返回 `SceneMeasurementBudgetExceeded`。

## 歌词 Token 混排

合同 **1.84.0** 将 `typography.fontFamilyName` 与 `typography.fontSizePx` 加入 Token 目标的 `styles.patch`、`styles.restore` 和元素模板。字号为有限正数，单位为画布像素。元素可用 41 个持久属性，含颜色表达式共 46 条写入路径。工程 Schema 升至 43，仅接受当前版本，旧工程不自动迁移。歌词与模板库分别保持 22 和 11。SDK 声明仅参与渲染，不写回工程。

## 视频导出预设与编码选项

合同 **1.83.0** 在原有 MP4/H.264 和 MOV/ProRes 4444 基础上增加 MP4/HEVC、WebM/VP9、透明 WebM/VP9 和 MOV/Animation。客户端按 `formatCapabilities` 选择设备支持的组合。任务可通过 `encodingOptions` 覆盖质量值或目标视频码率、编码速度和音频码率，选项保存在任务输入，工程 Schema 保持 42。详见[导出行为](../docs/architecture/backend-api.md#export-formats)。

## 工程色板

合同 **1.82.0**（产品 **0.127.0**，HTTP 协议 **1**）新增只读 `GET /api/v1/project-sessions/{id}/colors?expectedRevision=R`。一次读取跨目标静态 RGBA 与首个来源，能力名为 `project-sessions.colors.read`。工程 Schema 仍为 **42**。详见[色板读取规则](../docs/architecture/backend-api.md#工程静态色板1820)。

## 文本块模板和行内外观

合同 **1.81.0** 对应工程 Schema **42**、歌词 Schema **22**。工程仅接受当前版本。`orchestration.setTextBlocks` 新建时可用 `initialPreset` 同步绑定内置模板。编排读模型返回 `textBlockPresetStyles`、文本节点的 `textBlockBaseStyle` 以及堆叠组按需返回的 `newTextBlockPresetStyles`。`textBlock.style` 与通用节点手动样式共用存储，块、行和片段支持阴影与辉光分量、表达式及工程包材质。模板更换、参数和生效来源沿用节点接口。详见[文本块样式继承和编辑](../docs/architecture/backend-api.md#song-text-stack)。

## 歌曲信息、独立文本块与堆叠组

合同 **1.80.0** 对应工程 Schema **41**、歌词 Schema **22**。仅支持当前格式，不导入 v40。画面编排新增 `songFields`、`textBlockTimingDefaults`、节点文本块与解析时段、堆叠布局。`orchestration.setTextBlocks` 原子写入歌曲字段和指定文本块。`orchestration.setStack` 设置或清除堆叠组布局。`orchestration.createNode` 可创建 `stack`。详见[读写规则、静态外观与时间边界](../docs/architecture/backend-api.md#song-text-stack)。


## 轮换布局自动分段与段尾保留

合同 **1.79.0** 对应工程 Schema **40**，歌词 Schema **22**。编排读模型新增必返可空的 `program.paragraphs`。使用 `orchestration.setParagraphs` 按来源设置停唱阈值和段首提前量，传 `paragraphs: null` 关闭自动分段。新显示程序默认停唱满 8 秒分段，段首提前量为 0。

新套用的卡拉 OK 双行默认使用 `UntilSlotReplacement`。同槽新句出现时替换唱完的旧句。段尾一起隐藏，间奏后由首槽重新开始。详见[属性与调度规则](../docs/architecture/backend-api.md#g21b-orchestration-properties-0910)。

## 卡拉 OK 双行智能布局

合同 **1.78.0** 给 `orchestration.previewBasicLayout` 和 `orchestration.applyBasicLayout` 增加可选布尔字段 `smartAlignment`。仅 `KaraokeDouble` 接受该字段。传 `true` 时，短句按实测宽度分别对齐画布的 35% 和 65%，行宽达到 60% 后沿用两端锚点。传 `false` 将范围内的水平偏移归零。省略字段保留原偏移，显式 `null` 无效。

两条命令的 `basicLayoutResult.wouldChange` 表示候选布局或偏移是否会变化。`changed` 仅在实际应用变化后为真。预演不写历史，应用时几何和偏移共同撤销。详见[快速布局行为合同](../docs/architecture/backend-api.md#g18-basic-layout)。

## 工程快门与单次导出

合同 **1.77.0** 引入了工程 Schema **39** 的运动模糊设置。工程默认关闭运动模糊，快门角度 180 度，均匀采样 8 次。创建工程可在 `composition.motionBlur` 提供完整设置，读取 `GET /api/v1/project-sessions/{id}/settings` 总能得到 `motionBlur`。

使用 `composition.setMotionBlur` 整组更新并支持撤销。即使关闭也要提交完整对象，例如 `{"enabled":false,"shutterAngle":180,"sampleCount":8,"samplePattern":"Uniform"}`。角度范围为 0 至 360 度，子样本数为 1 至 16 的整数，仅支持 `Uniform`。未知字段、缺项及越界均拒绝。

预览继承工程设置。`POST /api/v1/project-sessions/{id}/export-jobs` 的 `motionBlur` 省略或为 `null` 时继承工程，提供完整对象时仅覆盖此次导出。任务的 `exportInput.motionBlur` 记录实际参数，旧任务可能缺失。覆盖设置参与任务来源摘要，不修改工程修订、保存状态或撤销历史。

## 演唱者与样式表达式

合同 **1.74.0**（产品 **0.126.0**，HTTP 协议 **1**）支持两态各 4 层描边材质焦点，并覆盖工程 Schema v38 的演唱者和样式表达式。

- 用 `GET /api/v1/project-sessions/{id}/performers?expectedRevision=…` 读取有序演唱者表。请求修订是十进制字符串。响应的 `revision` 是 JSON Int64 number。工程摘要提供 `performerCount`。
- `performers.add`、`performers.update`、`performers.reorder`、`performers.remove` 编辑演唱者表。`lyrics.setPerformers` 对分支、行和词元批量标注。读模型省略 `performerIds` 表示继承，空数组表示显式无演唱者，非空数组保留标注顺序。
- `style` 读回原始表达式。材质支持 `kind: "expression"`，渐变可用 `stopsExpression`，阴影、辉光和扫字高亮可用 `colorExpression`。`styles.patch` 和 `styles.restore` 支持 54 条路径。模板和解析来源使用 49 个持久属性。
- `resolved-style` 返回保留原始表达式的有效定义 `definition`、按上下文求值的 `style`、属性级 `evaluationDiagnostics`、`hasExpressions` 和有序的 `effectivePerformers`。已移除演唱者的身份可保留在原始标注中，解析时会过滤。
- 求值失败时读取返回 200，每条诊断给出 `propertyPath`、`code` 和 `message`。无错误时数组为空。含表达式的样式写入会检查受影响的实际行和词元，产生新错误时返回 422。
- `POST /api/v1/style-expressions/evaluate` 根据 `expectedResult` 求值颜色或色标，并返回源码诊断和各情境结果。工坊 PNG 与 GPU 连续试样可传 `simulatedPerformers`。
- 模板归档版本不受支持时，预检返回 422、`code: "commandRejected"`、`field: "schemaVersion"` 与 `failureCode: "TemplateVersionMismatch"`。

[完整行为](../docs/architecture/backend-api.md#30-演唱者和样式表达式合同1710) · [调用顺序](frontend-workflows.md#42-标注演唱者并求值样式表达式) · [正反例](examples.json)

## 多音轨批量导出

合同 **1.68.0**（产品 **0.122.0**，HTTP 协议 **1**）扩展现有导出任务。读取 `GET /api/v1/export-capabilities` 的 `audioMatrixAvailable`、`rubberBandAvailable` 和可选 `audioMatrixMessage`。

- `POST /api/v1/audio-export-plan` 以 `AudioMatrixDto` 计算去重后的配方、分离阶段、变调依赖、编码次数与视频数。计划阶段无媒体处理。合同 **1.75.0** 起，原唱（`original`）直接使用完整混音，非零半音的 `stemShifts` 只增加对应的 `mix` 变调，不要求分离模型。其他配方按需增加分离阶段。
- `GET /api/v1/audio-models` 返回此宿主已知的模型与本地可用状态。使用 `POST /api/v1/audio-models/{id}/download` 获取目录中的模型，或以 `application/octet-stream` 调用 `POST /api/v1/audio-models/{id}/content` 导入已登记模型。自定义文件先通过 `POST /api/v1/audio-models` 登记参数和 SHA-256。模型路由与计划路由使用常规访问认证。
- 导出请求含 `audioMatrix` 时须开启 `includeAudio` 并具有授权音源。配方取 `original`、`backing`、`instrumental`、`guide`，半音为整数 −12 至 +12。和声增益默认 0 dB，导唱默认 −18 dB，各以 −60 dB 表示静音。已接受任务的 `exportInput.audioMatrix` 固定矩阵。单文件模式可用 `defaultTrack` 指定选中的默认轨，`tracks` 顺序决定封装顺序。
- 任务进度可包含 `phaseCompletedUnits` 与 `phaseTotalUnits`。成片报告的 `audioMatrix` 返回实际配方、削波保护增益、执行计划及各输出文件身份。 `multitrack` 产出 MP4、MOV 或 WebM，`separateFiles` 发布独立视频。报告以 `fileSet: "files-v1"` 标识本次文件集，并列出逐文件名称、长度与 SHA-256。文件集的报告大小是各视频长度之和，报告 SHA-256 基于按清单顺序排列的 UTF-8 记录，每行由文件名、十进制长度、SHA-256 以制表符连接，记录以 LF 连接。通过 `GET/HEAD /api/v1/jobs/{id}/export-files/{fileName}` 认证读取各视频，支持 Range 和 ETag。

[完整字段](openapi.json) · [使用顺序](frontend-workflows.md#62-多音轨批量导出)

## 最近工程和存储信息

合同 **1.64.0**（2026-12-06，产品 **0.121.0**，HTTP 协议 **1**）增加 `recent-projects` 能力。

- `GET /api/v1/recent-projects` 返回按最近打开或保存时间倒序排列的条目。每条包含稳定的 `entryId`、显示路径和当前格式兼容性。
- `POST /api/v1/recent-projects/{entryId}/open-grant` 返回 `201` 和工程路径句柄。JSON 请求可省略 `access` 以使用 `readWrite`，也可指定 `read`。提供 `metadata` 时使用请求回执。通过 `open-jobs` 提交句柄以打开工程。
- `DELETE /api/v1/recent-projects/{entryId}` 移除单条记录，`DELETE /api/v1/recent-projects` 清空记录。两者返回更新后的列表，操作范围仅限最近记录。
- 工程摘要可返回 `schemaVersion`、`storageKind`（`archive` 或 `directory`）和 `displayPath`。

## Schema v36 内联前奏

合同 **1.63.0**（2026-12-05，产品 **0.121.0**，HTTP 协议 **1**）冻结 Schema v36 的显示程序前奏。编排接口数量见 [当前清单](api-index.md)。

- `GET /api/v1/project-sessions/{id}/orchestration?expectedRevision=…` 返回精确修订下的编排节点、程序和前奏。程序总是包含可空的 `leadInStyle`、`leadInGeneration`，每条前奏总是包含可空的 `styleOverride`。编排节点仅投影节点身份、父级、几何和布局。
- `orchestration.setProgramLeadInStyle` 以 `branchId` 和完整 `style` 更新分支程序。样式包含 `placement`、`retention`、`shape`、`animation`、`appearance`、`effects`。默认是行首 `VolumeBars`。上方圆点、上方星形和行首文字倒数有完整对象示例。样式中的 `svgXml` 与 `custom` 必填，分别仅在 `CustomSvg` 图形和 `Custom` 外观下有值，其他分支均为 `null`。
- `orchestration.createLeadIn` 和 `orchestration.updateLeadIn` 都要提供 `branchId/leadInId/name/targetLineId/durationUs/enabled/styleOverride`。名称可以为 `null`。时长使用正 Int64 微秒字符串。`styleOverride: null` 继承程序样式，对象整体覆写。生成分析和应用以程序样式计算候选，实际修改一条自动前奏会将来源变为 `Manual`。
- `orchestration.setLeadInGeneration` 保存配置或用 `settings: null` 清除。`previewLeadInGeneration` 用完整设置返回候选及原因，并保留工程修订和历史。`applyLeadInGeneration` 同时提交设置与明确的 `selectedLineIds`。`deleteLeadInAndExclude` 删除前奏并把目标行加入 `excludedLineIds`。
- 生成反馈读取 `leadInGenerationResult`，清除设置时其中省略 `settings`。样式设置、单条编辑和删除读 `leadInResult`，其中 `operation`、`branchId`、`changed` 总是返回，单条操作还返回 `leadInId`。实际变化产生一次历史记录和新修订，no-op 保留 redo。
- 完整命令意图限 64 KiB，包含 `CustomSvg` 样式时限 256 KiB。静态 SVG 源码另限 64 KiB UTF-8，由服务检查 XML 和静态资源引用。`deleteLeadIn` 及空覆写的创建/修改限 16 KiB。同帧测量的 `kind` 为 `container`、`slot`、`line` 或 `ruby`。
- Schema v36 清理了九种旧倒计时容器、标记和附着命令。当前命令与能力以冻结 OpenAPI 和 `GET /api/v1/capabilities` 为准。

[完整字段](openapi.json) · [正反例](examples.json) · [调用顺序](frontend-workflows.md#41-制作与批量生成前奏)

## 历史合同记录

合同 **1.60.0**（2026-11-22，产品 **0.116.1**）：同步清理 12 条已下线历史路由（5 条无版本兼容别名、5 条 `/api/v1/recovery-jobs*` 路由、`POST /api/v1/project-sessions/{id}/edit-previews` 与 `POST /api/v1/project-sessions/{id}/resources/package-asset`）及已清退的独立 `project-image-*` 来源 profile（`project-image-preview-v1`、`project-image-validation-v1`、`project-image-export-v1`），冻结产物统一收口至 `backend/web/` 单一真值源，校验器直接针对当前 `1.60.0` 契约执行严格 OpenAPI 3.1 / `$ref` / JSON Schema 2020-12 / 全量正反例 / manifest SHA-256 门禁，不再保留历史版本回滚门禁。

合同 **1.59.0**（2026-11-22，产品 **0.116.1**）：新增九条歌词打轴与非破坏性结构编辑原子命令（`lyrics.strikeBeat`、`lyrics.closeBeat`、`lyrics.togglePhraseEndHint`、`lyrics.splitLine`、`lyrics.mergeLines`、`lyrics.setRubySegments`、`lyrics.applyTextDiff`、`lyrics.clearLineTiming`、`lyrics.clearBranchTiming`，共 106 条具名命令），并在 `ProjectLyricTokenDto` 增加可选 `phraseEndHint`（未覆写时省略）、在 `LyricTimingCommandResultDto` 增加可选 `closeGuardApplied`。

产品 **0.116.1** 在携带原生媒体探针的 Windows x64 部署中启用现有媒体特征轨，合同保持 **1.58.0**；协议、路由、字段和例子不变。详见[宿主媒体特征轨](../docs/architecture/backend-api.md#sdk2-m10-media-features)。

历史 **1.58.0 按匹配 metadata 冻结**，更新于2026-11-20；产品 **0.116.0**，HTTP `protocolVersion:"1"`。1.58.0 新增只读列表接口 `GET /api/v1/gpu-preview-streams`（`GpuPreviewStreamListResponse`）与 `GpuPreviewStreamState` 可选布尔字段 `quarantined`（未隔离时省略，隔离时为 `true`），用于“结果未知”和配额冲突后的权威状态核对；隔离配额继续严格保留至进程退出，详见[行为§25](../docs/architecture/backend-api.md#gpu-stream-recovery-1580)。1.57.0 放开桌面端连续预览流 `api` 为 `"vulkan" | "cpu"` 并在 `GpuPreviewStreamState` 中新增必需字段 `transport: "dma-buf" | "shm"`（严守 `MAKO_PREVIEW_TRANSPORT` 显式语义与零静默降级，详见下段）。1.56.0 增加注音字号比例与正文距离的继承样式并改善连续注音间距，详见下段。1.54.0 新增前奏提示组图形／自定义静态内联 SVG 与闪烁渐进擦除动画配置命令 `orchestration.setCountdownPresentation`、`countdownSequence` 内容投影扩展（`shape`/`animation`），并在 `orchestration.setLeadInAttachment` 新增 `CueTargetAboveStart` 附着模式，同时保留 `1.53.0` 的 M14 SDK v1 移除收敛、`1.52.1` 失效预设筛选与布局参考测量修复、`1.52.0` 源材质失败诊断与默认256张场景表面上限、`1.51.1`、`1.51.0` 兜底诊断与 `1.50.0` 两态样式。1.53.0 完成 M14 SDK v1 移除与版本收敛：仅准入 SDK v2 效果包，`AuthorSourceInspectionResponse` 将 `packageVersion.enum` 收窄为 `[3]`、`shaderProfile.enum` 收窄为 `["skia-ganesh-3.119.4-v2"]`，HTTP 路由与请求 DTO 结构不变，见下段。1.52.1只改失效预设的运行筛选行为，HTTP形状与fixture保持1.52.0，见下段。1.52.0 新增真实源材质失败的可选安全诊断，并调整默认场景表面数预算（见下段）。1.51.1 只改行为、不改形状（M13 收口勘误，见下段）。1.51.0 只增加字段：导出与同帧测量在图效果或材质缺背景时照预览兜底、不再失败，并在结果中列出去重的兜底诊断（见下段）。1.50.0 是不兼容的样式形状改版（P3 两态样式，见下段），1.49.x 客户端须随本合同更新样式相关的请求与解析；协议号不变，以合同版本区分。1.49.2 只改行为、不改形状：不透明预览缺背景媒体时不再整帧失败，改为旁路／兜底并给出 `BackgroundMediaUnavailable` 诊断，见[行为§20.3](../docs/architecture/backend-api.md)；0.112.41～0.112.72 的其余改动是渲染、宿主与GPU流私有协议的内部改动（0.112.69～0.112.72 为渲染层结构整理），公共HTTP不变。1.49.1 起：模板工坊与作者草稿试样接入宿主背景分析，各来源的straight预览固定为透明无媒体输入，分析失败按退避重试，见[行为§28.6](../docs/architecture/backend-api.md#sdk2-m10-media-features)。1.49.0 新增作者草稿整份替换包内图片与字体：保存 package-files 可选 `replacedFiles` 与 `baseSourceRevision`，新增只读 `POST /api/v1/drafts/{id}/package-file-replacement-inspection`，见[行为§21](../docs/architecture/backend-api.md#author-package-replacement)。1.48.0 按帧检查投影见[行为§29](../docs/architecture/backend-api.md#preview-frame-inspection)；1.46.0 起的owner草稿源码检查与完整配置采用保持，见[行为§21](../docs/architecture/backend-api.md#backend-author-p4)；图绑定、Base材质与组消费者见[行为§27](../docs/architecture/backend-api.md#sdk2-m09-svg-warp)。合同为115路径／128方法／679 schemas，4023个合成例（2890反例）。实际参与运行的SDK2效果仍要求GPU，CPU以 `commandNotSupported/PackageBackendUnsupported` 拒绝。合同、匹配发布、fresh HTTP、浏览器和导出分别登记；性能门槛暂不作为本轮验收标准。

1.57.0 的桌面连续预览多设备与传输协商：保留 `/api/v1/gpu-preview-streams` 路由，`GpuPreviewStreamCreateRequest.api` 与 `GpuPreviewStreamState.api` 扩展为 `["vulkan","cpu"]`，`GpuPreviewStreamState` 新增必需字段 `transport`（`["dma-buf","shm"]`）。Linux 下未设置 `MAKO_PREVIEW_TRANSPORT` 时 `vulkan` 默认 `dma-buf`、`cpu` 默认 `shm`；显式 `MAKO_PREVIEW_TRANSPORT=shm` 时双设备均走 `shm`；显式 `MAKO_PREVIEW_TRANSPORT=dma-buf` 叠加 `api:"cpu"` 直接以 `commandNotSupported/PreviewTransportUnsupported` 拒绝，绝不静默降级。`vulkan` 沿用预热备用池，`cpu` 按需启动轻量 Worker 且共享单主机 2 流配额；浏览器静态预览与 500ms 节奏保持不变。详见[行为合同](../docs/architecture/backend-api.md#preview-transport-01160)。

1.56.0 的注音布局：完整样式增加必需 `ruby` 对象，含可空 `relativeScale`（有限正数）与 `gapPx`（有限非负数），上限均为 float 最大值；静态样式路径共45项，元素可用35项，文字标记仍为34项且不包含 Ruby。工程／来源／行／元素的 `styles.patch` 显式 null 使用歌词注音原值，`styles.restore` 删除本层覆盖、恢复继承。模板定义与预设也支持这两项；外观继承正文，歌词注音存储值不变。自动间距按连续注音自然接缝避让并共享预览和导出布局；受共享字簇及不支持的坐标映射限制。工程／歌词／模板格式为32／20／10，旧格式受严格保护且不自动迁移，旧个人模板目录保留。详见[行为合同](../docs/architecture/backend-api.md#ruby-style-01150)。

历史 1.54.0 的前奏提示展示增强（该模型于 Schema v36 退役）：新增第九十七种工程命令 `orchestration.setCountdownPresentation`（`containerId/shape?/animation?`，命令 JSON 放宽至 128KiB，要求 `shape` 与 `animation` 至少一项非 `null`）；新增 `CountdownShapeSpecDto`/`Input`（`kind`: `Text|Circle|SteppedBars|Capsule|Diamond|Star|CustomSvg`，`barMinHeightRatio`: `0.15..1`，`svgXml` 仅 `CustomSvg` 可且必须非空白并限 64KiB UTF-8 静态安全内联 SVG XML，`svgColorMode`: `SilhouetteStyle|OriginalColor`）与 `CountdownAnimationSpecDto`/`Input`（`mode`: `DiscreteSteps|BlinkThenWipeFill|BlinkThenErase`，`blinkRatio`: `0..0.85`，`blinkCount`: `0..16` 且非 `DiscreteSteps` 并开启 `blinkRatio > 0` 时至少 1 次，`featherRatio`: `0..0.5`）；`ProjectOrchestrationContentDto` 为倒计时容器投影可选 `shape` 与 `animation`；`orchestration.setLeadInAttachment` 的 `mode` 枚举扩展 `CueTargetAboveStart`（保持 `ProjectOrchestrationContentDto.attachmentMode` 对历史读模型字符串值的兼容），并在渲染侧支持容器内局部安全区自动退让与双锚点避让注音。详情见[行为§13.19](../docs/architecture/backend-api.md#1319-前奏生成mark与附着合同1240)。

1.53.0 的 M14 SDK v1 移除：`0.113.0` 彻底移除后端遗留 SDK v1 运行、编译与作者分派路径及残余 `IsV2` 桥接，仅准入 SDK v2 效果包（`packageVersion=3`、`shaderProfile="skia-ganesh-3.119.4-v2"`）。`AuthorSourceInspectionResponse` 的 `packageVersion` 枚举收窄为 `[3]`、`shaderProfile` 枚举收窄为 `["skia-ganesh-3.119.4-v2"]`，历史上视为合法的 `author-metadata-inspection-response-v1` 在 `1.53.0` 起转为反例并追加 `packageVersion=2` 与 `shaderProfile="skia-raster-3.119.4-v1"` 负例，同时通过还原门禁保持 `1.46.0`～`1.52.1` 历史语料校验不破坏。

1.52.1 的失效预设应用：删除已保存应用的顶层目标（对应具体clip缺失也算该条失效）后，记录完整保留原enabled、应用／配方／实例身份、种子、模板定义与包资源，读模型仍返回 `targetValid:false`。运行跳过整条应用，不投影其实例、不准备或编译其材质、不查询其媒体依赖；`ProjectValidator` 的领域工程检查给出明确warning，测量、预览与导出继续。撤销删除并恢复相同ID目标后按原启停状态和身份恢复运行；界面提示跳过原因与恢复／移除选项。持久 `SourceMaterialCatalog`、fingerprint和codec仍检查完整闭包，不把运行筛选当作删除源数据。该规则只适用于缺失顶层目标；目标有效但内部binding／subscription失效、直接effect和损坏package等仍按原规则拒绝，新apply／update仍完整验证。路由、DTO、schema与3930个形状例保持，详见[行为§13.4](../docs/architecture/backend-api.md#g15-preset-applications)。

同一0.112.90候选的布局参考测量修复：代表行严格匹配本次布局试样身份后，改用同一不可变试样快照的样式解析器；此前在原工程中查找临时代表行，会因歌词行失效而拒绝，且不含失效预设的工程也能触发。同一源快照复用同一布局试样，普通未知行继续拒绝。HTTP形状与layout-reference-v1保持，详见[行为§13.21](../docs/architecture/backend-api.md)。

1.52.0 的真实源材质导出失败：此前非脚本的源材质执行失败会丢掉安全的完整来源，无法从失败报告判断是哪一个源材质部位。现在以独立 `originKind:"sourceMaterialFailure"`／`severity:"error"` 诊断停止导出，`sourceMaterialFailure` 载荷包含真实 `owner`（path／region／slot／sourceMaterial 的 packageId、revision、exportId／parametersJson）、`stage`、规范十进制Int64字符串 `timeUs` 与稳定 `code`；没有脚本实例、编译代次或运行时occurrence，也不传异常文本或堆栈。实际 `ImageSurfaceBudgetExceeded` 可附 `budget`：currentSurfaces／additionalSurfaces／maximumSurfaces 为整数，currentBytes／additionalBytes／maximumBytes 为规范十进制Int64字符串。单条完整结构最多64KiB，不截断来源；Host按本次固定工程核对来源、参数、包与时刻，登记失败报告并沿既有导出诊断分页读取。新字段可省略，既有登记报告无需补字段；runtime／compileSource／背景兜底的既有语义保持。默认场景表面数上限从64改为256，512MiB字节上限不变；真实成员判空与安全的中间产物及时释放减少表面占用，关闭像素检查不额外同步读回，见[行为补充](../docs/architecture/backend-api.md)。新增4个必要形状例，其余复用既有语料。

1.51.1 的两项行为勘误：①`PUT …/input` 同时切换 alphaMode 时，媒体输入按切换后的模式固定（切到 straight 即固定为 NoMedia），此前沿用旧会话模式，opaque→straight 后依赖媒体的包预览失败，见[行为§28.6](../docs/architecture/backend-api.md#sdk2-m10-media-features)；②模板工坊与作者草稿试样按配方与绑定次序分配固定实例身份，配方未给 `fixedSeed` 时用固定试样种子，同一草稿／模板反复刷新时随机取值不变，此前每次捕获重新抽取，见[行为§23](../docs/architecture/backend-api.md#unified-runtime-input-01020)。路由、DTO、schema与例子沿用1.51.0；0.112.87～0.112.88 之外的改动不涉及公共HTTP。

1.51.0 的导出与测量兜底：此前导出与同帧测量遇到任何图效果／材质诊断即失败，缺背景的工程在这两条路径上不出片。现在与预览同样兜底继续，见[行为§11.3、§13.21](../docs/architecture/backend-api.md)。

- **何时兜底：** 透明输出没有背景，code 为 `TransparentBackgroundDependency`；不透明输出没有可用背景媒体（未设置、文件丢失或该时刻无帧），code 为 `BackgroundMediaUnavailable`。声明必需 `BackgroundMedia` 输入的图效果旁路为原样、材质退回包内兜底外观；可选输入以工程底色代替且没有诊断。
- **导出报告（`GET …/export-result`）：** 新登记的报告总带三项新字段；0.112.86 之前登记的报告按原字节返回、没有这三项，按空／0／false 理解（schema 为三项同有同无）。`fallbackDiagnostics` 为去重后的兜底诊断，按首次出现排序，最多128项、省略null的JSON不超过96KiB；每项 `originKind` 为 `imageEffect`／`material`、severity 为 `warning`，payload 同预览诊断，登记原样报告中空槽位与 location／occurrence 显式为null（`BackendFallbackDiagnosticRaw`）。`fallbackFrameCount` 为有兜底的帧数（≤expectedFrames）。`fallbackDiagnosticsTruncated` 表示因条数、字节或完整报告预算丢掉了部分诊断；兜底不会让导出失败。兜底诊断不进 `warnings` 与 `diagnostics`，`export-diagnostics` 分页不读取它们。
- **job 结果：** `exportResult.fallbackDiagnosticCount`（0..128）为报告中兜底诊断的条数，客户端可据此决定是否读报告并提示用户补背景。
- **测量：** `measurement.fallbackDiagnostics` 始终出现，为本帧去重后的兜底诊断（`BackendFallbackDiagnostic`，省略null）；超过预算时测量以 `SceneMeasurementBudgetExceeded` 失败，不截断。
- **预览：** 诊断映射与导出、测量共用，`TransparentBackgroundDependency` 的message改为写明原因，code与payload不变。
- **不变：** 没有这类依赖的工程三项为空／0／false，像素与导出字节不变；静态渲染会话仍把任何图／材质诊断当失败。
- **例子：** 1.50.0 的导出报告、job 结果与测量例子补上空值字段（还原后逐字节等于1.50.0例子集）；新增49例 `export-fallback-` 前缀合成例（33反例）。

1.50.0 的两态样式：样式由单态改为未唱（unsung）／已唱（sung）两态加扫字样式（wipe），见[行为§6.11](../docs/architecture/backend-api.md)。

- **属性路径：** `styles.patch`／`styles.restore`、模板 `properties`、解析来源 `sources` 与文字标记外观共用43项路径（`StylePropertyPath`）：typography七项；`unsung.fill`／`sung.fill`；`unsung.strokes`／`sung.strokes`；`unsung.shadow`、`sung.shadow` 及各五叶；`unsung.glow`、`sung.glow` 及各四叶；`wipe.featherRatio`；`wipe.highlight` 及四叶（color／widthRatio／opacity／blend）；verticalCenterRatio／horizontalAlignment／opacity／scale。patch／restore 最多43项，五个父项（两态阴影、两态辉光、高亮）不能与其叶同批。旧路径 `unsungFill.material`、`sungFill.material`、`stroke*`、`shadow*`、`glow*` 一律400。
- **跟随项：** 已唱的 strokes／shadow／glow 为 `{"kind":"follow"}`（不带value）或 `{"kind":"set","value":…}`（必须带value；strokes为数组，空数组即关闭；shadow／glow 为对象或null关闭）。canonical 样式中 `sung` 三项必有其一。
- **描边：** `StyleStrokeDto` 去掉 `position`，为 material／widthPx／join；每态0..4层，由内到外；写入只接受 solid／gradient，读取中的 package 材质只在第0层。
- **扫字：** `wipe` 为 featherRatio（0..2）与可空 highlight（color、widthRatio (0,2]、opacity 0..1、blend：normal／screen／add）；元素可写，文字标记不可写。
- **渐变：** `coordinateSpace` 只剩 canvas／line／glyph，删去 progress。
- **模板与前奏：** 模板、完整模板、预设快照的 `properties` 改为路径字符串数组（不重复、≤43，元素模板与组合模板按既有类型排除排版与布局项）；模板样式与完整模板外观同为两态。倒计时外观为 typography／pending／elapsed／opacity；文字标记外观与 `setMarkAppearance` 使用34项（不含wipe与布局项）。
- **诊断：** 材质诊断 source owner 的 `slot` 为0..3（3为已唱描边）。
- **例子：** 1.49.2 旧形状例子迁移到新形状，48例因主体删除而退役，原文存档于工具目录 `style_v2_legacy_cases.json`，校验时还原并审计；新增313例 `style-v2-` 前缀合成例（151反例）。

1.49.2 的缺背景媒体：此前不透明输出的工程缺背景媒体时，声明必需 `BackgroundMedia` 输入的图效果或材质会让预览整帧失败。现在预览继续出帧，图效果旁路为原样、材质退回包内基础外观，诊断列表各多一条 `originKind` 为 `imageEffect`／`material`、`code:"BackgroundMediaUnavailable"` 的warning，message写明原因；可选输入以工程底色代替且没有诊断。导出与静态渲染会话仍把任何图／材质诊断当失败，行为未变。客户端可据该code提示用户补背景，不应当作渲染失败。路由、DTO、schema与例子沿用1.49.0。

1.49.1 的媒体输入：作者草稿与模板工坊试样此前不经宿主分析（文件背景一律 NoMedia），straight 试样与候选还会因输出模式不符失败（`MediaFeatureOutputMismatch`）。现在试样最多等20秒拿到完整分析结果，超时按 `pending`；所有来源的straight预览固定为透明无媒体输入；工程与作者草稿的正式验证同导出一样等完整制品。分析失败后的准入按30秒／2分钟／10分钟退避以新 `requestId` 重试，三次后本次运行内固定。路由、DTO、schema与例子沿用1.49.0。

1.49.0 允许在作者草稿里把已有包的 `image`/`font` 文件整份换成已上传资源：新文件须与原文件同一格式，并通过与渲染相同的解码或字体加载；不可编辑文件取自 `baseSourceRevision`（省略为最新修订），清单哈希由服务重算。检查接口返回原/新文件的格式、大小、摘要、宽高或字体家族名，`imageSizeChanged`、`fontFamilyChanged` 只提醒。新增失败码 `AuthorReplacementTargetInvalid`、`AuthorReplacementFormatMismatch`、`AuthorReplacementFontInvalid`。

1.48.0 接通调试叠加层与成本视图的数据源：帧请求带 `inspect:true` 时，Worker 从同一准备帧生成只读投影（字簇与注音墨迹、行框、播放头、粒子出生点、效果实例目录与单帧成本），与 PNG 同寿命保存，经 `inspectionUrl` 单独读取。省略或 false 时行为不变；PNG、导出与缓存不受影响。未开启时读取返回 404 `previewInspectionUnavailable`，帧到期沿用 410 `previewFrameExpired`。投影 JSON 最多 262144 字节，超出时按比例截断并计入 `truncated`。

1.47.0 接通宿主媒体特征轨：v2包声明 `media.features` 与 `mediaQueries` 后可用 `frame.Media.Sample` 读取背景特征；宿主分析完成时对打开的工程会话发 SSE `project.mediaFeaturesChanged`（只带summary，不改修订和dirty），客户端可按同一修订重新固定预览输入。预览只等检查，正式验证与导出等完整分析制品；透明预览、验证透明半程和透明导出固定为 NoMedia。新增失败码 `MediaFeatureOutputMismatch`、`MediaFeatureBindingRequired`、`MediaFeatureBindingMismatch`、`MediaFeatureResultMismatch`。没有新增路由或DTO字段，计数沿用1.46.1；详见[行为§28.6](../docs/architecture/backend-api.md#sdk2-m10-media-features)。

1.46.1 补齐 SDK2 只读场景目录值的纯度准入，SourceNode／SourceProgram／SourceClip／SourceCue 可在固定上下文读取并保留为只读准备值；没有新增路由或字段，仍拒绝旧写者、外部IO与进程随机哈希。

M08 包清单可实际声明 `particles.continuous`、`particles.burst`、`visuals.dots`、`visuals.segments`、`visuals.trails`、`visuals.sprites`；具名图元使用 controller 的 `Overlay/canvas` 输出，仍经过包能力、发射器、固定准备结果及运行输出校验。完整出生窗、半开寿命、最终文字锚点、独立预算与诊断使用现有运行通道，详见[行为§26](../docs/architecture/backend-api.md#sdk2-m08-particles)。这些能力名属于效果包清单，不是新增 HTTP 字段或可以据版本推定的运行成功。原 HTTP 入口、浏览器静态预览生命周期、GPU 准入及 SDK1 行为保持；本次合同冻结不证明 HTTP 或性能验收通过。

GPU 流按精确修订创建、换来源、改变尺寸和关闭；创建受真实设备及分配能力限制。`registrationState` 是登记状态，`workerState` 来自 Worker 实时查询；`textureAlphaMode` 固定 `premultiplied`，`alphaMode` 仅控制背景透明度。桌面主进程的私有 claim 不属于公开 API。详细协议和失效语义见仓库根 `docs/architecture/gpu-preview-stream-v1.md`。

**1.24.1／0.94.1修复：** `ExportJobRequest.format`透明格式与实际服务一致为`transparentProRes4444`；错误旧值`transparentMov`仍被服务拒绝。附着来源／前奏缺失分别带`TargetStale`及`command.branchId`／`command.leadInId`，错误容器带`ContainerInvalid`及`command.containerId`。无新路由、DTO或命令；匹配发布Server＋Worker后使用产品0.94.1。实际构建、HTTP与合同证据见[修复记录](../docs/backend-basic-business-bugfix-0941.md)。

静态辉光新增 `glow` 及 color/opacity/blurRadiusPx/spreadPx 四叶，支持继承、显式关闭和 restore；颜色使用完整RGBA对象。该阶段的工程/歌词/模板 schema 为32/20/10；具体辉光语义及验收入口见[辉光参考](../docs/style-reference/glow.md)，SDK2 格式与来源门禁以当前源码及行为合同为准。

## 1. 执行依据与文件分工

| 文件 | 用途 |
|---|---|
| [api-index.md](api-index.md) | 全部公开路径和显式方法，以及各操作的认证、请求和响应清单 |
| [openapi.json](openapi.json) | 固定OpenAPI 3.1.0机器规范，供类型生成、请求/响应校验和mock使用 |
| [行为规范源](../docs/architecture/backend-api.md) | 认证、回执、修订、任务、SSE、字节读取及所有端点的详细语义，继续作为唯一详细行为正文 |
| [contract-manifest.json](contract-manifest.json) | 记录合同版本、源码基线提交和五个冻结产物的 SHA-256（OpenAPI、路由清单、示例、本文和前端调用速查） |
| [examples.json](examples.json) | 可校验的合成wire示例及反例；示例身份、时间、hash不能用于实际请求，不是运行验收证据 |
| [校验工具](../tools/backend-api-contract/README.md) | 从当前编译DTO导出类型、核对路由、检查规范及指纹、校验真实HTTP留档 |

行为正文不复制到第二份手写文档。前端交接应固定**同一提交**中的本目录、`docs/architecture/backend-api.md`及manifest，核对SHA后使用；不能只取最新OpenAPI并搭配旧行为说明。机器规范与行为正文共同执行：OpenAPI约束wire形状，行为正文补充跨请求、跨字段、生命周期与原始字节完整性。二者矛盾即合同缺陷，必须在后端仓库修正并形成可审阅变更，不能由前端猜测。

OpenAPI使用[固定3.1.0标准](https://spec.openapis.org/oas/v3.1.0.html)及JSON Schema 2020-12。这里交付离线文件，**Server没有新增 `/openapi.json` 路由**。生成工具仅引用Contracts，不需要Avalonia或共享ASP.NET runtime，也不改变Server依赖。schema是客户端应发送/可接收的规范形状，不穷举JSON反序列化器对大小写、数字字符串或enum数字的所有容忍行为。

## 2. 客户端必须遵守的行为

1. **连接与认证。** 使用可信启动器ready中的实际随机loopback地址与私有bootstrap；浏览器Origin须精确允许。health公开，登记/恢复用bootstrap Bearer，其余接口同时用access Bearer与`X-Mako-Client-Id`，包括能力、SSE及所有内容下载。读取推荐带主机头；凭证不进入URL或日志。访问令牌默认120秒、client租约300秒；heartbeat续期不返回新token，resume轮换access。服务重启旧access可先401，不能只等待409 `hostRestarted`。
2. **回执。** 每个有副作用请求携带`requestId/hostInstanceId/validUntilUtc`。通常嵌套metadata，commands顶层、cancel直接正文、上传请求头。register/heartbeat除外。deadline取服务时间，最多600秒；同client、原ID、原操作、原载荷及原deadline重试取原结果，修改载荷或deadline须新意图。回执先于修订门禁。默认1024项/client及64MiB；满时拒绝新操作，不驱逐有效回执。客户端超时、断流、500不能证明操作未执行；先查权威状态，不能自动换ID重复执行未知结果。
3. **工程权威与并发。** 同工程写入串行；每次采用精确expectedRevision。真实变化/undo/redo递增修订，no-op不增修订或历史。冲突读取新状态并保留用户草稿，不盲目重放。GET、SSE及命令响应可能晚到，不能用较旧projectRevision覆盖较新状态；host变化则废弃旧身份。前端维护草稿/选择/播放头，后端拥有工程与历史。
4. **整数与空值。** 工程修订、序号及多数微秒为十进制Int64字符串，不能统一转JS Number。`composition.outputDurationUs`和`summary.audioDurationUs`仍是JSON number；超过JS安全整数需保真解析。原始analysis完整JSON内整数也是number，当前预算内安全。普通响应省略 null，样式字体、效果、local.value 及内联前奏 schema 标明的显式 null 保留；未打轴是`time:{}`；原始验证/导出报告可显式null，分析point的beatPhase也可null。歌词行/元素读模型身份字段实际为`id`，命令目标使用`lineId/tokenId`。
5. **同步与异步。** 上传、新建分别201；新建返回summary。open/recover/save/close及validation/export/analysis返回202 JobResponse，只表示接受；GET job的200也可能state=failed。保存→关闭→重开必须分别等前一job成功。终态为succeeded/failed/cancelled/unknown；unknown不自动重做。cancel请求成功不表示资源已排水；公开committing不可撤销，读取canCancel和最终状态。
6. **SSE。** 使用带认证头的fetch流；普通EventSource不满足头合同。先client state取得游标，再连接events；Last-Event-ID优先于after。普通data是BackendEventResponse，resync.required是ClientEventsResponse，client.expired是错误DTO。游标缺口重新读client/preview/job状态；事件只是提示，不携完整工程或像素。约15秒注释心跳不续client租约。
7. **预览。** 创建时固定精确工程修订；编辑后显式PUT input，服务不自动追随。每次requestSeq递增；seek也须大于此前接受值，并采用响应的新generation。只显示仍匹配previewId/generation/sourceRevision/最新序号的帧；晚到fetch、PNG解码及旧SSE不能覆盖新帧。当前最多1280×720、裸帧4MiB，PNG默认30秒；持续帧请求也占回执，客户端需合并/限流并处理429，没有30/60fps保证。
8. **资源及原始字节。** 原始上传需安全文件名；中文名使用URLSearchParams的fileName或multipart，不直接写Fetch头。multipart恰好一个文件，字段名任意。下载使用认证fetch，再接Blob/播放器并释放旧对象。Range仅单段；If-None-Match命中304，无效Range416，HEAD/304/416无body。analysis的206可能不是完整JSON；先完整取回并验证才能解析。验证/导出完整报告没有Range合同，只有媒体及analysis等字节端点支持。
9. **恢复与权限。** live工程/job按当前client隔离；旧主机recovery清单及登记报告按本机profile权限读取，不是旧owner恢复。重新登记不恢复旧会话/旧凭证，也不自动执行unknown任务。G1只在新登记配额不足时尝试回收过期、无工程/任务/有效回执/在途请求或资源保护的client，不自动discard，不删除持久工程或任务产物。
10. **错误。** 解析`application/problem+json`中的code/可选failureCode，不依赖message。它是BackendErrorResponse，不是完整RFC Problem Details。诊断severity是普通string，持久化可用Info/Warning/Error，Runtime可用小写；不能只按小写enum解码。能力必须读实际部署响应，health、版本号、配置文件存在均不能代替真实能力握手或渲染成功。

## 3. 冻结范围与已知限制

当前 109 种工程命令，见[列表](api-index.md)及[时间动作行为§6.5](../docs/architecture/backend-api.md#65-时间动作与严格命令分型0770)。精确修订、一次历史/no-op保redo、回执和领域门禁保持。四个背景命令和`project.applyEdits`复用原编辑用例；编辑候选只读，不写工程历史。

各任务的当前输入范围读取对应`sourceProfiles`，不能从兼容单值`sourceProfile`、其他任务能力或版本推断。原静态、直接包、包与预设来源保留；需准备的图片、视频、包字体等闭包使用`runtime-project-input-v1`。Host在Writer下固定领域源与授权引用，在Writer外准备不可变输入，Worker核验完整身份并交原Runtime；HTTP不接主机路径或私有grant。旧图片profile的2MiB/4096等预算属于其独立历史路径。导出`quality`可为draft/standard/high；帧数、时长、媒体、音频及存储限额由实际部署能力公布，可空字段省略表示未设置该限额。源码实现、离线合同校验、真实Worker/HTTP、像素和浏览器验收分别登记。

独立audio analysis继续消费授权音轨，不等于效果包分析作者能力。原package无音轨导出的0.98.1／1.32.0证据与1.32.1测量勘误保留历史归属，不能用于证明本次统一输入。

S1提供来源列表、正文/注音/原时间状态完整歌词窗口与标量设置读取，见[行为§6.4](../docs/architecture/backend-api.md#64-精确修订的编辑读模型0760)。三个GET必须携带唯一expectedRevision；分页默认offset=0、limit=100，limit范围1..100，offset允许末尾空页；终页省略nextOffset。读到409 revisionConflict时重新取摘要及当前修订，不能拼接不同修订的窗口。新增设置时长为Int64字符串，旧composition/summary的number例外保持。 `outputDurationUs`省略/null表示尚未确定，导出前必须显式设置；不会自动回退到音频或歌词末尾。

资源清单读取见[行为§17.2](../docs/architecture/backend-api.md#172-工程改名与资源清单)：`GET .../project-sessions/{id}/resources` 只返回精确工程修订的实际引用，分页前先对完整闭包执行20,000项／1MiB读模型预算，不将客户端其它上传混入。直接效果包展开为 `effectPackageManifest` 与 `effectPackageFile`；manifest/file 项分别带 `packageId`、`packageRevision`、包内 `packagePath` 和实际 `packageRole`，manifest 额外带 `packageClosure` 摘要。`packageClosure.status` 与资源 `status` 新增 `validated`／`unsupported`；`packageClosure` 只出现在 manifest，`validatedFileCount` 仅表示可识别 role 文件数。包资源清单仍不直接带 `assetId`／`contentUrl`；未知 role 保留为 `unsupported`。对已验证资源可用 `POST .../project-sessions/{id}/resources/package-asset` 携带 `expectedRevision/resourceId/metadata`，复用同一 client 的受控 asset、receipt 幂等、Range/HEAD/ETag 和未引用 TTL，返回 `ProjectPackageResourceAssetResponse` 与认证 `contentUrl`。工程关闭或客户端回收释放工程引用，过期后按现有 `resourceExpired` 语义拒绝。服务端只在内存中复核包身份、文件 SHA/大小、定义引用和支持 role，不编译、执行、解码图片或打开外部媒体，因此这项清单和原始字节读取不能替代连续预览 fresh HTTP、字体/媒体闭包、导出、分析或场景测量验收。

S3a已提供正文/注音、增删复制行及六标量设置命令，见[行为§6.6](../docs/architecture/backend-api.md#66-正文行操作与标量设置0780)。每动作一次历史，no-op保redo；可选feedback只提供真实选择建议和有界统计，完整新单行超过1MiB/20000项在提交前413，无截断。S3b来源管理见[行为§6.7](../docs/architecture/backend-api.md#67-来源管理0790)，新增空翻译、完整配置、删除与主行关联；主角色保护和原时间策略/展示验证保持。元素拆合/重排/手工与整来源重切见[行为§6.8](../docs/architecture/backend-api.md#68-元素拆合重排与重切0800)；segments≤20000，单行完整S1投影及本次改变行累计16MiB操作预算提交前拒绝，不截断或部分提交。再次导入与追加见[行为§6.9](../docs/architecture/backend-api.md#69-再次导入与粘贴追加0810)：固定授权资源/明确目标，完整报告与候选/回执在一次历史前验预算，Writer外准备后修订变化精确409。G11波形见[行为§6.10](../docs/architecture/backend-api.md#610-有界同源波形读取0820)：64MiB已保留峰值payload，窗口≤8192桶/64KiB，音频身份不绑歌词修订；缓存满原创建/打开仍成功，元数据明确不可用，不二次decode、不提供PCM播放衍生资源。静态样式读写见[行为§6.11](../docs/architecture/backend-api.md#611-四层静态样式读写0830)；独立模板库见[行为§13](../docs/architecture/backend-api.md#13-独立模板库0840)，支持builtin/personal读取及个人库create/replace/copy/rename/delete。工程显式分配见[行为§13.3](../docs/architecture/backend-api.md#133-工程内显式预设分配0850)；静态预设工程可进入公共预览并读取实际PNG；直接效果包项目公共预览见§9，当前媒体/包字体共享输入见§13，完整模板与作者配置见§14～15。前端只能对已列且capability可用的功能做真实调用，其他界面可以保留草稿设计，但不能把mock成功记为后端完成。历史接续提案保存在[接续方案](../docs/backend-template-library-assignment-plan.md)；当前可调用范围以本合同和实际capabilities为准。
W4首个有限切片见[行为§13.5](../docs/architecture/backend-api.md#135-工程编排读模型与默认容器-w4-合同1130)：`GET .../orchestration?expectedRevision=...` 返回精确修订的 nodes/programs 结构投影；`orchestration.setDefaultContainer` 只接受非空 `branchId/containerId`，目标必须是当前工程已有歌词容器。成功变化一次历史并清理 redo，`changeSet.areas` 为 `orchestration` 与 `renderInputs`；相同容器是 no-op 保留 redo，回执提供 `orchestrationResult.changed`。默认容器命令不开放 null/清除；当前前奏编辑见[内联前奏](#schema-v36-内联前奏)，最终同帧测量见§13.21，浏览器 W4 验收独立登记。 G19-B在[行为§13.10](../docs/architecture/backend-api.md#g19b-clip-lifecycle-0910)新增 `orchestration.createClip`、`renameClip`、`setClipContainer`、`deleteClip`；严格校验来源／范围／容器，成功回执提供 `clipResult`。

合同 1.70.0 支持工程、分支、节点、片段、行与文字的样式覆写。GET `style` 传 `expectedRevision` 和 `targetKind`（兼容 `kind`），节点传 `nodeId`，片段传 `branchId` 与 `clipId`。`local` 只列本层实际覆写，`styles.restore` 按属性恢复继承。GET `resolved-style` 支持工程、分支、节点、片段的 `targetKind` 查询，行与文字继续使用 `branchId + lineId` 和可选 `tokenId/clipId/nodeId`。每层先应用模板再应用手动覆写，`sources` 列出逐属性来源。填充及第 0 层描边支持工程注册的包材质，`parametersJson` 为完整参数对象文本。写入意图上限 64 KiB，新值展开与改变目标投影各 16 MiB，读取上限 1 MiB 和 20000 项。

合同 1.73.0 的 `GET preset-applications/{applicationId}/snapshot?expectedRevision=...` 返回工程内固定的完整模板定义，包引用绑定当前工程会话与修订。另存选区时，用同一修订的 `resolved-style.definition`、固定快照配方及 `recipes` 的有效启停与参数构造新模板。

分配摘要的 `snapshot.hasRecipeOverrides` 标记工程微调。GET `preset-applications/{applicationId}/recipes?expectedRevision=...` 返回配方快照、覆写、有效值及去重包声明。未覆写时 `overrideEnabled` 为 null，`overrideParametersJson` 为 `"{}"`，有效启停包含分配总开关。`presetApplications.patchRecipeOverride` 按参数名浅合并，`restoreRecipeOverride` 可恢复单键、整条配方或全部配方，`forkToTargets` 从工程快照复制到目标并返回分配 ID。检查包或创建完整个人模板时可用 `kind=project`，传入当前客户端的 `projectSessionId/projectRevision/packageId/packageRevision`。工程修订过期返回 409，包修订缺失返回 404。

**R1已在0.86.1修复：** 合法无音轨工程可创建静态预览。`CaptureAsync` 仅为存在的音频身份申请资源租约；无音轨跳过空资源身份，仍执行固定静态输入、认证帧读取、SSE提示和关闭排水。原0.75.1复现记录保留在[后端审查](../docs/backend-review-and-web-contract-plan.md)，不再将404 `resourceNotFound`作为该组合的当前行为。

新建可省略音频和歌词资源，直接从真实空工程开始；提供资源时仍必须先上传并使用同一client的授权ID。W0实际使用匹配完整Server/Worker的[self-contained入口](../tools/backend-web-host/README.md)。无Worker开发模式不具备真实音频准备。当前有效产品/格式精确门禁保持，不手改旧工程版本字段冒充兼容。

## 4. 冻结后的双端变更流程

- 后端仓库维护行为、OpenAPI、例子和manifest；前端仓库固定合同版本、提交及文件SHA，从同一OpenAPI生成类型并记录生成器版本。生成类型不能替代SSE、回执和状态管理适配层。
- 新API先给出路由/命令、请求响应、修订/历史粒度、no-op、错误及验收场景的合同差异，再实现；提案留在规划文档，**未实现能力不得写进本已实现清单或标为可用**。需要提前mock时使用单独候选合同，不改当前冻结版。
- 行为兼容的补充/勘误用合同PATCH；兼容新增接口/字段用MINOR；删改字段类型、身份/历史/回执语义等破坏性变更用MAJOR并给迁移方式。HTTP的`protocolVersion`及产品版本各按其规则演进，不能由合同版本自动推导。
- 合同变更时同步行为源、工具中的审阅映射与语义覆盖、examples、OpenAPI、index 和 manifest。检查公开路由、DTO 和冻结产物的漂移，执行对应真实 HTTP 及原有回归，再由前端做真实浏览器闭环。分别记录“合同已接受、mock 可用、后端实跑、浏览器通过”。
- 审阅公开合同差异后用 `--write` 重新冻结，用 `--check` 核对结果。仅修改后端内部实现时，通过对应的 Runtime、Media 等回归测试验证行为。

## 5. 验证边界

当前冻结检查覆盖 123 个路径、139 个显式方法、809 个 schema、全量合成例、公开 DTO 与 record 继承的类型、空值及默认值，以及 109 种工程命令与五种模板库命令分型、读模型与查询预算、OpenAPI标准结构、schema引用、正反例及真实HTTP留档的JSON形状。完整原始报告、Range、SSE 仍需按业务验收场景验证。例子只说明 wire 形状，不能验证身份、修订、租约、时序、真实像素或 canonical SHA。

1.23.0新增G20-B有限createNode/copySubtree、两个capability与createdNodeIds；1.22.0新增G21-B四种属性/动画命令、G22-A固定几何参考GET、G23四种手工前奏/提示容器命令与完整leadIns投影、G24单句局部微调GET/set；两个新增读取均严格唯一query/精确修订，line transform与layout.slotAnimation保留显式null。1.21.0新增G21内部布局默认位置命令、layoutResult与capability，placement可显式null清除且仅作用于已有容器内部布局；1.20.0新增G20六种有限结构命令、structureResult与capability，见[行为§13.11](../docs/architecture/backend-api.md#g20-structure-0910)及实施§53；1.19.0含G19-B四种片段生命周期命令、clipResult、capability声明及当前生成的schema与正反例，见行为§13.10及实施记录§52；1.18.0为上一版G19片段范围与编排投影，见行为§13.9及实施记录§51；1.17.0为上一版G18快速布局，1.15.0为上一版G16候选试看，见G16候选试看行为§13.6及实施记录；1.14.0为上一版R3/W4合同历史。R3固定 `ProjectPresetApplicationSourceDto` 的 nullable source 字段 wire schema，并公布 `project-sessions.preset-applications.read` capability；1.13.0为W4/G15上一版合同历史，保留其编排读模型与默认容器命令说明。模板库1.9.0的schema／例子及0.83旧264 schema／756例逐项保持；1.10.0新增四种工程命令和严格四类目标union，1.12.0新增工程预设分配读模型及严格精确修订读取。G11的382回归／340HTTP保持§39，S3d的602相关回归/5089HTTP保持§38，其他历史分别保留§32～37，不累加。

前一轮审查的982项有限回归及HTTP86请求/526断言见[审查记录](../docs/backend-review-and-web-contract-plan.md)，不并入本批。后端完成不等同相应前端浏览器、性能、完整B3/B4、长片或跨平台验收，也不恢复原暂停范围。

G20结构命令字段详见[行为§13.11](../docs/architecture/backend-api.md#g20-structure-0910)：setNode仅改名称；reparent保持世界外观；reorderChildren与reorderSlots分别给出完整直接子节点／槽位顺序；addSlot只追加空槽位；removeNode拒绝仍被引用的子树。名称与parentId的必填显式null语义必须保留。本节六命令的structureResult仅返回操作身份和顺序，null响应槽省略；有限节点创建/复制见下文G20-B与行为§13.17，几何/布局参数沿G21命令。


## G21 内部布局默认位置增量（合同1.21）

`orchestration.setLayoutDefaultPlacement` 必须显式提供非空 `containerId` 和 `placement`；placement 为完整位置对象或显式 `null`，null 清除已有内部布局默认位置。成功回执提供 `layoutResult`（containerId/changed），真实变化一次历史并更新 orchestration/renderInputs，同值为 no-op。G21-A该命令单独只编辑内部布局默认位置；合同1.22.0新增范围见下节及行为§13.13～13.16。

## 基础编排后续切片（合同1.22）

本节保留1.22历史切片的范围；当前G20～G24与作者能力见§6、§14～15。

新增四种 G21-B 命令：`orchestration.setNodeGeometry`、`setLayoutSettings`、`setSlotAnimation`、`setProgramAnimationPolicy`。对象字段全部完整提供；位置支持六种 anchor、画布外有限坐标与正缩放；参考宽高比例为正；安全区必须在0..1内有序，maxWidthRatio在(0,1]。slotAnimation完整替换十四字段与三组完整通道，微秒为非负Int64字符串；null仅普通布局可清除。program animationPolicy为Karaoke/Static/FollowPrimary或显式null。propertiesResult提供真实changed与目标身份，canonical值从精确修订orchestration读取。

G22-A：`GET .../orchestration/geometry?expectedRevision=...&nodeId=...` 返回固定容器参考与父参考，固定 `referenceKind:"fixedContainerReferenceV1"`、`finalPixelGeometry:false`，矩阵定义、四角顺序、输入预算与稳定失败见[行为§13.14](../docs/architecture/backend-api.md#g22-fixed-reference-0910)。

G23：`orchestration.createCountdown` 在已有普通组下由Core生成容器/标记稳定身份，count1..64；`createLeadIn/updateLeadIn/deleteLeadIn`维护显式手工前奏。新增/修改七字段全部必填，name可null，durationUs为正Int64字符串；不自动生成前奏。orchestration返回program.leadIns、有限countdown/textMark内容及完整slotAnimation；leadInResult返回真实身份。[详细行为§13.15](../docs/architecture/backend-api.md#g23-lead-ins-0910)。

G24：`GET .../orchestration/line-local-transform?expectedRevision=...&branchId=...&lineId=...`及`orchestration.setLineLocalTransform`维护单句offsetXRatio/offsetYRatio/rotationDegrees/scale；transform必须出现，对象或显式null。响应同样保留transform:null，比例偏移允许画布外，缩放为有限正数，不修改歌词时间。[详细行为§13.16](../docs/architecture/backend-api.md#g24-line-local-transform-0910)。

新增GET必须唯一提供所有查询字段、拒绝未知字段并保持client/session归属与精确工程修订；capabilities分别公布两个read和九个commands项。写入真实变化一次历史，no-op保redo；完整候选读模型与回执超预算在提交前拒绝。上述有限切片不构成最终Runtime像素几何、完整G20-G24、完整编排作者或浏览器验收。

## G20-B 有限节点创建与复制增量（合同1.23）

既有commands新增 `orchestration.createNode` 与 `orchestration.copySubtree`，共64工程命令，不新增路径/方法。createNode全部显式提供kind/parentId/name/slotCount；kind精确为group/auto/slotSequence，group/auto要求slotCount:null，序列1..64整数。parentId:null为画布，否则必须已有普通组。copySubtree全部显式提供nodeId/name，同父复制完整子树，name:null清除副本根名称；内部parent/slot/mark重映射，单槽位/mark追加外部owner引用；不复制歌词或程序/片段/前奏/预设绑定。默认几何、Auto布局与初始槽位动画详见[行为§13.17](../docs/architecture/backend-api.md#g20b-node-creation-0930)。

Server生成身份；成功structureResult.operation为createNode/copySubtree，nodeId为新根，changed:true，parentId根层省略，containerId/orderedIds省略。新增createdNodeIds为完整唯一新增身份，根第一、其余候选新增顺序；旧六命令继续省略。相同回执重放保持已接受ID，成功一次历史且支持撤销/重做。

名称≤256 UTF-16 units、输入身份≤128且非空白；command≤16KiB，源/候选各≤2000节点/深64，copy≤128节点。源/候选验证输入另限20000项及累计身份/名称/标记文本1048576 UTF-16 units，包含歌词branch/line/token和程序关联遍历项，长歌词也可能413；完整编排输出独立限1MiB/20000项，完整回执按实际配置提交前预检。形状400、失效目标/非法父/坏展示关系422、预算413，失败无部分提交。schema的code-point长度门禁不能代替UTF-16、真实树、完整预算或HTTP回归。

本节1.23历史批次仅覆盖有限后端基础结构与同父复制；后续G20～G24、mark/附着/自动前奏、Worker测量、公共package与作者能力见§6、§9、§13～15。通用节点JSON、浏览器W4及原全量/性能/长片/GUI/平台矩阵不由该历史切片验收。


## 6. 1.24.0 G20～G24整体补齐

历史1.24.0为70 paths／77 methods／401 schemas，1913例（1394反例）。新增14种工程命令、单句展示GET、真实Worker同帧geometry+base64 PNG测量POST和Node静态预设目标，完整字段、no-op/redo、预算与失败边界见[行为§13.18～13.21](../docs/architecture/backend-api.md#1318-布局类型与单句展示继承合同1240)。自动生成完整预览保留New/Update/Remove/Preserved/Skipped和原因，selectedLineIds显式选择应用；附着切换使用真实文字参考后提交。measurement的time/layout是不同采样语义，完整回包不截断，不创建job/preview/receipt。

旧1522例保留，其中1个响应例仅增加projectEnterAnimation:null与programs[0].leadInGeneration:null两个新必返字段，原值不变；新增完整正反例独立追加。Node目标保留所有kind已知无关字段显式null兼容，不接受跨kind非null。合同schema检查与真实Worker几何/PNG、浏览器、用户验收分别记录；本批不代表任意节点内容、完整编排、公共package或完整B3/B4/B5/B6交付。

## 7. 1.27.0 TTML与独立注音时间轴

在1.26.0歌词交换基础上，新增七种严格ruby片段命令、完整segments读模型、真实rubyResult反馈与撤销重做反馈；完整20000项预算计入每个片段。time端点为Int64十进制字符串，前端须保留超过2^53的值。四级组目标与五级片段目标独立于旧token target，严格字段、required-null和1..1000批次均见OpenAPI及[行为§18](../docs/architecture/backend-api.md#18-ttml-与独立注音时间轴0960合同1270)。旧setRubyText对同文保持no-op，对timed/multi-segment实际改字明确拒绝RubySegmentsRequireExplicitEdit。

歌词导出scope省略或branch须branchId；document仅允许ttml.project且禁止branchId（连null也拒绝）。计划与导出响应必返scope，document branchId显式null。project profile恢复明确分支集合、身份、关联、raw时间/状态与ruby参数；未承载样式须完整损失计划。AMLL保持选定来源交换。官方AMLL parser按毫秒舍入及超JS安全整数毫秒的精度风险、略去无独立时间注音/普通词的逐字列表、按ruby范围替代基础元素时间的消费端限制均纳入损失；XML仍保微秒与Missing正文，不宣称消费端无损。导出报告新增三个ruby片段计数，未接受损失不发布产物。

上传/创建/再次导入接受application/ttml+xml。多分支文档用existing/newBranch再次导入时须options.sourceBranchId选择源分支（可省不可null，未选SourceBranchRequired，不存在SourceBranchNotFound）；省略来源/失去跨来源关联进入完整原报告。1.55.0 起 destination 增加 allSources：只含 kind，把全部分支追加为新来源，一次撤销，不替换已有来源，且不能与 sourceBranchId 同用；粘贴不接受该 kind。外部多 div 在没有歌唱者或旁轨时仍合入一个候选来源。标准父容器与 AMLL 时间约定分开。带明确 AMLL/Apple 标记时，可确认的空命名空间正文会在内存中恢复并报告；项目档和无标记文档保持严格。agent 与旁轨映射为具名分支，不能表达的结构进入报告。

歌词schema v17只迁移v16；无时间兼容片段逐片跟随基础token，高亮与基础token事件分别保语义。静态/package/Worker同源片段数据并不扩大公共B3/B4/B5/B6、浏览器/用户或原性能/长片矩阵。授权目录、音频替换/清除、改名/资源、完整.mktpl惰性传输、真实上下文21属性来源及clip扩缩拆合继续有效。最终验收状态见实施计划与分层证据，不以合同冻结或合成正反例替代运行验收。

## 8. 1.28.0 Ruby spacing 行为

产品0.97.0新增自动 ruby 墨迹间距求解，沿既有预览、测量及渲染链路生效。水平最小 gap 为1个缩放前布局像素，仅约束垂直墨迹严格相交的 ruby，并检查所有此前注音，包括跨无注音元素。完整字簇/基础 token 刚性组只做整体平移，聚合 shaping、原对齐和自然 overhang 保持；无时间和有时间采用同一求解规则。无冲突保持原布局，历史冲突画面可能改变。

ruby 锚点为原始 token 自然边界加组位移，新增 gap 不吞入前 token 的 ruby 右锚点；正文进度路径沿最终位置，gap 属于前 token 的无墨迹进度区间。完整联合墨迹继续采用既有 maxWidthRatio/safe-area 宽度缩放；用户主动移动/旋转造成出画不自动钳制。共享 cluster 组内无法安全拆分、非单调映射等采用内部保守回退，不新增公共诊断字段。详见[行为§19](../docs/architecture/backend-api.md#ruby-spacing-0970)。

HTTP路径/方法/schema/命令保持80/89/449/91，2648例及2040反例不变；协议1、歌词schema17与原工程schema保持。产品/合同MINOR表达可见布局行为改善，Server和Worker须版本匹配；版本不匹配仍由原EngineIdentity门禁拒绝。分层验收以实施记录为准，不把合同冻结当作像素或Worker验收。

## 9. P2-A直接效果包预览（1.29.0／0.98.0）

本节保留该版本的历史有限来源与验收边界；当前统一Runtime输入见§13。

使用现有合法工程open和project preview入口，不上传裸snapshot/源码，不新增路由或工程命令。服务端按完整固定snapshot选择profile，只有实际Worker能力包含`package-lyrics-scene-v1`才允许；保EngineIdentity/完整refs/diagnosticsVersion1协商，失败503 `previewUnavailable`，协议/能力不匹配为`WorkerPackageProfileMismatch`，其他Worker不可用为`WorkerPackageUnavailable`，不回退Host或静态。Hosting还按服务端非wire的VerifiedProfile标记和实际包codec闭包再次准入。普通与透明、固定输入复用和seek换代规则不变。包profile拒非空presetApplications、非Color背景/外部媒体字体闭包；B4和模板/候选预览保持原静态范围。

创建或读取直接包预览会话时，`PreviewSessionResponse.packageClosure`（可选）公布服务端已经固定的包闭包摘要：`closureRevision`、每个包的`packageId`/`revision`/文件数量/总字节/资源角色，以及总文件数量和总字节。该摘要只用于前端确认连续预览固定输入与资源预算，不暴露本地路径、资源字节或可独立读取的句柄；其读取权限与预览会话相同，关闭会话后随输入租约一起失效。没有直接包输入时该字段为null。摘要存在不代表图片、视频、字体或preset+package已经获得执行能力，后者仍须在对应Worker capability握手和独立HTTP矩阵中证明。

公共`BackendDiagnosticDto`新增可选`source/imageEffect/material`：`originKind=compileSource/imageEffect/material`时恰有对应payload，不能伴runtime occurrence。source十字段按原响应null省略语义保留（0行列合法）；image保真实graph/instance/artifact/input/code；material有script/source owner union。runtime保原occurrence，transportFailure不伪造实际发生。source `isError`或runtime Error禁止发布新PNG，失败状态无latest；旧成功frame lease按原TTL保留。图/材质旁路为warning，runtime Error同时保留旁报，实际render错误回执须HasError且source为空，经基础shape/包帧/proxy操作校验；编译失败仅限open来源报告。公共HTTP不回传完整snapshot sourceSha，完整source SHA等价依赖独立固定输入oracle/内部Worker证据。

公共完整诊断最多768项/512KiB UTF-8 DTO数组，各kind最多256项、三类包合计512项；每页最多128项、最多32页且取实际配置更小门禁。私有runtime256/64KiB及包各256/64KiB、合计512/128KiB独立保持。超限`diagnosticLimitExceeded`/`PreviewDiagnosticsBudgetExceeded`，不截断；当前generation完整页链一次发布，旧cursor失效。完整字段/稳定映射见[统一API§20](../docs/architecture/backend-api.md#public-package-preview-0980)。运行验收分列于实施记录，schema和规划不等于已完成真实HTTP/浏览器验收。

## 10. B4-P1 package validation profile（1.30.1）

本节保留该版本的历史有限来源与验收边界；当前统一Runtime输入见§13。

`package-lyrics-scene-v1` 可作为正式 validation job 的固定来源，但仅在实际匹配 Worker 完成 validation capability handshake 后加入 `ValidationTaskCapabilitiesDto.sourceProfiles`。客户端不能选择任意来源或上传裸 snapshot；Hosting 从精确工程修订生成 package snapshot，并复用既有 validation job、报告原始 JSON、诊断分页、取消/deadline、恢复读取与 owner ACL。

包诊断使用 `compileSource`、`imageEffect`、`material`、`runtime` 四类互斥 payload。编译或 runtime Error 使任务失败且不发布新帧；图效果与材质 warning 可保留成功帧。输入沿用 package codec 与验证预算（4 MiB、200000 source values、深度门禁；报告 256 KiB、256 issues、512 occurrences），任一完整性或预算错误均稳定失败且不截断。本validation package profile拒绝非空预设、非Color背景、外部媒体、字体闭包和preset+package混合；这些门禁只定义本验证来源。package无音轨export的独立有限HTTP矩阵已由[实施§76](../docs/backend-extraction-progress.md#b4-p2-package-no-audio-export-http-0981)收口；measurement沿[行为§13.21](../docs/architecture/backend-api.md#1321-真实worker同帧测量合同1240)的实际Worker五profile，可含受限的直接包与固定静态预设混合，仍限Color背景与测量预算，合同1.32.1修正枚举不代表新增fresh HTTP。独立audio analysis消费授权音频，与包渲染支持分开。历史初次有限真实HTTP收口见[实施§65](../docs/backend-extraction-progress.md#b4-p1-package-validation-0981)；该批覆盖成功报告、compileSource/runtime/image/material失败传播、预算拒绝及cancel/deadline/close。warning/recovery及主成功多帧按后续§66～69各自证据登记，不把§65单批视为完整warning、recovery或完整B3/B4。


## 11. 已保存工程图片背景预览（0.99.0／合同1.33.0）

本节保留该版本的历史有限来源与验收边界；当前统一Runtime输入见§13。

复用既有project create/input/frame/state/seek/resize/close路由，客户端仍只提交工程ID与精确修订，不提交图片bytes、路径、profile或grant。读取 `runtime-info.sourceProfiles` 中实际协商的 `project-image-preview-v1`；兼容单 `sourceProfile` 保持 `static-lyrics-scene-v1`，`enabled/status` 不能单独证明图片能力。图片探测失败只省略该profile，创建和实际open仍复核当前Worker。

仅消费ProjectStore已加载闭包中的Image主背景，基础为无预设的静态、完整静态分析或直接效果包。Host在Writer下固定snapshot与短期读引用，Writer外读取并核完整size/SHA，Worker从同一固定bytes完整解码和实际绘制；预览随后不依赖工程目录。原图≤2MiB、单边≤4096、解码BGRA≤16MiB、完整envelope≤4194280字节（含base64且已扣open头）。输出、frame lease、诊断和generation沿既有预算/时序。

create/input能力错误为503 `previewUnavailable`，`WorkerImagePreviewProfileMismatch`或`WorkerImagePreviewUnavailable`；闭包缺失/变化为422 `commandNotSupported`，`ProjectImageSourceUnavailable`或`ProjectImageSourceChanged`；原图/封包超限413 `resourceTooLarge`／`SnapshotSizeExceeded`。上述图片输入错误field为background，能力错误field为worker；不支持的基础源沿原source与Snapshot*。异步解码/尺寸预算通过state的`renderFailureCode=PackageImageDecodeFailed/PackageImageBudgetExceeded`，通用failure仍为原`internalError`，失败不发布latestFrame。详情以[统一API§22](../docs/architecture/backend-api.md#project-image-preview-0990)为准。

本节0.99预览验收未覆盖图片validation/export/measurement。其后0.100图片正式验证须独立`project-image-validation-v1`能力，见§12；本节历史0.99范围未覆盖视频、字体、图片与预设组合、模板候选/固定试样及图片export/measurement。匹配发布d961895（sourceDirty=false）的fresh HTTP final6通过1175请求／9760断言；三基础源普通/透明各4帧、seek、原RuntimePNG/像素及六组失控控制的有限范围见[实施§77](../docs/backend-extraction-progress.md#project-image-preview-0990)。本地611例、Oracle预检和合同形状检查分别登记；浏览器及完整B3/B4/B5/B6仍独立，启动器参数和stdout合同不变。


## 12. 已保存工程图片背景正式验证（0.100.0／合同1.34.0）

本节保留该版本的历史有限来源与验收边界；当前统一Runtime输入见§13。

复用既有validation-capabilities、validation-jobs、result、diagnostics与recovery-result路由。仅当实际Worker独立`project-image-validation-capabilities-v1`协商成功，`ValidationTaskCapabilitiesDto.sourceProfiles`才增加`project-image-validation-v1`；兼容首选`sourceProfile`保持原静态值。图片预览与package validation能力均不能替代；每个实际任务Worker仍重新协商，失败503 `taskUnavailable`／`WorkerImageValidationUnavailable`，field为worker，不回退Host执行。

公共请求仍只含精确`expectedRevision`、`framesPerOutput`与metadata，不接图片bytes/path/profile/grant。Host从ProjectStore已加载的受管Image主背景闭包固定完整bytes，基础仅无preset的static/static-analysis/直接package；两次进入Writer均复核owner、注册session对象身份、revision及ClosePending，准备失败释放未转移的图片/音频引用与reservation。完整输入≤4194272字节（4MiB减32字节KTI1头），嵌套base snapshot≤4MiB，编码原图≤2MiB、单边≤4096、解码BGRA≤16MiB；图片envelope仍为`project-image-preview-v1`，decoder为`memory-image-bgra-v1`。预览envelope的4194280字节上限不能用于验证任务。

固定job输入来源标记为`project-image-validation-v1`，`sourceSha256`覆盖完整内存image envelope。原Runtime执行普通/透明帧计划，完整报告保持256KiB／256 issues／512 occurrences门禁及原始bytes/size/SHA、诊断分页、owner/recovery ACL和cancel/deadline/close排水；报告不包含PNG。闭包缺失/变化为422 `commandNotSupported`／`ProjectImageSourceUnavailable`或`ProjectImageSourceChanged`；输入预算为413 `resourceTooLarge`／`SnapshotSizeExceeded`，上述输入错误field为background。实际解码和尺寸预算失败保留`PackageImageDecodeFailed`／`PackageImageBudgetExceeded`诊断，不制造成功报告。

2026-10-24已从生产基线`1276982`重新构建metadata并将1.35.0生成物写入本目录；默认冻结检查与合成例验证通过。该历史1.35.0为87路径／97方法／481 schemas／91命令，2890例（2199反例）；在完整保留1.34.0的2873例（2188反例）后追加17例图片导出配对与能力边界。fresh HTTP尚未验收。

匹配self-contained Server/Worker发布`dist-7a03863`（源码`7a03863`、`sourceDirty=false`，859生产输入／1006发布文件）的fresh HTTP `http-final1`通过1412请求／10582断言，两次Server exit0、33个观察身份（26个Worker）全部退出、无强制清理，3349文件凭证扫描通过。证据根为`artifacts/project-image-validation-01000-acceptance/`；主manifest SHA-256为`89b55cb0badb98d611d892e73ad8f64c66dec7afa7529eddfeaf3e96ee511f1a`。三基础源普通／透明各4帧、完整报告/诊断/ACL/revision/SSE、错误与输入/报告预算、固定接受bytes、queued/running与六组实际Worker/child控制及一次orderly restart/recovery属于本有限切片。正式validation没有PNG，原Runtime报告Oracle不构成像素验收；损坏图片/维度/decoded三组按实际报告核验，不冒称Oracle匹配。

真实旧0.99预览Worker（`d961895`）的`unsupported-worker/manifest.json`独立通过10请求／476断言、199文件凭证扫描，能力不公布图片验证来源且实际创建拒绝503 `taskUnavailable`／`WorkerImageValidationUnavailable`；该负例不并入主计数。本地去重242/242与二次Writer门禁变异4红／恢复4绿、合同形状、匹配发布HTTP分别登记。详见[实施§78](../docs/backend-extraction-progress.md#project-image-validation-01000)与[计划](../docs/backend-project-image-validation-plan.md)。图片export/measurement、preset/video/font、模板候选/固定试样、完整B3/B4/B5/B6、浏览器/跨平台与性能长片保持独立，启动器参数与stdout合同不变。

## 1.35.0 已保存工程Image背景导出（HTTP待验收）

本节保留该版本的历史有限来源与验收边界；当前统一Runtime输入见§13。

新增独立 `project-image-export-v1` Worker能力，沿既有export-jobs、report、diagnostics与content路由。客户端请求不新增字段；Image任务仅在登记的job input/exportInput中成对记录taskProfile/baseSourceProfile。范围限无预设static/static-analysis/direct-package基础源，package仅无音轨。KIE1完整输入4194272字节、metadata32KiB、图片2MiB/4096/BGRA16MiB、base4MiB、source200000、媒体64MiB、音频16MiB、报告256KiB。生产实现提交1276982已稳定推送，fresh HTTP尚未验收；图片measurement、preset/video/font及完整B3/B4/B5/B6保持独立。

## 13. P1/P2统一输入与编辑合同（0.102.0／1.36.0）

历史1.36.0新增四个公共操作：`POST .../lyrics-import-plans`、`GET /fonts`、`POST /fonts/inspect`、`POST .../edit-previews`；该版合同为91路径／101方法／500 schemas／96工程命令。导入计划只读，返回真实导入报告且不占工程回执。字体检查八个字段均须提供，允许null的字段与省略不同；可选工程上下文校验owner与精确修订；目录和inspect当前读取实际Worker系统字体环境，工程包字体的原Runtime渲染闭包另由固定Runtime输入提供。

创建的`audioAssetId`与`lyricsAssetId`各自可省略或null，四组合均保持revision0和原创建收据；只在提供音频时准备音轨与波形。上传允许原始字节或单文件multipart，按流处理且不要求Content-Length。`capabilities.maxAssetBytes/maxAssetQuotaBytes`必返正Int64或null；null表示该部署维度未配置限额，客户端须保真读取，不能替换为默认固定上限。

`composition.setBackgroundAsset/clearBackground/setBackgroundFit/setBackgroundPlayback`使用现有授权asset；settings/resources返回固定背景配置及受认证内容身份。`project.applyEdits`顺序复用现有数据编辑，一次准备和历史提交，不接受历史命令、资源导入、外部任务或嵌套批处理；响应逐项保留原编辑反馈。固定编辑候选复用预览生命周期，`candidateRevision`及`source.sourceRevision`是相同的不透明candidate身份，`baseProjectRevision`才是精确工程修订。候选测量的previewId/expectedPreviewGeneration/candidateRevision必须同时非null提供，且expectedRevision匹配baseProjectRevision。测量响应的projectRevision为本次固定测量来源身份：候选时等于不透明candidateRevision，普通工程时为十进制工程修订。

统一Runtime输入保完整源指纹和媒体/包资源身份，Host不为结构校验重新读取Worker私有包目录。实际Worker按固定授权完整读取并核验包目录、注册包字体、调用原Runtime/Skia。预览、固定试样、候选、测量、validation和export各自保持能力门禁、预算、取消/deadline/close和资源排水。`advancedRuntimeAvailable`只表示现有Line/Token高级模板闭包可执行，detail的definition仍必返null；静态作者定义继续由`staticAvailable`提供，组合/未知高级保持`advancedUnsupported`，该历史1.36入口不返回高级作者定义；当前完整定义通过§14的definitionFormat:"full"读取与编辑。

`.mktpl`传输默认预算与完整包闭包对齐：archive/expanded各256MiB、单文件64MiB、1024 entries、总保留1GiB；100模板、client2/total8与300秒TTL保持。大字体不会因旧8MiB单文件上限被拒绝。

本节匹配self-contained Server/Worker发布`dist-92c3e84`（源码`92c3e849e56830e5bdd1c17c7e25a5720da9843b`、`sourceDirty=false`）的fresh HTTP `http-final3`通过320请求／2215断言；范围与排水证据见[统一API§23](../docs/architecture/backend-api.md#unified-runtime-input-01020)。历史final1产品分发失败与final2探针eventCursor误比较分别保留，不并入成功计数。

离线合同留档校验通过307份实际JSON响应与91份成功JSON请求，覆盖38操作，13份非JSON/无映射留档跳过、0未配对；该历史1.36.0合同为2974例（2248反例）。候选测量projectRevision的opaque响应合同遗漏已修正，未改变产品或expectedRevision请求。证据根为`artifacts/api-completion-20261024/`；此JSON形状核验不替代原始报告、像素、媒体及排水断言。浏览器/跨平台、完整B3/B4/B5/B6及性能/长片矩阵保持独立。

## 14. P3完整模板与预设工坊（0.103.0／1.37.0）

P3新增包检查和模板试样选项；模板详情与create/replace显式选择 `definitionFormat:"full"` 可传输完整高级定义、包材质、有序配方与固定包引用。原静态分支保持；clips与高级Node预设目标复用既有命令。匹配发布及历史fresh HTTP见[计划§9](../docs/backend-api-completion-plan.md#9-p3-实施记录)。

## 15. P4作者与个人配置库（0.104.1／1.38.1；P4 fresh证据仍归属0.104.0）

N07～N14/E12～E15已接入。草稿读模型返回完整配置及试样选项，源码读取同时校验expectedDraftRevision与sourceRevision。编译省略/null/sync保留200，async返回202并固定draft/source修订；结果沿当前宿主live job读取，SSE/取消复用普通job。N10没有公开恢复结果路由。

作者试样创建复用preview-sessions，source使用 `kind:"authorDraft"`、草稿ID的sourceId、草稿修订的sourceRevision、固定配置源码的authorSourceRevision和 `templateSample:{sampleId,targetKey,materialSlot}`；创建固定 `previewKind:"authorDraft"`、`committable:false`。PUT input保持kind=authorDraft及同一draft ID，允许更新draft/source修订及试样选择，沿expectedPreviewGeneration/generation切换固定输入；project与authorDraft不能相互切换。正式验证接受expectedDraftRevision/sampleId/targetKey/可选materialSlot/metadata，固定640×360、30fps、12秒、每输出360帧；job输入与报告保留作者来源身份，sourceKind为authorDraft、sourceProfile为author-script-sample-v1。帧、诊断、任务取消和报告沿既有读取入口。

个人配置列表/详情以库expectedRevision读取；create/replace/copy/rename/delete共用严格command union与外层metadata/CAS。完整configuration携带parametersJson字符串、相对目标/读取范围、branchInput、UInt64十进制字符串或null的fixedSeed及overlayLayer；source严格选择固定草稿修订、精确个人配置修订或授权包。包检查与模板可引用kind=configuration的固定包身份；create draft也可从精确个人配置建立。保存合法源码/配置不要求编译或运行验证成功，库变更不静默更新模板/工程快照。

详细行为见[统一API§21](../docs/architecture/backend-api.md#backend-author-p4)。P4有限fresh HTTP已通过167请求／1142断言，证据目录`artifacts/p4-author-01040-r1/http-final1`，其产品版本仍归属0.104.0；本节P5勘误说明不把该证据升级为0.104.1新HTTP验收；P5的独立运行记录见[P5审查报告](../docs/backend-api-p5-closure-audit-20261025.md)。浏览器、跨平台与性能范围不由合同冻结扩大。

## 16. CPU/GPU显式执行选择（0.106.0／1.39.0）

`GET /api/v1/render-backends` 沿client鉴权返回启动默认、`cpu`/`gpu`可用性、实际API（`raster`/`vulkan`）、安全设备摘要或稳定不可用原因。该检查在隔离Worker中实际创建设备、绘制/提交/读回，只表示检查时可用；业务Worker仍核验固定选择，正式渲染成功另看帧或任务结果。

所有公开预览创建、工程/作者正式验证、导出和普通场景测量接受可选 `renderBackend`。公开值严格为小写 `cpu|gpu`；`vulkan`、`auto`、空串和其它大小写拒绝。创建/任务省略或null使用启动默认，已有预览输入更新/候选替换省略或null保留原选择；候选测量省略或null使用候选已固定的选择。部署默认仍由启动时的 `MAKO_RENDER_BACKEND=cpu|vulkan` 固定，前端偏好由前端维护，不写工程内容、历史或服务端全局开关。GPU不可用/执行失败不回落CPU。

`PUT /api/v1/preview-sessions/{id}/render-backend` 必须携带 `expectedPreviewGeneration`、非null的 `renderBackend` 和metadata，返回200 `PreviewSessionResponse`。适用于project、authorDraft、template、presetCandidate、editCandidate，保留原固定来源与媒体闭包。相同后端通过CAS后no-op；不同后端准备成功并再次核对身份/generation后才换代、清帧和失效旧输出。准备失败保留原输入/代次/帧，成功后前端采用返回generation重新请求帧；原来源切换限制继续保持。

预览/帧/事件、job input及其validation/export input、验证/导出报告和测量响应回显固定选择。排队/运行任务不随后续偏好变化，恢复读取不重新执行；历史任务、报告或旧适配器缺少选择字段时仍为未知/省略或null，不推断为CPU。详细行为和错误见[统一API§25](../docs/architecture/backend-api.md#render-backend-selection)，分层门禁与有限HTTP证据见[验收报告](../docs/render-backend-api-acceptance-20261026.md)和[实施计划](../docs/backend-render-backend-api-plan.md)。本批HTTP不包含浏览器/跨平台/性能、独立Runtime内容oracle或CPU/GPU位级像素相同结论。

## 17. W8 作者工作流增量（0.108.0／1.40.0）

新增 profile 作者草稿分页发现与显式 claim、完整包文本读取/原子保存、源码修订历史，以及作者草稿和个人配置库的认证 `.mkfx` 下载。claim 保持内容与所有权双 CAS、活动 owner 保护和普通 owner ACL；包编辑保持非文本闭包并支持可选配置原子迁移；历史按内容修订排序而非时间排序。无变化源码保存保留修订和编译摘要，`canCompile` 同时要求参考集与当前源码含 C#。完整模板校验通过既有错误 envelope 返回具体 field/failureCode。详细预算、错误和生命周期见[行为§21](../docs/architecture/backend-api.md#backend-author-p4)，调用顺序见[速查§8](frontend-workflows.md#8-作者草稿和个人配置库闭环)，验收见[修复记录](../docs/backend-w8-authoring-fixes-20261030.md)。
