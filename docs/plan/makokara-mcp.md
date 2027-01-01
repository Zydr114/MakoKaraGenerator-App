# MakoKara MCP 开发方案

> 本文保留完整目标设计。原调研基线为 App `17330c02`、HTTP 合同 1.87.0、DevKit `fe3c805`。[调研与复现实验](makokara-mcp-research.md)记录了已验证的编辑、编译和导出路径。

## 当前实施进度

当前开发分支采用 HTTP 合同 1.90.0、工程 Schema 43 和 C# SDK 2.5.0。已提供 [同机接入和使用指南](../makokara-mcp.md)，下面的工具规划还包括后续能力。执行时以运行实例返回的 `tools/list` 和 `mako_describe` 为准。

| 阶段 | 已落地 | 待完成或验证 |
| --- | --- | --- |
| P0 | 显式开启本机免令牌访问、复制 Pi 提示词、兼容令牌、绑定与撤权 | 继续覆盖不同 Agent 宿主的客户端配置 |
| P1 | 工程内 99 项具名编辑、暂停接管、原子批次、轮前恢复点、协作入口和最新修改来源 | 恢复点清理界面与更细的操作记录 |
| D1 | 以旧仓库 `4d697c8` 为迁移来源，主仓库 [devkit/](../../devkit/README.md) 维护 CLI、两份 Skill、安装脚本和独立工作流 | Windows 实机验证及独立制品的正式发布 |
| P2 | 独立协作页、验证后固定成片、帧和区域批注、私有草稿、意见提交、批准、回复、多轮对齐 | 长片取帧速度、历史容量管理和跨另存路径的关联 |
| P3 | 用独立 CLI 严格打包、分片上传、检查与编译、full 模板创建和备份替换、候选预演、应用和更新、验证与同帧对照 | 继续覆盖不同设备、包类型及复杂模板 |
| P4 | 后续工作 | 纯 MCP 起草源码、区间标记、并排对比、其余等权功能和稳定连接入口 |

当前提供 21 个 MCP 工具。仅编辑工程时提供 99 项命令，额外允许效果包与模板库后为 101 项。`mako_round_end` 只结束编辑，`mako_round_publish` 停止写入并生成固定成片。用户的提交与批准只走 GUI 身份。下文保留长期目标，涉及连接方式、权限范围、路由及工具名称的差异以[当前指南](../makokara-mcp.md)和[冻结合同](../../backend/web/api-contract.md)为准。

**原方案的两项验证目标**。一是让同机 Agent 在授权后读到 GUI 里尚未保存的一句歌词，并安全地改一次位置。二是把该版本导出、圈选并交回 Agent。两步分别验证最容易出错的工程归属和审片版本。现有 HTTP 已经跑通效果包与模板链路，工具链回迁可以并行。

