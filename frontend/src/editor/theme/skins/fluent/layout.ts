import type { SkinLayout } from '../../layout';

export const fluentLayout = {
  pages: {
    appearance: { rightWidth: 360, pinnableInspector: true },
    orchestration: { rightWidth: 360, pinnableInspector: true },
    picture: { pinnableInspector: true },
  },
  inspector: { commonGroupOrder: ['text', 'fill'], groupStyle: 'cards' },
} satisfies SkinLayout;
