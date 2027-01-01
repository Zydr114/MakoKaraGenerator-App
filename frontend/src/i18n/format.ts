// 基于浏览器原生 Intl.* 的统一本地化格式层：日期时间、数字、列表、排序与复数选择。
// 按 (locale, options) 缓存 Formatter 实例，同时服务纯 TS 模型层与 React 界面层。

import { currentLocale, type SupportedLocale } from './locale-store';

export type PluralForms = Readonly<Partial<Record<Intl.LDMLPluralRule, string>> & { other: string }>;

const MAX_CACHE_ENTRIES = 64;

function createCache<T>() {
  const map = new Map<string, T>();
  return (key: string, create: () => T): T => {
    const existing = map.get(key);
    if (existing !== undefined) return existing;
    const value = create();
    if (map.size >= MAX_CACHE_ENTRIES) {
      const oldest = map.keys().next().value;
      if (oldest !== undefined) map.delete(oldest);
    }
    map.set(key, value);
    return value;
  };
}

function stableKey(locale: SupportedLocale, options?: object): string {
  if (!options) return locale;
  const entries = Object.entries(options)
    .filter(([, value]) => value !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `${locale}|${JSON.stringify(entries)}`;
}

const dateTimeCache = createCache<Intl.DateTimeFormat>();
const numberCache = createCache<Intl.NumberFormat>();
const listCache = createCache<Intl.ListFormat>();
const collatorCache = createCache<Intl.Collator>();
const pluralCache = createCache<Intl.PluralRules>();

function toDate(value: Date | number | string): Date {
  return value instanceof Date ? value : new Date(value);
}

/** 使用当前界面语言格式化日期与时间。 */
export function formatDateTime(
  value: Date | number | string,
  options?: Intl.DateTimeFormatOptions,
  locale: SupportedLocale = currentLocale(),
): string {
  const formatter = dateTimeCache(stableKey(locale, options), () => new Intl.DateTimeFormat(locale, options));
  return formatter.format(toDate(value));
}

/** 使用当前界面语言格式化时间（默认时分秒）。 */
export function formatTime(
  value: Date | number | string,
  options: Intl.DateTimeFormatOptions = { hour: '2-digit', minute: '2-digit', second: '2-digit' },
  locale: SupportedLocale = currentLocale(),
): string {
  const resolved: Intl.DateTimeFormatOptions =
    options.timeStyle !== undefined || options.hour !== undefined || options.minute !== undefined || options.second !== undefined
      ? options
      : { hour: '2-digit', minute: '2-digit', second: '2-digit', ...options };
  return formatDateTime(value, resolved, locale);
}

/** 使用当前界面语言格式化数字。 */
export function formatNumber(
  value: number,
  options?: Intl.NumberFormatOptions,
  locale: SupportedLocale = currentLocale(),
): string {
  const formatter = numberCache(stableKey(locale, options), () => new Intl.NumberFormat(locale, options));
  return formatter.format(value);
}

/** 使用当前界面语言拼接列表，默认使用窄并列分隔符（zh-CN/ja 为“、”，en 为“, ”）。 */
export function formatList(
  items: readonly string[],
  options: Intl.ListFormatOptions = { type: 'conjunction', style: 'narrow' },
  locale: SupportedLocale = currentLocale(),
): string {
  if (items.length === 0) return '';
  if (items.length === 1) return items[0]!;
  const formatter = listCache(stableKey(locale, options), () => new Intl.ListFormat(locale, options));
  return formatter.format(items);
}

/** 获取当前界面语言的 Intl.Collator 实例。 */
export function createCollator(
  options?: Intl.CollatorOptions,
  locale: SupportedLocale = currentLocale(),
): Intl.Collator {
  return collatorCache(stableKey(locale, options), () => new Intl.Collator(locale, options));
}

/** 使用当前界面语言的区域排序规则比较两个字符串。 */
export function compareStrings(
  a: string,
  b: string,
  options?: Intl.CollatorOptions,
  locale: SupportedLocale = currentLocale(),
): number {
  return createCollator(options, locale).compare(a, b);
}

/** 根据 Intl.PluralRules 选择对应数量的文本模板。 */
export function selectPlural(
  count: number,
  forms: PluralForms,
  locale: SupportedLocale = currentLocale(),
): string {
  const rules = pluralCache(locale, () => new Intl.PluralRules(locale));
  const category = rules.select(count);
  return forms[category] ?? forms.other;
}

/** 选择复数模板并替换命名参数（默认将 {count} 格式化为区域数字）。 */
export function formatPlural(
  count: number,
  forms: PluralForms,
  params?: Readonly<Record<string, string | number>>,
  locale: SupportedLocale = currentLocale(),
): string {
  const template = selectPlural(count, forms, locale);
  const formattedCount = formatNumber(count, undefined, locale);
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, name: string) => {
    if (params && name in params) return String(params[name]);
    if (name === 'count') return formattedCount;
    return match;
  });
}
