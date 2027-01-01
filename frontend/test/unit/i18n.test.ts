import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BackendError } from '../../src/client';
import {
  DEFAULT_LOCALE,
  LOCALE_STORAGE_KEY,
  LocaleStore,
  MESSAGE_TEMPLATES,
  SUPPORTED_LOCALES,
  clearMissingKeyWarningsForTests,
  compareStrings,
  formatDateTime,
  formatList,
  formatNumber,
  formatPlural,
  formatTime,
  getLocaleCatalog,
  parseLocalePreference,
  resolveSystemLocale,
  selectPlural,
  setLocaleStoreForTests,
  t,
  translate,
  translateWithCatalogs,
  type SupportedLocale,
} from '../../src/i18n';
import { errorText } from '../../src/editor/session/editor-session';
import { BACKEND_ERROR_CODES } from '../../src/protocol';

function memoryStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  return {
    map,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
  };
}

function fakeLanguageTarget() {
  const listeners = new Set<EventListenerOrEventListenerObject>();
  return {
    addEventListener(_type: string, listener: EventListenerOrEventListenerObject) {
      listeners.add(listener);
    },
    removeEventListener(_type: string, listener: EventListenerOrEventListenerObject) {
      listeners.delete(listener);
    },
    fire() {
      for (const listener of [...listeners]) {
        if (typeof listener === 'function') listener(new Event('languagechange'));
        else listener.handleEvent(new Event('languagechange'));
      }
    },
  };
}

