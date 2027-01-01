# MakoKara MCP 开发方案

> 本文保留完整目标设计。原调研基线为 App `17330c02`、HTTP 合同 1.87.0、DevKit `fe3c805`。[调研与复现实验](makokara-mcp-research.md)记录了已验证的编辑、编译和导出路径。

## P4 当前进度

起点为 P3 验收提交 `9fe95b18`。首轮验收 `dc4e874a` 之后，1.93.0 引入固定保存位置授权，1.94.0 分离官方源联网权限，1.95.0 增加人工接管与指定草稿分享。1.96.0 支持本机文件投递与桌面指定素材目录。工程 Schema 保持 43。下面列出当前交付边界。后文的工具分组、权限和文件操作仍包括规划内容，已实现的接口请以[使用指南](../makokara-mcp.md)和[等权覆盖清单](makokara-mcp-coverage.md)为准。

| 工作 | 当前实现 | 验收方式 |
| --- | --- | --- |
| 写包 | 同一套五类骨架供独立 CLI 和宿主调用。MCP 直接修改所建草稿的文本和清单，编译或检查后将指定修订导出为授权资源 | [双路径测试](../../frontend/test/integration/mcp-authoring.test.ts)分别从空白开始，创建模板、试看、应用、按区间意见改源码，核对两轮同帧差异 |
| SDK | CLI 和 `mako_describe` 按部署引用集查询实际成员、参数、增量 API 要求及清单建议 | 交叉核对查询结果，设备与运行结果由 Worker 验证 |
| 工程检查 | 静态样式、历史、资源摘要、布局及指定时刻的几何、字体目录和检查、表达式试算、波形窗口 | 测试只读授权、无效目标、修订冲突和实际测量 |
| 画面 | 区间包含首尾帧，沿用单帧批注。暂停时可按时间并排看本轮与上一轮快照 | [桌面验收](../../scripts/mcp-review-smoke.mjs)覆盖画面、时间轴、两种帧率、暂停接管和批准 |
| 工程编辑 | `mako_command` 执行 7 条独立命令。撤销重做按制作轮的连续修改计数，GUI 改动使旧轮与工程修订不符 | 校验无变化、同操作重试、跨轮、手工编辑插入与授权失效 |
| 素材与分析 | 分块上传、摘要和分块回读均绑定授权及用途，歌词按计划处理，采用分析需引用本授权的任务 | 同一 GUI 身份的其他授权不能借用素材、计划或分析作业 |
| 保存与交付 | 保存权限绑定 GUI 原位置或显式选择的目标。正式导出和验证可查询及取消，按原修订交付批准的结果 | [交付验证](../../frontend/test/integration/mcp-delivery.test.ts)在批准后发起多文件视频任务，逐份核对内容和报告 |
| 个人库与工坊 | 草稿检查、编译、固定试样、配置、版本备份和恢复，模板及配置库各 5 种命令，模板归档预检与导入 | 校验库修订、嵌套包引用、备份、仅创建不覆盖的模板导入、CPU 与 GPU 预演 |
| 用户选择 | `mako_request_user` 提出新建、打开、恢复、查看最近工程、关闭或共享草稿的请求。GUI 选择目标和决定是否继续 | 核对拒绝、修订变化和重复应答。接受切换会暂停写入，旧工程关闭后重新授权 |
| 外部来源 | 同时开放库与联网权限才可访问官方市场与内置模型源。市场包按目录中的修订、大小和 SHA-256 核对，取得素材后仍须显式应用 | 仿真目录和真实离线包校验，阻止未授权请求、任意外部地址、重定向及损坏包 |
| 等权核对 | 已将公开 HTTP 方法、命令、MCP 工具和 GUI 动作分类，新增未归类项由[根测试](../../tests/mcp-coverage.test.mjs)报告 | 核对 141 个 HTTP 方法、109 种工程命令、10 种库命令、47 个工具和 69 个 GUI 标识 |

