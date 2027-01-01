# MakoKara MCP 接入调研与复现实验

**结论**　现有后端已能完成「打轴工程 → 自制包 → 高级模板 → 布局和应用 → 同帧检查 → 成片」。真正缺少的环节是授权 Agent 进入 GUI 已打开的工程、按轮次保护修改、保存可追溯的成片批注。后端没有公开的跨客户端附着能力，另行注册客户端无法完成接管。

本文记录调研时点的事实。文中的工具分组用于规划，当前可调用的协议以 [HTTP 冻结合同](../../backend/web/api-index.md) 为准。

## 1. 取样范围和验证边界

| 对象 | 核对结果 |
| --- | --- |
| [App 主线](https://github.com/Zydr114/MakoKaraGenerator-App/tree/17330c0228028826bbb9b442160ea0b420a0807f) | `17330c02`，产品 0.127.0，工程 / 歌词 / 模板库 Schema 分别为 43 / 22 / 11，HTTP v1，合同 1.87.0 |
| [DevKit 主线](https://github.com/Zydr114/MakoKaraGenerator-MkfxDevKit/tree/fe3c805a6066b4c80a87f40b0f160fe5ed834dd9) | `fe3c805`，原 App 子模块固定在 `efeb362c`。CLI 与测试使用 .NET 10，包格式 3，SDK 2.10.0 |
| 冻结检查 | `freeze.py --check` 通过。`validate.py` 通过 795 个 schema、4,068 个示例（含 2,851 个反例）和 5 份产物指纹检查 |
| CLI 兼容性 | Linux x64，SDK 10.0.116。DevKit Release 测试直接引用本次 App 后端，144 通过，0 跳过。24 份同步参考文档无差异 |
| 真实 HTTP | 本地已发布的 linux-x64 Server / Worker 来自 `bff39c7e`。与 `17330c02` 的 `backend/` 和下述测试驱动无差异。临时空 profile，独立端口，Vulkan，2 秒无音轨合成工程。末次共 54 个请求，包含轮询和预期失败，宿主正常退出 |

本次验证针对现有 CLI、HTTP 和 Worker。尚未接入 MCP 客户端，也未验证 Windows 打包、正式项目长时间渲染、浏览器播放器或协作界面。帧数校验只能说明该样例的导出完整性，视觉效果还需要人审。

## 2. 现有编辑路径

### 两个客户端为什么看不到同一个工程

1. [启动器](../../desktop/runtime/backend-host.cjs) 或 [本地 Web 宿主](../../backend/tools/backend-web-host/host.py) 启动随机 loopback 端口的 Server。[LoopbackSecurity](../../backend/src/MakoKaraGenerator.Backend.Server/LoopbackSecurity.cs) 检查两端 IP、Host 和 Origin。
2. [ServerEndpoints](../../backend/src/MakoKaraGenerator.Backend.Server/ServerEndpoints.cs) 对普通 HTTP 操作校验客户端 Bearer 和 `X-Mako-Client-Id`，操作生命周期内持有身份租约。注册、恢复和心跳有独立语义。客户端凭证和工程身份不能互换。
3. [ProjectSessionRegistry.TryGet](../../backend/src/MakoKaraGenerator.Backend.Hosting/ProjectSessionRegistry.cs) 同时校验 `OwnerClientId`、宿主实例和关闭状态。上传、作者草稿、预览、任务与事件也都有归属。仅转发 `projectSessionId` 或重新打开同一路径，无法访问 GUI 内存中的未保存改动。
4. 工程命令经过 [回执去重](../../backend/src/MakoKaraGenerator.Backend.Hosting/ClientRequestReceiptStore.cs) 和单工程 Writer。[批量编辑](../../backend/src/MakoKaraGenerator.Backend.Hosting/ProjectSessionRegistry.EditCandidates.cs) 先在隔离候选上准备，再由 [CommitEditCandidateAsync](../../backend/src/MakoKaraGenerator.Backend.Hosting/ProjectSession.EditCandidates.cs) 复核原版本与对象，真实变化只产生一次历史和一次 `project.changed`。
5. [MakoClient](../../frontend/src/client/mako-client.ts) 根据事件推进队列修订，[EditorSession](../../frontend/src/editor/session/editor-session.ts) 使相关缓存失效并处理重同步。要特别测试 [ProjectCommandQueue](../../frontend/src/client/command-queue.ts) 在发送时读取最新修订的行为，用户在旧对象上排队的编辑有可能遇到 Agent 已提交的新版本。模板库独立于工程修订，单靠 `project.changed` 无法通知库面板。

### HTTP 能力覆盖

按 [OpenAPI](../../backend/web/openapi.json) 的 `/api/v1/` 后首段分组，每个显式方法只计一次。下表可作后续授权和覆盖率清单的起点，具体请求类型见 [API 索引](../../backend/web/api-index.md)。

| 路由首段 | 方法数 | 对 Agent 的意义 |
| --- | ---: | --- |
| `health`、`clients`、`events` | 5 | 保留为宿主基础设施。只投影已授权状态，凭证和完整事件流留在宿主 |
| `capabilities`、`runtime-info`、`render-backends`、`validation-capabilities`、`export-capabilities`、`analysis-capabilities` | 6 | 设备、限制、输入来源和能力协商，过滤本机路径 |
| `file-roots`、`file-handles`、`recent-projects`、`recovery-candidates` | 8 | 授权文件、打开和恢复。最近记录管理是独立权限 |
| `project-sessions` | 34 | 项目新建、打开、读写、历史、持久化、测量、候选、歌词导出与各项作业入口 |
| `assets`、`fonts`、`style-expressions`、`lyrics-import-plans`、`lyrics-exports` | 9 | 文件流、字体、表达式求值、歌词导入导出 |
| `effect-packages`、`drafts`、`profile`、`script-configurations` | 24 | 检查包、源码和资源迭代、编译、草稿恢复、个人配置 |
| `template-libraries`、`template-transfers`、`template-preview-options`、`template-preview-sessions` | 11 | 模板、归档、试样。工程实际应用走工程命令 |
| `preview-sessions`、`preview-frames` | 10 | PNG、固定帧检查、诊断、换源与释放 |
| `gpu-preview-streams` | 6 | 桌面连续呈现由 GUI 使用。Agent 通过同一渲染设备取得可读帧，无需原生纹理句柄 |
| `jobs` | 14 | 状态、取消、编译 / 验证 / 导出 / 分析结果与制品 |
| `audio-models`、`audio-export-plan` | 5 | 导出规划、模型管理与按需下载 |
| 合计 | **132** | **117 个路径**，含 HEAD，不含统一 OPTIONS |

工程命令按 `type` 前缀划分为歌词 41、编排 36、合成 11、模板应用 7、音频 4、演唱者 4、历史 2、样式 2、工程 2。共 **109** 种，其中 **101** 种可作为 `project.applyEdits` 子项。余下八种只能单独提交。

```text
history.undo     history.redo          project.applyEdits     lyrics.importAsset
audio.clear      audio.replaceAsset    audio.analysis.apply   composition.setBackgroundAsset
```

可从仓库根目录重新计算，避免使用 [调用速查](../../backend/web/frontend-workflows.md) 首段残留的 108 这一历史计数。

```python
import collections
import json
from pathlib import Path

spec = json.loads(Path("backend/web/openapi.json").read_text(encoding="utf-8"))
schemas = spec["components"]["schemas"]
methods = {"get", "post", "put", "delete", "patch", "head", "trace", "options"}
groups = collections.Counter(
    path.split("/")[3] for path, item in spec["paths"].items() for key in item if key in methods
)

def commands(schema):
    refs = schemas[schema]["oneOf"]
    return {schemas[ref["$ref"].split("/")[-1]]["properties"]["type"]["const"] for ref in refs}

all_commands = commands("ProjectCommandDtoInput")
edits = commands("ProjectEditDtoInput")
assert all_commands == set(schemas["ProjectCommandDtoInput"]["discriminator"]["mapping"])
assert edits < all_commands
print(len(spec["paths"]), sum(groups.values()), len(schemas), len(all_commands), len(edits))
print(sorted(all_commands - edits))
```

## 3. 一次真实的两轮效果调整

用 [现有 HTTP 驱动的 Session](../../scripts/cross-platform-g1-http.py) 启停临时宿主、发送认证请求、上传资源、轮询作业、校验帧。下列步骤给出复现顺序和断言。示例用 `P` 表示 `/api/v1/project-sessions/{id}`，其余路径省略 `/api/v1`。动态 ID、摘要、回执和时间从当前运行取得。

| 步骤 | 操作 | 观测 |
| --- | --- | --- |
| 1 | 新建 640×360、24 fps、2,000,000 µs 工程，导入两条合成文本并补齐逐字时间。用第二个已注册客户端读取同一个 `P` | 第二个客户端得到 404 `sessionNotFound`。原客户端仍可读取，打轴完毕时 R=3 |
| 2 | 用本次编译的 `mkfx init DemoMcp --template visual --id demo.local-mcp` 和 `mkfx pack DemoMcp --strict -o dist` 生成包。上传到 `assets` 并核对文件 SHA，调用 `effect-packages/inspect` | 包结构合法。绑定配方用检查返回的 `packageRevision`，归档文件 SHA 只用于字节核对 |
| 3 | 用 `packageAssetId` 和导出 `demo-mcp` 创建 `drafts`，以 `draftRevision` 和 `currentSourceRevision` 同步调用 `compilation-jobs` | 返回 `succeeded=true` 且 `stale=false`。仅 inspect 无法得出这个结论 |
| 4 | 从不含包的内置模板读取 full style。以 `kind=composite`、`properties=[]`、一条 `target=application` 的配方及 inspect 返回的 asset 引用，在 personal 库执行 `create` | 取得 `templateId` 与库修订 L1，工程仍为 R=3 |
| 5 | 用 `project.applyEdits` 先改工程名再修改不存在的歌词行 | 422 `TargetStale`，定位到 `edits[1].command.target`。工程名、修订均不变 |
| 6 | 在一个批次内应用 `KaraokeDouble` 与新模板，按原回执完整重试，再以旧修订写入 | R=4。重试返回相同结果，第二项给出 `applicationIds`。旧修订得到 409 `revisionConflict` |
| 7 | 用 L1 取 full 详情，改 `glowOpacity` 为 0.3，执行 `replace` 得 L2，回读 `P/preset-applications/{applicationId}/snapshot` | 工程仍保存旧参数。对原 application 执行 `presetApplications.update` 并指定 L2 后，快照才变为 0.3，R=5 |
| 8 | 执行一次 `history.undo` 和一次 `history.redo`，分别读取同一 application 的快照 | 参数恢复旧值后再次变成 0.3，修订依次到 6 和 7 |
| 9 | 在 500,000 µs 调 `P/orchestration/measurements`，`mode=time`、`geometryOnly=true`。再用 GPU 请求带 `inspect:true` 的工程预览帧 | GPU 返回 `time-geometry-v1`，测量 PNG 为 null。另取到 320×180 非空 PNG、同帧 inspection 和零错误诊断 |
| 10 | 以 R=7 提交 GPU `opaqueMp4`，`includeAudio=false`、`verificationMode=fullDecode`。随即改工程名至 R=8 | 接受和终态的 `job.input.sourceRevision` 均为 7。报告 `expectedFrames=decodedFrames=48`，`strictlyVerified=true`。默认快速验证不能用这条全解码断言 |

**设备差异**　步骤 9 中先显式选择 CPU，实测 503 `taskUnavailable`，`failureCode=PackageBackendUnsupported`。与 [行为文档](../../backend/docs/architecture/backend-api.md) 对 SDK v2 路径概括的 422 不同。应分别补测各入口并校正合同。MCP 保留原状态和字段，用稳定失败码提示需要 Vulkan。判断依据是[当前实际启用的效果和材质](../../backend/src/MakoKaraGenerator.Rendering.Abstractions/ScriptBackendRequirement.cs)，不能把一个未使用的包当成必需 GPU 的依据。

### 对下一轮的直接影响

- 个人库 `revision` 是整库 CAS 标识，初始可能是 `missing`。模板摘要里的 `templateRevision` 是单模板内容标识。候选和试样保留两者。工程 `apply/update` 的历史字段 `templateRevision` 实际要填**库修订**。应由一个适配函数集中转换。
- 工程中的应用保留固定模板和包闭包。只改这次使用的配方参数可以 `patchRecipeOverride`，无需替换公共模板。更换源码、包或完整定义才走显式替换和更新。模板库、个人配置库与工程各自校验修订，工程 undo 无法撤销库写入。
- 现有 [保存路径](../../backend/src/MakoKaraGenerator.Backend.Hosting/ProjectSessionRegistry.Persistence.cs) 会登记保存位置、保存修订和最近项目。恢复点需要单独捕获，不能用「另存为」偷偷改掉当前工程路径。自动保存候选、预览帧和 live job 也有各自的回收规则。

## 4. DevKit 回迁验证

[CLI 工程](https://github.com/Zydr114/MakoKaraGenerator-MkfxDevKit/blob/fe3c805a6066b4c80a87f40b0f160fe5ed834dd9/src/MkfxCli/MkfxCli.csproj) 通过 `MakoBackendRoot` 引用 Application、Runtime.Hosting、Scripting.Abstractions 和 Scripting.Compiler。原 [测试工程](https://github.com/Zydr114/MakoKaraGenerator-MkfxDevKit/blob/fe3c805a6066b4c80a87f40b0f160fe5ed834dd9/tests/MkfxCli.Tests/MkfxCli.Tests.csproj) 另行硬编码子模块内 SDK 签名快照路径，[文档同步脚本](https://github.com/Zydr114/MakoKaraGenerator-MkfxDevKit/blob/fe3c805a6066b4c80a87f40b0f160fe5ed834dd9/scripts/sync-sdk-docs.py) 也引用子模块。只改 CLI 项目路径会漏掉这两处。

复现时把 DevKit 对应提交导出到空的临时目录，令其 `deps/MakoKaraGenerator-App/backend` 和 `docs` 分别指向本次 App 的对应目录，供快照和文档读取。在临时目录执行下列命令，`APP` 为 App 根目录绝对路径。

```bash
python3 scripts/sync-sdk-docs.py --check
dotnet test tests/MkfxCli.Tests/MkfxCli.Tests.csproj -c Release -m:1 \
  --artifacts-path "$PWD/trial" -p:MakoBackendRoot="$APP/backend" \
  --blame-hang-timeout 90s --blame-hang-dump-type none
```

本次使用本机 NuGet 缓存。最初只改符号链接时，MSBuild 混用了两种后端路径，出现 SkiaSharp 等传递依赖解析错误。显式传入物理根路径后测试通过。正式回迁可统一为仓库相对路径并移除子模块。原 DevKit 本地分支 `4d697c8` 相比远端还有 3 个 Skill 文件、12 行补充，迁移前应另做差异核对，避免遗漏本地编写经验。
