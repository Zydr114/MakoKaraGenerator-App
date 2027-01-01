import type { IconSet } from '../../icons';
import { linePaths } from '../../line-icons';

// 工作区图标沿面板分割线排布，使用方形端点与直角轮廓。
const panels = 'M3 4h7v16H3ZM14 4h7v6h-7ZM14 14h7v6h-7Z';
const caption = 'M2 4h20v14H10l-5 3v-3H2Z';
const play = 'M6 4l14 8-14 8Z';
const pause = 'M5 4h5v16H5ZM14 4h5v16h-5Z';
const tiles = 'M3 3h7v7H3ZM14 3h7v7h-7ZM3 14h7v7H3ZM14 14h7v7h-7Z';

export const adobeIcons: IconSet = {
  viewBox: '0 0 24 24',
  line: { fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'square', strokeLinejoin: 'miter' },
  paths: {
    ...linePaths,
    home: 'M2 11 12 3l10 8M5 9v12h5v-7h4v7h5V9',
    lyrics: caption + 'M6 9h12M6 13h8',
    'lyrics-fill': caption + 'M5 8v2h14V8ZM5 12v2h10v-2Z',
    image: 'M2 5h20v14H2ZM6 15h12M8 11h8M6 2h12M6 22h12',
    waves: 'M2 11v2m4-7v12m4-15v18m4-13v8m4-11v14m4-9v4',
    dashboard: panels,
    'dashboard-fill': panels,
    style: 'M3 3h12v12H3ZM5 19h14V6M7 22h15V8',
    'style-fill': 'M2 2h13v13H2ZM4 17h13V4h2v15H4ZM7 21h14V7h2v16H7Z',
    palette: 'M3 16l5-5 5 5-5 5H3ZM9 12l9-9 3 3-9 9M13 20h8',
    'palette-fill': 'M2 15l6-6 7 7-6 6H2ZM10 8l7-7 6 6-7 7ZM13 19h9v3h-9Z',
    movie: 'M3 4h18v16H3ZM7 4v16M17 4v16M3 9h4m10 0h4M3 15h4m10 0h4M7 12h10',
    save: 'M3 3h14l4 4v14H3ZM7 3v6h9V3M7 21v-8h10v8M13 3v2',
    folder: 'M2 4h7l3 3h10v13H2ZM2 10h20',
    undo: 'M8 4 3 9l5 5M4 9h10a6 6 0 0 1 0 12h-3',
    redo: 'M16 4l5 5-5 5M20 9H10a6 6 0 0 0 0 12h3',
    tune: 'M5 4v6m0 5v5m7-16v10m0 5v1m7-16v2m0 5v9M3 10h4v5H3ZM10 14h4v5h-4ZM17 6h4v5h-4Z',
    play_arrow: play,
    'play_arrow-fill': play,
    'pause-fill': pause,
    grid_view: tiles,
    'grid_view-fill': tiles,
  },
};
