# MKFX DevKit

`mkfx` 是面向 `.mkfx` 包格式 3 的无头 CLI。Linux x64 和 Windows x64 单文件版本包含资源圆体 700 与 .NET 10 脚本编译参考集。开发效果无需启动 GUI 或 MCP，运行已发布的 CLI 无需另装 .NET SDK。App 安装与运行也不依赖 CLI。

## 按需安装

只需在准备制作效果包的机器上运行安装脚本。在本仓库根目录，Linux x64 执行 `bash devkit/scripts/install.sh`，Windows x64 在 PowerShell 执行 `.\devkit\scripts\install.ps1`。安装完成后运行 `mkfx --version` 和 `mkfx doctor --json`。脚本仅安装 CLI，不更改 App 配置。

默认版本由 [CLI 版本索引](scripts/cli-version.txt) 决定。旧标签 `vX.Y.Z` 取自原 DevKit 仓库，独立标签 `mkfx-vX.Y.Z` 取自主仓库。安装脚本不会使用 App 的 Latest 或 Nightly。索引当前指向原仓库的 `v0.3.0`，需要下文 `sdk.api.2.10.r1` 等扩展时请从当前源码构建。只在对应 CLI 归档与 `SHA256SUMS.txt` 可用后更新索引。使用可信下载源，校验记录缺失、重复或摘要不符均会中止安装。

| 选项 | Linux 环境变量 | PowerShell 参数 |
| --- | --- | --- |
| 指定版本或回退 | `MKFX_VERSION` | `-Version` |
| 指定目标目录 | `MKFX_INSTALL_DIR` | `-InstallDir` |
| 下载镜像前缀 | `MKFX_MIRROR` | `-Mirror` |
| 自定义仓库 | `MKFX_REPO` | `-Repo` |

Linux 默认安装到 `~/.local/bin`，按需将该目录加入 PATH。Windows 默认安装到 `%LOCALAPPDATA%\Programs\mkfx-cli` 并更新用户 PATH，指定 `-NoPath` 可跳过环境变量变更。

## 从源码构建

安装与 [backend/global.json](../backend/global.json) 匹配的 .NET 10 SDK 后，从仓库根目录执行下列命令。使用 Windows 时将 RID 换成 `win-x64`。所有构建产物写在 `.local/devkit/`。

```bash
cd devkit
dotnet test tests/MkfxCli.Tests/MkfxCli.Tests.csproj -c Release --artifacts-path ../.local/devkit
dotnet publish src/MkfxCli/MkfxCli.csproj -c Release -r linux-x64 --self-contained true --artifacts-path ../.local/devkit -p:PublishSingleFile=true -p:EnableCompressionInSingleFile=true -p:IncludeNativeLibrariesForSelfExtract=true -p:DebugType=none -o ../.local/devkit/release/linux-x64
../.local/devkit/release/linux-x64/mkfx --version
```

编译和渲染直接引用 [backend](../backend/) 的 Application、Runtime.Hosting、Scripting.Abstractions 和 Scripting.Compiler。API 查询使用同一份 [SDK 作者参考](../docs/style-reference/README.md)、签名索引与程序集，测试嵌入主仓库公开面快照。无需获取 Git 子模块。

## 独立验证和发行制品

[MKFX DevKit 工作流](../.github/workflows/mkfx.yml) 在涉及工具、后端、快照或文档的 PR 中分别验证 Linux x64、Windows x64。它会在临时目录只复制单个可执行文件，清空 PATH 后检查内嵌参考集、字体和 SDK 查询，严格编译、打包五种骨架并重读控制器包。若 Vulkan 可用还会生成两套调试拼图。

从仓库根目录可复现 Linux 单文件检查和 Python 测试。使用 Python 3.10 以上版本。Windows 需将 `MKFX_TEST_EXE` 指向已发布的 `mkfx.exe` 以运行安装夹具。测试使用临时目录和模拟下载，不会修改现有 CLI。

```bash
python3 devkit/scripts/check-published-cli.py .local/devkit/release/linux-x64/mkfx .local/devkit/compatibility-linux-x64.json
python3 -m unittest discover -s devkit/tests -p "test_*.py" -v
```

手动运行工作流可下载 `mkfx-distribution` 制品，其中含两个平台的 CLI 压缩包、`mkfx-skills.zip`、`compatibility.json` 与 `SHA256SUMS.txt`。工作流只有读取仓库内容的权限，不创建标签或 GitHub Release。发布时应为 CLI 单独指定 `mkfx-vX.Y.Z` 标签并关闭 Latest 标记。

## 给 Agent 安装 Skill

