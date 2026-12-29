export const DEMO_TITLE = '雪は何色';
export const DEMO_TTML_AUTHOR = 'smzase';

export const DEMOS = [
  { value: 'classic', label: '经典双行', description: '14 秒 · 从前奏倒计时开始，看两行歌词交替预显和逐字扫色。' },
  { value: 'neon', label: '动感歌词', description: '12 秒 · 在外观页试调渐变色、辉光与扫字高亮。' },
  { value: 'credits', label: '字幕包装', description: '20 秒 · 调整堆叠的片头标题，修改歌曲信息同步更新角标和片尾。' },
] as const;

export type DemoKind = (typeof DEMOS)[number]['value'];
