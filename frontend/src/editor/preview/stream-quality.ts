import type { PreviewSize } from '../../protocol';

export const GPU_QUALITIES = [
  { value: '540p24', label: '540p · 24 fps', width: 960, height: 540, fps: 24 },
  { value: '720p24', label: '720p · 24 fps', width: 1280, height: 720, fps: 24 },
  { value: '720p60', label: '720p · 60 fps', width: 1280, height: 720, fps: 60 },
  { value: '1080p60', label: '1080p · 60 fps', width: 1920, height: 1080, fps: 60 },
  { value: '1440p30', label: '1440p · 30 fps', width: 2560, height: 1440, fps: 30 },
  { value: '1440p60', label: '1440p · 60 fps', width: 2560, height: 1440, fps: 60 },
  { value: '1080p120', label: '1080p · 120 fps', width: 1920, height: 1080, fps: 120 },
] as const;

/** 桌面流需要偶数尺寸且最小为 64。低负载档不放大小画布，暂停时保持同一缓冲池。 */
export function streamPreviewSize(preset: (typeof GPU_QUALITIES)[number], width = 1920, height = 1080): PreviewSize {
  const scale = Math.min(preset.width / width, preset.height / height, preset.value === '540p24' ? 1 : Infinity);
  const even = (value: number) => Math.max(64, Math.floor(value * scale / 2) * 2);
  return { width: even(width), height: even(height) };
}