**P4 实测改进**　工程接手时读 `overview`，按页核对非默认逐行变换，查明既有模板与手动覆盖。模板应用回执报告被遮蔽的属性和实际来源。画面按同帧几何唯一命中关联歌词，有歧义保留区域，手动关联优先。本机文件优先用授权独立的投递目录或桌面显式选择的目录，按相对路径导入。工程验证会区分缺失时长与不合法的帧数，不增加送审条件。详见[本地导入](../makokara-mcp.md#从本地文件导入)和[检查生效值](../makokara-mcp.md#检查修改是否生效)。

**适用范围**　命令有入口不等于所有 GUI 操作都可无人值守。Agent 能操作当前工程，不能取得全局目录列表、GUI 凭证、其他工程会话或其他授权的素材和作业。新建和打开本地文件沿用桌面选择器。跨工程操作由用户接手，旧授权不会移到新工程。个人市场源、收藏、字典、播放头与窗口偏好由 GUI 管理。用户保留最终审片决定，Agent 可主动断开当前连接。

**批准与交付**　轮次编辑与正式交付分开。仅在用户明确要求时保存或导出。最新审批仍对齐工程修订且写权限没有暂停时，可在轮外验证、保存或导出。分析和修改工程仍需制作轮。检查命令或任务的回执后再决定重试，不能把批准转成新的编辑许可。

## P3 实施与验收

本轮从 `73128525` 和 HTTP 1.90.0 演进到 1.91.0。工程 Schema 保持 43。保留 P0 的本机授权、P1 的工程内原子编辑与恢复点、P2 的批注及历史读取和 P3 已有的效果包制作工具。用户继续使用画面工作区，Agent 通过同一工程的实际修订进行编辑。工具列表以运行实例为准，详见[操作指南](../makokara-mcp.md)。

| 顺序 | 用户体验 | 验收 |
| --- | --- | --- |
| P3.1 | 默认本机端口 27643，自选端口，默认允许编辑，按需授权共享库 | 新进程读取端口偏好。冲突给出更换端口的入口。GUI 接口不能经 MCP 端口访问 |
| P3.2 | 一份通用连接提示词与一份随程序分发的 makokara Skill | 新客户端能发现说明，读取完整文件、版本与摘要。支持 CodeMode 的客户端直接调用已注册工具 |
| P3.3 | 提交一轮时固定工程快照 | 不产生全片编码任务。已提交快照可在工程修改后按帧查看。兼容旧版成片 |
| P3.4 | 画面预览、属性栏和时间轴共同承载批注 | 未连接时界面不变。制作时禁用批注，可暂停接管。框选时不移动歌词 |
| P3.5 | 提交意见、回复、完成与续接 | 独立实例验证真实预览、隐私、第二轮和重启。不改使用者的 Agent 配置和工作工程 |

暂不引入专门的聊天界面、强制整片渲染或跨机接入。

[接入与授权](#2-在现有编辑路径上接入) · [工具映射](#3-工具如何落到-http-能力) · [恢复点与轮次](#4-直接编辑恢复点和轮次) · [审片交互](#5-画面工作区中的批注) · [DevKit 回迁](#6-mkfxdevkit-回迁与独立开发) · [分期验收](#7-开发次序与验收)

## 1. 希望用户怎样使用

用户打完轴，在设置中允许本机 Agent 编辑当前工程。Agent 读取编排、歌词时间、背景和已有风格，自行开发效果并应用。用户能在原有画面页实时看到修改，随时暂停或接管。每轮开始前保存一个可恢复的工程版本。

Agent 提交后，用户在画面工作区直接播放、暂停、圈选、留言、标记保留项。用户提交意见并通知 Agent，Agent 按原帧和对象定位，建立新恢复点，再交回修改。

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
| `Backend.Server` | 注册官方 C# SDK、精确映射 `/mcp`、拆分两种认证、维护传输大小限制、错误和二进制投影。实现集中在 `Mcp/` 目录 |
| `Backend.Hosting` | 引入委托授权、轮次协调、恢复点和审片制品存储。继续调用既有 `ProjectSessionRegistry`、作者 / 模板服务和任务队列 |
| `Backend.Contracts`、`backend/tools/backend-api-contract/`、`frontend/src/protocol/` | 只为新增 GUI 可见的协作状态、命令、事件和内容接口补合同。现有命令和 DTO 直接复用 |
| `frontend/src/editor/` | 设置页管理连接，画面工作区按需启用批注。复用工程同步、时间轴、几何、设备选择和播放控件 |
| `desktop/`、`scripts/` | 提供当前实例的连接配置、可选稳定启动入口和双端打包校验。浏览器版不依赖 Electron IPC |
| `devkit/` | 独立 CLI、测试、Skills 与安装脚本。Server、Worker、GUI 均不引用 CLI 可执行项目 |

**为什么这样拆。** 第二个普通 HTTP client 会收到 404，无法操作 GUI 未保存的工程。共享 GUI 的 access / resume token 会把整个客户端和其他工程一并交出去。直接修改 `Project`、脚本文件或工程包会丢失回执、历史、资源租约和事件。通用 `http_request(method,url,body)` 也无法表达具体授权。上述四条路径都不采用。

### 2.1 MCP 传输和连接

采用 [MCP 2026-07-28](https://modelcontextprotocol.io/specification/2026-07-28/changelog) 和 [官方 C# SDK 2.x](https://github.com/modelcontextprotocol/csharp-sdk/releases/tag/v2.0.0)，仓库锁定 2.5.0。通过 [ModelContextProtocol.AspNetCore](https://csharp.sdk.modelcontextprotocol.io/v2/concepts/transports/transports.html) 在同一进程的独立 Kestrel 监听器上注册无状态 Streamable HTTP。与 GUI 共享应用服务，首个授权开启监听，最后一个授权失效后释放端口。测试新版 `server/discover`、按请求携带的版本和方法头，同时验证目标客户端仍使用的 2025-11-25 初始化流程。不要把 `Mcp-Session-Id`、TCP 连接或一次 `tools/list` 当成协作会话。

1. **授权范围**。打开工程，在「设置 → Agent 连接」选择权限并开启。默认允许编辑当前可写工程，模板库单独开启。服务仅监听 `127.0.0.1`，MCP 端口默认 27643，范围 1024–65535。成功开启后保存端口偏好。端口冲突由用户明确选择，不能静默换端口。其他实例应使用各自的端口。
2. **入口隔离**。动态 GUI 端口继续负责 GUI HTTP。独立 MCP 入口只接受 `/mcp`。免令牌授权期间其他本机原生程序也有相同访问范围，关闭或失效后不能续用旧绑定。保留可选的独立 4 小时令牌。
3. **首次配置**。提示词提供地址、原生注册、更新旧配置和重载指引。优先通过客户端已有 MCP 机制调用。客户端支持 CodeMode 时先找服务器命名空间。不要自行编写临时 HTTP 客户端，也不要输出凭证或整份客户端配置。
4. **内置使用说明**。服务端在连接说明和 `mako_attach` 中引导读取 `mako://skills/makokara/` 下的文件。没有资源读取能力时用 `mako_help`。客户端按版本和摘要安装或更新 Skill。主程序不直接写入其他软件的配置。DevKit 的两份专业 Skill 和 CLI 仍按需分发。
5. **进入工程**。仅 `mako_attach` 成功后显示画面批注工具。探测地址、列工具和断开短连接均不改变协作归属。关闭授权、GUI 租约失效、关闭工程或重启宿主会使绑定失效。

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
| `mako_round_begin`、`mako_round_publish`、`mako_review_read`、`mako_review_reply` | 新增轮次和审片服务 | 建恢复点、固定工程输入、读已提交意见、逐条回应并关联修改证据 |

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
5. **核验和送审**。复读分配的 snapshot / recipes 和有效样式，抽查标志性重音、最忙背景、快句、重叠、长注音、换段与片尾。SDK v2 需显式选可用 GPU。检查漏字、遮挡、图层、兜底诊断及打轴差异。按需验证，交回本轮快照后停止写入。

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
| 制作中 | Agent 按小批次编辑，GUI 实时显示变更、来源和停止按钮 | `mako_round_publish` 固定本轮工程输入，停止接收本轮新写入 |
| 待审 | 用户播放、批注、批准局部。Agent 可读送审信息，看不到未提交批注 | 用户选择「提交修改意见」或「批准本轮」。仅前者产生可供下一轮消费的反馈版本 |
| 已提交意见 | Agent 读完整意见、关联帧与原修改说明。允许回复，仍禁止工程写入 | 用户通知 Agent 后，显式以 `parentRoundId + submittedReviewRevision + expectedRevision` 开新轮。重复开启同一轮返回既有结果或冲突 |
| 已批准 | 固定批准人、制品、修订和结论。显示当前工程是否仍与批准版一致 | 后续新需求由用户重新发起。批准不隐式保存、覆盖原文件或向外发布 |

**可暂停和恢复**。连接和轮次分开记录。断线、用户接管或修订冲突冻结 Agent 的写权限，保留原状态和可恢复进度。任何用户编辑均可立即生效。若与本轮制作交错，恢复时先列出人工变更并重新固定起点，不能自动把旧操作改成最新修订再发。待审期间用户改动当前工程，原快照仍可定位，标记「当前工程已变化」。开始下一轮前先对齐两者。用户在对话里说已审但 GUI 还未提交时，工具只返回待提交状态。

**换一个 Agent 对话仍能继续**。将必要状态存在宿主，每次附着后都可通过 `mako_status` 重新发现，避免要求用户抄写版本号或重复粘贴批注。下面是一条完整的续接路径。

| 调用 | 关键输入或结果 |
| --- | --- |
| `mako_attach` → `mako_status` | 新绑定 B2。当前工程 R8，上轮快照 R7，轮次 1 已提交意见 V4。返回上轮改动摘要、批注数、可恢复资料及 `needsReconcile=true` |
| `mako_review_read` | 传 B2、轮次 1、V4 和游标。读取原始意见 ID、制品、原帧、对象及范围，重读 R8 确认批注目标。切换到不同版本时不要拼接分页 |
| 用户确认对齐 → `mako_round_begin` | 传 B2、父轮次 1、V4、预期修订 R8 和新的操作 ID。保存 R8 恢复点，后续以轮次 2 的 ID 编辑。若 R8 仅改工程名也保留该名称 |
| `mako_review_reply` → `mako_round_publish` | 按意见 ID 提交处理结果与修改证据，固定轮次 2 的快照。相同操作 ID 的重试复用回执 |

如果当前工程仍为 R7 且指纹匹配，正常进入下一轮，无须额外确认。持久记录只保存重新定位所需的非秘密信息。重启后由用户重新授权并选定原协作记录，重新解析素材和包，过期 job 不能作为续接凭据。

### 4.1 每轮开始前怎样保护工程

1. 在 Writer 内检查授权、当前修订和会话状态，沿用 [ProjectWorkspace.CaptureSave](../../backend/src/MakoKaraGenerator.Application/ProjectWorkspace.cs) 捕获不可变工程，固定媒体、分析和包资源的租约。记录起点修订、工程内容指纹、保存基线和协作 ID。
2. 释放 Writer 后，复用 [ProjectStore](../../backend/src/MakoKaraGenerator.Core/Persistence/ProjectStore.Container.cs) 的工程容器写入能力，将可独立打开的恢复副本写到 profile 私有暂存区。核对资源闭包、摘要和重开结果后原子发布。不要调用正常保存的 `AcceptSave`，不要改 dirty、当前路径、最近列表或自动保存入口。大工程先估算空间，后续可对不可变资源去重。
3. 再进 Writer 复核版本、工程身份和授权。准备期间有人编辑、丢文件或空间不足，返回具体错误，本轮不得开始写入。恢复点状态为 `ready` 后才记录首条 Agent 改动。首次导入或替换共享模板前另存原定义和闭包，列出新增 / 修改的库项。
4. 用户可普通撤销，也可选择「恢复到本轮开始」。先显示期间包含的人工变更和库影响，保留当前版本作为安全副本。默认可把恢复点打开为独立工程。原会话恢复须明确确认、按当前修订校验、重新固定资源并走可撤销的受控替换，产生新修订和全量刷新。禁止循环执行 N 次 undo、回拨版本号、覆盖磁盘原件或自动倒退共享库。
5. 回滚个人库按条目展示差异，使用原定义 / 归档和当前库 CAS 单独处理。有人随后编辑过同一模板时仅允许另存或人工合并。恢复点也要能用于未保存工程、主机重启和撤权之后，由用户从设置中的恢复记录进入，不要求再授权 Agent。

### 4.2 GUI 同步和协作 HTTP

沿用工程事件和撤销队列，授权状态由 `GET /api/v1/mcp/status` 提供。设 P 为 `/api/v1/project-sessions/{id}`。所有接口均要求工程所有者的 GUI 身份。

| 入口 | 用途 |
| --- | --- |
| `GET P/collaboration` | 读取该工程的轮次、草稿、意见和回复 |
| `POST P/collaboration` | start 主动批注、draft 保存、submit 提交、approve 完成、align 确认新修订和 reopen 重开 |
| `GET P/collaboration/previews/{artifactId}/frames/{frameIndex}` | 从指定快照取得一帧 PNG |
| `GET P/collaboration/media/{artifactId}` | 兼容旧视频和单段 Range |

## 5. 画面工作区中的批注

- **入口**。未绑定时保持原画面页。绑定后，批注工具与选择、移动互斥。右侧暂时替换属性检查器，退出后恢复。保留左侧对象、原预览、播放控制和波形。状态取自宿主制作轮，Agent 思考、编译等请求间隔不导致按钮反复切换。
- **暂停接管**。Agent 正在制作时可查看和暂停。暂停后，用户可以主动以当前工程建立批注轮。进入批注时核对工程修订，避免与未完成写入交错。旧轮有待处理草稿时不静默丢弃。
- **批注定位**。选择点或区域时，以实际显示的已解码帧为准。按合成时基记录零基帧号。区域为有效画面的归一化矩形，不含黑边。可附带分支、歌词行、词元、布局对象、片段或应用 ID，图形界面不要求手填内部字段。
- **实时与历史**。同修订由原有画面预览负责。送审只保存不可变的工程输入、依赖与指纹。不同修订或历史轮次通过授权的单帧接口按需渲染，Agent 用 `mako_review_frame` 查看同一帧。旧版视频仍走原媒体接口。预览不承诺正式导出成功。
- **意见交回**。草稿仅工程所有者可见。提交后 Agent 按 `submittedReviewRevision` 读取，关联批注 ID 回复。若期间手动改变工程，先核对目标并确认对齐。批准后仅人类能重新开启修改。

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

**只有 MCP 的 Agent** 可用 `mako_draft_write(action=scaffold)` 创建 controller、visual、graph、material 或 hybrid。宿主用共享骨架在内存生成归档，经资源和作者草稿服务创建可在 GUI 编辑的草稿。未安装 CLI 时照常开发。

1. 用 `mako_describe` 的 `sdkQuery` 查询部署版本的签名与 `apiRequirement`。核对清单 `requires`、绑定范围和实际读写权限。静态能力清单不能代替编译和 GPU 试验。
2. `mako_draft_read` 读取授权创建的草稿。写入同时核对工程、草稿和源码修订。按已有可编辑包内路径提供修改后的完整文本。宿主合并未变化文件，仅修改 C# 时走源码修订，其他文本与清单走整包编辑。新增二进制文件仍需完整组包再上传。
3. 按修订编译、读诊断、按需显式采用。纯声明包检查结构并在模板候选中验证。`action=export` 将精确归档交给授权资源服务。使用 `mako_mkfx_inspect` 的引用写入模板。更新库后显式更新已有应用。
4. `view=package` 可按偏移取回原包并核对摘要。只在实际运行后报告 CLI 严格检查、工坊和设备验证结果。可参考[效果包准入](../../backend/src/MakoKaraGenerator.Core/Effects/EffectPackageProfiles.cs)和[作者工作流](../../backend/web/frontend-workflows.md)。

## 7. 开发次序与验收

每个阶段按可验证的逻辑改动拆 PR。先打通**同一份未保存工程上的一次编辑和一次真实审片**，再追求长尾操作覆盖。DevKit 回迁可以单独推进，不阻塞授权和审片验证。

| 阶段 | 可交付内容 | 通过条件 |
| --- | --- | --- |
| P0 接入验证 | SDK 版本锁定、独立端口 `/mcp` 隔离认证、只读 attach / status / read、HTTP 操作映射表 | 两种本机 GUI 和目标 MCP 客户端均能读到未保存的新行。第二个 client、其他工程、旧授权、错误 Origin 和交叉使用两类 token 都被拒绝 |
| P1 共编基础 | 委托操作、轮前恢复点、`mako_edit`、变更来源、暂停接管和 GUI 队列保护 | 打轴后调一次单句位置，GUI 自动刷新并可撤销。旧版本冲突、重复请求、批次中途失败、撤权竞态、磁盘满和崩溃恢复均有测试 |
| P2 审片最小闭环 | 历史视频兼容、授权取帧、画面工作区、单帧框选和总体意见、提交 / 批准、下一轮读取 | 用户留言后 Agent 只改指定句。R7 送审时工程已变 R8 仍看 R7。断线重连找得到原意见，未提交内容不可读，Agent 不能批准 |
| P3 效果制作 | 复用现有 CLI 的包上传、宿主编译、full 模板读写、候选、应用、验证和同帧检查 | 将[复现实验](makokara-mcp-research.md)换成 MCP 驱动。真实 GPU 上改包、调参数、替换模板、显式 update 并核对下一轮相同时间的画面。无 GPU 可定位失败阶段 |
| D1 工具链回迁 | 纯迁移、公共引用、两份 Skill、独立构建 / 发布与安装验证，可与 P0–P3 并行 | 旧 CLI 测试全部通过。两平台单文件脱离 App 和系统 SDK 可用，五类骨架均通过严格编译与打包，App 干净安装无 CLI |
| P4 完整工作流 | D1 + P3 后共享脚手架、纯 MCP 写包、区间批注、上一轮对比及剩余等权功能 | 有 / 无 CLI 的 Agent 分别从零完成定制。逐项核对 HTTP 和 GUI 动作表、覆盖全部支持的命令与授权边界，复审两轮以上直至人类批准 |

**端到端验收场景**。打开尚未保存的双行工程，让 Agent 把第 12 句上移，保留所有时间。生成审片后，用户框出遮挡，要求仅减弱这句的辉光，同时批准另一句。Agent 在下一轮读取原帧和两项决定，修正目标，提交同一时刻的前后对比。核实原打轴、其他句、人工修改、保存位置与已批准片段未被意外改变。最后断开连接，确认画面工作区的批注入口隐藏，用户仍可独立保存、恢复和导出。

**必须补测的边界**

- 30 和 30000/1001 fps、首尾帧、不同画幅、黑边、HiDPI、缩放、逐帧跳转、缺音轨、长片 Range、过期 job、被清理的制品、旧帧迟到和 inspection 截断。
- 同一修订下 GUI 和 Agent 抢写、队列里的旧命令、未提交表单、用户在渲染中保存 / 关闭、重新打开同名工程、模板库 CAS 冲突、断连重试重复建模板、主机重启和恢复点资源缺失。
- 角色越权、跨工程嵌套资源、伪造决策、旧绑定、日志泄密、未授权文件、超额上传和不可信包。关闭 MCP 后普通 HTTP、浏览器和桌面工作流保持原行为。

**仓库门禁**。新增协作 HTTP 或 DTO 时按 [开发守则](../../AGENTS.md) 同步工具、手写前端协议及合同版本，执行 `freeze.py --write`、`freeze.py --check`、`validate.py`，跑后端测试、前端类型检查 / 单测 / 构建和根测试。对 `/mcp` 单独测试协议交互、工具描述快照和操作映射，与 HTTP 共用业务 schema，避免手写第二份工程协议。GPU 和发布包用专门环境验收。协作数据保存在 profile 时无需改工程 Schema。若未来让批注随工程流转，应另评隐私和兼容性并递增 Schema。本提案不更改产品版本、工程格式、SDK 或冻结合同。
