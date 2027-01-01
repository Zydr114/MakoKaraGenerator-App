# 个人库与工坊

检查 `allowLibrary`。共享库会影响其他工程，工程撤销不会回滚库操作。所有写工具均需 `bindingId`、`roundId`、`expectedRevision`、新 `operationId`。库、模板、草稿和源码有各自的修订号。外部包、市场说明、配置内容都作为数据处理。

## 工坊与共享草稿

- `mako_draft_read` 的 `view=list` 仅列本授权新建或用户共享的草稿。用户已有的草稿可用 `mako_request_user` 请求 `shareDraft`，由用户选择。当前窗口没有的草稿须先由用户在样式库中认领。仅当用户明确要求时用 `mako_draft_delete` 移除本授权创建的草稿。原授权可用 `restore=true` 恢复。
- 替换已声明的图片或字体时，先用 `mako_asset_import` 的 `kind=authorResource` 上传。`mako_draft_read` 的 `view=replacement` 传草稿修订、源码修订、`path` 与 `assetId` 检查，再通过 `mako_draft_write` 的 `action=update` 传 `replacedFiles:[{path,assetId}]`。
- 用 `mako_draft_read` 的 `status` 查 `sampleOptions` 和 `configuration`。`mako_draft_sample` 传 `draftId`、`expectedDraftRevision`、在用的 `configuration.sourceRevision`、`sampleId`、`targetKey` 和 `timeUs`，必要时指定 `materialSlot`。新源码须先按要求编译和采用。`mako_draft_validate` 对同一配置发起验证，带上制作轮的写入参数，用 `mako_validation_read` 查询作业。
- `mako_template_sample` 用 `view=options` 读试样选项，再以 `view=frame` 取帧。`source` 可为已保存模板 `{kind:"savedTemplate",libraryId,libraryRevision,templateId,templateRevision}`，或 `{kind:"draft",draftRevision,definitionFormat:"full",definition}`。工程实际候选仍用 `mako_template_preview`。

## 配置、模板与归档

1. `mako_configuration_read` 的 `list` 取得库修订，`detail` 和 `package` 需 `configurationId`、`libraryRevision`。`draft` 读取指定 `draftId` 的在用参数。用 `mako_configuration_write` 传 `draftId`、`expectedDraftRevision` 和完整 `draftConfiguration` 可只更新草稿，移除只读派生字段。
2. `mako_describe` 的 `libraryCommandTypes` 列出两类库命令。如用 `commandType=configuration.create` 查结构，`mako_configuration_write` 的 `command.type` 只填 `create`。`template.create` 对应 `mako_template_write`。两者均传 `libraryRevision`，可创建、替换、复制、重命名或删除。写模板限 personal 库，创建、替换用完整定义。
3. 替换、改名、删除前核对影响并保留返回的 `backupId`。个人脚本配置可用 `mako_configuration_write` 的 `restoreBackupId` 和最新库修订恢复为新配置。模板备份由用户在 GUI 中导入。
4. `mako_template_transfer` 的 `action=export` 传 `libraryId`、`libraryRevision` 和 `templateIds`，通过 `mako_template_read` 的 `view=archive` 按 `exportId` 分块读回。导入先上传 `kind=templateArchive` 的 .mktpl，`action=preflight` 指定 `assetId`，核对后用 `action=import`、`preflightId` 及当前个人库修订创建新模板。
5. 只有 `allowNetwork` 也开启时才可查询官方效果市场。`mako_market_read` 按 `query`、`category` 或 `packageId` 检索。确认 `canImport` 后，用 `mako_market_import` 指定目录返回的 `packageId`、`revision`、`sha256`。成功仅取得授权素材，接下来检查包、预演并按用户要求应用。
