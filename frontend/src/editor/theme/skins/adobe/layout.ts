import type { SkinLayout } from '../../layout';

export const adobeLayout = {
  workspace: { dock: 'separate' },
  timelineHeight: 'compact',
  pages: {
    appearance: { dock: 'beforeRight', leftWidth: 280, rightWidth: 370 },
    orchestration: { dock: 'beforeRight', leftWidth: 280, rightWidth: 350 },
    // 画面页按句找时间，时间轴贯穿窗口。两个独立编辑页仍给详细参数保留全高。
    picture: { leftWidth: 256, rightWidth: 328 },
  },
  inspector: {
    groupStyle: 'table',
    numberControl: 'scrub',
    commonGroupOrder: ['text', 'position', 'fill', 'strokes'],
    parameterRows: { appearance: 'inline' },
  },
} satisfies SkinLayout;
