# 为主题定制工作区和参数面板

已经注册的主题只需要一个可选的 [`SkinLayout`](../../src/editor/theme/layout.ts) 对象。主题作者负责选择布局和样式，页面提供内容，工作区负责拖动、键盘操作、窗口适配和偏好存储。所有字段都能省略。

| 可直接参考的主题 | 外观工作区 | 编排工作区 |
| --- | --- | --- |
| [MD3 Compact](../../src/editor/theme/skins/md3/) | 默认分栏，填充优先 | 默认分栏 |
| [macOS](../../src/editor/theme/skins/macos/layout.ts) | 可移动、缩放和停靠的浮窗 | 浮动属性检查器 |
| [Adobe 紧凑](../../src/editor/theme/skins/adobe/layout.ts) | 全高属性表，横拖数值，效果包参数同排 | 全高右栏，位置与变换数值可横拖 |
| [Fluent UI](../../src/editor/theme/skins/fluent/layout.ts) | 分组卡片，右栏可取消固定 | 可固定的属性侧栏 |
| [Synth 工业](../../src/editor/theme/skins/synth/layout.ts) | 分类按键同步切换预览下方的快捷控件与常驻右栏 | 分栏与独立底部区 |
| [Mako POP](../../src/editor/theme/skins/pop/layout.ts) | 填充和描边优先的分组卡片，独立通栏时间轴 | 独立通栏时间轴和扩展播控 |

## 两步接入

1. 在 `frontend/src/editor/theme/skins/<id>/layout.ts` 声明想改的部分。下例组合了外观浮窗、编排全高右栏、紧凑属性表和横拖调值。

```ts
import type { SkinLayout } from '../../layout';

export const studioLayout = {
  workspace: { leftWidth: 280, dock: 'separate' },
  pages: {
    appearance: { floatingInspector: 'floating' },
    orchestration: { rightWidth: 390, dock: 'beforeRight' },
  },
  inspector: {
    groupStyle: 'table',
    numberControl: 'scrub',
    commonGroupOrder: ['text', 'fill'],
    parameterRows: { appearance: 'inline', library: 'stacked' },
  },
} satisfies SkinLayout;
```

2. 在 [`skin.ts`](../../src/editor/theme/skin.ts) 导入 `studioLayout`，给对应的 `SKINS` 条目加上 `layout: studioLayout`。

