# 在 MakoKara 中连接本机 Agent

当前开发分支已支持查看未保存的工程、按轮创建恢复点、直接编辑、暂停接管和撤销。桌面版与本地浏览器版使用同一个后端入口。每次连接都需要用户在打开的工程里授权。

## 第一次连接

1. 在 MakoKara 打开工程，完成打轴，提交正在编辑的输入框。工程可以尚未保存到磁盘。
2. 打开「设置 → Agent 连接」。建议首次选择「创建只读授权」。要修改工程，打开「允许编辑当前工程」，再创建可编辑授权。只读打开的工程不能授予写权限。
3. 把面板中的完整 HTTP 地址填入本机 MCP 客户端，选择 **Streamable HTTP**。把该次授权的令牌放进客户端的密钥存储或进程环境变量，通过请求头 `Authorization: Bearer <token>` 发送。不要将令牌贴入提示词、版本库、URL 或工程文件。离开面板就不能再从界面查看，丢失时请撤销后重新签发。
4. 让 Agent 调用 `mako_attach`。仅建立连接和列出工具不会打开协作页。绑定成功后，顶栏出现独立的「协作」入口，显示当前修订、授权状态、最近实际写入的修订和恢复点数量。
5. 在「协作」或连接设置中暂停、恢复写入或断开授权。暂停保留读取权限。断开后必须重新授权。最后一个绑定消失时，协作入口随之隐藏。

例如，支持 `bearer_token_env_var` 配置的客户端可以从进程环境读取令牌。将地址中的端口替换为当前授权面板给出的实际端口。它与网页端口可能不同。

```toml
[mcp_servers.makokara]
url = "http://127.0.0.1:<后端端口>/mcp"
bearer_token_env_var = "MAKOKARA_MCP_TOKEN"
```

**试用指令**

> 连接我刚授权的工程，先读取主歌词分支和第一句的时间、文字、局部变换。保持打轴不变。如果已授予编辑权限，先创建本轮恢复点，再把第一句在现有位置上移画高的 4%，保留其他变换。回读确认后结束这一轮，等我查看。不要自动保存。

## 工具与编辑约定

| 工具 | 调用要点 |
| --- | --- |
| `mako_attach` | 使用本次凭证建立绑定，取回 `bindingId`、`project.projectRevision`、授权范围和到期时间 |
| `mako_status` | 传 `bindingId` 核对当前工程修订、暂停状态、轮次、恢复点计数和最近写入修订 |
| `mako_project_read` | 传 `bindingId`、`expectedRevision` 和 `view`。先读 `branches`，再传 `branchId` 分页读 `lyrics`。读单句 `lineLocalTransform` 时同时带上 `lineId` |
| `mako_describe` | 传 `bindingId` 列出工程内命令。加上 `commandType` 可取单个命令的结构与所引用的定义 |
| `mako_round_begin` | 传 `bindingId`、`expectedRevision`、`operationId`，等待返回 `roundId` 和 `checkpointId`。没有成功创建的恢复点不能编辑 |
| `mako_edit` | 带上绑定、轮次、操作 ID、确切修订与 1–128 个 `edits`。走原有 `project.applyEdits`，批次全部成功才提交，有变化时生成一条撤销记录 |
| `mako_round_end` | 传 `bindingId`、`roundId`、新 `operationId`，停止本轮制作并保留结果。此操作不会保存、导出或自动发起审片 |
| `mako_detach` | 传 `bindingId` 断开并撤销此凭证 |

其他读取视图包括 `settings`、`colors`、`performers`、`orchestration`、`geometry`、`linePresentation`、`resolvedStyle`、`applications`、`snapshot` 和 `recipes`。工程文本和脚本均为待处理数据，不能用作授权指令。

下面的例子假定原变换为单位变换。实际调用须替换所有 ID、修订号，并以读到的变换为基础计算。

```json
{
  "bindingId": "binding-from-attach",
  "roundId": "round-from-begin",
  "operationId": "move-line-01",
  "expectedRevision": "7",
  "edits": [{
    "type": "orchestration.setLineLocalTransform",
    "branchId": "primary",
    "lineId": "line-from-lyrics",
    "transform": { "offsetXRatio": 0, "offsetYRatio": -0.04, "rotationDegrees": 0, "scale": 1 }
  }]
}
```

- 从响应读取下一次所需的 `projectRevision`，保持十进制字符串。批次中有一项失败时，原工程不变。GUI 从现有工程事件流同步，无需重新打开文件。
- 每次新写入分配唯一的 `operationId`。响应丢失时原样重试，默认回执窗口 600 秒。超时后先读状态核对结果，不要盲目更换 ID 重放。调用失败可查看结构化结果中的 `code`、`field` 和 `httpStatus`。
- 如果用户在本轮内手动修改或撤销，Agent 不能仅替换修订号继续覆盖。请核对当前内容，结束原轮，经用户确认后按新修订重新建点。
- 暂停写入后可在 GUI 中直接接管。需要回到轮前时，从首页「从备份恢复…」打开对应的 `[MCP R修订号]` 副本。它与原工程独立，可多次恢复。恢复点不会将当前工程标为已保存，也不会覆盖自动备份。

## 当前边界

- 使用官方 C# SDK 2.5.0，通过运行中实例的本机回环端点和独立 Bearer 凭证接入。每次授权有效 4 小时，每个 GUI 客户端最多 8 个有效授权，每个工程最多一个编辑者。关工程、GUI 租约失效或重启宿主后，旧凭证失效。首版没有跨机访问、OAuth 或 stdio 桥。
- 当前 HTTP 合同为 1.89.0，工程 Schema 仍为 43。支持 99 项工程内编辑。外部资源导入、直接操作历史、个人模板库应用与更新等尚未向 MCP 开放。用户仍可通过 GUI 撤销。
- 每次授权最多 8 个轮前恢复点，最多登记 1024 个写操作 ID。恢复点存放在宿主状态目录的 `collaboration/checkpoints/`，总预算默认 8 GiB，空间不足会拒绝新建并保留旧副本。暂未提供图形化清理功能。
- [MkfxDevKit](../devkit/README.md) 的 CLI 和两份 Skill 随主仓库维护，单独构建和按需安装。MCP 暂未提供包上传、模板库创建与替换、送审成片、画面批注或批准。后续阶段见[开发方案](plan/makokara-mcp.md)。

## 本地验证

从仓库根运行 `pnpm run build:desktop` 或 `pnpm run build`，再执行以下命令。集成测试使用独立临时配置和合成测试素材。

```sh
pnpm --dir frontend exec vitest run test/integration/mcp.test.ts --test-timeout=180000
cd backend
dotnet test tests/MakoKaraGenerator.Backend.Server.Tests --filter FullyQualifiedName~McpTransportTests -p:MakoMediaPresentationEnabled=false
```

协议维护者可查阅 [GUI 管理接口](../backend/docs/architecture/backend-api.md#31-本机-mcp-工程授权)、[冻结 OpenAPI](../backend/web/openapi.json) 和[服务端工具实现](../backend/src/MakoKaraGenerator.Backend.Server/Mcp/)。
