import type { SkinLayout } from '../../layout';

export const synthLayout = {
  workspace: { dock: 'separate' },
  pages: { appearance: { quickPanel: 'bottom' } },
  inspector: { parameterRows: { appearance: 'inline' } },
} satisfies SkinLayout;