主题随前端源码构建。新增完整主题还要按[编辑器样式边界](frontend-overview.md#编辑器样式边界)注册调色器、图标、样式、时间轴和首帧风格。布局声明只使用数据，不引入 React、业务组件或其他主题。视觉细节放在本主题的 `tokens.css` 和带作用域的 `style.css`。

## 工作区

先应用 `workspace`，再逐项应用 `pages` 中的页面设置。页面名为 `lyrics`（歌词）、`picture`（实验画面）、`orchestration`（编排）、`appearance`（外观）和 `library`（样式库）。页面没有提供的区域不会凭空出现，例如歌词没有右栏，样式库没有底部区。

| 字段 | 作用和默认值 |
| --- | --- |
| `leftWidth` | 左栏宽度 240–400 px，默认 300 px。 |
| `rightWidth` | 右栏宽度 300–440 px，默认 340 px，样式库默认 400 px。 |
| `dock` | 默认 `joined` 让画布和底部区连成一片。`separate` 让底部区独立通栏。`beforeRight` 让底部区止于常驻右栏前，右栏占满上下两行。右栏浮动或覆盖时底部区恢复通栏。 |
| `floatingInspector` | `'floating'` 和 `'docked'` 都允许用户切换，分别指定初次打开时浮动或停靠。默认不提供切换。页面可显式写 `false` 关闭全局开启的浮动功能。 |
| `pinnableInspector` | 设为 `true` 后首次以固定右栏显示。取消固定可展开覆盖栏，点击工作区其他位置或按 Esc 收起。点击右侧窄条可再次展开并固定。 |
| `quickPanel` | `'bottom'` 在下方快捷栏和完整右栏间切换。`'persistent'` 允许通过「详细参数」独立开合右栏。`'linked'` 让快捷栏和常驻右栏共用当前参数组。默认关闭。 |

画面页默认使用 `separate`。六套内置主题在宽屏下都将对象列表、画布、检查器并排放在上方，波形编辑器独占底部整行。浮动、收起或重新固定检查器时，波形宽度保持不变。左右栏默认为 280 和 360 px，Adobe 紧凑为 256 和 328 px。详细参数和模板卡片在检查器内部展开。

Adobe 紧凑的界面正文为 13.2 px，小号提示为 12.1 px。时间轴绘制通过 `TimelineStyle.fontScale` 将标尺、轨道与提示等文字同步放大 10%。这两处字号只影响编辑界面，成片字幕字号由工程样式决定。

时间轴预设 `timelineHeight` 放在 `SkinLayout` 顶层。省略时为 `standard`，Adobe 采用 `compact`。两种预设共用手调高度和上限，默认高度算法见 [timelineSize](../../src/editor/workspace/layout-prefs.ts) 和[统一波形编辑器](../../../docs/plan/unified-waveform.md)。

外观页通过 `right.quickPanel` 提供快捷控件。使用 `'persistent'` 时，宽屏默认展开右栏，开合偏好记在本机的 `showInspector`。窄屏临时展开覆盖栏，保留宽屏偏好。

使用 `'linked'` 时，右栏始终停靠，忽略旧的 `showInspector` 记录。外观页宽度低于 1280 CSS 像素时，左栏变成可展开的窄条。时间轴上方的可用高度不足 340 px 或页面没有提供快捷控件时，快捷栏隐藏，右侧「基础样式」通过下拉菜单切换参数组。

每页选择一种右栏交互。如果全局与页面设置叠加后同时启用了多种，按 `floatingInspector`、`pinnableInspector`、`quickPanel` 的顺序取首个启用项。可在页面中将继承的选项设为 `false`。例如全局启用固定侧栏后，外观页可用 `{ pinnableInspector: false, quickPanel: 'bottom' }` 切换为下置机架。

浮窗限制在应用内的中栏区域。画布在中间且右栏常驻时才可启用，页面控制收起或指定临时宽度时优先服从页面。编排、外观和画面从 1280 CSS 像素起允许两栏常驻，其他页面从 1440 起。画面在 960–1279 px 保持右栏常驻，低于 960 px 才改为左右互斥的覆盖栏。其他页面通常在 1200 px 以下使用互斥覆盖栏。恢复宽屏后重新使用原来的停靠或浮动状态。

全文快编的歌词行默认展开，收起与展开由用户控制。缩窄窗口时保留这个选择。快编会为正文预留高度，并根据剩余空间调整波形高度和分屏方向。波形仍可拖动调高，缩窗时临时限制高度不会覆盖手动设置。

- 拖标题移动，拖左下角调整大小，拖动时按 Esc 取消。手柄聚焦后可用方向键微调，按住 Shift 加大步长。双击手柄或按 Home 重置位置和大小。
- 标题栏按钮可收起、展开或停靠。停靠后用分隔条调整栏宽，双击分隔条回到主题默认宽度。
- [本机偏好](../../src/editor/workspace/useWorkspaceSizes.ts) 按风格与页面写入 `mako.layout.<skin>.<page>`。没有新记录时会先读取旧的 `mako.layout.<page>`。时间轴高度单独保存在 `mako.layout.timelineHeight`，各页和主题共用。栏宽、时间轴高度、浮窗、固定状态和快捷面板选择不进入工程。调试默认尺寸时，请使用干净的浏览器配置或双击重置。

## 参数面板

切换主题或参数组时，外观页可以卸载并重建字段。[StyleDrafts](../../src/editor/appearance/StyleDrafts.tsx) 在当前选区和工程修订内保留未提交的原文、校验提示和多选混合值草稿。新增字段时用[草稿作用域](../../src/editor/ui/commit-drafts.tsx)按样式属性和子字段区分输入，多层描边还要区分层序号。主题 ID、面板位置和分组名称都不参与草稿身份。切换编辑目标或工程修订后清空原草稿，防止写到其他选区。

`inspector.groupStyle` 决定基础样式的布局。默认 `list` 为连续列表，`table` 将标签、数值、恢复按钮按列对齐，`cards` 使用带图标的独立折叠卡片。三种排法共享分组的展开状态、只看已覆写筛选和恢复继承操作。

`inspector.numberControl` 默认 `field`。选择 `scrub` 后，未聚焦的 [InspectorNumberField](../../src/editor/ui/InspectorNumberField.tsx) 和支持的数值型效果包参数可横拖微调。每 4 px 改变一个步长，Shift 将距离放大到 16 px。单击后可正常选择文字和输入。输入草稿、无法无损转换的高精度数值保留原文编辑。步长和有效范围由字段定义。

`inspector.commonGroupOrder` 调整外观「基础样式」中常用组的优先级。可选 `text`（文字）、`fill`（填充）、`strokes`（描边）、`ruby`（注音）和 `position`（位置与整体）。默认填充优先。重复项按第一次出现计算，未列出的组保留默认顺序，目标可见性和展开状态仍由页面管理。

`inspector.parameterRows` 控制效果包参数的标签和控件。外观默认 `stacked`（上下排），样式库及其作者草稿默认 `inline`（同排）。两种排法共用 [ParameterFields](../../src/editor/library/ParameterFields.tsx)，切换时保留输入草稿和校验信息。

`inspector.parameterControls` 默认为 `'standard'`。设为 `'rack'` 后，有明确上下限的整数和时长使用旋钮，连续数值使用推子。数值输入框保留精确编辑，时长显示毫秒、提交微秒。无界、越界或拖动会损失精度的参数只显示输入框。外观页的[效果配方](../../src/editor/appearance/EffectParamsTab.tsx)各有独立的折叠面板和旁路开关。打开旁路会停用这一项配方，保留参数。整个模板停用时旁路开关也停用。

[外观快捷面板](../../src/editor/appearance/QuickStylePanel.tsx) 复用外观选区与样式命令。上下拖动[旋钮](../../src/editor/ui/DialField.tsx)可调节数值，按住 Shift 精调，松手后提交一次。也支持方向键、Page Up、Page Down、Home 和 End。直接编辑[旋钮下方的数值](../../src/editor/appearance/QuickDial.tsx)时，按回车或离开输入框提交，按 Esc 放弃。多选混合值、表达式、渐变和效果包材质在完整检查器中编辑。

联动模式下，快捷区顶部的[分段按钮](../../src/editor/ui/choices.tsx)可选择文字、填充、描边、阴影、辉光、擦除和注音。点击按键即可切换，也可用左右键移动焦点后按空格确认。切换本身不修改工程。右栏只显示当前组，「重置本组」只移除这一组的本层覆写。材质和效果仍通过右栏页签编辑，点击任一分类按键即可返回基础样式。

- 文字组可搜索字体、切换粗体和斜体，并调节字号、样式缩放、字重和字距。字体弹层中点选候选项或按回车提交，按 Esc 取消。水平对齐和垂直中心仅在右侧「文字」的「排版」区提供。选中文本单元时，文字组临时回退到填充组。
- 填充组提供已唱色、未唱色和整体透明度。描边组只修改未唱侧第一层的颜色、宽度和转角，保留其余层。
- 阴影和辉光组调节未唱侧的颜色、强度、模糊和扩张，阴影组还提供角度和距离。已唱侧的跟随设置保持不变。
- 擦除组调节羽化及高亮的颜色、宽度和强度。注音组调节字号比例和正文间距。关闭的效果需先手动开启，跟随歌词的注音参数需先切换到自定义。

## 播控、预览与时间轴

- `SkinLayout.transport` 默认为 `'compact'`。选择 `'expanded'` 后，[播放条](../../src/editor/audio/Transport.tsx)增加上一句、停止、下一句。跳转以播放头和有效歌词时间为准，保留当前编辑选区。循环时只在循环范围内跳转，停止回到循环起点，未循环时停止回到零点。
- `SkinLayout.previewIndicators` 默认为关闭。启用后，[状态灯](../../src/editor/preview/PreviewIndicators.tsx)显示实际出帧设备、预览模式和音频状态。桌面连续预览播放期间每 500 ms 采样一次最近显示帧与音频播放头的时间差，悬停可查看估算值。浏览器静态预览仅显示音频播放状态。
- [时间轴样式](../../src/editor/theme/timeline.ts)的可选 `waveform.light` 和 `waveform.dark` 按舞台明暗覆盖部分画笔，缺省值由主题角色生成。设置 `waveGrid` 后会在波形下绘制幅度与时间细分网格。频谱仍使用专用的深色背景和叠加画笔。可参考 [Synth 的暖白和暗绿配色](../../src/editor/theme/skins/synth/timeline.ts)。

## 验证

在仓库根目录运行以下命令。手动验收时，在实际工程中切换主题和窗口宽度，检查未提交的输入、预览与时间轴，再重新打开页面确认偏好隔离。

```sh
pnpm --dir frontend run typecheck
pnpm --dir frontend exec vitest run --maxWorkers=4 work-layout inspector-frame inspector-layout layout-prefs pinnable-inspector numeric-scrub dial-field linked-style-panel appearance-parameters transport-keys preview-indicators timeline-theme synth-skin theme-boundaries dependency-boundaries
```
