// 编辑器各操作使用的图标名。新增名称后同步 line-icons.ts，并运行 node scripts/gen-icons.mjs 更新 MD3 资源。
export const ICON_NAMES = [
  // 外壳与页面
  'home', 'lyrics', 'lyrics-fill', 'dashboard', 'dashboard-fill', 'palette', 'palette-fill', 'style', 'style-fill',
  'settings', 'tune', 'movie', 'info', 'keyboard', 'license', 'code', 'open_in_new', 'memory', 'light_mode', 'dark_mode',
  'brightness_auto', 'colorize', 'update',
  // 通用动作
  'add', 'close', 'check', 'check_circle', 'check_circle-fill', 'undo', 'redo', 'save', 'edit', 'delete', 'content_copy',
  'content_paste', 'download', 'upload', 'upload_file', 'refresh', 'history', 'search', 'more_horiz', 'more_vert',
  'drag_indicator', 'arrow_back', 'arrow_upward', 'arrow_downward', 'arrow_drop_down', 'keyboard_arrow_down',
  'keyboard_arrow_up', 'chevron_left', 'chevron_right', 'swap_horiz', 'link', 'link_off', 'lock', 'visibility',
  'visibility_off', 'build', 'fact_check', 'autorenew', 'contrast', 'radio_button_unchecked',
  // 状态
  'warning', 'warning-fill', 'error', 'error-fill', 'info-fill', 'pending', 'schedule',
  // 文件与媒体
  'folder', 'folder_open', 'drive_file_move', 'description', 'music_note', 'music_off', 'headphones', 'image', 'wallpaper',
  'graphic_eq', 'library_books', 'deployed_code', 'input', 'audio_file', 'settings_backup_restore',
  // 播放与时间轴
  'play_arrow', 'play_arrow-fill', 'pause', 'pause-fill', 'stop', 'stop-fill', 'repeat', 'zoom_in', 'zoom_out', 'fit_screen', 'my_location',
  'straighten', 'ads_click', 'waves', 'equalizer', 'center_focus_strong', 'keep', 'mic', 'splitscreen',
  // 歌词与编排
  'translate', 'content_cut', 'call_split', 'merge', 'playlist_add', 'checklist', 'view_quilt', 'stacks', 'crop_free', 'crop_16_9', 'aspect_ratio',
  'grid_guides', 'layers',
  // 外观与样式库
  'text_fields', 'gradient', 'texture', 'wand_stars', 'font_download', 'package_2', 'show_chart',
  // 效果市场
  'storefront', 'storefront-fill', 'bookmark', 'bookmark-fill', 'filter_list', 'verified', 'verified-fill',
  'explore', 'explore-fill', 'grid_view', 'grid_view-fill', 'skip_previous', 'skip_previous-fill', 'skip_next', 'skip_next-fill',
] as const;

export type IconName = Exclude<(typeof ICON_NAMES)[number], `${string}-fill`>;

/** 普通图形完整覆盖所有名称。选中态可以复用普通图形。 */
export interface IconSet {
  readonly viewBox: string;
  /** 普通图形的描边属性。实心选中态以及没有描边参数的图标集沿用 .ic 的填充。 */
  readonly line?: {
    readonly fill: 'none';
    readonly stroke: 'currentColor';
    readonly strokeWidth: number;
    readonly strokeLinecap: 'round' | 'square';
    readonly strokeLinejoin: 'round' | 'miter';
  };
  readonly paths: Readonly<Record<IconName, string> & Partial<Record<`${IconName}-fill`, string>>>;
}
