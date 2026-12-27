// 本地持久化的打轴与注音偏好设置：按键延迟补偿、画布字号、F2 暂停策略、长音/拨音合并与键位重绑。

import { singingDefaults, type SingingRules } from './mora-splitter';
import type { Language } from './singing';
import { tones, type Tone } from '../audio/tap-feedback';

export type TimingActionId =
  | 'togglePlay'
  | 'strikeBeat'
  | 'closeBeat'
  | 'undoBeat'
  | 'clearLineTiming'
  | 'speedDown'
  | 'speedUp'
  | 'seekBack'
  | 'seekForward'
  | 'openRubyPopover'
  | 'prevLine'
  | 'nextLine'
  | 'prevToken'
  | 'nextToken'
  | 'prevBeat'
  | 'nextBeat';

export type ScrollMode = 'follow' | 'lock' | 'free';

export interface TimingPreferences {
  sound: boolean;
  volume: number;
  strike: Tone;
  close: Tone;
  offsets: { name: string; ms: number }[];
  groupKana: boolean;
  englishSyllables: boolean;
  singing: SingingRules;
  replayLeadMs: number;
  /** 按键延迟补偿（毫秒，落点自动减去该值；默认 0，范围 -500 ~ 500）。 */
  tagOffsetMs: number;
  /** 动态打轴画布当前行正文字号（像素；默认 42，范围 28 ~ 60）。 */
  stageFontSize: number;
  /** 按 F2 弹出原地注音浮窗时是否自动暂停播放（默认 true）。 */
  pauseOnRubyPopover: boolean;
  /** 长按 J/K 超过阈值后松手自动收尾（默认 true），短按仍保持连打无缝衔接。 */
  holdToClose: boolean;
  /** 长按自动收尾判定阈值（毫秒；默认 250，范围 80 ~ 1500）。 */
  holdThresholdMs: number;
  /** 录制连打时是否在画布上显示下一个预备拍点的淡色提示框（默认 true）。 */
  showNextBeatHint: boolean;
  /** 日语自动注音与罗马音分拍时是否合并汉字内部尾随长音与拨音（默认 false）。 */
  mergeLongAndNasalInKanji: boolean;
  /** 动态画布滚动模式（默认 follow）。 */
  scrollMode: ScrollMode;
  /** 自定义词典镜像基地址（空字符串表示使用默认地址）。 */
  dictMirrorUrl: string;
  /** 自定义快捷键覆盖（键名为 KeyboardEvent.code 或小写按键名）。 */
  keymapOverrides: Partial<Record<TimingActionId, string[]>>;
}

export const DEFAULT_TIMING_PREFERENCES: TimingPreferences = {
  sound: false, volume: 45, strike: 'wood', close: 'bell',
  offsets: [],
  groupKana: true,
  englishSyllables: false,
  singing: singingDefaults,
  replayLeadMs: 1500,
  tagOffsetMs: 0,
  stageFontSize: 42,
  pauseOnRubyPopover: true,
  holdToClose: true,
  holdThresholdMs: 250,
  showNextBeatHint: true,
  mergeLongAndNasalInKanji: false,
  scrollMode: 'follow',
  dictMirrorUrl: '',
  keymapOverrides: {},
};

const STORAGE_KEY = 'mako.lyrics.timingPreferences.v1';

let memoryPrefs: TimingPreferences = { ...DEFAULT_TIMING_PREFERENCES };

function getStorage(): Storage | undefined {
  try {
    if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    // Ignore restricted storage environments.
  }
  return undefined;
}

export function clampTagOffsetMs(ms: number): number {
  if (!Number.isFinite(ms)) return DEFAULT_TIMING_PREFERENCES.tagOffsetMs;
  return Math.max(-500, Math.min(500, Math.round(ms)));
}

export function clampStageFontSize(px: number): number {
  if (!Number.isFinite(px)) return DEFAULT_TIMING_PREFERENCES.stageFontSize;
  return Math.max(28, Math.min(60, Math.round(px)));
}

export function clampHoldThresholdMs(ms: number): number {
  if (!Number.isFinite(ms)) return DEFAULT_TIMING_PREFERENCES.holdThresholdMs;
  return Math.max(80, Math.min(1500, Math.round(ms)));
}

