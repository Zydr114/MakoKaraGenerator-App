# MakoKara MCP 能力覆盖清单

从[分期方案](makokara-mcp.md#3-工具如何落到-http-能力)进入。使用方法见[本机 Agent 指南](../makokara-mcp.md)。核对对象是[冻结的 HTTP 合同](../../backend/web/openapi.json)、[宿主工具](../../backend/src/MakoKaraGenerator.Backend.Server/Mcp/)和编辑器可见的操作。合同更新时一起修改这份清单。

「直接」对应现有工具或参数。「组合」能通过一个或多个工具得到同类结果。「部分」须阅读最后一列的限制。「缺口」表示当前 Agent 无法完成该操作。「宿主」表示内部传输、设备或会话管理。「用户」表示个人偏好、授权和人工决策。所有入口仍受当前授权、工程修订、制作轮与部署能力限制。命令有入口只能证明可以请求，实际结果还要经过宿主校验。

## 当前工程的委托边界

- **工程命令。** 109 个具名命令包括 101 个批次子项、外层 `project.applyEdits` 和 7 个独立命令。命令列表按授权显示，写入还要核对制作轮和工程修订。读写仅限当前绑定的工程。
- **素材与作业。** 只接收本次授权的素材、计划与任务。工程原有的媒体可用预览和波形核对，不向 Agent 公开 GUI 持有的文件句柄或任意路径。歌词和成片按块交付。工程保存需用户额外指定允许的目标。
- **共享库与网络。** 模板、作者草稿、个人配置和模型写入需要库权限。市场与模型下载还需用户允许联网。关闭授权不会撤销已提交到共享库的修改。
- **用户接手。** 仅在用户明确要求时，Agent 可发起一项待处理请求。用户可以拒绝。接受工程操作后暂停写入，切换工程需重新授权。接受共享时由用户选择草稿和修订。Agent 无法借此浏览文件系统、最近记录或其他草稿。
- **批准后交付。** 当前工程与最近批准的修订一致时，可省略制作轮次进行验证、歌词与成片导出及已授权的工程保存。新修改和音频分析仍需制作轮。审批不会自动保存、导出或恢复已暂停的写入。

## HTTP 方法

`P` 代表 `/api/v1/project-sessions/{id}`，其他路径均省略 `/api/v1`。每个显式 HTTP 方法单独登记，包括 HEAD。`/mcp` 是独立监听的传输入口，工具内部复用业务服务。

### 接入、身份与部署

| HTTP | 状态 | MCP | 范围 |
| --- | --- | --- | --- |
| `GET /health/live`、`GET /runtime-info` | 宿主 | — | 启动检查与宿主信息 |
| `POST /clients`、`POST /clients/{id}/heartbeat`、`GET /clients/{id}/state`、`GET /events` | 宿主 | — | GUI 身份、租约、事件重连与状态恢复 |
| `GET /mcp/status`、`POST /mcp/grants`、`POST /mcp/grants/{id}/pause`、`DELETE /mcp/grants/{id}` | 用户 | — | 用户查看和管理授权，Agent 无权颁发、恢复或扩大授权 |
| `POST /mcp/grants/{id}/respond` | 用户 | — | 仅 GUI 用户决定接受或拒绝请求。请求 ID、当前工程及共享草稿修订须匹配 |
| `GET /capabilities` | 部分 | `mako_capabilities`、`mako_describe`、`mako_help` | 按部署与授权查询能力、限制和命令结构，内部传输及 GUI 专属功能不必由 Agent 调用 |
| `GET /analysis-capabilities`、`GET /export-capabilities`、`GET /validation-capabilities`、`GET /render-backends` | 直接 | `mako_capabilities` | 查看音频分析、导出、验证和渲染设备能力。实际运行仍由宿主与 Worker 检查 |

### 文件与工程生命周期

| HTTP | 状态 | MCP | 范围 |
| --- | --- | --- | --- |
| `GET /file-roots`、`GET /file-roots/{rootGrantId}/entries`、`POST /file-handles` | 用户 | — | 文件位置由用户选择，Agent 不能浏览根目录或自行签发句柄 |
| `POST /assets` | 直接 | `mako_asset_import` | 按用途从临时投递目录或桌面授权目录读取普通文件，也可分块上传歌词、音轨、背景、效果包、模板归档、作者资源或音频模型。素材与授权绑定 |
| `GET /assets/{id}/content`、`HEAD /assets/{id}/content` | 部分 | `mako_asset_read` | 仅分块回读本次授权登记的素材或查看摘要，不能使用 GUI 或其他授权的资源标识 |
| `POST /project-sessions`、`POST /project-sessions/open-jobs`、`POST /project-sessions/recover-jobs` | 部分 | `mako_request_user`、`mako_status` | 请求用户在 GUI 新建、打开或恢复工程。接受仅表示接手，不能据此认定新工程已打开 |
| `POST P/save-jobs` | 部分 | `mako_job_start`、`mako_job_read` | 用户允许保存时，可向当前工程位置或指定的另存目标写入。返回保存修订、当前修订和脏状态 |
| `POST P/close` | 部分 | `mako_request_user` | 请求用户关闭当前工程，未保存的编辑、批注和活动任务由用户处理 |
| `GET /recent-projects`、`POST /recent-projects/{entryId}/open-grant` | 部分 | `mako_request_user` | 可以请求用户从最近记录选取工程。返回值不含最近列表和文件授权 |
| `DELETE /recent-projects`、`DELETE /recent-projects/{entryId}` | 用户 | — | 用户自行管理跨工程的最近记录 |
| `GET /recovery-candidates` | 部分 | `mako_request_user` | 请求用户从 GUI 查看并选取恢复候选。Agent 只得到自己制作轮的恢复点标识 |

### 当前工程

| HTTP | 状态 | MCP | 范围 |
| --- | --- | --- | --- |
| `GET P` | 部分 | `mako_attach`、`mako_status` | 已授权工程的摘要和修订，隐藏文件路径等信息 |
| `POST P/commands` | 组合 | `mako_edit`、`mako_command`、`mako_describe` | 应用或更新模板后，styleDiagnostics 汇总静态覆盖来源。具名工程命令分两条路径执行，详见下表。重试复用原操作 ID 和载荷 |
| `GET P/history` | 直接 | `mako_project_read` | 按当前修订读取历史。撤销与重做命令另列 |
| `GET P/settings`、`GET P/colors`、`GET P/performers` | 直接 | `mako_project_read` | 设置、配色与演唱者 |
| `GET P/lyrics/branches`、`GET P/lyrics/window` | 直接 | `mako_project_read` | 枚举分支并按同一修订分页 |
| `GET P/lyrics/lines` | 组合 | `mako_project_read` | 从分支窗口读取所需行 |
| `GET P/orchestration`、`GET P/orchestration/geometry`、`GET P/orchestration/line-local-transform`、`GET P/orchestration/line-presentation` | 直接 | `mako_project_read` | 编排、几何参考、单句变换与呈现。overview 汇总手调属性和模板，并按页列出非默认逐句变换 |
| `POST P/orchestration/measurements` | 部分 | `mako_project_read` | 布局或指定时刻的几何元素分页，未开放所有渲染参数与内嵌位图 |
| `GET P/style` | 直接 | `mako_project_read` | 按目标种类与对象 ID 读取原始样式 |
| `GET P/resources` | 部分 | `mako_project_read` | 按页返回资源身份与摘要，隐藏 GUI 素材句柄和下载地址 |
| `GET P/resolved-style` | 直接 | `mako_project_read` | 对象解析后的静态样式，像素效果另需取帧 |
| `GET P/preset-applications`、`GET P/preset-applications/{applicationId}/snapshot`、`GET P/preset-applications/{applicationId}/recipes` | 直接 | `mako_project_read` | 应用列表、固定快照与配方 |
| `GET P/waveform`、`GET P/waveform/peaks`、`HEAD P/waveform/peaks` | 组合 | `mako_project_read` | 先取波形描述，再指定层级分段读取峰值数对 |
| `GET /fonts` | 直接 | `mako_project_read` | 按字体名筛选和分页 |
| `POST /fonts/inspect`、`POST /style-expressions/evaluate` | 直接 | `mako_evaluate` | 当前工程检查字形与回退，或按指定配色试算样式表达式 |
| `POST /lyrics-import-plans` | 直接 | `mako_lyrics_import_plan` | 预读本授权上传的歌词、分支及解析诊断。使用同一份素材和选项提交导入命令 |
| `POST P/lyrics-export-plans`、`POST P/lyrics-exports` | 直接 | `mako_lyrics_export` | 先核对分支、格式和损失，再用本授权计划与明确的损失选择生成文件 |
| `GET /lyrics-exports/{id}/content`、`HEAD /lyrics-exports/{id}/content` | 组合 | `mako_lyrics_export_read` | 按偏移读取本授权的导出文件，完成后核对大小和摘要 |

### 效果包与模板

| HTTP | 状态 | MCP | 范围 |
| --- | --- | --- | --- |
| `POST /effect-packages/inspect` | 部分 | `mako_mkfx_inspect` | 仅检查本授权上传、导出或从市场获取的效果包 |
| `POST /drafts`、`GET /drafts/{id}` | 部分 | `mako_draft_write`、`mako_draft_read` | 从五类骨架、上传包或配置派生草稿。只可访问本授权的草稿，后续操作同样受限 |
| `GET /drafts`、`DELETE /drafts/{id}` | 部分 | `mako_draft_read`、`mako_draft_delete` | 列出本授权创建或用户明确共享的草稿。只能按精确修订删除本授权创建的草稿，并可用 `restore=true` 恢复。无法删除用户共享的草稿 |
| `GET /profile/author-drafts`、`POST /profile/author-drafts/{id}/claim` | 用户 | — | 个人历史草稿的浏览与接管由用户完成。用户可在 GUI 选定当前草稿后分享 |
| `GET /drafts/{id}/source-inspection`、`GET /drafts/{id}/source-revisions`、`GET /drafts/{id}/sources` | 组合 | `mako_draft_read` | 检查声明、查询历史，从包文件读取源码 |
| `POST /drafts/{id}/source-revision-jobs`、`POST /drafts/{id}/adopt-source-revision` | 组合 | `mako_draft_write` | 只改 C# 时合并为完整源码修订，采用仍须显式指定当前修订 |
| `GET /drafts/{id}/package-files`、`PUT /drafts/{id}/package-files` | 部分 | `mako_draft_read`、`mako_draft_write` | 读取清单与文件，修改文本和清单，替换已声明的图片或字体。新增二进制文件仍需重打包 |
| `GET /drafts/{id}/package` | 组合 | `mako_draft_read`、`mako_draft_write` | 从指定源码修订分块读包，也可转为本授权的包素材 |
| `POST /drafts/{id}/package-file-replacement-inspection` | 组合 | `mako_asset_import`、`mako_draft_read` | 使用本授权上传的作者素材检查指定资源的替换 |
| `GET /drafts/{id}/compilation`、`POST /drafts/{id}/compilation-jobs`、`GET /jobs/{id}/compilation-result` | 组合 | `mako_draft_write`、`mako_draft_read`、`mako_compile` | 编译草稿当前修订并查询结果，也能直接编译已上传包的指定导出 |
| `POST /drafts/{id}/validation-jobs` | 组合 | `mako_draft_validate`、`mako_job_read` | 按草稿和源码修订发起独立验证，读取任务状态及诊断 |
| `PUT /drafts/{id}/configuration` | 直接 | `mako_configuration_write` | 按修订更新草稿配置 |
| `GET /script-configurations`、`GET /script-configurations/{id}`、`GET /script-configurations/{id}/package` | 组合 | `mako_configuration_read` | 列出个人脚本配置，查看详情并分块读取包 |
| `POST /script-configurations/commands` | 部分 | `mako_configuration_write` | 个人配置库的写入范围见下方库命令表，备份可恢复为新配置 |
| `GET /template-libraries`、`GET /template-libraries/{id}/templates`、`GET /template-libraries/{id}/templates/detail` | 直接 | `mako_template_read` | 内置库与个人库，详情采用完整定义 |
| `POST /template-libraries/{id}/commands` | 部分 | `mako_template_write` | 个人库支持创建、替换、复制、改名和删除，创建与替换使用完整定义 |
| `POST /template-libraries/{id}/exports`、`POST /template-libraries/{id}/imports/preflight`、`POST /template-libraries/{id}/imports` | 直接 | `mako_template_transfer` | 指定模板导出归档。向个人库导入前须预检本授权上传的归档，通过后生成新模板 |
| `GET /template-transfers/{id}/archive`、`HEAD /template-transfers/{id}/archive` | 组合 | `mako_template_read` | 分块读取本次授权导出的 .mktpl 与摘要 |
| `POST /template-preview-options`、`POST /template-preview-sessions` | 组合 | `mako_template_sample` | 查询试样选项，针对已保存模板或临时完整定义取帧 |
| `POST P/preset-application-previews` | 组合 | `mako_template_preview` | 在当前工程预演指定模板与目标并取帧，不提交应用 |

### 预览与反馈

| HTTP | 状态 | MCP | 范围 |
| --- | --- | --- | --- |
| `POST /preview-sessions`、`GET /preview-sessions/{id}`、`POST /preview-sessions/{id}/frame-requests`、`POST /preview-sessions/{id}/close` | 组合 | `mako_frame`、`mako_template_preview`、`mako_template_sample`、`mako_draft_sample` | 在当前工程或独立试样中取帧，工具负责创建和关闭短时预览会话 |
| `PUT /preview-sessions/{id}/input`、`PUT /preview-sessions/{id}/render-backend` | 组合 | `mako_frame`、`mako_template_preview` | 新请求选择工程或模板、修订和设备，GUI 播放头不变 |
| `GET /preview-frames/{id}/content`、`HEAD /preview-frames/{id}/content`、`GET /preview-frames/{id}/inspection`、`GET /preview-sessions/{id}/diagnostics` | 组合 | `mako_frame`、`mako_template_preview` | 响应含 PNG、帧信息、检查投影和诊断 |
| `GET /gpu-preview-streams`、`POST /gpu-preview-streams`、`GET /gpu-preview-streams/{id}`、`DELETE /gpu-preview-streams/{id}`、`PUT /gpu-preview-streams/{id}/size`、`PUT /gpu-preview-streams/{id}/source` | 宿主 | — | 持续呈现与原生纹理由 GUI 管理 |
| `GET P/collaboration` | 部分 | `mako_status`、`mako_review_read` | 读取最新轮或按标识读取历史轮。用户提交前隐藏反馈和批注 |
| `POST P/collaboration` | 用户 | — | 用户发起、起草、提交、批准、对齐和重开。Agent 的送审与回复走独立工具 |
| `GET P/collaboration/previews/{artifactId}/frames/{frameIndex}` | 直接 | `mako_review_frame` | 按送审轮次、快照和帧号取 PNG |
| `GET P/collaboration/media/{artifactId}` | 部分 | `mako_review_frame` | 旧版成片只可按帧读取，不能下载整片 |

### 分析、验证和正式导出

| HTTP | 状态 | MCP | 范围 |
| --- | --- | --- | --- |
| `POST P/validation-jobs`、`GET /jobs/{id}/validation-result`、`GET /jobs/{id}/validation-diagnostics` | 组合 | `mako_validate`、`mako_validation_read`、`mako_job_start`、`mako_job_read` | 保留工程验证专用工具。通用任务工具还支持读取完整报告和分页诊断 |
| `GET /jobs/{id}` | 部分 | `mako_job_read` | 只读本授权发起的作业状态、进度和结果摘要，隐藏 GUI 句柄和路径 |
| `POST /jobs/{id}/cancel` | 直接 | `mako_job_cancel` | 请求取消本授权登记且宿主可取消的任务，通过状态查询确认终态 |
| `POST P/analysis-jobs`、`GET /jobs/{id}/analysis-result`、`HEAD /jobs/{id}/analysis-result` | 组合 | `mako_job_start`、`mako_job_read` | 启动音频分析，分块读取结果。采用需另行提交独立命令 |
| `GET /audio-models` | 直接 | `mako_audio_models` | 查询模型清单与本地可用性 |
| `POST /audio-models`、`POST /audio-models/{id}/content`、`POST /audio-models/{id}/download` | 部分 | `mako_audio_model_write`、`mako_asset_import` | 注册自定义模型，导入本授权上传且 SHA-256 一致的 ONNX 文件。联网下载限内置目录，不接受自定义 URL，模型最大 128 MiB |
| `POST /audio-export-plan`、`POST P/export-jobs`、`GET /jobs/{id}/export-result`、`GET /jobs/{id}/export-diagnostics`、`GET /jobs/{id}/export-preview` | 组合 | `mako_audio_plan`、`mako_job_start`、`mako_job_read` | 核对音轨计划，提交正式导出，轮询结果并按需读取诊断、报告和预览帧 |
| `GET /jobs/{id}/export-content`、`HEAD /jobs/{id}/export-content`、`GET /jobs/{id}/export-files/{fileName}`、`HEAD /jobs/{id}/export-files/{fileName}` | 组合 | `mako_job_read` | 分块读取本授权的导出产物，多文件使用输出清单中的文件名 |

## 具名命令

### 工程命令

`mako_describe` 的 `commandTypes` 列出可放进 `mako_edit` 的 `edits` 数组的命令，`standaloneCommandTypes` 列出 `mako_command` 的单个 `command` 对象类型。查单项时按响应中的 `tool` 选择入口。两类接口互不嵌套。

| 工程命令 | 状态 | MCP | 范围 |
| --- | --- | --- | --- |
| `project.applyEdits` | 组合 | `mako_edit` | 外层原子批次，不能递归嵌套 |
| `project.rename` | 直接 | `mako_edit` | 修改工程名称 |
| `history.undo`、`history.redo` | 直接 | `mako_command` | 只移动本轮 Agent 连续产生的历史。按 `round.undoSteps`、`round.redoSteps` 和工程修订判断，用户插入编辑后需重新核对并开新轮 |
| `lyrics.importAsset` | 直接 | `mako_command` | 本授权的歌词素材，支持目标分支、格式、编码和切分选项 |
| `audio.replaceAsset`、`composition.setBackgroundAsset` | 直接 | `mako_command` | 限本授权上传的对应音频、图片或视频。准备完成后再次核对授权及工程修订 |
| `audio.clear` | 直接 | `mako_command` | 单独清除音轨和关联分析，可在本轮撤销 |
| `audio.analysis.apply` | 直接 | `mako_command` | 只能采用本授权启动的匹配音源的已完成分析作业 |
| `audio.analysis.clear` | 直接 | `mako_edit` | 清除已采用的分析数据 |
| `lyrics.setTimeRange`、`lyrics.stampTokenStart`、`lyrics.stampTokenEnd`、`lyrics.clearTokenTime`、`lyrics.nudgeTokenTime`、`lyrics.shiftLine`、`lyrics.setTokenTimes` | 直接 | `mako_edit` | 时间范围、打点与微调 |
| `lyrics.strikeBeat`、`lyrics.closeBeat`、`lyrics.togglePhraseEndHint`、`lyrics.clearLineTiming`、`lyrics.clearBranchTiming` | 直接 | `mako_edit` | 节拍、停顿与批量清除时间 |
| `lyrics.setLineText`、`lyrics.addLine`、`lyrics.duplicateLine`、`lyrics.removeLine`、`lyrics.splitLine`、`lyrics.mergeLines`、`lyrics.appendText`、`lyrics.applyTextDiff` | 直接 | `mako_edit` | 编辑正文与行 |
| `lyrics.addBranch`、`lyrics.addTranslationBranch`、`lyrics.configureBranch`、`lyrics.removeBranch`、`lyrics.linkPrimaryLine` | 直接 | `mako_edit` | 分支、翻译与对照 |
| `lyrics.splitToken`、`lyrics.mergeToken`、`lyrics.reorderToken`、`lyrics.resplitLine`、`lyrics.resplitBranch` | 直接 | `mako_edit` | 字词切分与排序 |
| `lyrics.setRubyText`、`lyrics.setRubySegments`、`lyrics.setRubySegmentTime`、`lyrics.clearRubySegmentTime`、`lyrics.setRubySegmentText`、`lyrics.addRubySegment`、`lyrics.removeRubySegment`、`lyrics.reorderRubySegments`、`lyrics.setRubySegmentTimes` | 直接 | `mako_edit` | 注音内容、分段及时间 |
| `performers.add`、`performers.update`、`performers.reorder`、`performers.remove`、`lyrics.setPerformers` | 直接 | `mako_edit` | 演唱者及分配 |
| `composition.setCanvasSize`、`composition.setFrameRate`、`composition.setMotionBlur`、`composition.setOutputDuration`、`composition.useLyricsEnd`、`composition.useAudioDuration` | 直接 | `mako_edit` | 画布、帧率、运动模糊和时长 |
| `composition.setBackgroundColor`、`composition.clearBackground`、`composition.setBackgroundFit`、`composition.setBackgroundPlayback` | 直接 | `mako_edit` | 纯色和已有背景的呈现 |
| `orchestration.setDefaultContainer`、`orchestration.setLayoutDefaultPlacement`、`orchestration.previewBasicLayout`、`orchestration.applyBasicLayout`、`orchestration.setLayoutKind`、`orchestration.setLayoutSettings` | 直接 | `mako_edit` | 默认容器与排版 |
| `orchestration.setNode`、`orchestration.createNode`、`orchestration.removeNode`、`orchestration.reparent`、`orchestration.reorderChildren`、`orchestration.copySubtree` | 直接 | `mako_edit` | 结构树 |
| `orchestration.addSlot`、`orchestration.reorderSlots`、`orchestration.setSlotAnimation`、`orchestration.setProgramAnimationPolicy` | 直接 | `mako_edit` | 槽位与演出策略 |
| `orchestration.setNodeGeometry`、`orchestration.setParagraphs`、`orchestration.setLineLocalTransform`、`orchestration.setStack`、`orchestration.setTextBlocks` | 直接 | `mako_edit` | 几何、段落、单句、堆叠和文本块 |
| `orchestration.createClip`、`orchestration.renameClip`、`orchestration.setClipContainer`、`orchestration.deleteClip`、`orchestration.setClipMembers`、`orchestration.splitClip`、`orchestration.mergeClips` | 直接 | `mako_edit` | 片段与成员 |
| `orchestration.setProgramLeadInStyle`、`orchestration.createLeadIn`、`orchestration.updateLeadIn`、`orchestration.deleteLeadIn`、`orchestration.setLeadInGeneration`、`orchestration.previewLeadInGeneration`、`orchestration.applyLeadInGeneration`、`orchestration.deleteLeadInAndExclude` | 直接 | `mako_edit` | 前奏提示样式和生成 |
| `styles.patch`、`styles.restore` | 直接 | `mako_edit` | 样式修改与还原 |
| `presetApplications.apply`、`presetApplications.update` | 直接 | `mako_edit` | 另需模板库权限与精确的库修订 |
| `presetApplications.setEnabled`、`presetApplications.patchRecipeOverride`、`presetApplications.restoreRecipeOverride`、`presetApplications.forkToTargets`、`presetApplications.remove` | 直接 | `mako_edit` | 操作已有模板应用及覆盖 |

### 模板与脚本配置命令

表中用 `template` 与 `configuration` 区分两个入口，实际传参只写点号后的 `type`。

| 库命令 | 状态 | MCP | 范围 |
| --- | --- | --- | --- |
| `template.create`、`template.replace` | 部分 | `mako_template_write` | 仅 `personal` 的 `full` 定义，包引用检查授权与工程来源 |
| `template.copy`、`template.rename`、`template.delete` | 直接 | `mako_template_write` | 复制至个人库。替换、改名和删除前保留归档备份，工程撤销不影响共享库 |
| `configuration.create`、`configuration.replace`、`configuration.copy`、`configuration.rename`、`configuration.delete` | 部分 | `mako_configuration_write` | 按个人配置及修订执行配置命令，工程撤销不回滚共享配置 |

## GUI 动作

按[页面和工程菜单](../../frontend/src/editor/shell/AppBar.tsx)、[应用设置](../../frontend/src/editor/shell/AppSettings.tsx)、编辑器中的主要操作与[桌面桥接](../../frontend/src/vite-env.d.ts)分组。GUI 选中的对象和播放位置属于用户。Agent 使用稳定对象 ID、时间和工程修订操作同一份数据。

| GUI | 状态 | MCP | 范围 |
| --- | --- | --- | --- |
| `page.home` | 部分 | `mako_request_user` | 已有绑定可请求用户新建、打开、选择最近工程或恢复工程。首次选择工程、打开示例仍需 GUI |
| `page.lyrics` | 部分 | `mako_project_read`、`mako_edit`、`mako_lyrics_import_plan`、`mako_command` | 导入文件、改词、打轴及分配演唱者。自动注音的范围见下方 |
| `page.picture` | 部分 | `mako_round_begin`、`mako_frame`、`mako_edit`、`mako_round_publish`、`mako_round_end`、`mako_review_reply` | 带恢复点制作、抽帧、交回及回复已提交的批注，用户保留当前选区与播放控制 |
| `page.appearance`、`page.orchestration` | 组合 | `mako_project_read`、`mako_edit`、`mako_frame` | 旧版页面复用样式和编排命令，抽帧检查结果 |
| `page.library` | 部分 | `mako_template_read`、`mako_template_write`、`mako_template_preview`、`mako_template_sample`、`mako_template_transfer` | 管理个人模板、归档转移、独立试样及工程内试映，内置库只读 |
| `page.market`、`market.discover`、`market.all` | 部分 | `mako_market_read`、`mako_market_import` | 查询官方市场和详情，检查兼容性与摘要后导入为本授权效果包。安装与应用需显式操作 |
| `market.saved` | 用户 | — | 本机收藏留在 GUI 管理 |
| `page.export` | 组合 | `mako_audio_plan`、`mako_job_start`、`mako_job_read`、`mako_job_cancel` | 正式导出、进度与预览、诊断、取消及成片读回 |
| `menu.exportLyrics` | 组合 | `mako_lyrics_export`、`mako_lyrics_export_read` | 歌词导出规划、确认和文件读回 |
| `menu.saveAs` | 部分 | `mako_job_start` | 仅向用户明确选择并授权的另存目标保存 |
| `menu.close` | 部分 | `mako_request_user` | 由用户在 GUI 处理关闭请求 |
| `menu.console` | 宿主 | — | 协议控制台属于本机调试工具 |
| `review.start`、`review.draft`、`review.submit`、`review.approve`、`review.align`、`review.reopen` | 用户 | — | 批注与审批由人发起。Agent 读取已提交意见和回复走独立工具 |
| `request.new`、`request.open`、`request.recent`、`request.recover`、`request.close` | 部分 | `mako_request_user`、`mako_status` | 一次只允许一项请求。用户接受后暂停写入，实际工程选择、保存与关闭由 GUI 处理 |
| `request.shareDraft` | 部分 | `mako_request_user`、`mako_status`、`mako_draft_read` | 需库权限。由用户指定草稿，Agent 不能在请求中选择草稿 ID |
| `settings.agent` | 部分 | `mako_attach`、`mako_help`、`mako_status`、`mako_detach` | 用户决定端口与权限。Agent 可查看说明、核对和撤销自己的授权 |
| `settings.appearance`、`settings.market`、`settings.shortcuts` | 用户 | — | 本机主题、旧版界面、市场参数与快捷键 |
| `line.insertAfter`、`line.duplicate`、`line.remove`、`line.resplit`、`line.link`、`line.leadIn` | 组合 | `mako_project_read`、`mako_edit` | 以分支和行标识编辑，替代歌词行菜单的选择和确认 |
| `phonetics.prepare`、`phonetics.split`、`phonetics.furigana` | 部分 | `mako_edit` | 能写入已决定的切分与注音，未调用编辑器的词典与冲突处理界面 |
| `draft.config`、`draft.validation` | 组合 | `mako_configuration_read`、`mako_configuration_write`、`mako_draft_validate`、`mako_job_read` | 编辑配置、运行独立草稿验证并查阅结果，范围限本次授权 |
| `draft.source` | 部分 | `mako_draft_read`、`mako_draft_write`、`mako_request_user` | 可以修改本授权创建或用户共享的草稿，编译、采用与取包均需核对修订 |
| `files.dataDirectories`、`files.suggestSaveLocation`、`files.revealInFolder` | 用户 | — | 个人目录、保存位置与系统文件管理器 |
| `files.pickOpenProject`、`files.pickOpenProjectDirectory`、`files.pickSaveProject`、`files.grantInAuthorizedDirectory`、`files.grantDroppedProject` | 用户 | — | 系统对话框与拖放授权，需要用户选择输入与目标 |
| `files.pickMcpImportDirectory` | 用户 | — | 用户在桌面对话框选择本次授权可读的素材目录。选择不授予工程打开或保存权限 |
| `files.pickExportDirectory`、`files.writeExportFiles` | 用户 | — | 本地导出目标与写入确认。正式导出能力另见 HTTP 表 |
| `links.consumePendingDeepLink`、`links.onDeepLink`、`links.getProtocolStatus`、`links.registerProtocol`、`links.openExternal` | 用户 | — | 深链安装确认、协议注册和外部页面 |
| `preview.previewConfig`、`preview.consumerId`、`preview.attachPreview`、`preview.setPlaybackState`、`preview.readPreviewState`、`preview.detachPreview`、`preview.onPreviewState` | 宿主 | — | [原生预览传输](../../frontend/src/protocol/gpu-preview.ts)和用户播放状态 |
| `preview.acceptanceEnabled`、`preview.injectAcceptanceFailure`、`preview.setAcceptanceVisibility` | 宿主 | — | 预览故障与可见性验收，仅供测试 |

### 需要人工复核的交互

- **批注与送审。** 用户点选、框选、标出首末帧或填写总体意见，只有用户能提交和批准。Agent 通过 `mako_review_read` 与 `mako_review_frame` 查看已提交的意见和原帧，再用 `mako_review_reply` 逐条回复。对比父轮和本轮时应使用相同时间，帧率不同时应分别换算帧号。
- **选区与工作区。** [画面工作区](../../frontend/src/editor/picture/PicturePage.tsx)的选择、缩放、播放头、循环和[分栏偏好](../../frontend/src/editor/workspace/layout-prefs.ts)不随工程交接。由用户决定是否把选中对象关联到批注。
- **文件与外部来源。** 浏览器下载、系统文件选择、剪贴板、[市场安装](../../frontend/src/editor/market/market-installer.ts)与个人词典含本地副作用，测试时需另查授权和取消路径。

## 如何验证

从仓库根运行 `node --test tests/mcp-coverage.test.mjs`，也可运行 `pnpm run test:root`。[覆盖检查](../../tests/mcp-coverage.test.mjs)由[现有 CI](../../.github/workflows/ci.yml)执行，统计以当前合同为准。

- 为新方法或具名命令逐项登记，删除失效项。用行内代码写精确名称，同一格可用顿号分隔，不使用通配符。批内子项和外层命令须匹配 `mako_edit`，独立命令须同时匹配宿主允许列表与 `mako_command`。
- 新增 MCP 工具时给出作用范围，并同步更新用户指南。新增页面、工程菜单项、设置标签、歌词行动作、注音步骤、市场和草稿标签、批注决策、用户请求、桌面桥接方法也需要归类。
- 自动检查发现未登记、重复和失效的标识。它不运行渲染器，也不证明每个参数、工作流和授权边界正确。变更后仍需按[验收方案](makokara-mcp.md#7-开发次序与验收)运行相应集成测试。
