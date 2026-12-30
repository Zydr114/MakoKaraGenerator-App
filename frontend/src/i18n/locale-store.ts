// 零依赖响应式界面语言存储：复用 ObservableValue 与 mako.* localStorage 容错范式。
// 支持 auto / zh-CN / en / ja，自动同步 <html lang> 并通知可选的 Electron 桌面桥。

import { ObservableValue } from '../client/observable';

export const SUPPORTED_LOCALES = ['zh-CN', 'en', 'ja'] as const;
export type SupportedLocale = (typeof SUPPORTED_LOCALES)[number];

export const LOCALE_PREFERENCES = ['auto', ...SUPPORTED_LOCALES] as const;
export type LocalePreference = (typeof LOCALE_PREFERENCES)[number];

export interface LocaleState {
  readonly preference: LocalePreference;
  readonly locale: SupportedLocale;
}

export const LOCALE_STORAGE_KEY = 'mako.locale';
export const DEFAULT_LOCALE: SupportedLocale = 'zh-CN';
export const DEFAULT_LOCALE_PREFERENCE: LocalePreference = 'auto';

type LocaleStorage = Pick<Storage, 'getItem' | 'setItem'>;
type LocaleRoot = { lang: string };
type LanguageChangeTarget = Pick<Window, 'addEventListener' | 'removeEventListener'>;
type LocaleSyncCallback = (state: LocaleState) => void | Promise<void>;

export function isSupportedLocale(value: unknown): value is SupportedLocale {
  return typeof value === 'string' && (SUPPORTED_LOCALES as readonly string[]).includes(value);
}

export function isLocalePreference(value: unknown): value is LocalePreference {
  return typeof value === 'string' && (LOCALE_PREFERENCES as readonly string[]).includes(value);
}

/**
 * 容错解析 mako.locale 存储值：
 * 支持直接字符串（'auto' / 'zh-CN' / 'en' / 'ja'）或 JSON 字符串／对象，损坏时回退 'auto'。
 */
export function parseLocalePreference(raw: string | null): LocalePreference {
  if (!raw) return DEFAULT_LOCALE_PREFERENCE;
  const trimmed = raw.trim();
  if (isLocalePreference(trimmed)) return trimmed;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (isLocalePreference(parsed)) return parsed;
    if (parsed && typeof parsed === 'object') {
      const candidate = (parsed as Record<string, unknown>).preference;
      if (isLocalePreference(candidate)) return candidate;
    }
  } catch {
    // 损坏的持久化值静默降级。
  }
  return DEFAULT_LOCALE_PREFERENCE;
}

/** 将单个 BCP-47 语言标签匹配到受支持的界面语言，无法匹配时返回 undefined。 */
export function matchSupportedLocale(tag: string | undefined): SupportedLocale | undefined {
  if (!tag) return undefined;
  const normalized = tag.trim().toLowerCase().replace(/_/g, '-');
  if (!normalized) return undefined;
  if (normalized === 'zh' || normalized.startsWith('zh-')) return 'zh-CN';
  if (normalized === 'en' || normalized.startsWith('en-')) return 'en';
  if (normalized === 'ja' || normalized.startsWith('ja-')) return 'ja';
  return undefined;
}

/** 按浏览器语言列表顺序匹配受支持语言，未命中时回退至默认简体中文。 */
export function resolveSystemLocale(languages?: readonly string[] | null): SupportedLocale {
  if (languages) {
    for (const tag of languages) {
      const matched = matchSupportedLocale(tag);
      if (matched) return matched;
    }
  }
  return DEFAULT_LOCALE;
}

export interface LocaleStoreOptions {
  readonly storage?: LocaleStorage | undefined;
  readonly getSystemLanguages?: (() => readonly string[]) | undefined;
  readonly root?: LocaleRoot | undefined;
  readonly languageTarget?: LanguageChangeTarget | undefined;
  readonly onSyncDesktop?: LocaleSyncCallback | undefined;
  readonly initialPreference?: LocalePreference | undefined;
}

export class LocaleStore {
  readonly state$: ObservableValue<LocaleState>;
  private readonly storage: LocaleStorage | undefined;
  private readonly getSystemLanguages: () => readonly string[];
  private readonly root: LocaleRoot | undefined;
  private readonly languageTarget: LanguageChangeTarget | undefined;
  private readonly onSyncDesktop: LocaleSyncCallback | undefined;