function sanitize(raw: Partial<TimingPreferences>): TimingPreferences {
  const singing = { ...singingDefaults };
  if (!raw.singing && raw.mergeLongAndNasalInKanji === true) {
    singing.mark = singing.long = singing.nasal = true;
  }
  for (const key of Object.keys(singing) as (keyof SingingRules)[]) {
    if (typeof raw.singing?.[key] === 'boolean') singing[key] = raw.singing[key];
  }
  const scrollMode: ScrollMode =
    raw.scrollMode === 'follow' || raw.scrollMode === 'lock' || raw.scrollMode === 'free'
      ? raw.scrollMode
      : DEFAULT_TIMING_PREFERENCES.scrollMode;

  return {
    singing, groupKana: raw.groupKana !== false,
    offsets: Array.isArray(raw.offsets) ? raw.offsets.filter(p => typeof p?.name === 'string' && p.name.trim() && Number.isFinite(p.ms))
      .map(p => ({ name:p.name, ms:clampTagOffsetMs(p.ms) })) : [],
    englishSyllables: raw.englishSyllables === true,
    sound: raw.sound === true,
    volume: Number.isFinite(raw.volume) ? Math.min(100, Math.max(0, raw.volume!)) : 45,
    strike: tones.find(t => t.value === raw.strike)?.value ?? 'wood',
    close: tones.find(t => t.value === raw.close)?.value ?? 'bell',
    replayLeadMs: Number.isFinite(raw.replayLeadMs) ? Math.max(0, Math.min(10000, Math.round(raw.replayLeadMs!))) : DEFAULT_TIMING_PREFERENCES.replayLeadMs,
    tagOffsetMs: clampTagOffsetMs(typeof raw.tagOffsetMs === 'number' ? raw.tagOffsetMs : DEFAULT_TIMING_PREFERENCES.tagOffsetMs),
    stageFontSize: clampStageFontSize(
      typeof raw.stageFontSize === 'number' ? raw.stageFontSize : DEFAULT_TIMING_PREFERENCES.stageFontSize,
    ),
    pauseOnRubyPopover:
      typeof raw.pauseOnRubyPopover === 'boolean' ? raw.pauseOnRubyPopover : DEFAULT_TIMING_PREFERENCES.pauseOnRubyPopover,
    holdToClose:
      typeof raw.holdToClose === 'boolean' ? raw.holdToClose : DEFAULT_TIMING_PREFERENCES.holdToClose,
    holdThresholdMs: clampHoldThresholdMs(
      typeof raw.holdThresholdMs === 'number' ? raw.holdThresholdMs : DEFAULT_TIMING_PREFERENCES.holdThresholdMs,
    ),
    showNextBeatHint:
      typeof raw.showNextBeatHint === 'boolean' ? raw.showNextBeatHint : DEFAULT_TIMING_PREFERENCES.showNextBeatHint,
    mergeLongAndNasalInKanji:
      typeof raw.mergeLongAndNasalInKanji === 'boolean'
        ? raw.mergeLongAndNasalInKanji
        : DEFAULT_TIMING_PREFERENCES.mergeLongAndNasalInKanji,
    scrollMode,
    dictMirrorUrl: typeof raw.dictMirrorUrl === 'string' ? raw.dictMirrorUrl.trim() : '',
    keymapOverrides:
      raw.keymapOverrides && typeof raw.keymapOverrides === 'object' ? { ...raw.keymapOverrides } : {},
  };
}

export function loadTimingPreferences(): TimingPreferences {
  const storage = getStorage();
  if (!storage) return { ...memoryPrefs };
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_TIMING_PREFERENCES };
    return sanitize(JSON.parse(raw) as Partial<TimingPreferences>);
  } catch {
    return { ...DEFAULT_TIMING_PREFERENCES };
  }
}

export function saveTimingPreferences(prefs: TimingPreferences): TimingPreferences {
  const clean = sanitize(prefs);
  memoryPrefs = clean;
  const storage = getStorage();
  if (storage) {
    try {
      storage.setItem(STORAGE_KEY, JSON.stringify(clean));
    } catch {
      // Ignore quota errors.
    }
  }
  return clean;
}

export function updateTimingPreferences(patch: Partial<TimingPreferences>): TimingPreferences {
  return saveTimingPreferences({ ...loadTimingPreferences(), ...patch });
}

/** 计算应用按键延迟补偿后的打轴落点微秒（不小于 0）。 */
export function applyTagOffsetUs(rawPlayheadUs: number, tagOffsetMs: number, rate = 1): number {
  return Math.max(0, Math.round(rawPlayheadUs - clampTagOffsetMs(tagOffsetMs) * 1000 * rate));
}

