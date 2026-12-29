import type { IconSet } from '../../icons';
import { linePaths } from '../../line-icons';

// 主导航采用圆角气泡、分镜、闪光星和扇形色卡。选中版留出负形，适配小尺寸图标。
const bubble = 'M8 3h8q6 0 6 6v3q0 6-6 6h-3l-6 4v-4q-5-1-5-6V9q0-6 6-6Z';
const board = 'M7 3h10q5 0 5 5v8q0 5-5 5H7q-5 0-5-5V8q0-5 5-5Z';
const spark = 'M10 4Q11 12 18 13Q11 14 10 22Q9 14 2 13Q9 12 10 4Z';
const star = 'M19 2Q19 5 22 6Q19 7 19 10Q18 7 15 6Q18 5 19 2Z';
const fan = 'M3 6q0-3 3-3h3q2 0 2 2v12a4 4 0 0 1-8 0Z';
const play = 'M6 6q0-4 3.5-2l10 6q3.5 2 0 4l-10 6Q6 22 6 18Z';
const pause = 'M5 6a2.5 2.5 0 0 1 5 0v12a2.5 2.5 0 0 1-5 0ZM14 6a2.5 2.5 0 0 1 5 0v12a2.5 2.5 0 0 1-5 0Z';

export const popIcons: IconSet = {
  viewBox: '0 0 24 24',
  line: { fill: 'none', stroke: 'currentColor', strokeWidth: 2.4, strokeLinecap: 'round', strokeLinejoin: 'round' },
  paths: {
    ...linePaths,
    home: 'M3 11Q2 10 5 8l5-4q2-2 4 0l5 4q3 2 2 3v6q0 4-4 4h-2v-5a3 3 0 0 0-6 0v5H7q-4 0-4-4Z',
    lyrics: bubble + 'M7 8h10M7 13h6',
    'lyrics-fill': bubble + 'M6 7v2.5h12V7ZM6 12v2.5h8V12Z',
    dashboard: board + 'M2 10h20M10 10v11',
    'dashboard-fill': 'M2 8q0-5 5-5h10q5 0 5 5v1H2ZM2 11h7v10H7q-5 0-5-5ZM11 11h11v5q0 5-5 5h-6Z',
    palette: spark + star,
    'palette-fill': spark + star + 'M19 16l1.1 2.4L23 19.5l-2.9 1L19 23l-1.1-2.5-2.9-1 2.9-1.1Z',
    style: fan + 'M11 10l5-5 4 4-9 9M16 14h5v5q0 2-2 2H7M7 17h.1',
    'style-fill': fan + 'M5.5 17a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0-3 0ZM13 9l4-4 4 4-8 8ZM17 15h5v4q0 2-2 2h-9Z',
    play_arrow: play, 'play_arrow-fill': play,
    pause, 'pause-fill': pause,
    graphic_eq: 'M3 10v4m4-8v12m5-15v18m5-13v8m4-6v4',
    folder: 'M2 7q0-3 3-3h4l3 3h7q3 0 3 3v6q0 4-4 4H6q-4 0-4-4ZM3 11h18',
  },
};
