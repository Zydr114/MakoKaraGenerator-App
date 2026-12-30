// 按域加载 zh-CN / en / ja JSON 词典并提供零依赖强类型 t(key, params) 运行时。
// 缺失翻译键时自动回退至 zh-CN，并在开发模式输出告警。

import { currentLocale, DEFAULT_LOCALE, type SupportedLocale } from './locale-store';
import type { TranslateArgs, TranslationKey } from './schema';

import zhCommon from './locales/zh-CN/common.json';
import zhSettings from './locales/zh-CN/settings.json';
import zhBranches from './locales/zh-CN/branches.json';
import zhExport from './locales/zh-CN/export.json';
import zhErrors from './locales/zh-CN/errors.json';

import enCommon from './locales/en/common.json';
import enSettings from './locales/en/settings.json';
import enBranches from './locales/en/branches.json';
import enExport from './locales/en/export.json';
import enErrors from './locales/en/errors.json';

import jaCommon from './locales/ja/common.json';
import jaSettings from './locales/ja/settings.json';
import jaBranches from './locales/ja/branches.json';
import jaExport from './locales/ja/export.json';
import jaErrors from './locales/ja/errors.json';

type DomainBundles = Readonly<Record<string, Readonly<Record<string, string>>>>;

function flattenDomains(domains: DomainBundles): Readonly<Record<string, string>> {
  const flat: Record<string, string> = {};
  for (const [domain, entries] of Object.entries(domains)) {
    for (const [key, value] of Object.entries(entries)) {
      flat[`${domain}.${key}`] = value;
    }
  }
  return flat;
}

const CATALOGS: Record<SupportedLocale, Readonly<Record<string, string>>> = {
  'zh-CN': flattenDomains({
    common: zhCommon,
    settings: zhSettings,
    branches: zhBranches,
    export: zhExport,
    errors: zhErrors,
  }),
  en: flattenDomains({
    common: enCommon,
    settings: enSettings,
    branches: enBranches,
    export: enExport,
    errors: enErrors,
  }),
  ja: flattenDomains({
    common: jaCommon,
    settings: jaSettings,
    branches: jaBranches,
    export: jaExport,
    errors: jaErrors,
  }),
};

const warnedMissing = new Set<string>();

function warnMissing(locale: SupportedLocale, key: string): void {
  if (!import.meta.env?.DEV) return;
  const tag = `${locale}:${key}`;
  if (warnedMissing.has(tag)) return;
  warnedMissing.add(tag);
  console.warn(`[i18n] Missing translation key "${key}" for locale "${locale}"; falling back to "${DEFAULT_LOCALE}".`);
}

export function interpolate(template: string, params?: Readonly<Record<string, string | number>>): string {
  if (!params) return template;
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, name: string) => {
    if (Object.prototype.hasOwnProperty.call(params, name)) {
      return String(params[name]);
    }
    return match;
  });
}

/** 按指定语言翻译给定键，缺失时自动回退至 zh-CN（开发模式告警），若仍缺失则返回键名。 */
export function translateWithCatalogs(
  catalogs: Readonly<Record<SupportedLocale, Readonly<Record<string, string>>>>,
  locale: SupportedLocale,
  key: string,
  params?: Readonly<Record<string, string | number>>,
): string {
  const active = catalogs[locale]?.[key];
  if (active !== undefined) {
    return interpolate(active, params);
  }
  if (locale !== DEFAULT_LOCALE) {
    warnMissing(locale, key);
  }
  const fallback = catalogs[DEFAULT_LOCALE]?.[key];
  if (fallback !== undefined) {
    return interpolate(fallback, params);
  }
  warnMissing(DEFAULT_LOCALE, key);
  return key;
}

export function translate<K extends TranslationKey>(
  locale: SupportedLocale,
  key: K,
  ...args: TranslateArgs<K>
): string {
  const params = args[0] as Readonly<Record<string, string | number>> | undefined;
  return translateWithCatalogs(CATALOGS, locale, key, params);
}

/** 纯 TypeScript 与 React 均可直接调用的强类型翻译函数。 */
export function t<K extends TranslationKey>(key: K, ...args: TranslateArgs<K>): string {
  return translate(currentLocale(), key, ...args);
}

export function hasTranslationKey(key: string, locale: SupportedLocale = DEFAULT_LOCALE): boolean {
  return Object.prototype.hasOwnProperty.call(CATALOGS[locale], key);
}

export function getLocaleCatalog(locale: SupportedLocale): Readonly<Record<string, string>> {
  return CATALOGS[locale];
}

export function clearMissingKeyWarningsForTests(): void {
  warnedMissing.clear();
}