const LANG_STORAGE_PREFIX = 'mako.lyrics.languageOverrides.v1:';
const VALID_LANGS = new Set<Language>(['ja', 'zh', 'en']);
const sessionMemoryOverrides = new Map<string, Record<string, Language>>();

export interface LanguageProjectIdentity {
  key: string;
  /** 仅当工程拥有持久路径（displayPath）时跨会话持久化；未保存工程严格限制在会话级，绝不按显示名跨工程复用。 */
  persistent: boolean;
}

export function resolveLanguageProjectKey(summary: {
  projectSessionId: string;
  hasPath?: boolean;
  displayPath?: string;
}): LanguageProjectIdentity {
  const path = summary.hasPath ? summary.displayPath?.trim() : '';
  if (path) {
    return { key: `path:${path}`, persistent: true };
  }
  return { key: `session:${summary.projectSessionId}`, persistent: false };
}

function getSessionStorage(): Storage | undefined {
  try {
    if (typeof globalThis !== 'undefined' && 'sessionStorage' in globalThis && globalThis.sessionStorage) {
      return globalThis.sessionStorage;
    }
  } catch {
    // Ignore restricted storage environments.
  }
  return undefined;
}

function sanitizeLanguageMap(parsed: unknown): Record<string, Language> {
  if (!parsed || typeof parsed !== 'object') return {};
  const out: Record<string, Language> = {};
  for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof v === 'string' && VALID_LANGS.has(v as Language)) out[k] = v as Language;
  }
  return out;
}

export function loadLanguageOverrides(projectKey: string, options?: { persistent?: boolean }): Record<string, Language> {
  if (!projectKey) return {};
  const persistent = options?.persistent ?? !projectKey.startsWith('session:');
  if (!persistent) {
    const ss = getSessionStorage();
    if (ss) {
      try {
        const raw = ss.getItem(`${LANG_STORAGE_PREFIX}${projectKey}`);
        if (raw) return sanitizeLanguageMap(JSON.parse(raw));
      } catch {
        return {};
      }
    }
    return { ...(sessionMemoryOverrides.get(projectKey) ?? {}) };
  }
  const storage = getStorage();
  if (!storage) return {};
  try {
    const raw = storage.getItem(`${LANG_STORAGE_PREFIX}${projectKey}`);
    if (!raw) return {};
    return sanitizeLanguageMap(JSON.parse(raw));
  } catch {
    return {};
  }
}

export function saveLanguageOverrides(
  projectKey: string,
  map: Record<string, Language>,
  options?: { persistent?: boolean },
): void {
  if (!projectKey) return;
  const clean = sanitizeLanguageMap(map);
  const persistent = options?.persistent ?? !projectKey.startsWith('session:');
  if (!persistent) {
    if (Object.keys(clean).length === 0) sessionMemoryOverrides.delete(projectKey);
    else sessionMemoryOverrides.set(projectKey, clean);
    const ss = getSessionStorage();
    if (ss) {
      try {
        if (Object.keys(clean).length === 0) ss.removeItem(`${LANG_STORAGE_PREFIX}${projectKey}`);
        else ss.setItem(`${LANG_STORAGE_PREFIX}${projectKey}`, JSON.stringify(clean));
      } catch {
        // Ignore storage quota errors.
      }
    }
    return;
  }
  const storage = getStorage();
  if (!storage) return;
  try {
    if (Object.keys(clean).length === 0) storage.removeItem(`${LANG_STORAGE_PREFIX}${projectKey}`);
    else storage.setItem(`${LANG_STORAGE_PREFIX}${projectKey}`, JSON.stringify(clean));
  } catch {
    // Ignore storage quota errors.
  }
}

/** 清理已删除来源遗留的来源级与行级覆盖，避免重用 ID 或污染本地存储。 */
export function pruneDeletedBranchOverrides(
  map: Record<string, Language>,
  validBranchIds: ReadonlySet<string>,
): Record<string, Language> {
  const next: Record<string, Language> = {};
  for (const [key, val] of Object.entries(map)) {
    if (key.startsWith('branch:')) {
      const branchId = key.slice('branch:'.length);
      if (!validBranchIds.has(branchId)) continue;
    } else if (key.startsWith('line:')) {
      const rest = key.slice('line:'.length);
      const sep = rest.indexOf(':');
      const branchId = sep >= 0 ? rest.slice(0, sep) : rest;
      if (!validBranchIds.has(branchId)) continue;
    }
    next[key] = val;
  }
  return next;
}
