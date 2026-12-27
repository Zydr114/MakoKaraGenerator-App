import type { IconSet } from '../../icons';
import { linePaths } from '../../line-icons';

// 轻描边配圆角窗口和气泡；选中态保留轮廓内的分区和字形。
const windowFrame = 'M6 4h12q4 0 4 4v8q0 4-4 4H6q-4 0-4-4V8q0-4 4-4Z';
const speech = 'M12 3c6 0 10 3.6 10 8s-4 8-10 8q-1 0-2-.2L5 21l.8-3.6Q2 15 2 11c0-4.4 4-8 10-8Z';
const swatch = 'M10 9h9q3 0 3 3v6q0 3-3 3h-9q-3 0-3-3v-6q0-3 3-3Z';

export const macosIcons: IconSet = {
  viewBox: '0 0 24 24',
  line: { fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round' },
  paths: {
    ...linePaths,
    home: 'M2 11l9-8q1-1 2 0l9 8M5 9v10q0 2 2 2h3v-6q0-1 1-1h2q1 0 1 1v6h3q2 0 2-2V9',
    lyrics: speech + 'M7 9h10M7 13h7',
    'lyrics-fill': speech + 'M6.5 8.2v1.6h11V8.2ZM6.5 12.2v1.6h8v-1.6Z',
    dashboard: windowFrame + 'M9 4v16M9 11h13',
    'dashboard-fill': 'M2 8q0-4 4-4h2v16H6q-4 0-4-4ZM10 4h8q4 0 4 4v2H10ZM10 12h12v4q0 4-4 4h-8Z',
    style: 'M3.5 15Q2 14 2 12V6q0-3 3-3h9q3 0 3 3' + swatch + 'M10 15h9',
    'style-fill': 'M5 15q-3 0-3-3V6q0-3 3-3h9q3 0 3 3v1h-7q-5 0-5 5Z' + swatch + 'M10 14v2h9v-2Z',
    movie: 'M5 5h7q3 0 3 3v8q0 3-3 3H5q-3 0-3-3V8q0-3 3-3ZM15 10l6-4q1-.5 1 .5v11q0 1-1 .5l-6-4',
    save: 'M8 6H5q-2 0-2 2v11q0 2 2 2h14q2 0 2-2V8q0-2-2-2h-3M12 2v13m-4-4 4 4 4-4',
    folder: 'M5 4h3q2 0 3 2l1 1h7q3 0 3 3v7q0 3-3 3H5q-3 0-3-3V7q0-3 3-3ZM2 10h20',
    close: 'M6 6l12 12M6 18 18 6',
    check: 'M4 12l6 6L20 5',
    undo: 'M9 4 2 10l7 6M3 10h12a5 5 0 0 1 0 10h-3',
    redo: 'M15 4l7 6-7 6M21 10H9a5 5 0 0 0 0 10h3',
    chevron_left: 'M15 4 7 12l8 8',
    chevron_right: 'M9 4l8 8-8 8',
    'play_arrow-fill': 'M5 5q0-3 2.5-1.5l12 7q2.5 1.5 0 3l-12 7Q5 22 5 19Z',
    'pause-fill': 'M5 6a2.5 2.5 0 0 1 5 0v12a2.5 2.5 0 0 1-5 0ZM14 6a2.5 2.5 0 0 1 5 0v12a2.5 2.5 0 0 1-5 0Z',
  },
};
