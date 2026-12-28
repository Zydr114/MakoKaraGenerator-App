// 自绘图标，坐标为 24 × 24。普通态只描边，-fill 为按非零环绕规则挖空的实心图形。
// 共享符号只描述几何形状，笔画粗细、端点、转角以及风格特有的图形由各自皮肤提供。
import type { ICON_NAMES } from './icons';

const circle = 'M2 12a10 10 0 1 1 20 0a10 10 0 1 1-20 0Z';
const file = 'M6 2h8l5 5v13q0 2-2 2H6q-2 0-2-2V4q0-2 2-2ZM14 2v6h5';
const magnifier = 'M3 10a7 7 0 1 1 14 0a7 7 0 1 1-14 0ZM15 15l6 6';
const checkCut = 'M5.7 12.2l4.4 4.4 8.4-8.4-1.5-1.5-6.9 6.9-2.9-2.9Z';
const badge = 'M12 1.5l3 2 3.6.4 1 3.5 2.7 2.5-1.1 3.5.7 3.6-3.1 2-1.8 3.2-3.6-.5L12 22.5l-1.4-.8-3.6.5L5.2 19l-3.1-2 .7-3.6-1.1-3.5 2.7-2.5 1-3.5L9 3.5Z';
function tile(x: number, y: number, width: number, height: number): string {
  const right = x + width;
  const bottom = y + height;
  return `M${x + 1.5} ${y}H${right - 1.5}q1.5 0 1.5 1.5V${bottom - 1.5}q0 1.5-1.5 1.5H${x + 1.5}q-1.5 0-1.5-1.5V${y + 1.5}q0-1.5 1.5-1.5Z`;
}
const grid = tile(3, 3, 7.5, 7.5) + tile(13.5, 3, 7.5, 7.5) + tile(3, 13.5, 7.5, 7.5) + tile(13.5, 13.5, 7.5, 7.5);
const dash = tile(3, 3, 7.5, 10.5) + tile(13.5, 3, 7.5, 4.5) + tile(3, 16.5, 7.5, 4.5) + tile(13.5, 10.5, 7.5, 10.5);
const speech = 'M6 3h12q4 0 4 4v7q0 4-4 4H9l-5 4v-4.4Q2 16.8 2 14V7q0-4 4-4Z';
const palette = 'M2 12C2 6 6.5 2 12 2s10 3.9 10 9q0 4.5-4.5 4.5H15q-2 0-.9 2.3C15.4 20 14.5 22 12 22 6.5 22 2 17.5 2 12Z';
const cutDots = 'M5 12a1.4 1.4 0 1 0 2.8 0 1.4 1.4 0 1 0-2.8 0ZM7.5 7.5a1.4 1.4 0 1 0 2.8 0 1.4 1.4 0 1 0-2.8 0ZM12.7 7a1.4 1.4 0 1 0 2.8 0 1.4 1.4 0 1 0-2.8 0ZM15.9 11a1.4 1.4 0 1 0 2.8 0 1.4 1.4 0 1 0-2.8 0Z';
const warning = 'M10.3 4a2 2 0 0 1 3.4 0l8.2 14a2 2 0 0 1-1.7 3H3.8a2 2 0 0 1-1.7-3Z';
const play = 'M6 4.7q0-2.2 2-1l12 7.2q1.8 1.1 0 2.2L8 20.3q-2 1.2-2-1Z';
const bookmark = 'M5 5q0-2 2-2h10q2 0 2 2v16l-7-4-7 4Z';

