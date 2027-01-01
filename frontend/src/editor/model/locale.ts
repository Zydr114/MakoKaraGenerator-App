// 纯 TypeScript 语言状态与本地化格式化核心（零外部依赖，供 editor/model 与 editor/i18n 共用）。

export const LOCALES = ['zh-CN', 'en', 'ja'] as const;
export type Locale = (typeof LOCALES)[number];
export const DEFAULT_LOCALE: Locale = 'zh-CN';

export const LOCALE_LABELS: Record<Locale, string> = {
  'zh-CN': '简体中文',
  en: 'English',
  ja: '日本語',
};

const STORAGE_KEY = 'mako.locale';

export function isLocale(value: unknown): value is Locale {
  return typeof value === 'string' && (LOCALES as readonly string[]).includes(value);
}

function readStoredLocale(): Locale {
  try {
    const stored = globalThis.localStorage?.getItem(STORAGE_KEY);
    if (isLocale(stored)) return stored;
  } catch {
    // 隐私模式或无 DOM 测试环境忽略存储错误。
  }
  return DEFAULT_LOCALE;
}

function applyDocumentLang(locale: Locale): void {
  try {
    if (typeof document !== 'undefined' && document.documentElement) {
      document.documentElement.lang = locale;
    }
  } catch {
    // 无 DOM 环境忽略。
  }
}

let currentLocale: Locale = readStoredLocale();
const listeners = new Set<() => void>();

export function installLocale(): Locale {
  currentLocale = readStoredLocale();
  applyDocumentLang(currentLocale);
  return currentLocale;
}

export function getLocale(): Locale {
  return currentLocale;
}

export function setLocale(next: Locale): void {
  if (!isLocale(next)) return;
  if (currentLocale === next) {
    applyDocumentLang(next);
    return;
  }
  currentLocale = next;
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, next);
  } catch {
    // 忽略存储写入失败。
  }
  applyDocumentLang(next);
  for (const listener of listeners) listener();
}

export function subscribeLocale(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function formatNumber(value: number, options?: Intl.NumberFormatOptions, locale: Locale = currentLocale): string {
  return value.toLocaleString(locale, options);
}

export function formatDateTime(value: Date | string | number, options?: Intl.DateTimeFormatOptions, locale: Locale = currentLocale): string {
  const date = value instanceof Date ? value : new Date(value);
  return date.toLocaleString(locale, options);
}

export function compareStrings(a: string, b: string, locale: Locale = currentLocale): number {
  return a.localeCompare(b, locale);
}

export type MessageParams = Record<string, string | number>;

export function interpolateMessage(template: string, params?: MessageParams): string {
  if (!params) return template;
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, name: string) => {
    if (Object.prototype.hasOwnProperty.call(params, name)) {
      return String(params[name]);
    }
    return match;
  });
}

const modelZhCN = {
  'model.listEnumSeparator': '、',
  'model.deletedBranch': '已删除的来源',
  'model.recovery.today': '今天 {time}',
  'model.recovery.yesterday': '昨天 {time}',
  'model.recovery.monthDay': '{month}月{day}日 {time}',
  'model.recovery.yearMonthDay': '{year}年{month}月{day}日 {time}',
  'model.recovery.hasOriginalPath': '记得原来的保存位置',
  'model.recovery.noOriginalPath': '还没有保存位置',
  'model.recovery.agentCheckpoint': 'Agent 轮前恢复点 · 可反复打开独立副本',
} as const;

export type ModelMessageKey = keyof typeof modelZhCN;

const modelEn: Record<ModelMessageKey, string> = {
  'model.listEnumSeparator': ', ',
  'model.deletedBranch': 'Deleted source',
  'model.recovery.today': 'Today {time}',
  'model.recovery.yesterday': 'Yesterday {time}',
  'model.recovery.monthDay': '{month}/{day} {time}',
  'model.recovery.yearMonthDay': '{year}/{month}/{day} {time}',
  'model.recovery.hasOriginalPath': 'Original save path remembered',
  'model.recovery.noOriginalPath': 'No save path yet',
  'model.recovery.agentCheckpoint': 'Agent pre-round checkpoint · Openable repeatedly as copy',
};

const modelJa: Record<ModelMessageKey, string> = {
  'model.listEnumSeparator': '、',
  'model.deletedBranch': '削除されたソース',
  'model.recovery.today': '今日 {time}',
  'model.recovery.yesterday': '昨日 {time}',
  'model.recovery.monthDay': '{month}月{day}日 {time}',
  'model.recovery.yearMonthDay': '{year}年{month}月{day}日 {time}',
  'model.recovery.hasOriginalPath': '元の保存先を記憶しています',
  'model.recovery.noOriginalPath': '保存先がまだありません',
  'model.recovery.agentCheckpoint': 'Agent 編集前復元ポイント · 独立コピーとして何度でも開けます',
};

export const MODEL_CATALOGS: Record<Locale, Record<ModelMessageKey, string>> = {
  'zh-CN': modelZhCN,
  en: modelEn,
  ja: modelJa,
};

export function tModel(key: ModelMessageKey, params?: MessageParams, locale: Locale = currentLocale): string {
  const catalog = MODEL_CATALOGS[locale] ?? MODEL_CATALOGS[DEFAULT_LOCALE];
  const template = catalog[key] ?? MODEL_CATALOGS[DEFAULT_LOCALE][key];
  return interpolateMessage(template, params);
}
