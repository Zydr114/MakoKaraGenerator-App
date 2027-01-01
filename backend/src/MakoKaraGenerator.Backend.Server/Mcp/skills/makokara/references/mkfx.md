# 从特效包到工程模板

如果已有模板能实现目标，直接读取并试看。只需独立开发包时可脱离 GUI 和 MCP。需要定制效果时，先核对现有打轴、段落、几何和遮挡，再决定效果输出、参数、绑定的歌词来源和复现用的固定随机种子。

## 直接用 MCP 写包

没有 CLI 也能制作。要求当前授权同时具备 `allowEdit` 与 `allowLibrary`，先用 `mako_round_begin` 留下工程恢复点。草稿创建、改包和编译使用 `mako_draft_write`，每次带上 `bindingId`、`roundId`、当前工程的 `expectedRevision`、唯一的 `operationId` 和下列 `action`。读取用 `mako_draft_read`，至少传 `bindingId` 和 `draftId`。

1. 通过 `mako_describe({bindingId,sdkQuery:"BeatClock.Phase",exact:true})` 查部署签名。按 `results[].apiRequirement` 在清单顶层声明实际使用的增量能力，例如 `sdk.api.2.10.r1`。按需核对 `contract`、读写权限和参数限制。支持的静态能力与实际设备、编译结果分别验证。
2. 用 `action=scaffold`，传 `name`、`template` 和可选 `packageId`。骨架可选 `controller`、`visual`、`graph`、`material`、`hybrid`。已有本次授权上传的包时改用 `action=create`，传 `name`、`packageAssetId`、`exportId`。这是宿主的真实作者草稿，用户也能在 GUI 编辑。只读写本次授权新建或用户明确共享的草稿。
3. 记下 `draftId`、`draftRevision` 和 `sourceRevision`。后续写入与精确读取都附加 `draftId`、`expectedDraftRevision=draftRevision`、`sourceRevision`。用 `view=files` 取文件和清单。`action=update` 的 `files` 只传有改动的可编辑文本，每项的 `path` 必须与已声明路径一致，`text` 是完整新内容。可传完整 `manifestJson`。替换已有图片、字体及试样验证见 [个人库与工坊](library.md)。新增文件需重新组包。采用返回的新修订，遇到冲突先用 `view=status` 重读，不覆盖用户的新修改。
4. 用 `view=inspect` 核对结构。`canCompile=true` 时必须对当前源码执行 `action=compile` 并确认 `succeeded=true`、`stale=false`，失败时读 `view=compilation` 的诊断并修正。纯声明包跳过 C# 编译。仅在确需将修订设为已采用时执行 `action=adopt`，不要用采用替代编译。
5. 用 `action=export` 取得 `assetId`，按下文从 `mako_mkfx_inspect` 开始。不要把草稿 ID 用作模板包引用。需要交付文件时，用 `view=package` 从 `offset=0` 读取，按 `nextOffset` 续读到 `final=true`，逐块解码 `base64`，核验归档 SHA-256。不要在聊天中打印归档。区分宿主验证和未运行的 CLI 严格检查。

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

1. 已从草稿导出的资源跳过上传。独立包优先走本地文件。将包副本复制到 `mako_attach` 返回的 `localFiles.inboxPath` 后，调用 `mako_asset_import({bindingId,roundId,expectedRevision,operationId,relativePath:"demo.mkfx",expectedSha256})`。用户已选择素材目录且包在其中时，可改用 `directory:"workspace"` 和相对路径。无需输出包内容。核对返回的 `assetId`、`sha256`。兼容分块传输见 `delivery`。
2. `mako_mkfx_inspect` 传 `bindingId`、`packageAssetId=assetId`，核对包 ID、导出和 `reference`。有 C# 且尚未编译时再用 `mako_compile` 传同一 `packageAssetId` 和目标 `exportId`，确认 `succeeded`、`stale` 及诊断。上传资源属于当前授权。
3. `mako_template_read` 传 `bindingId`、`view=libraries` 枚举库。`view=list` 指定 `libraryId` 为 `builtin` 或 `personal`，用返回的库 `revision` 作为 `libraryRevision` 翻页。`view=detail` 再给 `templateId` 取得完整定义、引用闭包和 `summary.templateRevision`。
4. `mako_template_write` 传最新 personal 库 `libraryRevision` 和 `command`。优先 `type=create`、`definitionFormat=full`，沿用已核对的完整结构。`definition` 包含 `name`、`kind`、`style`、`properties`、`effectRecipes`、`packages`。新增包用检查所得 `reference`，配方引用相同包修订与实际导出。替换共享模板前确认影响，使用 `type=replace` 和 `templateId` 并记录 `backupId`。工程撤销不恢复共享库。
5. 读回模板。`mako_template_preview` 同时传 `libraryId`、`libraryRevision`、`templateId`、单模板的 `templateRevision`、`targets` 和取样时刻。按实际范围选择目标。对整工程才用 `[{"kind":"project"}]`。
6. 通过 `mako_describe` 查 `presetApplications.apply` 或 `presetApplications.update`，用 `mako_edit` 应用。两条命令的 `templateRevision` 填**库 revision**。记录应用返回的 `applicationId`。更新库后需显式 update 已应用的实例。先查 `styleDiagnostics`。模板和同一目标的 `styles.patch` 应避免重复定义相同属性。用新工程修订读 `resolvedStyle`，核对实际值后按需求送审。