export const linePaths = {
  // 外壳与页面
  home: 'M3 10.5l9-8 9 8V19q0 2-2 2h-4v-7H9v7H5q-2 0-2-2Z',
  lyrics: speech + 'M7 8h10M7 13h6',
  'lyrics-fill': speech + 'M6 7v2h12V7ZM6 12v2h8v-2Z',
  dashboard: dash,
  'dashboard-fill': dash,
  palette: palette + 'M6.4 12h.1M8.9 7.5H9M14.1 7h.1M17.3 11h.1',
  'palette-fill': palette + cutDots,
  style: 'M3 4.5Q3 3 4.5 3h4Q10 3 10 4.5v13a3.5 3.5 0 0 1-7 0ZM10 10l5-5 5 5-11 10M16 14h5v7H7M6.5 17.5h.1',
  'style-fill': 'M2 4q0-2 2-2h5q2 0 2 2v13.5a4.5 4.5 0 1 1-9 0ZM5 17.5a1.5 1.5 0 1 0 3 0 1.5 1.5 0 1 0-3 0ZM13 6.5l3-3 5 5-8 8ZM17 15h5v7H10.5Z',
  settings: 'M10 2h4l.7 2.6 1.4.6 2.3-1.3 2.8 2.8-1.4 2.4.5 1.3 2.2.6v3l-2.5.7-.6 1.3 1.2 2.2-2.7 2.7-2.4-1.3-1.3.5-.6 2h-3.2l-.6-2-1.3-.5-2.4 1.3-2.7-2.7L4.6 16 4 14.7 1.5 14v-3l2.2-.6.5-1.3-1.4-2.4 2.8-2.8 2.3 1.3 1.4-.6ZM8.5 12a3.5 3.5 0 1 1 7 0 3.5 3.5 0 1 1-7 0Z',
  tune: 'M3 6h8m4 0h6M3 12h3m4 0h11M3 18h11m4 0h3M11 6a2 2 0 1 1 4 0 2 2 0 1 1-4 0ZM6 12a2 2 0 1 1 4 0 2 2 0 1 1-4 0ZM14 18a2 2 0 1 1 4 0 2 2 0 1 1-4 0Z',
  movie: 'M2 6q0-2 2-2h16q2 0 2 2v12q0 2-2 2H4q-2 0-2-2ZM2 9h20M6 4l3 5m3-5 3 5m3-5 3 5M10 12l4 2.5-4 2.5Z',
  info: circle + 'M12 7h.1M11 11h1v6h1',
  keyboard: 'M2 7q0-2 2-2h16q2 0 2 2v10q0 2-2 2H4q-2 0-2-2ZM5.5 9h.1M10 9h.1M14 9h.1M18.5 9h.1M6 12h.1M10 12h.1M14 12h.1M18 12h.1M8 15h8',
  license: 'M9 20H5q-2 0-2-2V5q0-2 2-2h14q2 0 2 2v4M7 7h9M7 11h3M13 14a4 4 0 1 1 8 0 4 4 0 1 1-8 0ZM14.5 17.2V22l2.5-1.5 2.5 1.5v-4.8',
  code: 'M7 6l-5 6 5 6M17 6l5 6-5 6M14 3l-4 18',
  open_in_new: 'M10 4H5q-2 0-2 2v13q0 2 2 2h13q2 0 2-2v-5M14 3h7v7M21 3 10 14',
  memory: 'M5 5h14v14H5ZM9 9h6v6H9ZM9 2v3m6-3v3M9 19v3m6-3v3M2 9h3m-3 6h3M19 9h3m-3 6h3',
  light_mode: 'M7 12a5 5 0 1 1 10 0 5 5 0 1 1-10 0ZM12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.4 1.4M17.6 17.6 19 19M5 19l1.4-1.4M17.6 6.4 19 5',
  dark_mode: 'M21 14A9.5 9.5 0 1 1 10 3a8 8 0 0 0 11 11Z',
  brightness_auto: 'M2 6q0-2 2-2h16q2 0 2 2v10q0 2-2 2H4q-2 0-2-2ZM8 21h8m-4-3v3M9 14l3-7 3 7M10 12h4',
  colorize: 'M4 16l9-9 4 4-9 9-5 1ZM11 5l8 8M14 8l4-5a2.2 2.2 0 0 1 3 3l-5 4',
  update: 'M20 8a9 9 0 1 0 0 8M20 3v5h-5M12 7v5l3 2',
  // 通用动作
  add: 'M4 12h16M12 4v16',
  close: 'M5 5l14 14M5 19 19 5',
  check: 'M3.5 12.5 9 18 20.5 6.5',
  check_circle: circle + 'M7 12l3.3 3.3L17 8.6',
  'check_circle-fill': circle + checkCut,
  undo: 'M9 4 3 10l6 6M4 10h9q8 0 8 9',
  redo: 'M15 4l6 6-6 6M20 10h-9q-8 0-8 9',
  save: 'M5 3h11l5 5v11q0 2-2 2H5q-2 0-2-2V5q0-2 2-2ZM7 3v6h8V3M7 21v-7h10v7',
  edit: 'M4 16 16 4q2-2 4 0t0 4L8 20l-5 1ZM14 6l4 4',
  delete: 'M3 6h18M9 6V3h6v3M5 6l1 13q.2 2 2 2h8q1.8 0 2-2l1-13M10 10v7m4-7v7',
  content_copy: 'M8 9q0-2 2-2h9q2 0 2 2v11q0 2-2 2h-9q-2 0-2-2ZM4 17q-1-1-1-2V4q0-2 2-2h9q1 0 2 1',
  content_paste: 'M8 5H6q-2 0-2 2v13q0 2 2 2h12q2 0 2-2V7q0-2-2-2h-2M8 3h8v4H8ZM8 12h8M8 16h5',
  download: 'M12 3v12m-5-5 5 5 5-5M3 15v4q0 2 2 2h14q2 0 2-2v-4',
  upload: 'M12 15V3M7 8l5-5 5 5M3 15v4q0 2 2 2h14q2 0 2-2v-4',
  upload_file: file + 'M11.5 18v-7m-3 3 3-3 3 3',
  refresh: 'M20.5 9A9 9 0 1 0 21 14M21 3v6h-6',
  history: 'M3.5 9A9 9 0 1 1 3 14M3 3v6h6M12 7v5l3 2',
  search: magnifier,
  more_horiz: 'M5 12h.6M11.7 12h.6M18.4 12h.6',
  more_vert: 'M12 5v.6M12 11.7v.6M12 18.4v.6',
  drag_indicator: 'M9 5h.3M15 5h.3M9 12h.3M15 12h.3M9 19h.3M15 19h.3',
  arrow_back: 'M4 12h16M11 5l-7 7 7 7',
  arrow_upward: 'M12 4v16M5 11l7-7 7 7',
  arrow_downward: 'M12 20V4M5 13l7 7 7-7',
  arrow_drop_down: 'M6 9h12l-6 6Z',
  keyboard_arrow_down: 'M5 9l7 7 7-7',
  keyboard_arrow_up: 'M5 15l7-7 7 7',
  chevron_left: 'M15 5l-7 7 7 7',
  chevron_right: 'M9 5l7 7-7 7',
  swap_horiz: 'M3 8h17l-4-4M21 16H4l4 4',
  link: 'M9 8l4-4a5 5 0 0 1 7 7l-3 3M15 16l-4 4a5 5 0 0 1-7-7l3-3M9 15l6-6',
  link_off: 'M11 6l2-2a5 5 0 0 1 7 7l-2 2M13 18l-2 2a5 5 0 0 1-7-7l2-2M3 3l18 18',
  lock: 'M5 12q0-2 2-2h10q2 0 2 2v7q0 2-2 2H7q-2 0-2-2ZM8 10V7a4 4 0 0 1 8 0v3M12 15v2',
  visibility: 'M2 12q10-15 20 0-10 15-20 0ZM9 12a3 3 0 1 1 6 0 3 3 0 1 1-6 0Z',
  visibility_off: 'M4 4l16 16M9 5.3q7-2.1 13 6.7l-3.7 4.3M6 7q-2.5 2.5-4 5 6 8.8 13 6.7M9 10a3 3 0 0 0 5 5',
  build: 'M13.5 4a6 6 0 0 1 5.8-1.5L15 7l2 2 4.5-4.3a6.1 6.1 0 0 1-7.6 7.4l-8.2 8.2a2.1 2.1 0 0 1-3-3L11 9.1A6 6 0 0 1 13.5 4Z',
  fact_check: 'M3 6q0-2 2-2h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2ZM6 9h6M6 13h3M12 14l2 2 4-5',
  autorenew: 'M3 10a9 9 0 0 1 17-2M20 3v5h-5M21 14a9 9 0 0 1-17 2m0 5v-5h5',
  contrast: circle + 'M12 2v20M15 4v16M18 6v12',
  radio_button_unchecked: circle,
  // 状态
  warning: warning + 'M12 9v5m0 3h.1',
  'warning-fill': warning + 'M11 8v6h2V8ZM11 16v2h2v-2Z',
  error: circle + 'M12 7v6m0 4h.1',
  'error-fill': circle + 'M11 6v7h2V6ZM11 15.5V18h2v-2.5Z',
  'info-fill': circle + 'M11 6v2h2V6ZM10 10v2h1v4h-1v2h4v-2h-1v-6Z',
  pending: circle + 'M7 12h.1M12 12h.1M17 12h.1',
  schedule: circle + 'M12 6v6l4 2',
  // 文件与媒体
  folder: 'M2 6q0-2 2-2h5l3 3h8q2 0 2 2v9q0 2-2 2H4q-2 0-2-2Z',
  folder_open: 'M2 18V6q0-2 2-2h5l3 3h7M2 18l3-7h17l-3 8-1 1H4q-2 0-2-2Z',
  drive_file_move: 'M2 6q0-2 2-2h5l3 3h8q2 0 2 2v9q0 2-2 2H4q-2 0-2-2ZM8 13h8l-3-3m3 3-3 3',
  description: file + 'M8 12h7M8 16h5',
  music_note: 'M9 17V5l12-2v12M9 9l12-2M9 17a3.5 3 0 1 1-7 0 3.5 3 0 1 1 7 0ZM21 15a3.5 3 0 1 1-7 0 3.5 3 0 1 1 7 0Z',
  music_off: 'M3 3l18 18M10 5V3l10 3v5l-6-2M10 10v7a4 3.5 0 1 1-4-3.5H9',
  headphones: 'M3 15v-3a9 9 0 0 1 18 0v3M3 15q0-2 2-2h2v8H5q-2 0-2-2ZM21 15q0-2-2-2h-2v8h2q2 0 2-2Z',
  image: 'M3 6q0-2 2-2h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2ZM3 17l5-5 4 4 4-6 5 6M9 8h.1',
  wallpaper: 'M3 9V4h5M16 4h5v5M3 15v5h5M16 20h5v-5M6 16l4-5 3 3 2-2 3 4M14 8h.1',
  graphic_eq: 'M2 10v4m4-8v12m4-15v18m4-12v6m4-10v14m4-10v6',
  library_books: 'M3 4h4v16H3ZM10 4h4v16h-4ZM17 5l4 14',
  deployed_code: 'M3 7l9-5 9 5v10l-9 5-9-5ZM3 7l9 5 9-5M12 12v10M7.5 4.5l9 5',
  input: 'M4 8V6q0-2 2-2h13q2 0 2 2v12q0 2-2 2H6q-2 0-2-2v-2M2 12h13l-4-4m4 4-4 4',
  audio_file: file + 'M12 16v-5l3 1M12 16a2.3 2 0 1 1-4.6 0 2.3 2 0 1 1 4.6 0Z',
  settings_backup_restore: 'M3.5 9A9 9 0 1 1 3 14M3 3v6h6M10 12a2 2 0 1 1 4 0 2 2 0 1 1-4 0Z',
  // 播放与时间轴
  play_arrow: play,
  'play_arrow-fill': play,
  pause: 'M6 4h3v16H6ZM15 4h3v16h-3Z',
  'pause-fill': 'M5 5q0-1 1-1h3q1 0 1 1v14q0 1-1 1H6q-1 0-1-1ZM14 5q0-1 1-1h3q1 0 1 1v14q0 1-1 1h-3q-1 0-1-1Z',
  repeat: 'M3 11V9q0-3 3-3h14l-3-3m3 3-3 3M21 13v2q0 3-3 3H4l3 3m-3-3 3-3',
  zoom_in: magnifier + 'M7 10h6m-3-3v6',
  zoom_out: magnifier + 'M7 10h6',
  fit_screen: 'M3 9V4h5M16 4h5v5M3 15v5h5M16 20h5v-5M7 9h10v6H7Z',
  my_location: 'M4 12a8 8 0 1 1 16 0 8 8 0 1 1-16 0ZM9 12a3 3 0 1 1 6 0 3 3 0 1 1-6 0ZM2 12h2m16 0h2M12 2v2m0 16v2',
  straighten: 'M2 7h20v10H2ZM6 7v5m4-5v3m4-3v5m4-5v3',
  ads_click: 'M15 3a9 9 0 1 0-5 17M9 16a5 5 0 1 1 7-7M12 12l9 3-4 2-2 4ZM17 17l4 4',
  waves: 'M2 7q2.5-3 5 0t5 0 5 0 5 0M2 12q2.5-3 5 0t5 0 5 0 5 0M2 17q2.5-3 5 0t5 0 5 0 5 0',
  equalizer: 'M4 19v-7m5 7V5m5 14V9m5 10V3',
  center_focus_strong: 'M3 9V3h6m6 0h6v6M3 15v6h6m6 0h6v-6M8 12a4 4 0 1 1 8 0 4 4 0 1 1-8 0Z',
  keep: 'M6 3h12M8 3v6l-3 4v2h14v-2l-3-4V3M12 15v7',
  mic: 'M9 6a3 3 0 0 1 6 0v5a3 3 0 0 1-6 0ZM5 11a7 7 0 0 0 14 0M12 18v3m-3 0h6',
  splitscreen: 'M3 4h18v6H3ZM3 14h18v6H3Z',
  // 歌词与编排
  translate: 'M2 6h13M8 3v3m4 0q-1 8-9 12M5 9q1 4 6 7M12 21l5-11 5 11M14 18h6',
  content_cut: 'M9 6a3 3 0 1 1-6 0a3 3 0 1 1 6 0M9 18a3 3 0 1 1-6 0a3 3 0 1 1 6 0M8 8L21 21M8 16L21 3',
  call_split: 'M12 21v-4Q12 12 4 4M4 9V4h5M12 17q0-5 8-13M15 4h5v5',
  merge: 'M4 20q8-4 8-10V3M20 20q-8-4-8-10M7 8l5-5 5 5',
  playlist_add: 'M3 5h15M3 11h9M3 17h6M17 12v9m-4-4.5h8',
  checklist: 'M3 7l2 2 4-5M3 16l2 2 4-5M13 7h8m-8 9h8',
  view_quilt: 'M3 4h18v16H3ZM10 4v16m0-8h11',
  stacks: 'M3 6l9-4 9 4-9 4ZM3 12l9 4 9-4M3 18l9 4 9-4',
  crop_free: 'M3 9V3h6m6 0h6v6M3 15v6h6m6 0h6v-6',
  crop_16_9: 'M2 6h20v12H2Z',
  aspect_ratio: 'M2 5h20v14H2ZM6 12V9h4M14 15h4v-3',
  grid_guides: 'M3 3h18v18H3ZM9 3v18m6-18v18M3 9h18M3 15h18',
  layers: 'M2 9l10-6 10 6-10 6ZM2 15l10 6 10-6',
  // 外观与样式库
  text_fields: 'M3 7V4h13v3M9.5 4v16M6 20h7M15 11h7m-3.5 0v9',
  gradient: 'M3 4h18v16H3ZM4 7h16M4 10h16M6 13h2m3 0h2m3 0h2M7 16h.1M12 16h.1M17 16h.1',
  texture: 'M3 3h18v18H3ZM3 10l7-7M3 17 17 3M7 21 21 7m-7 14 7-7',
  wand_stars: 'M3 18 15 6l3 3L6 21ZM12 9l3 3M6 3v5M3.5 5.5h5M19 15v5m-2.5-2.5h5M13 2v1M21 6v1',
  font_download: 'M3 5q0-2 2-2h14q2 0 2 2v14q0 2-2 2H5q-2 0-2-2ZM8 17l4-10 4 10M9 14h6',
  package_2: 'M2 4h20v5H2ZM4 9v11h16V9M10 13h4',
  show_chart: 'M3 17l6-7 4 4 8-9',
  // 效果市场
  storefront: 'M2 9l2-6h16l2 6a3.3 3.3 0 0 1-6.6 0 3.4 3.4 0 0 1-6.8 0A3.3 3.3 0 0 1 2 9ZM8.6 9l1-6m5.8 6-1-6M4 12v9h16v-9M10 21v-5h4v5',
  'storefront-fill': 'M2 8l2-6h16l2 6a3.3 3.3 0 0 1-6.6 0 3.4 3.4 0 0 1-6.8 0A3.3 3.3 0 0 1 2 8ZM4 13q2 .8 4.6-1 3.4 2.6 6.8 0Q18 14 20 13v8h-6v-5h-4v5H4Z',
  bookmark,
  'bookmark-fill': bookmark,
  filter_list: 'M3 6h18M6 12h12M9 18h6',
  verified: badge + 'M7 12l3.3 3.3L17 8.6',
  'verified-fill': badge + checkCut,
  explore: circle + 'M7 17l3-7 7-3-3 7Z',
  'explore-fill': circle + 'M6 18l8-4 4-8-8 4ZM11 12a1 1 0 1 1 2 0 1 1 0 1 1-2 0Z',
  grid_view: grid,
  'grid_view-fill': grid,
  skip_previous: 'M5 5v14M19 5 9 12l10 7Z',
  skip_next: 'M19 5v14M5 5l10 7-10 7Z',
} as const satisfies Record<(typeof ICON_NAMES)[number], string>;
