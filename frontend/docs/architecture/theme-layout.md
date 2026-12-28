# 为主题定制工作区和参数面板

已经注册的主题只需要一个可选的 [`SkinLayout`](../../src/editor/theme/layout.ts) 对象。主题作者负责选择布局和样式，页面提供内容，工作区负责拖动、键盘操作、窗口适配和偏好存储。所有字段都能省略。现有的 [Synth 工业](../../src/editor/theme/skins/synth/) 就沿用共享布局。

## 两步接入

1. 在 `frontend/src/editor/theme/skins/<id>/layout.ts` 声明想改的部分。下例让外观默认浮动，编排右栏占满高度，并在外观中把效果包参数改成同排显示。

```ts
import type { SkinLayout } from '../../layout';

export const studioLayout = {
  workspace: { leftWidth: 280, dock: 'separate' },
  pages: {
    appearance: { floatingInspector: 'floating' },
    orchestration: { rightWidth: 390, dock: 'beforeRight' },
  },
  inspector: {
    commonGroupOrder: ['text', 'fill'],
    parameterRows: { appearance: 'inline', library: 'stacked' },
  },
} satisfies SkinLayout;
```

2. 在 [`skin.ts`](../../src/editor/theme/skin.ts) 导入 `studioLayout`，给对应的 `SKINS` 条目加上 `layout: studioLayout`。可直接参考 [macOS 的浮窗声明](../../src/editor/theme/skins/macos/layout.ts) 和 [Adobe 的底部区声明](../../src/editor/theme/skins/adobe/layout.ts)。

主题随前端源码构建。新增完整主题还要按[编辑器样式边界](frontend-overview.md#编辑器样式边界)注册调色器、图标、样式、时间轴和首帧风格。布局声明只使用数据，不引入 React、业务组件或其他主题。视觉细节放在本主题的 `tokens.css` 和带作用域的 `style.css`。

## 工作区

先应用 `workspace`，再逐项应用 `pages` 中的页面设置。页面名为 `lyrics`（歌词）、`orchestration`（编排）、`appearance`（外观）和 `library`（样式库）。页面没有提供的区域不会凭空出现，例如歌词没有右栏，样式库没有底部区。

| 字段 | 作用和默认值 |
| --- | --- |
| `leftWidth` | 左栏宽度 240–400 px，默认 300 px。 |
| `rightWidth` | 右栏宽度 300–440 px，默认 340 px，样式库默认 400 px。 |
| `dock` | 默认 `joined` 让画布和底部区连成一片。`separate` 让底部区独立通栏。`beforeRight` 让底部区止于常驻右栏前，右栏占满上下两行。右栏浮动或覆盖时底部区恢复通栏。 |
| `floatingInspector` | `'floating'` 和 `'docked'` 都允许用户切换，分别指定初次打开时浮动或停靠。默认不提供切换。页面可显式写 `false` 关闭全局开启的浮动功能。 |

浮窗限制在应用内的中栏区域。画布在中间且右栏常驻时才可启用，页面控制收起或指定临时宽度时优先服从页面。编排和外观从 1280 CSS 像素起允许常驻，其他页面从 1440 起。低于对应宽度时沿用覆盖栏，低于 1200 时左右栏互斥。恢复宽屏后重新使用原来的停靠或浮动状态。

- 拖标题移动，拖左下角调整大小，拖动时按 Esc 取消。手柄聚焦后可用方向键微调，按住 Shift 加大步长。双击手柄或按 Home 重置位置和大小。
- 标题栏按钮可收起、展开或停靠。停靠后用分隔条调整栏宽，双击分隔条回到主题默认宽度。
- [本机偏好](../../src/editor/workspace/useWorkspaceSizes.ts) 写入 `mako.layout.<skin>.<page>`。没有新记录时会先读取旧的 `mako.layout.<page>`。栏宽、时间轴高度和浮窗状态不进入工程。调试默认尺寸时，请使用干净的浏览器配置或双击重置。

## 参数面板

`inspector.commonGroupOrder` 调整外观「基础样式」中常用组的优先级。可选 `text`（文字）、`fill`（填充）、`strokes`（描边）、`ruby`（注音）和 `position`（位置与整体）。默认填充优先。重复项按第一次出现计算，未列出的组保留默认顺序，目标可见性和展开状态仍由页面管理。

`inspector.parameterRows` 控制效果包参数的标签和控件。外观默认 `stacked`（上下排），样式库及其作者草稿默认 `inline`（同排）。两种排法共用 [ParameterFields](../../src/editor/library/ParameterFields.tsx)，切换时保留输入草稿和校验信息。

## 验证

在仓库根目录运行以下命令。手动验收时，在实际工程中切换主题和窗口宽度，检查未提交的输入、预览与时间轴，再重新打开页面确认偏好隔离。

```sh
pnpm --dir frontend run typecheck
pnpm --dir frontend exec vitest run work-layout inspector-frame inspector-layout layout-prefs theme-boundaries dependency-boundaries
```
