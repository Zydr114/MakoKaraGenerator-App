import type { SkinLayout } from '../../layout';

export const synthLayout = {
  workspace: { dock: 'separate' },
  pages: { appearance: { quickPanel: 'persistent', leftWidth: 268, rightWidth: 368 } },
  inspector: { parameterRows: { appearance: 'inline' }, parameterControls: 'rack' },
  transport: 'expanded',
  previewIndicators: true,
} satisfies SkinLayout;
