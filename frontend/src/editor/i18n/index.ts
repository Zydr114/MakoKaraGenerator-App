// 前端多语言运行时：基于 editor/model/locale 的纯 TS 语言状态，提供 React Hook 与全量领域词典查询。

import { useSyncExternalStore } from 'react';
import {
  DEFAULT_LOCALE,
  LOCALES,
  LOCALE_LABELS,
  compareStrings,
  formatDateTime,
  formatNumber,
  getLocale,
  installLocale,
  interpolateMessage,
  isLocale,
  setLocale,
  subscribeLocale,
  type Locale,
  type MessageParams,
} from '../model/locale';
import { zhCN } from './locales/zh-CN';
import { en } from './locales/en';
import { ja } from './locales/ja';

export {
  DEFAULT_LOCALE,
  LOCALES,
  LOCALE_LABELS,
  compareStrings,
  formatDateTime,
  formatNumber,
  getLocale,
  installLocale,
  isLocale,
  setLocale,
  subscribeLocale,
  type Locale,
  type MessageParams,
};

export type MessageCatalog = typeof zhCN;
export type MessageKey = keyof MessageCatalog;

export const CATALOGS: Record<Locale, Record<MessageKey, string>> = {
  'zh-CN': zhCN,
  en,
  ja,
};

/** 翻译指定文案键；可用于纯 TS 会话层和 React 组件。 */
export function t(key: MessageKey, params?: MessageParams, locale: Locale = getLocale()): string {
  const catalog = CATALOGS[locale] ?? CATALOGS[DEFAULT_LOCALE];
  const template = catalog[key] ?? CATALOGS[DEFAULT_LOCALE][key];
  return interpolateMessage(template, params);
}

/** 按语言预绑定翻译函数，保证 useI18n().t 在同一语言下引用稳定，不会触发 useEffect/useMemo 循环。 */
const BOUND_T: Record<Locale, (key: MessageKey, params?: MessageParams) => string> = {
  'zh-CN': (key, params) => t(key, params, 'zh-CN'),
  en: (key, params) => t(key, params, 'en'),
  ja: (key, params) => t(key, params, 'ja'),
};

/** React Hook：订阅当前语言，语言切换时触发组件重渲染。 */
export function useLocale(): Locale {
  return useSyncExternalStore(subscribeLocale, getLocale, () => DEFAULT_LOCALE);
}

/** React Hook：返回绑定当前语言的引用稳定翻译函数和当前 locale。 */
export function useI18n(): {
  locale: Locale;
  t: (key: MessageKey, params?: MessageParams) => string;
  setLocale: (next: Locale) => void;
} {
  const locale = useLocale();
  return {
    locale,
    t: BOUND_T[locale],
    setLocale,
  };
}
