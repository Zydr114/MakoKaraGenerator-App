# 从特效包到工程模板

如果已有模板能实现目标，直接读取并试看。只需独立开发包时可脱离 GUI 和 MCP。需要定制效果时，先核对现有打轴、段落、几何和遮挡，再决定效果输出、参数、绑定的歌词来源和复现用的固定随机种子。

## 独立 CLI

`mkfx` 按需单独安装，主程序不会自动安装。先检查本机是否已有兼容版本。可配合 `mkfx-v2-authoring` 查 SDK 和作者流程，整曲设计可参考 `mkfx-pv-direction`。在获准的工作目录操作。示例使用新的独立包 ID。

```sh
mkfx doctor --json
mkfx init MyFx --template visual --id author.my-fx --name "我的效果"
mkfx check MyFx --compile --strict --json
mkfx pack MyFx --refresh --strict --json -o dist
```

初始化后按目标编写效果和清单，再执行严格检查和打包。用 `mkfx api` 查实际 SDK 签名。缺少 Vulkan 时说明动态渲染尚未实测。用户只授权读取工程时交付独立包或建议。

## 主程序接入

若 `allowEdit` 和 `allowLibrary` 均开启且用户要求应用，先建立制作轮。上传、编译、模板写入及候选预览都需要 `bindingId`、`roundId`、`expectedRevision` 与独立的 `operationId`。

1. `mako_asset_import` 上传 `fileName` 和 `base64`。仅传文件名与包字节，禁用路径。每块独立编码，原始数据每块最多 384 KiB，总计最多 64 MiB。首块省略 `uploadId`，非末块 `final=false`，后续使用返回的 `uploadId` 和累计字节 `offset`。末块取 `assetId` 和 `sha256` 与本地核对。
2. `mako_mkfx_inspect` 传 `bindingId`、`packageAssetId=assetId`，核对包 ID、导出和 `reference`。再用 `mako_compile` 传同一 `packageAssetId` 和目标 `exportId`，确认 `succeeded`、`stale` 及诊断。上传资源属于当前授权。
3. `mako_template_read` 传 `bindingId`、`view=libraries` 枚举库。`view=list` 指定 `libraryId` 为 `builtin` 或 `personal`，用返回的库 `revision` 作为 `libraryRevision` 翻页。`view=detail` 再给 `templateId` 取得完整定义、引用闭包和 `summary.templateRevision`。
4. `mako_template_write` 传最新 personal 库 `libraryRevision` 和 `command`。优先 `type=create`、`definitionFormat=full`，沿用已核对的完整结构。`definition` 包含 `name`、`kind`、`style`、`properties`、`effectRecipes`、`packages`。新增包用检查所得 `reference`，配方引用相同包修订与实际导出。替换共享模板前确认影响，使用 `type=replace` 和 `templateId` 并记录 `backupId`。工程撤销不恢复共享库。
5. 读回模板。`mako_template_preview` 同时传 `libraryId`、`libraryRevision`、`templateId`、单模板的 `templateRevision`、`targets` 和取样时刻。按实际范围选择目标。对整工程才用 `[{"kind":"project"}]`。
6. 通过 `mako_describe` 查 `presetApplications.apply` 或 `presetApplications.update`，用 `mako_edit` 应用。两条命令的 `templateRevision` 填**库 revision**。记录应用返回的 `applicationId`。更新库后需显式 update 已应用的实例。用新工程修订做同帧检查和验证，再按需求送审。
