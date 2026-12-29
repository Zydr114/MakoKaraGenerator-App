import type { SkinLayout } from '../../layout';

export const popLayout = {
  workspace: { dock: 'separate' },
  pages: {
    appearance: { rightWidth: 364 },
    picture: { dock: 'beforeRight' },
  },
  inspector: { groupStyle: 'cards', commonGroupOrder: ['fill', 'strokes', 'text'] },
  transport: 'expanded',
} satisfies SkinLayout;
