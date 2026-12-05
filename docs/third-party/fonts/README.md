# 前端内置 UI 字体第三方声明

本目录保留前端编辑器内置跨平台 UI 字体资源的第三方开源许可声明；这些许可仅适用于对应字体软件本身，不改变本仓库自身许可证（AGPL-3.0）。

| 字体 / 包名 | 版本 | 许可证 | 版权方与保留字体名（RFN） | 分发方式与用途 |
| :--- | :--- | :--- | :--- | :--- |
| `Roboto Flex`（UI 拉丁子集） | 内置 `RobotoFlex-ui.woff2` | **SIL OFL-1.1** | The Roboto Flex Project Authors（无 RFN） | 随前端打包（~77 KB），用于全局界面拉丁字母、数字（含等宽数字）与常用标点 |
| `@fontsource-variable/noto-sans-sc` | `^5.3.1`（上游 `Noto Sans SC v41`） | **SIL OFL-1.1** | Google Inc.（无 RFN） | 随前端按 `unicode-range` 切片打包（WOFF2 可变字重 `100–900`，~4.5 MB），用于全局中文 UI 与跨平台中文一致显示 |
| `@fontsource-variable/noto-sans-jp` | `^5.3.1`（上游 `Noto Sans JP v57`） | **SIL OFL-1.1** | Google Inc.（无 RFN） | 随前端按 `unicode-range` 切片打包（WOFF2 可变字重 `100–900`，~5.5 MB），用于打轴舞台、Ruby 注音与日文歌词编辑区 |
| `@fontsource/maple-mono` | `^5.3.0`（上游 `Maple Mono v7.8`） | **SIL OFL-1.1** | subframe7536（保留字体名：`Maple Mono`） | 随前端仅打包未修改的官方 WOFF2（`400/500/600/700` 正体与 `400` 斜体，~381 KB），用于源码编辑器、时间码与等宽视图 |

## 合规核对要点（SIL OFL-1.1）

1. **许可兼容性**：SIL OFL-1.1 为自由字体许可证，允许随 AGPL-3.0 应用捆绑分发（Bundling），且不得单独售卖字体文件本身。
2. **保留字体名（OFL §3）**：`Maple Mono` 声明了保留字体名 `Maple Mono`。本仓库直接引用 `@fontsource/maple-mono` 发布的原始未修改 WOFF2 文件，未对字体文件进行任何修改或重打包改名。
3. **随包附带许可文本（OFL §2）**：`frontend/vite.config.ts` 会在每次构建时将本目录的版权说明与全部 OFL-1.1 许可证原文复制至 `frontend/dist/licenses/fonts/`，并随 Linux AppImage 与 Windows Portable 安装包一同分发。

## 许可证原文索引

- [Roboto Flex SIL OFL-1.1 原文](RobotoFlex-OFL.txt)
- [Noto Sans SC SIL OFL-1.1 原文](NotoSansSC-OFL.txt)
- [Noto Sans JP SIL OFL-1.1 原文](NotoSansJP-OFL.txt)
- [Maple Mono SIL OFL-1.1 原文](MapleMono-OFL.txt)