[mkfx-v2-authoring](skills/mkfx-v2-authoring/SKILL.md) 负责实现、编译、渲染和打包。[mkfx-pv-direction](skills/mkfx-pv-direction/SKILL.md) 负责整曲编排、字形设计与原片对照。两份 Skill 可单独安装。可选 Python 工具的依赖见 [PV 参考](skills/mkfx-pv-direction/references/tools.md)。

从仓库根目录运行以下命令，组装完整的离线版并检查链接与内容。输出目录由脚本重新生成，手写内容请维护在 `devkit/skills/` 中。

```bash
python3 devkit/scripts/sync-sdk-docs.py
python3 devkit/scripts/sync-sdk-docs.py --check
```

从 `.local/devkit/skills/` 复制所需的整个子目录到项目的 `.agents/skills/` 或 Agent 的技能目录。源码中的相对链接依赖本仓库，组装版会附上 [SDK 专题](../docs/style-reference/README.md) 并将源码链接转换到 GitHub。编写经验与 [CLI 参考](skills/mkfx-v2-authoring/references/10-cli-and-verify-schema.md) 由工具链独立维护。

## 兼容性

当前内置 **SDK 2.10.0**，只接收包格式 3、SDK `2.10.x` 的清单。五种 `mkfx init` 模板均从引擎读取 SDK 版本。用 `mkfx --version` 查看安装版本，用 `mkfx api RequestReplacement --json` 离线查询方法签名、参数类型和清单声明。更多示例见 [SDK 专题与示例](../docs/style-reference/README.md)。

SDK 2.10 新增 [`Mesh.FragmentsPadded`](../docs/style-reference/guide-padded-fragments.md)，用于在切片弯曲时保留描边、辉光和阴影。2.10 之前的包须迁移清单和源码。无留边切片改用 `Mesh.FragmentsPadded(bounds, bounds, columns, rows, transforms)`。`mkfx doctor --json` 的 `sdkVersion` 和 `scriptSdk.analysisRulesVersion` 可用于记录开发环境。

同为 2.10.x 的构建可能提供不同扩展。本版随 App 同步 [包内字体与字形集](../docs/style-reference/guide-glyph-resources.md)、[手绘字面](../docs/style-reference/guide-custom-glyphs.md)、[字簇样式](../docs/style-reference/guide-cluster-style.md)、[附着与扫字](../docs/style-reference/guide-sweep-attachment.md)、[笔画与时钟](../docs/style-reference/guide-glyph-helpers.md)。用下列命令核实当前编译器和离线索引，再对使用到的功能执行严格编译与渲染验证。

**声明最低 API**　当 `mkfx api` 的结果带 `apiRequirement` 时，把它加入清单顶层 `requires`。例如 `BeatClock` 和 `SectionMap<T>` 需要 `sdk.api.2.10.r1`，`sdkVersion` 仍为 `2.10.0`。该标记只约束宿主版本，实际读写权限单独声明。原版 2.10 API 可继续使用原清单。

`mkfx check --compile` 和默认的 `mkfx pack` 会用 `MKFX2101` 提示漏写的修订。普通模式允许继续，`--strict` 会阻止通过。工具不会自动添加声明。[最低 API 与输出权限](../docs/style-reference/01-manifest-and-basics.md)说明了检查和打包流程。

```bash
mkfx doctor --json
mkfx api BeatClock.Phase --exact --json
mkfx api ResourceCatalog.GetGlyphSet --exact --json
mkfx api TextOutput.SetGlyphFace --exact --json
mkfx api VisualOutput.DrawSweptSprite --exact --json
```

## 从效果构想到预览

可以让 Agent 按下面的目标开发效果。

> 做一个逐字发光的日文歌词效果，注音跟随正文。检查双行换句和单行长句，分别在深色绸缎与浅色和纸上看清晰度。给我干净的预览视频、两套拼图，再附一张标出注音归属和播放头的调试图。

```bash
mkfx doctor                                               # 检查 Vulkan、SDK、字体与 FFmpeg
mkfx api RequestReplacement --json                        # 离线查签名、所需能力与目标
mkfx init MyFx --template visual --id author.my-fx        # 创建骨架（controller/visual/graph/material/hybrid）
mkfx refresh MyFx                                         # 刷新 manifest.json 文件 SHA-256
mkfx check MyFx --compile --strict                        # Roslyn 纯度与资源准入编译（警告视为失败）
mkfx verify MyFx --layout both --focus-sheet --json       # 两套普通/透明拼图与特写
mkfx preview MyFx --layout single --background washi --format webp -o out/MyFx/washi
mkfx preview MyFx --debug-layers ruby,cursors --format webp --cover-time 3850ms
mkfx preview MyFx --format webm --size 640x360 --fps 30   # 生成双行视频与 cover.webp
mkfx verify MyFx --workshop --strict                      # 官方工坊 300 帧（150 普通 + 150 透明）严苛验收
mkfx pack MyFx --refresh --strict -o dist                 # 确定性打包 .mkfx（含往返重读校验）
mkfx inspect dist/MyFx.mkfx --json                        # 导出归档结构化元数据
```

