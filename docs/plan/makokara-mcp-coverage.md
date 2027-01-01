# MakoKara MCP 能力覆盖清单

从[分期方案](makokara-mcp.md#3-工具如何落到-http-能力)进入。使用方法见[本机 Agent 指南](../makokara-mcp.md)。核对对象是[冻结的 HTTP 合同](../../backend/web/openapi.json)、[宿主工具](../../backend/src/MakoKaraGenerator.Backend.Server/Mcp/)和编辑器可见的操作。合同更新时一起修改这份清单。

「直接」对应现有工具或参数。「组合」能通过一个或多个工具得到同类结果。「部分」须阅读最后一列的限制。「缺口」表示当前 Agent 无法完成该操作。「宿主」表示内部传输、设备或会话管理。「用户」表示个人偏好、授权和人工决策。所有入口仍受当前授权、工程修订、制作轮与部署能力限制。命令有入口只能证明可以请求，实际结果还要经过宿主校验。

## 下一步优先级

1. **先保证工程修改可控。** 为单独命令建立授权、修订检查和重试回执。撤销重做必须分辨用户与 Agent 的改动。导入时需要绑定可用的资产和作业，防止引用其他会话的文件或结果。
2. **补齐从素材到交付的路径。** 支持歌词导入与导出、音频分析与采用、工程保存、正式视频导出、结果回读和取消。文件范围由用户选择，作业仅限当前授权发起的任务。
3. **补齐创作环境。** 补充独立试样与验证、个人脚本配置、模板归档和市场选包。先确定跨工程共享数据的授权与恢复方式。

## HTTP 方法

`P` 代表 `/api/v1/project-sessions/{id}`，其他路径均省略 `/api/v1`。每个显式 HTTP 方法单独登记，包括 HEAD。`/mcp` 是独立监听的传输入口，工具内部复用业务服务。

### 接入、身份与部署

| HTTP | 状态 | MCP | 范围 |
| --- | --- | --- | --- |
| `GET /health/live`、`GET /runtime-info` | 宿主 | — | 启动检查与宿主信息 |
| `POST /clients`、`POST /clients/{id}/heartbeat`、`GET /clients/{id}/state`、`GET /events` | 宿主 | — | GUI 身份、租约、事件重连与状态恢复 |
| `GET /mcp/status`、`POST /mcp/grants`、`POST /mcp/grants/{id}/pause`、`DELETE /mcp/grants/{id}` | 用户 | — | 用户查看和管理授权，Agent 无权颁发、恢复或扩大授权 |
| `GET /capabilities` | 部分 | `mako_describe`、`mako_help` | 可查命令与使用说明，未投影全部宿主特性和限制 |
| `GET /analysis-capabilities`、`GET /export-capabilities`、`GET /validation-capabilities`、`GET /render-backends` | 缺口 | — | 缺少完整的分析、导出、验证能力和设备枚举。指定设备采样只验证本次请求 |

### 文件与工程生命周期

| HTTP | 状态 | MCP | 范围 |
| --- | --- | --- | --- |
| `GET /file-roots`、`GET /file-roots/{rootGrantId}/entries`、`POST /file-handles` | 缺口 | — | 无文件选择与获授权目录句柄 |
| `POST /assets` | 部分 | `mako_asset_import` | 仅分块上传 .mkfx。没有歌词、音频和背景素材的通用上传 |
| `GET /assets/{id}/content`、`HEAD /assets/{id}/content` | 缺口 | — | 无通用素材元数据和原始字节读取 |
| `POST /project-sessions`、`POST /project-sessions/open-jobs`、`POST /project-sessions/recover-jobs` | 缺口 | — | 只能绑定已选工程，无法新建、打开或恢复其他工程 |
| `POST P/save-jobs`、`POST P/close` | 缺口 | — | 制作轮、恢复点和送审均不会保存或关闭工程 |
| `GET /recent-projects`、`DELETE /recent-projects`、`DELETE /recent-projects/{entryId}`、`POST /recent-projects/{entryId}/open-grant` | 缺口 | — | 未开放跨工程的最近列表管理与打开授权 |
| `GET /recovery-candidates` | 缺口 | — | 无法浏览恢复候选，Agent 只得到自己制作轮的恢复点标识 |

### 当前工程

| HTTP | 状态 | MCP | 范围 |
| --- | --- | --- | --- |
| `GET P` | 部分 | `mako_attach`、`mako_status` | 已授权工程的摘要和修订，隐藏文件路径等信息 |
| `POST P/commands` | 部分 | `mako_edit`、`mako_describe` | 批量编辑及其子项，详见下方命令表 |
| `GET P/history` | 直接 | `mako_project_read` | 按当前修订读取历史。撤销与重做命令另列 |
| `GET P/settings`、`GET P/colors`、`GET P/performers` | 直接 | `mako_project_read` | 设置、配色与演唱者 |
| `GET P/lyrics/branches`、`GET P/lyrics/window` | 直接 | `mako_project_read` | 枚举分支并按同一修订分页 |
| `GET P/lyrics/lines` | 组合 | `mako_project_read` | 从分支窗口读取所需行 |
| `GET P/orchestration`、`GET P/orchestration/geometry`、`GET P/orchestration/line-local-transform`、`GET P/orchestration/line-presentation` | 直接 | `mako_project_read` | 编排、几何参考、单句变换与呈现 |
| `POST P/orchestration/measurements` | 部分 | `mako_project_read` | 布局或指定时刻的几何元素分页，未开放所有渲染参数与内嵌位图 |
| `GET P/style` | 直接 | `mako_project_read` | 按目标种类与对象 ID 读取原始样式 |
| `GET P/resources` | 部分 | `mako_project_read` | 按页返回资源身份与摘要，隐藏 GUI 素材句柄和下载地址 |
| `GET P/resolved-style` | 直接 | `mako_project_read` | 对象解析后的静态样式，像素效果另需取帧 |
| `GET P/preset-applications`、`GET P/preset-applications/{applicationId}/snapshot`、`GET P/preset-applications/{applicationId}/recipes` | 直接 | `mako_project_read` | 应用列表、固定快照与配方 |
| `GET P/waveform`、`GET P/waveform/peaks`、`HEAD P/waveform/peaks` | 组合 | `mako_project_read` | 先取波形描述，再指定层级分段读取峰值数对 |
| `GET /fonts` | 直接 | `mako_project_read` | 按字体名筛选和分页 |
| `POST /fonts/inspect`、`POST /style-expressions/evaluate` | 直接 | `mako_evaluate` | 当前工程检查字形与回退，或按指定配色试算样式表达式 |
| `POST /lyrics-import-plans`、`POST P/lyrics-export-plans`、`POST P/lyrics-exports`、`GET /lyrics-exports/{id}/content`、`HEAD /lyrics-exports/{id}/content` | 缺口 | — | 导入规划、导出规划和获取歌词文件 |

### 效果包与模板

| HTTP | 状态 | MCP | 范围 |
| --- | --- | --- | --- |
| `POST /effect-packages/inspect` | 部分 | `mako_mkfx_inspect` | 仅检查本授权上传的效果包 |
| `POST /drafts`、`GET /drafts/{id}` | 部分 | `mako_draft_write`、`mako_draft_read` | 从五类骨架或已上传的包创建。仅读本授权创建的草稿，后续草稿操作同样受此约束 |
| `GET /drafts`、`DELETE /drafts/{id}` | 缺口 | — | 浏览和删除草稿 |
| `GET /profile/author-drafts`、`POST /profile/author-drafts/{id}/claim` | 缺口 | — | 未开放恢复或接管个人历史草稿 |
| `GET /drafts/{id}/source-inspection`、`GET /drafts/{id}/source-revisions`、`GET /drafts/{id}/sources` | 组合 | `mako_draft_read` | 检查声明、查询历史，从包文件读取源码 |
| `POST /drafts/{id}/source-revision-jobs`、`POST /drafts/{id}/adopt-source-revision` | 组合 | `mako_draft_write` | 只改 C# 时合并为完整源码修订，采用仍须显式指定当前修订 |
| `GET /drafts/{id}/package-files`、`PUT /drafts/{id}/package-files` | 部分 | `mako_draft_read`、`mako_draft_write` | 查看清单与文件，按修订替换文本或清单，未开放任意新增文件 |
| `GET /drafts/{id}/package` | 组合 | `mako_draft_read`、`mako_draft_write` | 从指定源码修订分块读包，也可转为本授权的包素材 |
| `POST /drafts/{id}/package-file-replacement-inspection` | 缺口 | — | 二进制文件替换前的检查 |
| `GET /drafts/{id}/compilation`、`POST /drafts/{id}/compilation-jobs`、`GET /jobs/{id}/compilation-result` | 组合 | `mako_draft_write`、`mako_draft_read`、`mako_compile` | 编译草稿当前修订并查询结果，也能直接编译已上传包的指定导出 |
| `POST /drafts/{id}/validation-jobs` | 缺口 | — | 独立草稿验证。工程验证仅验证已应用结果 |
| `PUT /drafts/{id}/configuration`、`GET /script-configurations`、`POST /script-configurations/commands`、`GET /script-configurations/{id}`、`GET /script-configurations/{id}/package` | 缺口 | — | 保存和管理个人脚本配置、下载配置包 |
| `GET /template-libraries`、`GET /template-libraries/{id}/templates`、`GET /template-libraries/{id}/templates/detail` | 直接 | `mako_template_read` | 内置库与个人库，详情采用完整定义 |
| `POST /template-libraries/{id}/commands` | 部分 | `mako_template_write` | 个人库创建和替换，详见下方模板命令表 |
| `POST /template-libraries/{id}/exports`、`POST /template-libraries/{id}/imports/preflight`、`POST /template-libraries/{id}/imports` | 缺口 | — | 指定模板归档、预检与导入。替换前自动备份仅用于恢复 |
| `GET /template-transfers/{id}/archive`、`HEAD /template-transfers/{id}/archive` | 缺口 | — | 读取归档及下载信息 |
| `POST /template-preview-options`、`POST /template-preview-sessions` | 缺口 | — | 固定试样选项和独立模板预览会话 |
| `POST P/preset-application-previews` | 组合 | `mako_template_preview` | 在当前工程预演指定模板与目标并取帧，不提交应用 |

### 预览与反馈

| HTTP | 状态 | MCP | 范围 |
| --- | --- | --- | --- |
| `POST /preview-sessions`、`GET /preview-sessions/{id}`、`POST /preview-sessions/{id}/frame-requests`、`POST /preview-sessions/{id}/close` | 组合 | `mako_frame`、`mako_template_preview` | 工具创建并关闭独立的短时取帧会话 |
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
| `POST P/validation-jobs`、`GET /jobs/{id}/validation-result`、`GET /jobs/{id}/validation-diagnostics` | 组合 | `mako_validate`、`mako_validation_read` | 当前制作轮发起工程验证，仅查询本授权创建的验证任务 |
| `GET /jobs/{id}` | 部分 | `mako_validation_read` | 仅验证任务进度与终态 |
| `POST /jobs/{id}/cancel` | 缺口 | — | 无独立作业取消入口 |
| `POST P/analysis-jobs`、`GET /jobs/{id}/analysis-result`、`HEAD /jobs/{id}/analysis-result` | 缺口 | — | 音频分析和读取结果 |
| `GET /audio-models`、`POST /audio-models`、`POST /audio-models/{id}/content`、`POST /audio-models/{id}/download` | 缺口 | — | 音频模型枚举、注册、导入和下载 |
| `POST /audio-export-plan`、`POST P/export-jobs`、`GET /jobs/{id}/export-result`、`GET /jobs/{id}/export-diagnostics`、`GET /jobs/{id}/export-preview` | 缺口 | — | 音轨规划、正式导出、结果、诊断与预览 |
| `GET /jobs/{id}/export-content`、`HEAD /jobs/{id}/export-content`、`GET /jobs/{id}/export-files/{fileName}`、`HEAD /jobs/{id}/export-files/{fileName}` | 缺口 | — | 获取单文件和多文件产物 |

## 具名命令

### 工程命令

`mako_edit` 按 `ProjectEditDtoInput` 接收一批编辑，再通过 `project.applyEdits` 提交。以下「直接」各项均可作为批内命令，调用 `mako_describe` 核对当前授权可用的类型。导入、采用、撤销等单独命令没有放进批次。

| 工程命令 | 状态 | MCP | 范围 |
| --- | --- | --- | --- |
| `project.applyEdits` | 组合 | `mako_edit` | 外层原子批次，不能递归嵌套 |
| `project.rename` | 直接 | `mako_edit` | 修改工程名称 |
| `history.undo`、`history.redo` | 缺口 | — | 共享历史可能包含手动编辑，缺少按发起者核对历史目标的单独入口 |
| `lyrics.importAsset` | 缺口 | — | 需要授权歌词素材与导入计划。追加纯文本不保留全部导入语义 |
| `audio.replaceAsset`、`composition.setBackgroundAsset` | 缺口 | — | 需要授权音频或背景资源，效果包上传不提供该素材 |
| `audio.clear` | 缺口 | — | 移除音轨需要单独命令，不能作为批次子项 |
| `audio.analysis.apply` | 缺口 | — | 需要有效的分析结果与采用操作 |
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
| `template.copy`、`template.rename`、`template.delete` | 缺口 | — | 读取、重建模板不保证原生命令的身份与并发语义 |
| `configuration.create`、`configuration.replace`、`configuration.copy`、`configuration.rename`、`configuration.delete` | 缺口 | — | 没有个人脚本配置命令工具 |

## GUI 动作

按[页面和工程菜单](../../frontend/src/editor/shell/AppBar.tsx)、[应用设置](../../frontend/src/editor/shell/AppSettings.tsx)、编辑器中的主要操作与[桌面桥接](../../frontend/src/vite-env.d.ts)分组。GUI 选中的对象和播放位置属于用户。Agent 使用稳定对象 ID、时间和工程修订操作同一份数据。

| GUI | 状态 | MCP | 范围 |
| --- | --- | --- | --- |
| `page.home` | 缺口 | — | 新建、打开、最近工程、恢复与示例工程 |
| `page.lyrics` | 部分 | `mako_project_read`、`mako_edit` | 可逐行改词、打轴及分配演唱者，文件导入、自动注音建议见下 |
| `page.picture` | 部分 | `mako_round_begin`、`mako_frame`、`mako_edit`、`mako_round_publish`、`mako_round_end` | 带恢复点制作、抽帧和交回，用户保留当前选区与播放控制 |
| `page.appearance`、`page.orchestration` | 组合 | `mako_project_read`、`mako_edit`、`mako_frame` | 旧版页面复用样式和编排命令，抽帧检查结果 |
| `page.library` | 部分 | `mako_template_read`、`mako_template_write`、`mako_template_preview` | 读模板、写个人库和工程试映，未覆盖全部库命令和转移 |
| `page.market`、`market.discover`、`market.all`、`market.saved` | 缺口 | — | 发现、检索、收藏和市场下载安装。上传已持有的包不会访问市场 |
| `page.export`、`menu.exportLyrics` | 缺口 | — | 正式视频与歌词导出 |
| `menu.saveAs`、`menu.close` | 缺口 | — | 另存为与关闭工程 |
| `menu.console` | 宿主 | — | 协议控制台属于本机调试工具 |
| `review.start`、`review.draft`、`review.submit`、`review.approve`、`review.align`、`review.reopen` | 用户 | — | 批注与审批由人发起。Agent 读取已提交意见和回复走独立工具 |
| `settings.agent` | 部分 | `mako_attach`、`mako_help`、`mako_status`、`mako_detach` | 用户决定端口与权限。Agent 可查看说明、核对和撤销自己的授权 |
| `settings.appearance`、`settings.market`、`settings.shortcuts` | 用户 | — | 本机主题、旧版界面、市场参数与快捷键 |
| `line.insertAfter`、`line.duplicate`、`line.remove`、`line.resplit`、`line.link`、`line.leadIn` | 组合 | `mako_project_read`、`mako_edit` | 以分支和行标识编辑，替代歌词行菜单的选择和确认 |
| `phonetics.prepare`、`phonetics.split`、`phonetics.furigana` | 部分 | `mako_edit` | 能写入已决定的切分与注音，未调用编辑器的词典与冲突处理界面 |
| `draft.config`、`draft.validation` | 缺口 | — | GUI 创作草稿的个人配置与独立验证 |
| `draft.source` | 部分 | `mako_draft_read`、`mako_draft_write` | 可在本授权草稿上修改源码、编译、采用与取包，不能接管 GUI 草稿 |
| `files.dataDirectories`、`files.suggestSaveLocation`、`files.revealInFolder` | 用户 | — | 个人目录、保存位置与系统文件管理器 |
| `files.pickOpenProject`、`files.pickOpenProjectDirectory`、`files.pickSaveProject`、`files.grantInAuthorizedDirectory`、`files.grantDroppedProject` | 用户 | — | 系统对话框与拖放授权，需要用户选择输入与目标 |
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

- 为新方法或具名命令逐项登记，删除失效项。使用行内代码写精确名称，同一格可用顿号分隔，不使用通配符。工程批次范围另与 `ProjectEditDtoInput` 核对。
- 新增 MCP 工具时给出作用范围，并同步更新用户指南。新增页面、工程菜单项、设置标签、歌词行动作、注音步骤、市场和草稿标签、批注决策、桌面桥接方法也需要归类。
- 自动检查发现未登记、重复和失效的标识。它不运行渲染器，也不证明每个参数、工作流和授权边界正确。变更后仍需按[验收方案](makokara-mcp.md#7-开发次序与验收)运行相应集成测试。
