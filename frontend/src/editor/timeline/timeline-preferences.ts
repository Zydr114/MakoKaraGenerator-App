// 时间轴声学视图与交互偏好的持久化（localStorage 容错解析）。

import type { SnapMode } from '../model/timeline';

export type TimelineViewMode = 'waveform' | 'spectrogram' | 'overlay' | 'split';
export type WaveformSource = 'mix' | 'vocal';
export type WaveformChannelMode = 'mono' | 'stereo';
export type SpectrogramColorMap = 'inferno' | 'magma' | 'viridis' | 'turbo';

export interface TimelinePreferences {
  viewMode: TimelineViewMode;
  waveformSource: WaveformSource;
  channelMode: WaveformChannelMode;
  showRms: boolean;
  showOnsets: boolean;
  showPitch: boolean;
  colorMap: SpectrogramColorMap;
  spectrogramMinDb: number;
  spectrogramMaxDb: number;
  snapMode: SnapMode;
  fixedPlayhead: boolean;
}

export const TIMELINE_PREFS_KEY = 'mako.timeline.prefs.v1';

export const DEFAULT_TIMELINE_PREFERENCES: TimelinePreferences = {
  viewMode: 'waveform',
  waveformSource: 'mix',
  channelMode: 'mono',
  showRms: true,
  showOnsets: false,
  showPitch: false,
  colorMap: 'inferno',
  spectrogramMinDb: -85,
  spectrogramMaxDb: -10,
  snapMode: 'frame',
  fixedPlayhead: false,
};

const VIEW_MODES: readonly TimelineViewMode[] = ['waveform', 'spectrogram', 'overlay', 'split'];
const WAVEFORM_SOURCES: readonly WaveformSource[] = ['mix', 'vocal'];
const CHANNEL_MODES: readonly WaveformChannelMode[] = ['mono', 'stereo'];
const COLOR_MAPS: readonly SpectrogramColorMap[] = ['inferno', 'magma', 'viridis', 'turbo'];
const SNAP_MODES: readonly SnapMode[] = ['off', 'frame', 'onset'];

function pickEnum<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value) ? (value as T) : fallback;
}

function pickBool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function pickFinite(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
}

/** 容错解析 JSON 文本，非法、缺失或越界字段回退到默认值。 */
export function parseTimelinePreferences(text: string | null): TimelinePreferences {
  let raw: Record<string, unknown> = {};
  try {
    const parsed: unknown = text ? JSON.parse(text) : {};
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      raw = parsed as Record<string, unknown>;
    }
  } catch {
    // 坏值回退默认
  }
  const minDb = pickFinite(raw.spectrogramMinDb, -120, -30, DEFAULT_TIMELINE_PREFERENCES.spectrogramMinDb);
  const rawMaxDb = pickFinite(raw.spectrogramMaxDb, -25, 0, DEFAULT_TIMELINE_PREFERENCES.spectrogramMaxDb);
  const maxDb = Math.max(minDb + 15, rawMaxDb);

  return {
    viewMode: pickEnum(raw.viewMode, VIEW_MODES, DEFAULT_TIMELINE_PREFERENCES.viewMode),
    waveformSource: pickEnum(raw.waveformSource, WAVEFORM_SOURCES, DEFAULT_TIMELINE_PREFERENCES.waveformSource),
    channelMode: pickEnum(raw.channelMode, CHANNEL_MODES, DEFAULT_TIMELINE_PREFERENCES.channelMode),
    showRms: pickBool(raw.showRms, DEFAULT_TIMELINE_PREFERENCES.showRms),
    showOnsets: pickBool(raw.showOnsets, DEFAULT_TIMELINE_PREFERENCES.showOnsets),
    showPitch: pickBool(raw.showPitch, DEFAULT_TIMELINE_PREFERENCES.showPitch),
    colorMap: pickEnum(raw.colorMap, COLOR_MAPS, DEFAULT_TIMELINE_PREFERENCES.colorMap),
    spectrogramMinDb: minDb,
    spectrogramMaxDb: maxDb,
    snapMode: pickEnum(raw.snapMode, SNAP_MODES, DEFAULT_TIMELINE_PREFERENCES.snapMode),
    fixedPlayhead: pickBool(raw.fixedPlayhead, DEFAULT_TIMELINE_PREFERENCES.fixedPlayhead),
  };
}

export function loadTimelinePreferences(): TimelinePreferences {
  try {
    return parseTimelinePreferences(globalThis.localStorage?.getItem(TIMELINE_PREFS_KEY) ?? null);
  } catch {
    return { ...DEFAULT_TIMELINE_PREFERENCES };
  }
}

export function saveTimelinePreferences(prefs: TimelinePreferences): void {
  try {
    globalThis.localStorage?.setItem(TIMELINE_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // 隐私模式或无存储时静默忽略
  }
}
