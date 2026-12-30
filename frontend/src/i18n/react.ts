// React 订阅钩子：通过 useSyncExternalStore 订阅全局 localeStore，语言切换时立即重渲染。

import { useCallback, useMemo, useSyncExternalStore } from 'react';
import {
  compareStrings,
  formatDateTime,
  formatList,
  formatNumber,
  formatPlural,
  formatTime,
  selectPlural,
  type PluralForms,
} from './format';
import { localeStore, type LocalePreference, type SupportedLocale } from './locale-store';
import { translate } from './messages';
import type { TranslateArgs, TranslationKey } from './schema';

export interface I18nHookValue {
  readonly locale: SupportedLocale;
  readonly preference: LocalePreference;
  readonly setPreference: (preference: LocalePreference) => void;
  readonly t: <K extends TranslationKey>(key: K, ...args: TranslateArgs<K>) => string;
  readonly formatDateTime: (value: Date | number | string, options?: Intl.DateTimeFormatOptions) => string;
  readonly formatTime: (value: Date | number | string, options?: Intl.DateTimeFormatOptions) => string;
  readonly formatNumber: (value: number, options?: Intl.NumberFormatOptions) => string;
  readonly formatList: (items: readonly string[], options?: Intl.ListFormatOptions) => string;
  readonly compareStrings: (a: string, b: string, options?: Intl.CollatorOptions) => number;
  readonly selectPlural: (count: number, forms: PluralForms) => string;
  readonly formatPlural: (count: number, forms: PluralForms, params?: Readonly<Record<string, string | number>>) => string;
}

export function useI18n(): I18nHookValue {
  const store = localeStore();
  const state = useSyncExternalStore(store.state$.subscribe, store.state$.get);
  const { locale, preference } = state;

  const setPreference = useCallback(
    (next: LocalePreference) => {
      store.setPreference(next);
    },
    [store],
  );

  return useMemo<I18nHookValue>(
    () => ({
      locale,
      preference,
      setPreference,
      t: <K extends TranslationKey>(key: K, ...args: TranslateArgs<K>) => translate(locale, key, ...args),
      formatDateTime: (value, options) => formatDateTime(value, options, locale),
      formatTime: (value, options) => formatTime(value, options, locale),
      formatNumber: (value, options) => formatNumber(value, options, locale),
      formatList: (items, options) => formatList(items, options, locale),
      compareStrings: (a, b, options) => compareStrings(a, b, options, locale),
      selectPlural: (count, forms) => selectPlural(count, forms, locale),
      formatPlural: (count, forms, params) => formatPlural(count, forms, params, locale),
    }),
    [locale, preference, setPreference],
  );
}