### 预览、拼图与调试

渲染 SDK v2 效果需要 Vulkan。请确认 `mkfx doctor --json` 返回 `vulkanReady: true`。没有 Vulkan 时仍可离线查询 API、编译检查和打包。

- **布局**　`preview` 和 `verify` 默认使用 `tori` 场景，内置《鳥よ》前三行的逐字时间和分段注音。`--layout double` 用前两行左上、右下交错展示，`--layout single` 将第三行居中，`--layout both` 在 `double/` 与 `single/` 分别输出。两种布局均从 2 秒开始演唱。已有的显式歌词预设和自定义歌词继续可用。
- **字体**　预览、验证、工坊、拼图和调试标注统一使用资源圆体 700。日语场景用 J 字形，`zh-workshop` 和拼图标注用 SC 字形。预览保留粉白渐变、唱前唱后换色和双层描边。验证沿用原有配色，更换字体后请重新生成像素对照图。
- **纹理**　`--background` 可选 `midnight-silk`（默认深蓝绸缎）、`tide`（水纹）、`ember`（铜箔）、`halftone`（网点）、`washi`（亮底和纸）或 `optics`（折射测试网格）。旧背景名自动映射至新纹理，仍可用 `solid` 或本地图片。
- **调试**　`--debug-overlay` 绘制工坊的字簇、注音归属、播放头、粒子出生点与效果范围。`--debug-layers ruby,cursors` 可单独选层。`verify` 在绘制标记前计算像素差异，逐帧 PNG 另附 `.inspection.json`。默认调试输出写入各自的 `debug/` 子目录。显式指定 `-o` 时，请为调试和干净画面选择不同目录。
- **自动化**　使用 `--json` 获取结果，双布局时按 `variants[].layout`（验证）或 `previews[].layout`（预览）读取实际文件路径。沙盒或 CI 可用 `--cache-dir <目录>` 或 `MKFX_CACHE_DIR` 指定缓存目录。

### 配置与工坊验收

在 `verify.json` 的 `canvas` 中设置 `"motionBlur": {"enabled": true}`，即可让 `verify` 和 `preview` 采用居中 180°、8 个均匀子样本的工程快门。省略时默认关闭。背景图文件在配置中相对于场景目录，在命令行优先相对于当前目录。

旧版 `--font` 和 `fixture.font` 仍可传入。指定外部字体文件或系统字体族时，CLI 会提示已忽略该设置。自定义歌词缺字时会显示 `□`，并在标准错误中列出原字符和 Unicode 编号。

`--workshop` 使用 App 的固定验收场景。材质默认只验首个槽位，用 `workshop[].materialSlot` 核对实际选择。

```bash
mkfx verify MyMaterial --workshop --material-slot sungFill,stroke --json
mkfx verify MyPack --workshop --all-exports --all-material-slots --strict
```

## 来源与许可

本目录从 [MakoKaraGenerator-MkfxDevKit](https://github.com/Zydr114/MakoKaraGenerator-MkfxDevKit/tree/fe3c805a6066b4c80a87f40b0f160fe5ed834dd9) 迁入。导入时采用本地提交 `4d697c8a92a5abde0a10a1cd6abb18f1fa0f6511`，相对原仓库远端 `fe3c805` 只有三份 Skill 文档的补充。CLI 与测试保留原命令、校验逻辑和资源，调整工程引用与输出路径。产品版本和工具版本分别维护。

本仓库代码采用 [GNU AGPL v3.0](../LICENSE)。内置字体来自 [Resource Han Rounded v0.990](https://github.com/CyanoHao/Resource-Han-Rounded/releases/tag/v0.990) 的 `RHR-TTC-0.990.7z`，仅收录 `ResourceHanRounded-Bold.ttc`，使用 Brotli 无损压缩。字体采用 [SIL OFL 1.1](third-party/resource-han-rounded/LICENSE.txt)。

CLI 归档和单文件还保留了渲染器使用的 [SVG 依赖声明与许可](../backend/docs/third-party/svg-skia/README.md)。
