# 连接和更新

在当前工程「设置 → Agent 连接」显式开启本机 MCP。默认 `http://127.0.0.1:27643/mcp`，以面板为准。端口可在 1024 至 65535 内调整，只连接用户指定的实例。免令牌模式允许同机进程访问已授权工程，仅在可信设备开启。只读任务无需编辑权限。包、模板库和个人脚本配置需要库权限。保存、官方市场和内置模型下载还需用户分别开启对应选项。

## 原生 MCP

选择 Streamable HTTP。下面是使用 `mcpServers` 结构的客户端配置片段，按客户端实际格式合并。

```json
{
  "mcpServers": {
    "mako": { "url": "http://127.0.0.1:27643/mcp" }
  }
}
```

- 免令牌配置不要附带 Authorization 或认证提供者。使用本机 MCP 客户端，浏览器网页请求会被拒绝。若用户明确选择凭据模式，按客户端密钥机制传递，不在聊天、仓库或日志中保存凭据。
- 先查已配置的服务和生效范围。更新时只改目标服务，保留其他配置及权限。用户只要求本次连接时优先复用现有连接。更换监听端口前需在 GUI 关闭该实例的全部授权，随后重新开启并按新地址更新客户端。重载、重连并重新 `mako_attach`。拒绝连接先核对面板、端口和权限，禁止扫描端口。
- 通过客户端列工具并调用 `mako_attach`。可用 `resources/list`、`resources/read` 读取内置指南，或调用 `mako_help`。连接成功且 `isError` 不为真时再使用 `structuredContent`。出现错误先检查 `code`、`field` 和 `message`。

## Pi CodeMode 示例

Pi 可使用用户级 `~/.pi/agent/mcp.json`，受信项目也可用 `.pi/mcp.json`。同名项目配置优先。修改外部配置后用 `/reload`，通过 `/mcp` 查看状态或重连。仅在确有配置需求且获准时修改文件。

假设服务名为 `mako`，先用 `await api('mako')` 核对真实工具名。其他客户端按其注册名称和调用器执行相同流程。以下示例只读，不输出凭据或图像编码。

```js
const attached = await tools.mcp__mako__mako_attach({})
if (attached.isError) throw Error('请核对当前工程授权')
const { bindingId, project, skill, paused, review } = attached.structuredContent
text({ name: project.name, revision: project.projectRevision, paused, review: review?.state, version: skill?.version })
```

需要预览时在同一脚本中接着调用。独立脚本可重新获取绑定与最新修订。

```js
const sample = await tools.mcp__mako__mako_frame({
  bindingId, expectedRevision: project.projectRevision, timeUs: '0', width: 640, height: 360
})
if (sample.isError) throw Error(sample.structuredContent?.code ?? '预览失败')
for (const part of sample.content) if (part.type === 'image') image(part)
```

## 读取或安装内置 Skill

通常直接按主题读 `mako_help` 即可。若用户要求离线安装或更新，先比较 `mako_attach` 的 `skill.version`。用 `mako_help({topic:'manifest'})` 或 `mako://skills/makokara/manifest.json` 取文件表。对每项按 `uri` 读资源，或按 `topic` 从 `mako_help` 取 `text`。

将文件写入临时的 `makokara/`，只接受 `SKILL.md` 和 `references/` 下的普通 Markdown 文件，拒绝绝对路径、父目录和符号链接。按原文 UTF-8、LF、无 BOM 校验各文件 `sizeBytes` 和 `sha256`。总摘要为按清单顺序拼接每行「文件摘要、两个空格、相对路径、LF」后再算 SHA-256。全部一致才更新客户端的技能目录。保留本地定制，发现冲突时先核对。该清单只含本技能，独立 `mkfx` 和作者技能另行按需安装。

## 需要用户接手

任务涉及新建、打开、恢复、最近工程或关闭时，使用 `mako_request_user` 传 `bindingId`、`expectedRevision`、`operationId` 和 `action=new/open/recover/recent/close`。不要传入路径。请求共享已有草稿用 `action=shareDraft`，需要库权限。一次只发一个请求，用 `mako_status` 查看 `pendingRequest` 和 `lastUserResponse`。用户拒绝或取消时停止。接受表示将操作交给用户，不代表已切换工程。旧工程关闭后旧绑定失效，必须等用户为新工程重新授权。

用户要求断开时，使用 `mako_detach({bindingId})` 撤销此次授权。短暂断线时先检查原连接，不要用撤销代替重连。