  constructor(options: LocaleStoreOptions = {}) {
    this.storage = options.storage;
    this.getSystemLanguages = options.getSystemLanguages ?? (() => []);
    this.root = options.root;
    this.languageTarget = options.languageTarget;
    this.onSyncDesktop = options.onSyncDesktop;

    let preference: LocalePreference;
    if (options.initialPreference !== undefined) {
      preference = options.initialPreference;
    } else {
      let raw: string | null = null;
      try {
        raw = this.storage?.getItem(LOCALE_STORAGE_KEY) ?? null;
      } catch {
        // 浏览器禁用持久存储时静默降级为会话内存态。
      }
      preference = raw === null && !this.storage ? DEFAULT_LOCALE : parseLocalePreference(raw);
    }

    this.state$ = new ObservableValue<LocaleState>(this.resolve(preference));
    this.languageTarget?.addEventListener('languagechange', this.onSystemLanguageChange);
    this.apply(false);
  }

  get state(): LocaleState {
    return this.state$.get();
  }

  get locale(): SupportedLocale {
    return this.state.locale;
  }

  get preference(): LocalePreference {
    return this.state.preference;
  }

  setPreference(preference: LocalePreference): void {
    if (!isLocalePreference(preference)) return;
    const next = this.resolve(preference);
    const current = this.state;
    if (next.preference === current.preference && next.locale === current.locale) return;
    try {
      this.storage?.setItem(LOCALE_STORAGE_KEY, preference);
    } catch {
      // 存储不可用时仅更新当前会话内存态。
    }
    this.state$.set(next);
    this.apply(true);
  }

  dispose(): void {
    this.languageTarget?.removeEventListener('languagechange', this.onSystemLanguageChange);
  }

  private resolve(preference: LocalePreference): LocaleState {
    const locale = preference === 'auto' ? resolveSystemLocale(this.getSystemLanguages()) : preference;
    return { preference, locale };
  }

  private readonly onSystemLanguageChange = () => {
    if (this.state.preference !== 'auto') return;
    const next = this.resolve('auto');
    if (next.locale === this.state.locale) return;
    this.state$.set(next);
    this.apply(true);
  };

  private apply(notifyDesktop: boolean): void {
    const current = this.state;
    if (this.root) {
      this.root.lang = current.locale;
    }
    if (notifyDesktop && this.onSyncDesktop) {
      try {
        void Promise.resolve(this.onSyncDesktop(current)).catch(() => {});
      } catch {
        // 桌面桥同步失败不阻塞界面语言切换。
      }
    }
  }
}

let installed: LocaleStore | undefined;
let explicitlyInstalled = false;

function readBrowserLanguages(): readonly string[] {
  if (typeof navigator === 'undefined') return [];
  if (Array.isArray(navigator.languages) && navigator.languages.length > 0) {
    return navigator.languages;
  }
  return navigator.language ? [navigator.language] : [];
}

/** 页面启动时在 React 渲染前同步调用：读 mako.locale、匹配系统语言、写 <html lang> 并对接桌面桥。 */
export function installLocale(): LocaleStore {
  if (explicitlyInstalled && installed) return installed;
  let storage: Storage | undefined;
  try {
    storage = typeof window !== 'undefined' ? window.localStorage : undefined;
  } catch {
    // 访问 localStorage 属性本身可能抛 SecurityError。
  }
  const root = typeof document !== 'undefined' ? document.documentElement : undefined;
  const languageTarget = typeof window !== 'undefined' ? window : undefined;
  const onSyncDesktop: LocaleSyncCallback | undefined =
    typeof window !== 'undefined'
      ? (state) => window.makoDesktopLocale?.syncLocale({ preference: state.preference, locale: state.locale })
      : undefined;

  installed?.dispose();
  installed = new LocaleStore({
    storage,
    getSystemLanguages: readBrowserLanguages,
    root,
    languageTarget,
    onSyncDesktop,
  });
  explicitlyInstalled = true;
  // 启动时主动同步一次当前已解析语言给桌面宿主（若存在）。
  if (onSyncDesktop) {
    try {
      void Promise.resolve(onSyncDesktop(installed.state)).catch(() => {});
    } catch {
      // 忽略桌面桥异常。
    }
  }
  return installed;
}

/** 获取全局语言存储；在纯 TS 单测未显式调用 installLocale() 时，自动回退为简体中文内存态。 */
export function localeStore(): LocaleStore {
  if (!installed) {
    installed = new LocaleStore({ initialPreference: DEFAULT_LOCALE });
  }
  return installed;
}

export function currentLocale(): SupportedLocale {
  return localeStore().locale;
}

/** 仅供单元测试重置或替换全局语言存储。 */
export function setLocaleStoreForTests(store?: LocaleStore): void {
  if (installed && installed !== store) {
    installed.dispose();
  }
  installed = store;
  explicitlyInstalled = Boolean(store);
}
