import type { IconSet } from '../../icons';
import { linePaths } from '../../line-icons';

// 工业音频仪器图标：等粗 1.75 几何线条、倒角面板框与磁带/调音台图形。
const deckFrame = 'M4 3h16l1 1v16l-1 1H4l-1-1V4l1-1Z';
const tapeBox = 'M3 5h18v12h-7l-4 3v-3H3V5Z';
const knobPlate = 'M4 4h16v16H4V4Z';
const playTri = 'M7 4.5l12.5 7.5L7 19.5V4.5Z';

export const synthIcons: IconSet = {
  viewBox: '0 0 24 24',
  line: { fill: 'none', stroke: 'currentColor', strokeWidth: 1.75, strokeLinecap: 'square', strokeLinejoin: 'miter' },
  paths: {
    ...linePaths,
    home: 'M3 10.5L12 3l9 7.5V20H15v-6H9v6H3V10.5Z',
    lyrics: tapeBox + 'M7 9h10M7 13h6',
    'lyrics-fill': tapeBox + 'M6.5 8.5v2h11v-2ZM6.5 12.5v2h7v-2Z',
    dashboard: deckFrame + 'M3 10h18M11 10v11',
    'dashboard-fill': 'M3 4l1-1h16l1 1v5H3V4ZM3 11h7v10H4l-1-1V11ZM12 11h9v9l-1 1h-8V11Z',
    style: 'M3 4h8v16H3V4ZM14 4h7v7h-7V4ZM14 14h7v6h-7v-6ZM7 16h.1',
    'style-fill': 'M3 4h8v16H3V4ZM5.8 16a1.2 1.2 0 1 0 2.4 0 1.2 1.2 0 1 0-2.4 0ZM14 4h7v7h-7V4ZM14 14h7v6h-7v-6Z',
    palette: knobPlate + 'M8 10a2 2 0 1 1 4 0a2 2 0 1 1-4 0ZM12 10l2.5-2.5M7 16h10',
    'palette-fill': knobPlate + 'M8 10a2 2 0 1 0 4 0a2 2 0 1 0-4 0ZM7 15v2h10v-2Z',
    settings: 'M4 12a8 8 0 1 1 16 0a8 8 0 1 1-16 0ZM12 4v3m0 10v3M4 12h3m10 0h3M9.5 12a2.5 2.5 0 1 1 5 0a2.5 2.5 0 1 1-5 0Z',
    tune: 'M6 3v18M12 3v18M18 3v18M4 8h4v3H4V8ZM10 14h4v3h-4v-3ZM16 6h4v3h-4V6Z',
    movie: 'M3 5h18v14H3V5ZM3 9h18M7 5v4m5-4v4m5-4v4M10 12l5 2.5-5 2.5V12Z',
    save: 'M4 3h13l3 3v15H4V3ZM8 3v6h7V3M7 21v-7h10v7',
    folder: 'M3 5h7l2 2h9v12H3V5ZM3 10h18',
    play_arrow: playTri,
    'play_arrow-fill': playTri,
    pause: 'M6 4h4v16H6V4ZM14 4h4v16h-4V4Z',
    'pause-fill': 'M6 4h4v16H6V4ZM14 4h4v16h-4V4Z',
    equalizer: 'M4 20V11m4 9V6m4 14V13m4 7V4m4 16V9',
    graphic_eq: 'M3 11v2m4-6v10m4-13v16m4-11v6m4-9v12m2-7v2',
    grid_view: 'M3 3h8v8H3V3ZM13 3h8v8h-8V3ZM3 13h8v8H3v-8ZM13 13h8v8h-8v-8Z',
    'grid_view-fill': 'M3 3h8v8H3V3ZM13 3h8v8h-8V3ZM3 13h8v8H3v-8ZM13 13h8v8h-8v-8Z',
  },
};