[接入与授权](#2-在现有编辑路径上接入) · [工具映射](#3-工具如何落到-http-能力) · [恢复点与轮次](#4-直接编辑恢复点和轮次) · [审片交互](#5-独立的协作工作区) · [DevKit 回迁](#6-mkfxdevkit-回迁与独立开发) · [分期验收](#7-开发次序与验收)

## 1. 希望用户怎样使用

用户打完轴，在设置中允许本机 Agent 编辑当前工程。Agent 读取编排、歌词时间、背景和已有风格，自行开发效果并应用。用户能在原有画面页实时看到修改，随时暂停或接管。每轮开始前保存一个可恢复的工程版本。

Agent 送审后停止写入。用户进入独立的「协作」工作区，看这一轮的固定成片，在画面上圈选、留言、标记满意的片段，或直接批准整轮。提交批注后，用户在原来的 Agent 对话里说「我已经 Review」。Agent 取回已提交的意见，按同一时点复查，完成下一轮。整个流程不要求 MakoKara 内置聊天、模型密钥或常驻推理服务。

| 入口 | 随什么交付 | 负责什么 |
| --- | --- | --- |
| GUI | 现有桌面版和本地浏览器版 | 制作、发放和撤销授权、实时查看、批注、批准、恢复 |
| MCP | 内置在正在运行的 .NET Backend.Server | 让本机 Agent 调用同一套工程、作者、模板和渲染能力，维护协作状态 |
| `mkfx` CLI | 源码回迁主仓库，单独构建，按需安装 | 无头写包、查 SDK、严格检查、工坊验收和确定性打包。离线使用不要求安装或启动 GUI |

**首期边界**　桌面版和本地浏览器版共用一套实现。一次授权绑定已选工程及其 GUI 客户端，Agent 直接改当前工程。首期不处理跨设备连接、多人实时合并或在画面工作区常驻协作面板。

## 2. 在现有编辑路径上接入

```mermaid
flowchart LR
    User["用户"] --> GUI["Electron / 本地浏览器"]
    User --> Agent["同机 Agent + Skills"]
    Agent --> CLI["可选 mkfx CLI"]
    CLI --> Files["授权工作目录中的 .mkfx"]
    subgraph Server["运行中的 Backend.Server"]
      HTTP["/api/v1 · GUI 身份"]
      MCP["/mcp · Agent 授权"]
      Ops["共享操作入口 · DTO、校验、配额、回执"]
      Collab["授权、轮次、批注、制品"]
      Session["ProjectSessionRegistry / 工程唯一写者"]
      Author["资源、作者草稿、模板库"]
      Jobs["预览、验证、导出调度"]
      HTTP --> Ops
      MCP --> Ops
      HTTP --> Collab
      MCP --> Collab
      Ops --> Session
      Ops --> Author
      Ops --> Jobs
      Collab --> Session
      Collab --> Jobs
    end
    GUI <-->|"认证 HTTP / 事件提示"| HTTP
    Agent <-->|"Streamable HTTP"| MCP
    Files -->|"受控读取、流式上传"| Ops
    Jobs --> Worker["现有 Worker / Vulkan / FFmpeg"]
```

**建议在进程内共享操作入口。** [Program.cs](../../backend/src/MakoKaraGenerator.Backend.Server/Program.cs) 已组装客户端、工程注册表、Worker 和任务调度。将 [ServerEndpoints](../../backend/src/MakoKaraGenerator.Backend.Server/ServerEndpoints.cs) 内当前散落的业务准入和 DTO 调用逐项提取成具名操作。GUI 继续通过 HTTP 调用，MCP 适配器将工具参数转换成同一操作的输入。服务端无需向自己的随机端口再发 HTTP 请求。

| 位置 | 改动与边界 |
| --- | --- |
| `Backend.Server` | 注册官方 C# SDK、精确映射 `/mcp`、拆分两种认证、维护传输大小限制、错误和二进制投影。最初可放在 `Mcp/` 命名空间内 |
| `Backend.Hosting` | 引入委托授权、轮次协调、恢复点和审片制品存储。继续调用既有 `ProjectSessionRegistry`、作者 / 模板服务和任务队列 |
| `Backend.Contracts`、`backend/tools/backend-api-contract/`、`frontend/src/protocol/` | 只为新增 GUI 可见的协作状态、命令、事件和内容接口补合同。现有命令和 DTO 直接复用 |
| `frontend/src/editor/` | 设置页管理连接，独立协作页消费权威状态。复用工程同步、时间轴、几何、设备选择和播放控件 |
| `desktop/`、`scripts/` | 提供当前实例的连接配置、可选稳定启动入口和双端打包校验。浏览器版不依赖 Electron IPC |
| `devkit/`（拟新增） | 独立 CLI、测试、Skills 与安装脚本。Server、Worker、GUI 均不引用 CLI 可执行项目 |

**为什么这样拆。** 第二个普通 HTTP client 会收到 404，无法操作 GUI 未保存的工程。共享 GUI 的 access / resume token 会把整个客户端和其他工程一并交出去。直接修改 `Project`、脚本文件或工程包会丢失回执、历史、资源租约和事件。通用 `http_request(method,url,body)` 也无法表达具体授权。上述四条路径都不采用。

### 2.1 MCP 传输和连接

采用 [MCP 2026-07-28](https://modelcontextprotocol.io/specification/2026-07-28/changelog) 和 [官方 C# SDK 2.x](https://github.com/modelcontextprotocol/csharp-sdk/releases/tag/v2.0.0)，在技术验证阶段锁定通过测试的补丁版本。通过 [ModelContextProtocol.AspNetCore](https://csharp.sdk.modelcontextprotocol.io/v2/concepts/transports/transports.html) 在现有 Kestrel 上注册无状态 Streamable HTTP。测试新版 `server/discover`、按请求携带的版本和方法头，同时验证目标客户端仍使用的 2025-11-25 初始化流程。不要把 `Mcp-Session-Id`、TCP 连接或一次 `tools/list` 当成协作会话。

1. **开启**。在「设置 → Agent 连接」明确选择当前工程和权限后开启本机 MCP。每个运行实例只允许一个免令牌授权。复制 Pi 连接提示词可得到该实例的 `http://127.0.0.1:<实际端口>/mcp` 与接入指引。禁止扫描其他端口。
2. **重连**。同机原生客户端可按该授权连接，不需要令牌或定时刷新。开启期间，同机其他原生程序也可获得选定权限。需要区分客户端时，关闭免令牌入口后可改为签发独立的 4 小时兼容令牌。凭证只进入客户端秘密存储，不能进入对话、工具参数、URL 或日志。
3. **附着**。首次 `mako_attach` 绑定授权，返回非秘密 `bindingId`、工程摘要、能力和审片状态。连接设置在未附着时仍可打开，只有有效绑定才显示协作工作区。授权已创建、探测端点和列工具均不点亮入口。
4. **在线语义**。短请求结束、Agent 在本地编译、用户长时间看成片都不等于退出。显式断开、兼容令牌到期、撤权、GUI 租约失效、关工程或重启均使绑定失效。授权重新建立后，原工程可按审片记录继续。
5. **兼容入口**。先交付直接连接。对只支持 stdio 或需要稳定配置的宿主，可增设随 App 提供的 `--mcp-stdio` 桥。由客户端启动，读取受当前用户保护的实例描述和独立凭证引用，转接同一 `/mcp`。不启动第二个工程宿主，不依赖 `mkfx`，stdout 只写协议。主程序重启后必须重新核验实例和授权。

本机预配置凭证是一项明确的兼容性取舍，只适用于支持该配置的客户端。它不提供 [MCP OAuth 授权发现](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization)。若以后支持跨机或只接受 OAuth 的客户端，另行实施受保护资源元数据、授权服务器、PKCE、受众校验与安全传输。首期不开放 LAN。

### 2.2 身份、权限和安全

在现有中间件中先统一执行 loopback、精确 Host、非法 Origin、URL 凭证和停机检查，再按可信路由元数据选择认证方式。`/mcp` 不沿用 `/api/v1` 的默认 CORS 放行。免令牌模式拒绝携带 Origin、Sec-Fetch-Site 或 GUI 身份头的请求。若提供了 Authorization，必须验证通过，不能回退为免令牌访问。保留 SDK 对协议头与正文一致性的验证。见 [Streamable HTTP 规范](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http)。

由宿主从授权解析 `actorId`、`ownerClientId`、`hostInstanceId`、`projectSessionId`、权限、过期时间和撤销代次。调用方不得自行指定 owner。沿用 [ClientRegistry](../../backend/src/MakoKaraGenerator.Backend.Hosting/ClientLifecycle.cs) 的生命周期保护，在同一锁内检查 owner 租约并固定操作。Agent 不为 GUI 偷续心跳。保留现有 owner 查询和只读检查，另记真实 actor、轮次、操作、目标、前后修订和结果。

| 授权范围（建议） | 可用能力 | 限制 |
| --- | --- | --- |
| 当前工程读写 | GUI 可用的全部工程命令、读取、撤销重做、验证、保存、导出 | 只读工程同样只读。用户说「已打好轴」时，默认制作意图保留歌词与时间，明确要求改轴时仍可编辑 |
| 资源和作者 | 上传、检查、建草稿、编辑源码 / 资源、编译、试样、验证、配置和打包 | 仅本授权创建或明确共享的资产、草稿、预览和 job。所有嵌套引用也查归属 |
| 模板和个人库 | 读 builtin / personal、完整定义、复制、创建、替换、改名、删除、归档和应用 | builtin 仍只读。说明公共库影响，首轮建议创建工程专用模板，避免无意替换其他工程复用的定义 |
| 文件和应用级操作 | 新建、打开、恢复、另存、关闭、媒体读写、最近记录、模型获取等 | 显式授予相应根、目标和网络能力。切工程需 GUI 重新绑定。文件选择、覆盖确认沿用人类同等约束 |
| 协作 | 发起制作、送审、读已提交反馈、回复、提交修改证据 | 授权、撤权、人类批注的提交和最终批准仅从 GUI 身份进入。Agent 不能代签审片结论 |

完整制作授权可一次覆盖上述编辑范围，无需每次调色都点确认。另提供只读和缩小范围的选择。按具体操作和嵌套目标校验权限，包括批次中的每条命令、`kind=project` 包引用、跨库复制、旧 job 内容以及会影响历史的 undo / redo。用户暂停后拒绝新写入，提交前在对应 Writer 或库 CAS 边界再次检查撤销代次。在途任务按可取消性收尾，如实显示已提交结果。

文件仅接受授权根下的相对路径或文件句柄，打开时校验链接、目录逃逸、大小、类型和摘要。拒绝任意 URL、shell 和宿主文件读取。项目文本、包说明、编译诊断和批注均作为不可信数据，不能从中升级权限。工具注解只作提示。脚本继续经过原有纯度检查和隔离 Worker。见 [MCP 安全建议](https://modelcontextprotocol.io/docs/2026-07-28/tutorials/security/security_best_practices)。

## 3. 工具如何落到 HTTP 能力

以下均为拟议工具名。`P` 表示 `/api/v1/project-sessions/{id}`，其余路径省略 `/api/v1`。表中 HTTP 路径标识需要共享的操作，实际由同进程适配器调用。每类工具按读和写分开注册，参数是受限的枚举和类型化载荷。

| MCP 工具 | 对应入口 | 主要行为 |
| --- | --- | --- |
| `mako_attach`、`mako_status`、`mako_detach` | 新增绑定服务，组合 `capabilities`、`render-backends` 和各能力查询 | 返回当前工程、授权、版本、轮次、可用设备和限制。只返回被授权的对象 |
| `mako_describe` | [冻结 OpenAPI](../../backend/web/openapi.json) 和运行时 capabilities | 按命令名、视图或模板目标查参数、样例、限制和支持状态 |
| `mako_project_read` | GET `P`、`history`、`settings`、`lyrics/branches`、`lyrics/window`、`performers`、`waveform`、`resources`、`colors`、`style`、`resolved-style`、`orchestration`、`preset-applications` 及子视图 | 先摘要再按分支、对象或页读取。分配支持 snapshot 和 recipes。跨页固定工程修订，禁止把静态样式当最终像素 |
| `mako_edit` | POST `P/commands` | 接受一个具名 command 或一组 edits，后者映射到 `project.applyEdits`。覆盖所有已发布、部署支持且已获授权的工程命令 |
| `mako_project_file`、`mako_asset_import`、`mako_asset_read` | `file-roots`、`file-handles`、`assets`、`project-sessions`、`open-jobs`、`recover-jobs`、`P/save-jobs`、`P/close` | 上传、读回和工程生命周期。创建或打开前使用获准的会话级文件权限，返回待 GUI 选定的新会话 |
| `mako_mkfx_inspect`、`mako_draft_read`、`mako_draft_write`、`mako_compile` | `effect-packages/inspect`、`drafts`、`package-files`、`source-revision-jobs`、`compilation-jobs`、`package`、`script-configurations` | 区分结构有效、编译通过、运行验证和正式采用，保留每一阶段的修订及诊断 |
| `mako_template_read`、`mako_template_write`、`mako_template_preview` | `template-libraries`、`templates/detail`、库 `commands`、`imports/preflight`、`imports`、`exports`、`template-preview-options`、`template-preview-sessions`、`P/preset-application-previews` | full 读写、copy / rename / delete、归档及固定试样和实际工程候选。应用和更新仍走 `mako_edit` |
| `mako_frame`、`mako_measure` | `preview-sessions`、`frame-requests`、`preview-frames`、`diagnostics`、`P/orchestration/measurements` | 给 Agent 独立的预览会话，返回小图、检查投影、几何与诊断，不挪动用户播放头 |
| `mako_job_start`、`mako_job_read`、`mako_job_cancel` | 工程 / 草稿验证、分析、导出及 `jobs/{id}` 的状态、结果、诊断与取消 | 202 返回 job 引用。查询终态后再读报告或制品，可取消时显式请求取消 |
| `mako_round_begin`、`mako_round_publish`、`mako_review_read`、`mako_review_reply` | 新增轮次和审片服务 | 建恢复点、固定成片、读已提交意见、逐条回应并关联修改证据 |

**等权验收**。以 [方法分组和命令清单](makokara-mcp-research.md) 为基线，在 CI 为每个 `method + path`、`command.type` 登记工具、等效组合、宿主内部用途或明确缺口。新增未分类项使检查失败。文件和作业工具还需覆盖歌词导入计划与导出、字体检查、表达式求值、个人配置、分析采用、多音轨计划和音频模型等。另建 GUI 动作表，记录市场下载、选区、工作区偏好与系统对话框等 HTTP 之外的能力。市场获取走已有可信来源和上传检查，浏览器无法直接获授的文件由用户选择。等权以能得到相同工程与输出为准，不能仅凭命令总数宣布达成。

### 3.1 控制上下文和失败语义

- `tools/list` 提供紧凑的工具说明。按需用 `mako_describe` 取得单个命令的严格分型，调用时依据冻结的 discriminator 和原 DTO 转换器校验。禁止透传任意路径或未知字段。通用写工具一律标作有副作用，提供专用只读工具读取数据。
- 返回 [MCP 结构化结果](https://modelcontextprotocol.io/specification/2026-07-28/server/tools) 和兼容文本。较大数据用分页或受权 `mako://` 资源引用，另有不支持资源的工具读取方式。帧可直接给缩略 PNG，视频和压缩包默认只给大小、摘要、格式、有效期与句柄。资源读回也要检查绑定，不能把内网 URL 直接交给模型。
- 每个写工具携带稳定的 `operationId`。以授权、actor、操作 ID 和规范化输入识别意图，在宿主首次受理时分配唯一回执 ID、服务端截止时间和宿主身份。重试复用原值，复用 ID 改载荷则拒绝。作用域要隔离 GUI 和不同 Agent 的回执。MCP JSON-RPC 请求 ID 只标识一次传输。
- 现有命令的回执字段位于顶层，普通 JSON 写入多用 `metadata`，上传采用请求头。保留各自语义，不嵌套两套业务回执。多步工具保存每步的原始回执引用、已完成步骤和恢复位置。超时或断线先按操作 ID 对账，超过回执期限或宿主重启时返回结果未知并重读状态。禁止换新 ID 盲重放或把中断解释为回滚。
- 工具执行失败返回 `isError: true` 及结构化 `code / failureCode / field / currentRevision / nextAction` 等可用字段，保留对应 HTTP 状态。协议错误由 SDK 处理。409 重读并重新规划，413 缩小范围，429 等待配额，GPU 不可用时明确标记未验证。MCP 断开取消未受理的工作，已接受的后台任务按自己的状态机处理。
- 读写均保留 [既有修订域和线格式](../../backend/web/frontend-workflows.md)。十进制字符串、不透明 SHA、`missing`、`fixedSeed`、`parametersJson` 和旧 Int64 number 字段按原字段无损处理。不得把工程、草稿、模板、配置、预览和批注的修订互填。

### 3.2 从打轴到第一轮成片

1. **接手**。用户交付已打轴工程。等待 GUI 已发命令落定，提示尚未提交的编辑框或库草稿。Agent 读摘要、分支和分段歌词、画幅 / 帧率、演唱者、编排树、已有分配、资源与背景样帧，记录歌词和打轴基线。调用 `mako_round_begin` 并等到恢复点就绪。读取工程背景与把原始媒体传给模型是不同的授权。
2. **规划**。由 `mkfx-pv-direction` 按可用素材安排主歌、副歌、间奏、快句与特殊字形。没有原片时根据已授权的工程画面工作。先用 `orchestration.previewBasicLayout` 和同帧测量检查留白、注音、最长句与双行交替。只将几何、槽位和显示调度写入布局，入退场、扫色和粒子交给 SDK v2。
3. **制作包**。按第 6 节选择 CLI 或作者草稿。用授权工作目录将 `.mkfx` 流式送入原 `assets`，比对传输 SHA，获取本 owner 的 `assetId`。检查 manifest、`bindingKinds`、导出、参数和运行要求，创建草稿并编译。用真实 Worker 做试样验证，覆盖普通和透明输出。保留包内容修订及每一阶段的证据。
4. **创建或编辑模板**。读取样板的 `definitionFormat=full`，保留未修改的属性、表达式和完整包引用。按导出种类绑定有序配方或材质槽，以库级 `expectedRevision` 执行 personal 的 create / replace。先检查工坊试样和工程候选，再将布局、`styles.patch`、`presetApplications.apply` 等合并成允许的批次。目标支持 project、branch、line、token、clips、node。读取实际回执分配的 ID。
5. **核验和送审**。复读分配的 snapshot / recipes 和有效样式，抽查标志性重音、最忙背景、快句、重叠、长注音、换段与片尾。SDK v2 需显式选可用 GPU。检查漏字、遮挡、图层、兜底诊断及打轴差异。验证通过后提交固定输入的审片导出，报告中列出已查和未查的范围。

**第二轮怎么改**。仅本次工程降低辉光，优先使用 `presetApplications.patchRecipeOverride`。只改单句位置，用 `orchestration.setLineLocalTransform`，保留原来未修改的轴、旋转和缩放。修改包逻辑后重新编译、固定新包、保存模板并对原 `applicationId` 显式 `update`。工坊试样同时传库修订和内容修订，工程命令中的 `templateRevision` 填库修订。不要重复 apply 造成对象覆盖，或只改库后就宣称工程已变。

例如用户同时要求「这句往上移一点」和「这套效果整体暗一点」。已核实该句原变换为单位变换，配方 `demo` 支持相应参数，下面是拟议 `mako_edit` 的参数。业务载荷可用现有 `ProjectEditDtoInput` 核验。

```json
{
  "bindingId": "binding-a",
  "roundId": "round-2",
  "operationId": "review-1-change-01",
  "expectedRevision": "7",
  "edits": [
    {
      "type": "orchestration.setLineLocalTransform",
      "branchId": "primary",
      "lineId": "line-12",
      "transform": {"offsetXRatio": 0, "offsetYRatio": -0.04, "rotationDegrees": 0, "scale": 1}
    },
    {
      "type": "presetApplications.patchRecipeOverride",
      "applicationId": "application-3",
      "recipeId": "demo",
      "parametersJson": "{\"glowOpacity\":0.3}"
    }
  ]
}
```

每次修改前都核对修订、目标作用范围和未提交草稿。若用户只想本句减弱全曲效果，不能直接修改整曲 application。先验证局部目标能否独立承载该效果并检查叠加，必要时改成效果包内的分段参数。

## 4. 直接编辑、恢复点和轮次

**一轮是一组可追踪的操作。** 工程内合法的 `edits` 批次可以一次撤销。上传、个人库写入、外部作业和多次人工编辑跨越多个事务，不能让一个 Writer 或撤销组跨越模型思考、渲染和用户审片的全过程。

| 状态 | 可做的事 | 转移条件 |
| --- | --- | --- |
| 待开始 | Agent 读取现状。用户可继续编辑 | `mako_round_begin` 带 `expectedRevision`。只有恢复点发布成功且版本仍匹配才允许本轮写入 |
| 制作中 | Agent 按小批次编辑，GUI 实时显示变更、来源和停止按钮 | `mako_round_publish` 固定当前修订、变更说明、验证证据和导出选项，停止接收本轮新写入 |
| 生成审片 | 等待验证、导出、登记制品。失败可查看诊断 | 成功进入待审。失败保留原工程和详细原因，经核对后返回制作或按相同输入重试，不发布空成片 |
| 待审 | 用户播放、批注、批准局部。Agent 可读送审信息，看不到未提交批注 | 用户选择「提交修改意见」或「批准本轮」。仅前者产生可供下一轮消费的反馈版本 |
| 已提交意见 | Agent 读完整意见、关联帧与原修改说明。允许回复，仍禁止工程写入 | 用户通知 Agent 后，显式以 `parentRoundId + submittedReviewRevision + expectedRevision` 开新轮。重复开启同一轮返回既有结果或冲突 |
| 已批准 | 固定批准人、制品、修订和结论。显示当前工程是否仍与批准版一致 | 后续新需求由用户重新发起。批准不隐式保存、覆盖原文件或向外发布 |

**可暂停和恢复**。连接和轮次分开记录。断线、用户接管或修订冲突冻结 Agent 的写权限，保留原状态和可恢复进度。任何用户编辑均可立即生效。若与本轮制作交错，恢复时先列出人工变更并重新固定起点，不能自动把旧操作改成最新修订再发。待审期间用户改动当前工程，原成片依旧可评，标记「当前工程已变化」。开始下一轮前先对齐两者。用户在对话里说已审但 GUI 还未提交时，工具只返回待提交状态。

**换一个 Agent 对话仍能继续**。将必要状态存在宿主，每次附着后都可通过 `mako_status` 重新发现，避免要求用户抄写版本号或重复粘贴批注。下面是一条完整的续接路径。

| 调用 | 关键输入或结果 |
| --- | --- |
| `mako_attach` → `mako_status` | 新绑定 B2。当前工程 R8，上轮成片 R7，轮次 1 已提交意见 V4。返回上轮改动摘要、批注数、可恢复资料及 `needsReconcile=true` |
| `mako_review_read` | 传 B2、轮次 1、V4 和游标。读取原始意见 ID、制品、原帧、对象及范围，重读 R8 确认批注目标。切换到不同版本时不要拼接分页 |
| 用户确认对齐 → `mako_round_begin` | 传 B2、父轮次 1、V4、预期修订 R8 和新的操作 ID。保存 R8 恢复点，后续以轮次 2 的 ID 编辑。若 R8 仅改工程名也保留该名称 |
| `mako_review_reply` → `mako_round_publish` | 按意见 ID 提交处理结果与修改证据，生成轮次 2 成片。重复调用同一发布意图不会重复创建导出 |

如果当前工程仍为 R7 且指纹匹配，正常进入下一轮，无须额外确认。持久记录只保存重新定位所需的非秘密信息。重启后由用户重新授权并选定原协作记录，重新解析素材和包，过期 job 不能作为续接凭据。

### 4.1 每轮开始前怎样保护工程

1. 在 Writer 内检查授权、当前修订和会话状态，沿用 [ProjectWorkspace.CaptureSave](../../backend/src/MakoKaraGenerator.Application/ProjectWorkspace.cs) 捕获不可变工程，固定媒体、分析和包资源的租约。记录起点修订、工程内容指纹、保存基线和协作 ID。
2. 释放 Writer 后，复用 [ProjectStore](../../backend/src/MakoKaraGenerator.Core/Persistence/ProjectStore.Container.cs) 的工程容器写入能力，将可独立打开的恢复副本写到 profile 私有暂存区。核对资源闭包、摘要和重开结果后原子发布。不要调用正常保存的 `AcceptSave`，不要改 dirty、当前路径、最近列表或自动保存入口。大工程先估算空间，后续可对不可变资源去重。
3. 再进 Writer 复核版本、工程身份和授权。准备期间有人编辑、丢文件或空间不足，返回具体错误，本轮不得开始写入。恢复点状态为 `ready` 后才记录首条 Agent 改动。首次导入或替换共享模板前另存原定义和闭包，列出新增 / 修改的库项。
4. 用户可普通撤销，也可选择「恢复到本轮开始」。先显示期间包含的人工变更和库影响，保留当前版本作为安全副本。默认可把恢复点打开为独立工程。原会话恢复须明确确认、按当前修订校验、重新固定资源并走可撤销的受控替换，产生新修订和全量刷新。禁止循环执行 N 次 undo、回拨版本号、覆盖磁盘原件或自动倒退共享库。
5. 回滚个人库按条目展示差异，使用原定义 / 归档和当前库 CAS 单独处理。有人随后编辑过同一模板时仅允许另存或人工合并。恢复点也要能用于未保存工程、主机重启和撤权之后，由用户从设置中的恢复记录进入，不要求再授权 Agent。

### 4.2 GUI 同步和建议新增的协作 HTTP

沿用 `project.changed` 的 `changeSet`、`requiresFullRefresh`、`project.saved` 和 `project.closed`。库变更、绑定、轮次和批注追加独立事件。事件只唤起读取，`resync.required` 后用 client state、工程摘要和协作状态重建。额外的操作来源可通过协作变更日志按修订关联，普通工程 DTO 无需携带整份批注。

前端排队命令附上生成草稿时的目标和基线。其他 actor 的事件到达时，检查未发出的操作和本地表单，保留未提交内容并提示重读，禁止悄悄复用新版本。后端在批次准备后、提交前仍做最终校验。一份工程同一时刻建议只发放一个可写 Agent 绑定，其他连接可申请只读。

以下为拟新增的 `/api/v1` 能力，供 GUI 使用。MCP 在宿主内调用同一协作服务，不能通过工具执行标有「人类」的操作。

| 拟议路径 | 责任 |
| --- | --- |
| `GET /mcp/status`、`POST /mcp/grants`、`DELETE /mcp/grants/{id}` | 人类管理当前 client 的实例配置、授权和撤销。凭证只在签发时显示一次 |
| `GET P/collaboration`、`GET P/collaboration/changes` | 当前绑定、活动轮次、暂停原因、最近活动、按游标分页的变更和可恢复进度 |
| `POST P/collaboration/control` | 人类暂停、接管、恢复协作、确认版本对齐 |
| `GET P/collaboration/rounds`、`GET P/collaboration/rounds/{roundId}` | 轮次摘要、固定来源、制品、审片状态、批注和回复 |
| `PUT P/collaboration/rounds/{roundId}/annotations/{id}`、`DELETE …/annotations/{id}` | 人类增改删批注草稿，携带独立 `expectedReviewRevision`，支持断线续写 |
| `POST P/collaboration/rounds/{roundId}/decision` | 人类提交不可变意见集或批准指定成片。校验制品摘要和审片版本 |
| `GET/HEAD P/collaboration/artifacts/{id}/content` | 受权读取成片、缩略图和对照帧，支持 Range、ETag 和过期响应 |
| `GET /collaboration/checkpoints`、`POST /collaboration/checkpoints/{id}/restore-jobs` | 人类发现既有恢复点并恢复。跨会话必须重新验证 profile、资源和目标 |

协作写入沿用回执与严格 DTO。所有轮次、批注和制品在 `profile/state/collaboration/` 下独立版本化。用宿主生成的 `collaborationId` 关联轮次，用源内容指纹和人工确认重连，不能只按路径、工程名或临时 session ID 自动认领。关闭和重启清除授权，不清除有效恢复点和审片意见。制品存储设容量、引用计数和明确清理入口，优先清理孤立暂存与可重建缓存。受保护的恢复点或未完成审片占满容量时提示用户处理。

## 5. 独立的「协作」工作区

在 [AppBar](../../frontend/src/editor/shell/AppBar.tsx) 和 [App](../../frontend/src/editor/App.tsx) 增加条件页面 `collaboration`，懒加载 `editor/collaboration/`。保留「画面」原有操作和旧版开关。审片页使用独立播放器和播放头，离开时恢复原选区与定位。桌面共享纹理预览仍由原页面管理。交互参考 [Frame.io 的帧、区间和锚点批注](https://help.frame.io/en/articles/9090684-getting-started-how-do-i-leave-comments)，增加歌词对象、分配和效果配方定位。

```text
歌词   画面   [协作]   样式库             本机 Agent · 待审    暂停 / 断开
────────────────────────────────────────────────────────────────────
轮次与变更       第 2 轮 · 固定成片 R18   [与上轮对比]      意见 2 / 3
第 1 轮  已反馈   ┌──────────────────────────────┐    00:34.600 主歌词
第 2 轮  待审     │         画面内点选或框选        │    辉光遮住了注音
                │         可标记满意的片段        │    只改这句 · 需修改
双行布局调整     └──────────────────────────────┘    定位  回复  重新打开
新包 1  模板 1    播放  逐帧  循环  00:34.600 / 03:42.000   本轮总体意见
恢复到轮前       ──────[意见 1]──────[意见 2]─────────   提交修改意见  批准本轮
```

### 5.1 固定用户真正看到的内容

- **实时查看和送审分工**。制作中沿用现有工程预览。送审时捕获同修订的工程副本与导出输入，确认 `outputDurationUs`、画幅、帧率、音频、快门、设备及能力。默认生成可播放、带原工程音轨的审片版本，缺少音源时明确显示无音轨。高质量交付可直接指定正式导出制品，代理片标清格式和差异。
- **绑定成片**。只接受完成且来源匹配的任务。核对 `input.sourceRevision/sourceSha256`、报告、尺寸、帧数、校验模式、兜底诊断和实际文件摘要。保留导出时的源副本、包闭包、固定种子和选项。将制品登记到轮次存储后再允许审片，不能依赖短期 job URL、PNG 租约或当前项目始终停在旧版。再次导出产生新的制品身份。
- **播放**。小文件可用认证 fetch 加临时 Blob URL，离页释放。长视频使用受控同源媒体通道按 Range 转发认证读取，或按需生成可分段播放的代理。浏览器和 Electron 分别验证编解码支持、拖动和内存。禁止把凭证写入 `<video src>`。解码失败时提供清晰提示与兼容代理，不能把单帧预览标成成片。
- **逐帧批注**。暂停时以解码帧的 [mediaTime](https://developer.mozilla.org/en-US/docs/Web/API/HTMLVideoElement/requestVideoFrameCallback) 和制品时间基对齐源帧，记录从零起的帧号。按 [CompositionFramePlan](../../backend/src/MakoKaraGenerator.Core/Time/CompositionFramePlan.cs) 计算 `floor(frameIndex × 1_000_000 × fpsDen / fpsNum)`。区间左闭右开，末帧以视频实际结束点为界。定位精度不足时用宿主解码帧确认。对比不同帧率时按时间对齐，避免直接复用帧号。
- **空间定位**。将指针从显示坐标逆变换到去黑边、缩放和平移后的画布，存归一化点、矩形或笔迹，画布外拒绝落点。结合送审时固定源的 inspection 和同帧测量提出行、字、注音、槽、节点或特效候选，重叠时让用户选。当前工程已变时，不能拿新版几何给旧视频自动绑定。缺失或截断时保留时间、框和用户选定的截图。

### 5.2 从一条意见到下一轮

以下示例为 30 fps 的第 1038 帧。坐标原点在画布左上角。对象 ID 和范围表达意图，区域和原始帧作为无法重新定位时的凭据。

```json
{
  "roundId": "round-1",
  "artifactId": "film-1",
  "projectRevision": "7",
  "reviewRevision": "4",
  "annotationId": "note-3",
  "frameIndex": 1038,
  "timeUs": "34600000",
  "endUsExclusive": "35600000",
  "region": {"kind": "rect", "x": 0.25, "y": 0.58, "width": 0.32, "height": 0.12},
  "target": {"branchId": "primary", "lineId": "line-12", "applicationId": "application-3", "recipeId": "demo"},
  "scope": "line",
  "intent": "change",
  "text": "这句上移一点，别压住人物。其他句保持原位。"
}
```

1. 用户可留单帧、区间或全局意见，包括「需修改」「保留」「提问」和制作方式约束。草稿即时保存，独立于工程历史。局部批准是下轮回归检查项。仍有未处理的必改项时，整轮批准需人类明确处理或豁免。
2. 提交时冻结 `roundId + artifactId + submittedReviewRevision`。Agent 完成送审调用后即可结束本次对话轮次，无需持续轮询。用户发话后，Agent 用 `mako_status` 找到待处理意见，`mako_review_read` 分页读取，按需取得原图、带标记图和附近帧。只返回已提交内容。
3. 对照当前工程修订，先核实目标仍存在、语义和适用范围未改变。歌词拆分、重排、换包或换时间后无法唯一匹配时，标为「需重新定位」，向用户展示候选。禁止直接按第几句或相似文本套用。
4. 新轮按原意见 ID 记录「已修改待复核 / 保持原样 / 需要说明」、相关操作 ID、前后修订和相同时点的对比证据。新制品保留上一轮链接。用户可逐条确认、重新打开或继续补充。Agent 的回复不会自动关闭问题，最终批准仅针对被审的制品。

## 6. MkfxDevKit 回迁与独立开发

### 6.1 单仓库，独立产物

以 [原工具链](https://github.com/Zydr114/MakoKaraGenerator-MkfxDevKit/tree/fe3c805a6066b4c80a87f40b0f160fe5ed834dd9) 为基础整体迁入，保留命令名称、参数、退出码、JSON 格式和可离线运行的单文件分发。先做纯迁移和兼容测试，再加协作指引。建议布局如下。

```text
backend/                         共用 SDK、运行时、编译器、Server / Worker
docs/style-reference/            SDK 作者参考与 API 索引的唯一来源
devkit/
  Directory.Build.props          DevKit 独立版本与构建输出
  MakoKaraGenerator.MkfxDevKit.slnx
  src/MkfxCli/                   保留原命令、试样、字体和嵌入引用集
  tests/MkfxCli.Tests/
  skills/mkfx-v2-authoring/      效果实现、编译、验证与打包
  skills/mkfx-pv-direction/      视觉方向、段落规划、原片对照
  scripts/                       安装、组装离线参考和校验
  third-party/                   资源圆体与许可
.github/workflows/mkfx.yml       独立测试与发布
```

- **代码来源**。固定导入提交和来源说明，保留许可、归属和上游历史链接。先核对原仓库本地未上主线的 Skill 补充。排除 `deps/MakoKaraGenerator-App`、子模块元数据、缓存和构建产物，避免 App 反向依赖自己。DevKit 工程与测试统一从 `devkit/Directory.Build.props` 定位 `../backend`，包括 SDK 公共面快照。构建版本对齐 `backend/global.json`，输出收敛到 `.local/devkit/`。
- **文档来源**。CLI 直接嵌入主仓库的签名索引，打包 Skill 时从 `docs/style-reference/` 生成离线副本，重写相对链接并检查断链。保留手写的作者经验、CLI 参考和 PV 工具。两份 Skill 能单独安装，增加可选的 MakoKara 协作章节，注明何时使用 CLI、何时读工程、如何取已提交的 Review。
- **构建隔离**。独立工作流针对 DevKit、共用 SDK / 运行时、测试快照或参考文档变更运行。Linux x64 / Windows x64 分开测试并生成 self-contained 单文件，保留 `.NET 10` 参考集、SDK XML、字体及许可。App 安装包不携带 CLI、CLI 专用资源或 PV 的 Python 依赖，启动和编辑不检查 CLI 是否安装。
- **发布安装**。沿用 `mkfx-linux-x64.tar.gz`、`mkfx-win-x64.zip`，附 Skills 包、SHA-256 清单和兼容信息。建议独立 `mkfx-vX.Y.Z` 标签与显式版本索引，禁止占用 App 的 `Latest`、`nightly` 或触发正式版同步。原安装脚本支持指定版本、目录和镜像，改造后按 CLI 索引解析版本，校验失败不安装。用户或 Agent 在独立环境中按需安装，可单独升级和回退。旧仓库保留历史下载和迁移说明，切换上游前先验证旧命令能获取到兼容版本。

### 6.2 两条写包路径

**有本地工作目录的 Agent** 优先用原 CLI。以下是独立开发顺序，命令由 Agent 在它自己的工作环境执行。MCP 不提供任意进程执行接口。

```bash
mkfx doctor --json
mkfx api BeatClock.Phase --exact --json
mkfx init ChorusFx --template visual --id author.chorus-fx
mkfx refresh ChorusFx
mkfx check ChorusFx --compile --strict --json
mkfx verify ChorusFx --layout both --focus-sheet --json
mkfx verify ChorusFx --workshop --strict --json
mkfx pack ChorusFx --refresh --strict -o dist --json
mkfx inspect dist/ChorusFx.mkfx --json
```

在 init 与 refresh 之间编写源码和素材。按需要验证多导出、材质槽与透明背景。CLI 自测后通过 `mako_asset_import` 送到实际工程，应用前再核对部署和编译，最终在真实用户工程上抽帧。CLI 试样和工程试映承担不同的检查任务。

**只有 MCP 的 Agent** 也应能从空白开始。现有 `POST /drafts` 需要包或已有配置，因此需要补齐起点。建议从原 `mkfx init` 提取无 I/O 的骨架生成逻辑和模板数据，供 CLI 与宿主共用。由 `mako_draft_write(action=scaffold)` 按 controller / visual / graph / material / hybrid 创建最小合法包，经现有上传和草稿链路取得 `draftId`。避免在生产环境后台安装 CLI。

1. 通过 `mako_describe` 获取目标部署支持的 SDK 签名与能力。现有 capabilities 未完整暴露离线索引和增量 API，新增投影从同一份 SDK 元数据及实际 Worker 能力生成。不能仅比较 SDK 版本号。比如涉及 `sdk.api.2.10.r1` 时核对清单 `requires`，同时校验真实读写权限。
2. 工具可接收按文件的修改。宿主按精确修订读取原包并合成完整输入。只更改 C# 时走全量 `source-revision-jobs`，变化涉及清单、着色器等时走 `package-files`。允许的图片 / 字体替换先检查再提交。当前 API 无法表达的任意新增二进制文件应重建完整包再上传，不虚构热补丁。
3. 以最新 draft / source 修订编译、回读诊断、试映和验证。采用修订不等同于编译成功。将精确 `GET drafts/{id}/package` 的字节在宿主内流式转成允许使用的 asset，或先保存个人配置再传 configuration 引用。现有 full 模板支持 asset、library、configuration、project 四类包引用，不能直接传 draft ID。
4. 保存可继续开发的源码、清单和包摘要。未安装 CLI 时明确列出未运行的严格检查和工坊测试。GPU 缺失仍可编写、检查和打包，不能声称已看过实际渲染。兼容依据见 [效果包准入](../../backend/src/MakoKaraGenerator.Core/Effects/EffectPackageProfiles.cs) 和 [作者工作流](../../backend/web/frontend-workflows.md)。

## 7. 开发次序与验收

每个阶段按可验证的逻辑改动拆 PR。先打通**同一份未保存工程上的一次编辑和一次真实审片**，再追求长尾操作覆盖。DevKit 回迁可以单独推进，不阻塞授权和审片验证。

| 阶段 | 可交付内容 | 通过条件 |
| --- | --- | --- |
| P0 接入验证 | SDK 版本锁定、同端口 `/mcp` 隔离认证、只读 attach / status / read、HTTP 操作映射表 | 两种本机 GUI 和目标 MCP 客户端均能读到未保存的新行。第二个 client、其他工程、旧授权、错误 Origin 和交叉使用两类 token 都被拒绝 |
| P1 共编基础 | 委托操作、轮前恢复点、`mako_edit`、变更来源、暂停接管和 GUI 队列保护 | 打轴后调一次单句位置，GUI 自动刷新并可撤销。旧版本冲突、重复请求、批次中途失败、撤权竞态、磁盘满和崩溃恢复均有测试 |
| P2 审片最小闭环 | 固定导出、受权播放器、独立协作页、单帧框选和总体意见、提交 / 批准、下一轮读取 | 用户留言后 Agent 只改指定句。R7 送审时工程已变 R8 仍看 R7。断线重连找得到原意见，未提交内容不可读，Agent 不能批准 |
| P3 效果制作 | 复用现有 CLI 的包上传、宿主编译、full 模板读写、候选、应用、验证和同帧检查 | 将[复现实验](makokara-mcp-research.md)换成 MCP 驱动。真实 GPU 上改包、调参数、替换模板、显式 update 并核对下一轮成片。无 GPU 可定位失败阶段 |
| D1 工具链回迁 | 纯迁移、公共引用、两份 Skill、独立构建 / 发布与安装验证，可与 P0–P3 并行 | 旧 CLI 测试全部通过。两平台单文件脱离 App 和系统 SDK 可用，五类骨架均通过严格编译与打包，App 干净安装无 CLI |
| P4 完整工作流 | D1 + P3 后共享脚手架、纯 MCP 写包、区间批注、上一轮对比、稳定连接入口及剩余等权功能 | 有 / 无 CLI 的 Agent 分别从零完成定制。逐项核对 HTTP 和 GUI 动作表、覆盖全部支持的命令与授权边界，复审两轮以上直至人类批准 |

**端到端验收场景**。打开尚未保存的双行工程，让 Agent 把第 12 句上移，保留所有时间。生成审片后，用户框出遮挡，要求仅减弱这句的辉光，同时批准另一句。Agent 在下一轮读取原帧和两项决定，修正目标，提交同一时刻的前后对比。核实原打轴、其他句、人工修改、保存位置与已批准片段未被意外改变。最后断开连接，确认协作页隐藏，用户仍可独立保存、恢复和导出。

**必须补测的边界**

- 30 和 30000/1001 fps、首尾帧、不同画幅、黑边、HiDPI、缩放、逐帧跳转、缺音轨、长片 Range、过期 job、被清理的制品、旧帧迟到和 inspection 截断。
- 同一修订下 GUI 和 Agent 抢写、队列里的旧命令、未提交表单、用户在渲染中保存 / 关闭、重新打开同名工程、模板库 CAS 冲突、断连重试重复建模板、主机重启和恢复点资源缺失。
- 角色越权、跨工程嵌套资源、伪造决策、旧绑定、日志泄密、未授权文件、超额上传和不可信包。关闭 MCP 后普通 HTTP、浏览器和桌面工作流保持原行为。

**仓库门禁**。新增协作 HTTP 或 DTO 时按 [开发守则](../../AGENTS.md) 同步工具、手写前端协议及合同版本，执行 `freeze.py --write`、`freeze.py --check`、`validate.py`，跑后端测试、前端类型检查 / 单测 / 构建和根测试。对 `/mcp` 单独测试协议交互、工具描述快照和操作映射，与 HTTP 共用业务 schema，避免手写第二份工程协议。GPU 和发布包用专门环境验收。协作数据保存在 profile 时无需改工程 Schema。若未来让批注随工程流转，应另评隐私和兼容性并递增 Schema。本提案不更改产品版本、工程格式、SDK 或冻结合同。
