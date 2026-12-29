import type { SkinLayout } from '../../layout';

export const synthLayout = {
  workspace: { dock: 'separate' },
  pages: {
    appearance: { quickPanel: 'linked', leftWidth: 268, rightWidth: 368 },
    picture: { dock: 'beforeRight', quickPanel: 'linked' },
  },
  inspector: { parameterRows: { appearance: 'inline' }, parameterControls: 'rack' },
  transport: 'expanded',
  previewIndicators: true,
} satisfies SkinLayout;
