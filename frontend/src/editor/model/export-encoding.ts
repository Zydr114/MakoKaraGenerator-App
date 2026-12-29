import type { ExportEncodingOptions, ExportSpeedPreset, ExportVideoEncoder } from '../../protocol';
import { selectedEncoder, type exportFormat } from './export-format';

/** 保留编辑中的文字，避免空值变成 0（VP9 的合法质量值）。 */
export interface EncodingDraft {
  mode: 'quality' | 'bitrate';
  videoValue: string;
  speedPreset: 'default' | ExportSpeedPreset;
  audioBitrate: string;
}

export const DEFAULT_ENCODING: EncodingDraft = {
  mode: 'quality', videoValue: '', speedPreset: 'default', audioBitrate: '',
};

export const SPEED_LABELS: Record<ExportSpeedPreset, string> = { fast: '快', medium: '中', slow: '慢' };

function parseNumber(text: string, [min, max]: readonly [number, number]) {
  const raw = text.trim();
  const value = Number(raw);
  const range = `${min}–${max}`;
  const valid = /^\d+$/.test(raw) && value >= min && value <= max;
  return { range, value: valid ? value : undefined, error: raw && !valid ? `请输入 ${range} 的整数` : undefined };
}

export function canSetSpeed(format: ReturnType<typeof exportFormat>, encoder?: ExportVideoEncoder): boolean {
  const selected = selectedEncoder(format, encoder);
  return selected !== 'vaapi' && (selected !== 'auto' || format.videoEncoders.includes('software'));
}

/** 设置面板、导出前检查和最终请求共享同一组可见性和校验规则。 */
export function encodingControls(
  format: ReturnType<typeof exportFormat>,
  encoder: ExportVideoEncoder | undefined,
  includeAudio: boolean,
  draft: EncodingDraft = DEFAULT_ENCODING,
) {
  if (!format.qualityRange) return;
  const selected = selectedEncoder(format, encoder);
  const showSpeed = canSetSpeed(format, selected);
  const showAudio = includeAudio && format.supportsAudio;
  const quality = draft.mode === 'quality';
  const video = parseNumber(draft.videoValue, quality ? format.qualityRange : [100, 200000]);
  const audio = parseNumber(showAudio ? draft.audioBitrate : '', [32, 320]);
  const options: ExportEncodingOptions = {};
  if (video.value !== undefined) {
    if (quality) options.qualityValue = video.value;
    else options.videoBitrateKbps = video.value;
  }
  if (showSpeed && draft.speedPreset !== 'default') options.speedPreset = draft.speedPreset;
  if (audio.value !== undefined) options.audioBitrateKbps = audio.value;
  const error = video.error ? `${quality ? '质量值' : '视频码率'}${video.error}` : audio.error ? `音频码率${audio.error}` : undefined;
  return {
    video, audio, showSpeed, showAudio, error,
    autoSoftware: selected === 'auto' && !!options.speedPreset,
    options: !error && Object.keys(options).length ? options : undefined,
  };
}

export function encodingSummary(options: ExportEncodingOptions): string {
  return [
    options.qualityValue != null && `质量值 ${options.qualityValue}`,
    options.videoBitrateKbps != null && `视频 ${options.videoBitrateKbps} kb/s`,
    options.speedPreset && `编码速度 ${SPEED_LABELS[options.speedPreset]}`,
    options.audioBitrateKbps != null && `音频 ${options.audioBitrateKbps} kb/s`,
  ].filter(Boolean).join(' · ');
}
