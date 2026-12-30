// 前端多语言运行时：不依赖 React，纯 TypeScript 模型层与 React 组件共用同一套语言状态与词典。

import { useSyncExternalStore } from 'react';
import { zhCN } from './locales/zh-CN';
import { en } from './locales/en';
import { ja } from './locales/ja';

export const LOCALES = ['zh-CN', 'en', 'ja'] as const;
export type Locale = (typeof LOCALES)[number];
export const DEFAULT_LOCALE: Locale = 'zh-CN';

export type MessageCatalog = typeof zhCN;
export type MessageKey = keyof MessageCatalog;
export type MessageParams = Record<string, string | number>;

export const LOCALE_LABELS: Record<Locale, string> = {
  'zh-CN': '简体中文',
  en: 'English',
  ja: '日本語',
};

const STORAGE_KEY = 'mako.locale';

export const CATALOGS: Record<Locale, Record<MessageKey, string>> = {
  'zh-CN': zhCN,
  en,
  ja,
};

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

function interpolate(template: string, params?: MessageParams): string {
  if (!params) return template;
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, name: string) => {
    if (Object.prototype.hasOwnProperty.call(params, name)) {
      return String(params[name]);
    }
    return match;
  });
}

/** 翻译指定文案键；可用于纯 TS 模型层、会话层和 React 组件。 */
export function t(key: MessageKey, params?: MessageParams, locale: Locale = currentLocale): string {
  const catalog = CATALOGS[locale] ?? CATALOGS[DEFAULT_LOCALE];
  const template = catalog[key] ?? CATALOGS[DEFAULT_LOCALE][key];
  return interpolate(template, params);
}

/** React Hook：订阅当前语言，语言切换时触发组件重渲染。 */
export function useLocale(): Locale {
  return useSyncExternalStore(subscribeLocale, getLocale, () => DEFAULT_LOCALE);
}

/** React Hook：返回绑定当前语言的翻译函数和当前 locale。 */
export function useI18n(): {
  locale: Locale;
  t: (key: MessageKey, params?: MessageParams) => string;
  setLocale: (next: Locale) => void;
} {
  const locale = useLocale();
  return {
    locale,
    t: (key: MessageKey, params?: MessageParams) => t(key, params, locale),
    setLocale,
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
