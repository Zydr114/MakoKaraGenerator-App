import type { SkinLayout } from '../../layout';

export const adobeLayout = {
  workspace: { dock: 'separate' },
  pages: {
    appearance: { dock: 'beforeRight', leftWidth: 280, rightWidth: 370 },
    orchestration: { dock: 'beforeRight', leftWidth: 280, rightWidth: 350 },
    picture: { dock: 'beforeRight' },
  },
  inspector: {
    groupStyle: 'table',
    numberControl: 'scrub',
    commonGroupOrder: ['text', 'position', 'fill', 'strokes'],
    parameterRows: { appearance: 'inline' },
  },
} satisfies SkinLayout;