function extractPlaceholders(template: string): string[] {
  return [...template.matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map((m) => m[1]!).sort();
}

afterEach(() => {
  setLocaleStoreForTests(undefined);
  clearMissingKeyWarningsForTests();
  vi.restoreAllMocks();
});

describe('LocaleStore 持久化、系统匹配与容错降级', () => {
  it('支持 auto / zh-CN / en / ja 持久化至 mako.locale 并实时更新 <html lang> 与桌面桥', () => {
    const storage = memoryStorage();
    const root = { lang: '' };
    let systemLangs: string[] = ['ja-JP', 'en-US'];
    const target = fakeLanguageTarget();
    const synced: Array<{ preference: string; locale: string }> = [];

    const store = new LocaleStore({
      storage,
      getSystemLanguages: () => systemLangs,
      root,
      languageTarget: target as unknown as Window,
      onSyncDesktop: (state) => {
        synced.push({ ...state });
      },
    });

    expect(store.state).toEqual({ preference: 'auto', locale: 'ja' });
    expect(root.lang).toBe('ja');

    // 系统语言变更在 auto 模式下自动生效
    systemLangs = ['en-GB'];
    target.fire();
    expect(store.state).toEqual({ preference: 'auto', locale: 'en' });
    expect(root.lang).toBe('en');
    expect(synced.at(-1)).toEqual({ preference: 'auto', locale: 'en' });

    // 手动切换后持久化到 mako.locale 且不再受系统语言变更影响
    store.setPreference('zh-CN');
    expect(storage.getItem(LOCALE_STORAGE_KEY)).toBe('zh-CN');
    expect(root.lang).toBe('zh-CN');
    expect(synced.at(-1)).toEqual({ preference: 'zh-CN', locale: 'zh-CN' });

    systemLangs = ['ja'];
    target.fire();
    expect(store.state).toEqual({ preference: 'zh-CN', locale: 'zh-CN' });

    // 重新加载后恢复持久化偏好
    store.dispose();
    const reloaded = new LocaleStore({
      storage,
      getSystemLanguages: () => ['en-US'],
      root,
    });
    expect(reloaded.state).toEqual({ preference: 'zh-CN', locale: 'zh-CN' });
    expect(root.lang).toBe('zh-CN');
    reloaded.dispose();
  });

  it('系统语言匹配顺序正确，未命中受支持语言时回退至 zh-CN', () => {
    expect(resolveSystemLocale(['en-US', 'ja-JP'])).toBe('en');
    expect(resolveSystemLocale(['fr-FR', 'ja'])).toBe('ja');
    expect(resolveSystemLocale(['zh_TW', 'en'])).toBe('zh-CN');
    expect(resolveSystemLocale(['de-DE', 'ko-KR'])).toBe('zh-CN');
    expect(resolveSystemLocale([])).toBe('zh-CN');
    expect(resolveSystemLocale(undefined)).toBe('zh-CN');
  });

  it('localStorage 损坏或抛异常时静默降级为内存态并回退 zh-CN，不阻塞启动', () => {
    expect(parseLocalePreference(null)).toBe('auto');
    expect(parseLocalePreference('{corrupted')).toBe('auto');
    expect(parseLocalePreference('fr-FR')).toBe('auto');
    expect(parseLocalePreference(JSON.stringify({ preference: 'en' }))).toBe('en');

    const throwingStorage = {
      getItem: () => {
        throw new Error('SecurityError');
      },
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
    };
    const root = { lang: '' };
    const store = new LocaleStore({
      storage: throwingStorage,
      getSystemLanguages: () => ['de-DE'],
      root,
    });
    expect(store.state).toEqual({ preference: 'auto', locale: DEFAULT_LOCALE });
    expect(root.lang).toBe('zh-CN');

    // 内存态切换照常生效不抛错
    store.setPreference('en');
    expect(store.state).toEqual({ preference: 'en', locale: 'en' });
    expect(root.lang).toBe('en');
    store.dispose();
  });
});

describe('HTML 首帧防闪烁内联脚本', () => {
  it.each(['../../index.html', '../../console.html', '../../ui-gallery.html'])(
    '%s 移除写死的 lang="zh-CN" 并同步解析 mako.locale 与 navigator.languages',
    (relPath) => {
      const html = readFileSync(new URL(relPath, import.meta.url), 'utf8');
      expect(html).not.toMatch(/<html[^>]*\blang=["']zh-CN["']/);
      const script = /<script>([\s\S]*?)<\/script>/.exec(html)?.[1];
      expect(script).toBeTruthy();

      const boot = (stored: string | null, languages: string[]) => {
        const root = { lang: '', dataset: {} as Record<string, string>, style: { cssText: '' } };
        const storage = memoryStorage(stored !== null ? { [LOCALE_STORAGE_KEY]: stored } : {});
        runInNewContext(script!, {
          localStorage: storage,
          navigator: { languages, language: languages[0] ?? '' },
          document: { documentElement: root },
          matchMedia: () => ({ matches: false }),
        });
        return root.lang;
      };

      expect(boot(null, ['en-US'])).toBe('en');
      expect(boot(null, ['ja-JP'])).toBe('ja');
      expect(boot(null, ['fr-FR'])).toBe('zh-CN');
      expect(boot('ja', ['en-US'])).toBe('ja');
      expect(boot('auto', ['en-GB'])).toBe('en');
      expect(boot('invalid-json{', ['ja'])).toBe('ja');
    },
  );
});

describe('按域词典完整性、回退与编译期强类型检查', () => {
  it('zh-CN / en / ja 词典键集合与占位符集合与 schema 100% 一致，且覆盖全部 BackendErrorCode', () => {
    const schemaKeys: string[] = [];
    const schemaPlaceholders = new Map<string, string[]>();
    for (const [domain, entries] of Object.entries(MESSAGE_TEMPLATES)) {
      for (const [key, template] of Object.entries(entries)) {
        const fullKey = `${domain}.${key}`;
        schemaKeys.push(fullKey);
        schemaPlaceholders.set(fullKey, extractPlaceholders(template));
      }
    }
    schemaKeys.sort();

    for (const locale of SUPPORTED_LOCALES) {
      const catalog = getLocaleCatalog(locale);
      expect(Object.keys(catalog).sort(), `keys for ${locale}`).toEqual(schemaKeys);
      for (const key of schemaKeys) {
        const value = catalog[key]!;
        expect(value.trim().length, `non-empty ${locale}:${key}`).toBeGreaterThan(0);
        expect(extractPlaceholders(value), `placeholders ${locale}:${key}`).toEqual(schemaPlaceholders.get(key));
      }
    }

    const zhCatalog = getLocaleCatalog('zh-CN');
    for (const code of BACKEND_ERROR_CODES) {
      expect(zhCatalog[`errors.${code}`], `BackendErrorCode ${code}`).toBeTruthy();
    }
  });

  it('缺失翻译键时自动回退至 zh-CN 并在开发模式输出告警', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const partialCatalogs: Record<SupportedLocale, Readonly<Record<string, string>>> = {
      'zh-CN': { 'demo.hello': '你好，{name}', 'demo.onlyZh': '仅中文回退' },
      en: { 'demo.hello': 'Hello, {name}' },
      ja: {},
    };

    expect(translateWithCatalogs(partialCatalogs, 'en', 'demo.hello', { name: 'Mako' })).toBe('Hello, Mako');
    expect(translateWithCatalogs(partialCatalogs, 'en', 'demo.onlyZh')).toBe('仅中文回退');
    expect(translateWithCatalogs(partialCatalogs, 'ja', 'demo.hello', { name: 'Mako' })).toBe('你好，Mako');
    expect(translateWithCatalogs(partialCatalogs, 'en', 'demo.unknown')).toBe('demo.unknown');
    expect(warn).toHaveBeenCalled();
  });

  it('编译期拦截未定义键名与缺失／错误插值参数', () => {
    expect(translate('en', 'settings.title')).toBe('Settings');
    expect(translate('en', 'settings.accentColorHint', { preset: 'Blue' })).toContain('Blue');

    // 以下调用由 tsc --noEmit 静态校验必须报错（运行时不执行）。
    if (false as boolean) {
      // @ts-expect-error 未定义的翻译键必须触发编译报错
      t('settings.doesNotExist');
      // @ts-expect-error 缺少必需插值参数 preset 必须触发编译报错
      t('settings.accentColorHint');
      // @ts-expect-error 传入错误参数名必须触发编译报错
      t('settings.accentColorHint', { wrongParam: 'Blue' });
    }
  });
});

describe('原生 Intl.* 本地化格式层与复数规则', () => {
  it('Intl.PluralRules 正确处理英文 0 / 1 / 2 单复数边界', () => {
    const enForms = { one: '{count} frame', other: '{count} frames' };
    expect(selectPlural(0, enForms, 'en')).toBe('{count} frames');
    expect(selectPlural(1, enForms, 'en')).toBe('{count} frame');
    expect(selectPlural(2, enForms, 'en')).toBe('{count} frames');

    expect(formatPlural(0, enForms, undefined, 'en')).toBe('0 frames');
    expect(formatPlural(1, enForms, undefined, 'en')).toBe('1 frame');
    expect(formatPlural(2, enForms, undefined, 'en')).toBe('2 frames');
    expect(formatPlural(1200, enForms, undefined, 'en')).toBe('1,200 frames');

    const zhForms = { other: '{count} 帧' };
    expect(formatPlural(1200, zhForms, undefined, 'zh-CN')).toBe('1,200 帧');

    const jaForms = { other: '{count} フレーム' };
    expect(formatPlural(1200, jaForms, undefined, 'ja')).toBe('1,200 フレーム');
  });

  it('Intl.ListFormat 按中英日区域输出对应列表分隔符', () => {
    expect(formatList([], undefined, 'zh-CN')).toBe('');
    expect(formatList(['A'], undefined, 'en')).toBe('A');
    expect(formatList(['A', 'B', 'C'], undefined, 'zh-CN')).toBe('A、B、C');
    expect(formatList(['A', 'B', 'C'], undefined, 'en')).toBe('A, B, C');
    expect(formatList(['A', 'B', 'C'], undefined, 'ja')).toBe('A、B、C');
  });

  it('Intl.Collator 随界面语言切换排序规则', () => {
    const store = new LocaleStore({ initialPreference: 'zh-CN' });
    setLocaleStoreForTests(store);
    // 简体中文按拼音排序：啊 (a) < 波 (b) < 词 (c)
    const zhWords = ['词', '啊', '波'];
    expect([...zhWords].sort((a, b) => compareStrings(a, b))).toEqual(['啊', '波', '词']);

    store.setPreference('en');
    const enWords = ['zebra', 'Apple', 'banana'];
    expect([...enWords].sort((a, b) => compareStrings(a, b))).toEqual(['Apple', 'banana', 'zebra']);

    store.setPreference('ja');
    const jaWords = ['ん', 'あ', 'か'];
    expect([...jaWords].sort((a, b) => compareStrings(a, b))).toEqual(['あ', 'か', 'ん']);
  });

  it('formatDateTime / formatTime / formatNumber 随语言输出有效格式', () => {
    const timestamp = Date.UTC(2026, 4, 15, 14, 30, 5);
    expect(formatNumber(1234567, undefined, 'en')).toBe('1,234,567');
    expect(formatNumber(1234567, undefined, 'zh-CN')).toBe('1,234,567');
    expect(formatDateTime(timestamp, { dateStyle: 'short', timeStyle: 'short', timeZone: 'UTC' }, 'en')).toMatch(/5\/15\/26|2026/);
    expect(formatTime(timestamp, { hour12: false, timeZone: 'UTC' }, 'zh-CN')).toBe('14:30:05');
  });
});

describe('editor-session errorText 多语言错误码接入', () => {
  it('按当前界面语言映射后端稳定错误码，未知错误码回退后端 message', () => {
    const store = new LocaleStore({ initialPreference: 'zh-CN' });
    setLocaleStoreForTests(store);

    const domainErr = new BackendError(422, {
      code: 'commandRejected',
      failureCode: 'Untimed',
      message: 'raw backend message',
      protocolVersion: '1',
    });
    const hostErr = new BackendError(503, {
      code: 'hostRestarted',
      message: '后端重启了',
      protocolVersion: '1',
    });
    const unknownErr = new BackendError(500, {
      code: 'futureUnknownCode',
      message: 'Fallback message from server',
      protocolVersion: '1',
    });

    expect(errorText(domainErr)).toBe('这个元素还没有时间，请先打起点。');
    expect(errorText(hostErr)).toBe('后端服务已重启，请重新连接。');
    expect(errorText(unknownErr)).toBe('Fallback message from server');

    store.setPreference('en');
    expect(errorText(domainErr)).toBe('This element has no timing yet. Strike a start time first.');
    expect(errorText(hostErr)).toBe('The backend host restarted. Please reconnect.');
    expect(errorText(unknownErr)).toBe('Fallback message from server');

    store.setPreference('ja');
    expect(errorText(domainErr)).toBe('この要素にはまだタイミングがありません。先に開始時刻を設定してください。');
    expect(errorText(hostErr)).toBe('バックエンドサービスが再起動されました。再接続してください。');
  });
});
