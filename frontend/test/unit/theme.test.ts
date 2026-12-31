// 界面主题（界面改版 §2.2）：标准角色与 material-color-utilities 一致，偏好解析与回退，跟随系统，首帧缓存。

import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import { Hct, argbFromHex, hexFromArgb } from '@material/material-color-utilities';
import { COLOR_ROLES, normalizeSeed, schemeCss } from '../../src/editor/theme/colors';
import { schemeSwatches, skinPreview } from '../../src/editor/theme/scheme';
import { injectThemeBootstrap } from '../../src/editor/theme/bootstrap';
import { DEFAULT_SKIN, SKIN_IDS, SKINS } from '../../src/editor/theme/skin';
import { DEFAULT_SEED, STANDARD_ROLES, createScheme, md3Palette } from '../../src/editor/theme/skins/md3/scheme';
import { DEFAULT_THEME, THEME_CACHE_KEY, THEME_CACHE_VERSION, THEME_STORAGE_KEY, ThemeStore, parseThemePrefs } from '../../src/editor/theme/theme-store';

const { palette } = SKINS[DEFAULT_SKIN];
const { buildScheme } = palette;

const CODE_ROLES = [
  'code-keyword',
  'code-string',
  'code-comment',
  'code-number',
  'code-type',
  'code-definition',
  'code-meta',
  'code-builtin',
] as const;

const HEX_COLOR = /^#[0-9a-f]{6}$/;

const GETTER: Record<string, string> = { 'surface-low': 'surfaceContainerLow', 'surface-high': 'surfaceContainerHigh', 'surface-highest': 'surfaceContainerHighest' };
const camel = (role: string) => GETTER[role] ?? role.replace(/-(\w)/g, (_, c: string) => c.toUpperCase());

describe('配色', () => {
  it('当前风格显式选择 MD3，预设与自定义色样覆盖整套语义角色', () => {
    expect(DEFAULT_SKIN).toBe('md3');
    expect(palette).toBe(md3Palette);
    expect(DEFAULT_THEME.skin).toBe(DEFAULT_SKIN);
    const seed = '#123456';
    const dots = schemeSwatches({ skin: DEFAULT_SKIN, seed, dark: true, vivid: false });
    expect([...dots.keys()]).toEqual([...palette.presets.map(([hex]) => hex), seed]);
    for (const [hex, swatch] of dots) {
      const roles = buildScheme({ seed: hex, dark: true, vivid: false });
      expect(Object.keys(roles).sort()).toEqual([...COLOR_ROLES].sort());
      for (const role of COLOR_ROLES) expect(roles[role], role).toMatch(HEX_COLOR);
      expect(swatch).toEqual({ '--a': roles.primary, '--b': roles['secondary-container'], '--c': roles.tertiary });
    }
  });

  it('标志蓝的标准角色与 material-color-utilities 一致', () => {
    for (const dark of [false, true]) {
      for (const vivid of [false, true]) {
        const roles = buildScheme({ seed: DEFAULT_SEED, dark, vivid });
        const scheme = createScheme({ seed: DEFAULT_SEED, dark, vivid }) as unknown as Record<string, number>;
        for (const role of STANDARD_ROLES) expect(roles[role], `${role} dark=${dark} vivid=${vivid}`).toBe(hexFromArgb(scheme[camel(role)]!));
      }
    }
    const light = buildScheme({ seed: DEFAULT_SEED, dark: false, vivid: false });
    const dark = buildScheme({ seed: DEFAULT_SEED, dark: true, vivid: false });
    expect([light.primary, light.tertiary, dark.primary, dark.tertiary]).toEqual(['#35618e', '#6a5778', '#a0cafd', '#d6bee5']);
  });

  it('自定义角色按明暗取色调，变量串带 rgb 三元组', () => {
    const light = buildScheme({ seed: DEFAULT_SEED, dark: false, vivid: false });
    const dark = buildScheme({ seed: DEFAULT_SEED, dark: true, vivid: false });
    expect(light.panel).toBe('#ffffff');
    expect(light['frame-sel']).toBe(dark['frame-sel']);
    expect(schemeCss(light)).toContain('--panel:#ffffff;--panel-rgb:255, 255, 255;');
  });

  it('种子色规范化', () => {
    expect(normalizeSeed(' 019bfe ')).toBe('#019BFE');
    expect(normalizeSeed('#12345')).toBeUndefined();
    expect(normalizeSeed('red')).toBeUndefined();
  });

  it('info 与 8 类语法高亮角色在明暗与强度组合下输出合法且可区分', () => {
    for (const seed of [DEFAULT_SEED, '#E53935', '#43A047', '#8E24AA']) {
      for (const dark of [false, true]) {
        const soft = buildScheme({ seed, dark, vivid: false });
        const vivid = buildScheme({ seed, dark, vivid: true });
        for (const roles of [soft, vivid]) {
          expect(roles.info).toMatch(HEX_COLOR);
          expect(roles['info-container']).toMatch(HEX_COLOR);
          const css = schemeCss(roles);
          expect(css).toContain(`--info:${roles.info};--info-rgb:`);
          expect(css).toContain(`--info-container:${roles['info-container']};--info-container-rgb:`);
          const codeHexes = new Set<string>();
          for (const role of CODE_ROLES) {
            expect(roles[role], `${role} seed=${seed} dark=${dark}`).toMatch(HEX_COLOR);
            expect(css).toContain(`--${role}:${roles[role]};--${role}-rgb:`);
            codeHexes.add(roles[role]);
          }
          expect(codeHexes.size, `distinct syntax roles seed=${seed} dark=${dark}`).toBe(CODE_ROLES.length);
        }

        // 鲜明模式下语法高亮彩度高于柔和模式（HCT 彩度提升）
        for (const role of CODE_ROLES) {
          const softChroma = Hct.fromInt(argbFromHex(soft[role])).chroma;
          const vividChroma = Hct.fromInt(argbFromHex(vivid[role])).chroma;
          expect(vividChroma, `${role} vivid chroma > soft chroma (${seed}, dark=${dark})`).toBeGreaterThan(softChroma);
        }
      }

      // 浅色偏暗、深色偏亮
      const light = buildScheme({ seed, dark: false, vivid: false });
      const dark = buildScheme({ seed, dark: true, vivid: false });
      expect(relativeLuminance(dark.info)).toBeGreaterThan(relativeLuminance(light.info));
      for (const role of CODE_ROLES) {
        expect(relativeLuminance(dark[role]), `${role} dark brighter than light`).toBeGreaterThan(relativeLuminance(light[role]));
      }
    }
  });
});

function relativeLuminance(hex: string): number {
  const value = Number.parseInt(hex.slice(1), 16);
  const channels = [(value >> 16) & 255, (value >> 8) & 255, value & 255].map((channel) => {
    const srgb = channel / 255;
    return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]!;
}

function contrastRatio(foreground: string, background: string): number {
  const l1 = relativeLuminance(foreground);
  const l2 = relativeLuminance(background);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

const REPRESENTATIVE_SEEDS = [
  DEFAULT_SEED,
  '#E53935',
  '#FB8C00',
  '#FDD835',
  '#43A047',
  '#00ACC1',
  '#3949AB',
  '#8E24AA',
  '#D81B60',
  '#757575',
  '#000000',
  '#FFFFFF',
] as const;

describe('WCAG 2.2 对比度', () => {
  it('自定义文本角色在代表性种子色、明暗与强度下均满足 4.5:1', () => {
    for (const seed of REPRESENTATIVE_SEEDS) {
      for (const dark of [false, true]) {
        for (const vivid of [false, true]) {
          const roles = buildScheme({ seed, dark, vivid });
          const label = `seed=${seed} dark=${dark} vivid=${vivid}`;

          expect(contrastRatio(roles['stage-ink3'], roles.stage), `stage-ink3/stage ${label}`).toBeGreaterThanOrEqual(4.5);
          expect(contrastRatio(roles['stage-ink3'], roles['stage-high']), `stage-ink3/stage-high ${label}`).toBeGreaterThanOrEqual(4.5);

          expect(contrastRatio(roles.ok, roles['ok-container']), `ok/ok-container ${label}`).toBeGreaterThanOrEqual(4.5);
          expect(contrastRatio(roles.ok, roles.panel), `ok/panel ${label}`).toBeGreaterThanOrEqual(4.5);
          expect(contrastRatio(roles.ok, roles.field), `ok/field ${label}`).toBeGreaterThanOrEqual(4.5);

          expect(contrastRatio(roles.warn, roles['warn-container']), `warn/warn-container ${label}`).toBeGreaterThanOrEqual(4.5);
          expect(contrastRatio(roles.warn, roles.panel), `warn/panel ${label}`).toBeGreaterThanOrEqual(4.5);
          expect(contrastRatio(roles.warn, roles.field), `warn/field ${label}`).toBeGreaterThanOrEqual(4.5);

          expect(contrastRatio(roles.info, roles['info-container']), `info/info-container ${label}`).toBeGreaterThanOrEqual(4.5);
          expect(contrastRatio(roles.info, roles.panel), `info/panel ${label}`).toBeGreaterThanOrEqual(4.5);
          expect(contrastRatio(roles.info, roles.field), `info/field ${label}`).toBeGreaterThanOrEqual(4.5);
          expect(contrastRatio(roles.info, roles.surface), `info/surface ${label}`).toBeGreaterThanOrEqual(4.5);

          for (const role of CODE_ROLES) {
            expect(contrastRatio(roles[role], roles.panel), `${role}/panel ${label}`).toBeGreaterThanOrEqual(4.5);
            expect(contrastRatio(roles[role], roles.surface), `${role}/surface ${label}`).toBeGreaterThanOrEqual(4.5);
            expect(contrastRatio(roles[role], roles.field), `${role}/field ${label}`).toBeGreaterThanOrEqual(4.5);
            expect(contrastRatio(roles[role], roles['dialog-field']), `${role}/dialog-field ${label}`).toBeGreaterThanOrEqual(4.5);
          }

          expect(contrastRatio(roles['ink-faint'], roles.panel), `ink-faint/panel ${label}`).toBeGreaterThanOrEqual(4.5);
          expect(contrastRatio(roles['ink-faint'], roles.surface), `ink-faint/surface ${label}`).toBeGreaterThanOrEqual(4.5);
          expect(contrastRatio(roles['ink-faint'], roles.field), `ink-faint/field ${label}`).toBeGreaterThanOrEqual(4.5);
          expect(contrastRatio(roles['ink-faint'], roles.dialog), `ink-faint/dialog ${label}`).toBeGreaterThanOrEqual(4.5);
          expect(contrastRatio(roles['ink-faint'], roles['dialog-field']), `ink-faint/dialog-field ${label}`).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
  });

  it('交互控件边框角色在相邻表面上均满足 3:1', () => {
    for (const seed of REPRESENTATIVE_SEEDS) {
      for (const dark of [false, true]) {
        for (const vivid of [false, true]) {
          const roles = buildScheme({ seed, dark, vivid });
          const label = `seed=${seed} dark=${dark} vivid=${vivid}`;

          expect(contrastRatio(roles['control-border'], roles.panel), `control-border/panel ${label}`).toBeGreaterThanOrEqual(3);
          expect(contrastRatio(roles['control-border'], roles.surface), `control-border/surface ${label}`).toBeGreaterThanOrEqual(3);
          expect(contrastRatio(roles['control-border'], roles['surface-high']), `control-border/surface-high ${label}`).toBeGreaterThanOrEqual(3);
          expect(contrastRatio(roles['control-border'], roles.dialog), `control-border/dialog ${label}`).toBeGreaterThanOrEqual(3);
          expect(contrastRatio(roles['control-border'], roles.stage), `control-border/stage ${label}`).toBeGreaterThanOrEqual(3);
        }
      }
    }
  });
});

function memoryStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  return { map, getItem: (key: string) => map.get(key) ?? null, setItem: (key: string, value: string) => void map.set(key, value) };
}

function fakeQuery(matches: boolean) {
  const listeners = new Set<() => void>();
  const query = {
    matches,
    addEventListener: (_: string, listener: () => void) => void listeners.add(listener),
    removeEventListener: (_: string, listener: () => void) => void listeners.delete(listener),
    change(next: boolean) {
      query.matches = next;
      for (const listener of listeners) listener();
    },
  };
  return query as typeof query & Pick<MediaQueryList, 'addEventListener' | 'removeEventListener'>;
}

function fakeRoot() {
  const vars = new Map<string, string>();
  return { vars, style: { setProperty: (name: string, value: string) => void vars.set(name, value) }, dataset: {} as DOMStringMap };
}

describe('主题偏好', () => {
  it('逐项回退到默认值', () => {
    expect(parseThemePrefs(null)).toEqual(DEFAULT_THEME);
    expect(parseThemePrefs('not json')).toEqual(DEFAULT_THEME);
    expect(parseThemePrefs('{"mode":"dark","seed":"#ff0000","vivid":true}')).toEqual({ mode: 'dark', skin: 'md3', seeds: { md3: '#FF0000' }, vivid: true });
    expect(parseThemePrefs('{"mode":"dim","seed":"blue","vivid":1}')).toEqual(DEFAULT_THEME);
    expect(parseThemePrefs('{"skin":"constructor","seeds":{"md3":"abc012","removed":"#222222"}}'))
      .toEqual({ ...DEFAULT_THEME, seeds: { md3: '#ABC012' } });
    expect(parseThemePrefs('{"skin":"unknown","seeds":{"md3":42}}')).toEqual(DEFAULT_THEME);
  });

  it('存储不可用时仍能为当前会话切换配色', () => {
    const fail = () => { throw new Error('storage unavailable'); };
    const root = fakeRoot();
    const store = new ThemeStore({ getItem: fail, setItem: fail }, fakeQuery(false), root);
    store.set({ mode: 'dark', seed: '#654321' });
    expect(root.dataset.mode).toBe('dark');
    expect(store.state.seed).toBe('#654321');
    store.dispose();
  });

  it('跟随系统，改偏好时写入本机并更新首帧缓存', () => {
    const storage = memoryStorage();
    const query = fakeQuery(false);
    const root = fakeRoot();
    const store = new ThemeStore(storage, query, root);
    expect(root.dataset.mode).toBe('light');
    expect(root.dataset.skin).toBe(DEFAULT_SKIN);
    expect(root.vars.get('--panel')).toBe('#ffffff');

    query.change(true);
    expect(store.state.dark).toBe(true);
    expect(root.dataset.mode).toBe('dark');

    store.set({ mode: 'light', seed: '8a5cf6' });
    expect(root.dataset.mode).toBe('light');
    expect(JSON.parse(storage.map.get(THEME_STORAGE_KEY)!)).toEqual({ mode: 'light', skin: 'md3', seeds: { md3: '#8A5CF6' }, vivid: false });
    const cache = JSON.parse(storage.map.get(THEME_CACHE_KEY)!) as { key: string; light: string; dark: string };
    expect(cache.key).toBe(`${THEME_CACHE_VERSION}:${DEFAULT_SKIN}:#8A5CF6`);
    expect(cache.light).toContain(`--primary:${buildScheme({ seed: '#8A5CF6', dark: false, vivid: false }).primary};`);
    expect(cache.dark).toContain(`--primary:${buildScheme({ seed: '#8A5CF6', dark: true, vivid: false }).primary};`);
    expect(cache.light).toContain('--info:');
    expect(cache.light).toContain('--code-keyword:');
    expect(cache.dark).toContain('--info:');
    expect(cache.dark).toContain('--code-keyword:');

    // 选了浅色就不再跟随系统。
    query.change(false);
    query.change(true);
    expect(store.state.dark).toBe(false);
    store.dispose();
  });

  it('首帧脚本仅读取当前版本与风格的缓存，兼容原有主题偏好', () => {
    const html = injectThemeBootstrap(readFileSync(new URL('../../index.html', import.meta.url), 'utf8'));
    const skin = /<html[^>]*data-skin="([^"]+)"/.exec(html)?.[1];
    expect(skin).toBe(DEFAULT_SKIN);
    const script = /<script>([\s\S]*?)<\/script>/.exec(html)![1]!;
    const storage = memoryStorage({ [THEME_STORAGE_KEY]: '{"mode":"auto","seed":"#123456","vivid":true}' });
    const store = new ThemeStore(storage, fakeQuery(false), fakeRoot());
    const cache = JSON.parse(storage.getItem(THEME_CACHE_KEY)!) as { key: string; light: string; dark: string };
    expect(cache.key).toBe(`${THEME_CACHE_VERSION}:${DEFAULT_SKIN}:#123456:vivid`);

    const boot = (key: string, systemDark: boolean) => {
      const root = { dataset: { skin }, style: { cssText: '' } };
      storage.setItem(THEME_CACHE_KEY, JSON.stringify({ ...cache, key }));
      runInNewContext(script, { localStorage: storage, document: { documentElement: root }, matchMedia: () => ({ matches: systemDark }) });
      return root.style.cssText;
    };
    expect(boot(cache.key, false)).toBe(cache.light);
    expect(boot(cache.key, true)).toBe(cache.dark);
    expect(boot('v2:#123456:vivid', false)).toBe('');
    expect(boot(`old:${DEFAULT_SKIN}:#123456:vivid`, true)).toBe('');
    expect(boot(`${THEME_CACHE_VERSION}:${DEFAULT_SKIN}-other:#123456:vivid`, false)).toBe('');
    store.dispose();
  });

  it('升级时保留 MD3 种子，其他风格首次进入用各自的默认色，重载后分别恢复', () => {
    const storage = memoryStorage({ [THEME_STORAGE_KEY]: '{"mode":"dark","seed":"#abcd12","vivid":true}' });
    const store = new ThemeStore(storage, fakeQuery(false), fakeRoot());
    const expected = { md3: '#ABCD12', fluent: '#0078D4', adobe: '#873AFB', macos: '#007AFF', synth: '#EA4E1B', pop: '#019BFE' };
    const colors = { md3: '#ABCD12', fluent: '#561102', adobe: '#654321', macos: '#ABCDEF', synth: '#189B5B', pop: '#FF308B' };
    for (const skin of SKIN_IDS) {
      store.set({ skin });
      expect(store.state.seed).toBe(expected[skin]);
      store.set({ seed: colors[skin] });
    }
    store.dispose();
    const root = fakeRoot();
    const reloaded = new ThemeStore(storage, fakeQuery(false), root);
    expect(reloaded.state).toMatchObject({ skin: 'pop', seeds: colors, mode: 'dark', dark: true, vivid: true });
    for (const skin of SKIN_IDS) {
      reloaded.set({ skin });
      expect(reloaded.state.seed).toBe(colors[skin]);
      expect(root.dataset.skin).toBe(skin);
      const input = { seed: colors[skin], dark: true, vivid: true };
      const palette = SKINS[skin].palette;
      const roles = palette.buildScheme(input);
      expect(root.vars.get('--primary')).toBe(roles.primary);
      expect(skinPreview(skin, colors[skin], true, true)).toMatchObject({ '--sample-accent': roles.primary });
      expect(schemeSwatches({ ...input, skin }).get(colors[skin])).toMatchObject({ '--a': roles.primary });
      expect(palette.presets[0]?.[0]).toBe(palette.defaultSeed);
    }
    reloaded.dispose();
  });

  it('首帧与运行时使用完全相同的风格清单，移除的风格回退至默认风格', () => {
    expect(SKIN_IDS).toEqual(Object.keys(SKINS));
    const html = injectThemeBootstrap(readFileSync(new URL('../../index.html', import.meta.url), 'utf8'));
    expect(html).not.toContain('__MAKO_');
    const script = /<script>([\s\S]*?)<\/script>/.exec(html)![1]!;
    const root = { dataset: { skin: DEFAULT_SKIN }, style: { cssText: '' } };
    const storage = memoryStorage({
      [THEME_STORAGE_KEY]: JSON.stringify({ skin: 'retired', mode: 'light' }),
      [THEME_CACHE_KEY]: JSON.stringify({ key: `${THEME_CACHE_VERSION}:retired:#123456`, light: '--stale:1;' }),
    });
    runInNewContext(script, { localStorage: storage, document: { documentElement: root } });
    expect(root).toMatchObject({ dataset: { skin: DEFAULT_SKIN, mode: 'light' }, style: { cssText: '' } });
  });

  it.each(SKIN_IDS)('首帧能恢复 %s，并拒绝不同风格的缓存', (skin) => {
    const html = injectThemeBootstrap(readFileSync(new URL('../../index.html', import.meta.url), 'utf8'));
    const script = /<script>([\s\S]*?)<\/script>/.exec(html)![1]!;
    const storage = memoryStorage();
    const store = new ThemeStore(storage, fakeQuery(false), fakeRoot());
    store.set({ skin, seed: '#123456', mode: 'dark' });
    const cache = JSON.parse(storage.getItem(THEME_CACHE_KEY)!);
    const boot = () => {
      const root = { dataset: { skin: DEFAULT_SKIN }, style: { cssText: '' } };
      runInNewContext(script, { localStorage: storage, document: { documentElement: root } });
      return root;
    };
    expect(boot()).toMatchObject({ dataset: { skin, mode: 'dark' }, style: { cssText: cache.dark } });
    const other = SKIN_IDS.find(id => id !== skin);
    storage.setItem(THEME_CACHE_KEY, JSON.stringify({ ...cache, key: `${THEME_CACHE_VERSION}:${other}:#123456` }));
    expect(boot().style.cssText).toBe('');
    store.dispose();
  });

  it('遇到无版本号前缀的旧首帧缓存时会重建为带版本号的新缓存', () => {
    const storage = memoryStorage({
      [THEME_CACHE_KEY]: JSON.stringify({ key: DEFAULT_SEED, light: '--primary:#35618e;', dark: '--primary:#a0cafd;' }),
    });
    const query = fakeQuery(false);
    const root = fakeRoot();
    const store = new ThemeStore(storage, query, root);
    const cache = JSON.parse(storage.map.get(THEME_CACHE_KEY)!) as { key: string; light: string; dark: string };
    expect(cache.key).toBe(`${THEME_CACHE_VERSION}:${DEFAULT_SKIN}:${DEFAULT_SEED}`);
    expect(cache.light).toContain('--code-keyword:');
    expect(cache.dark).toContain('--code-keyword:');
    expect(root.vars.get('--info')).toMatch(HEX_COLOR);
    expect(root.vars.get('--code-keyword')).toMatch(HEX_COLOR);
    store.dispose();
  });
});

it('coalesces seed previews and writes each storage key only once on apply', () => {
  const storage = memoryStorage();
  const query = fakeQuery(false);
  const root = fakeRoot();
  const store = new ThemeStore(storage, query, root);
  const original = root.vars.get('--primary');
  const writes = vi.spyOn(storage, 'setItem');
  const builds = vi.spyOn(palette, 'buildScheme');
  vi.useFakeTimers();
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => setTimeout(run, 16));
  vi.stubGlobal("cancelAnimationFrame", clearTimeout);
  try {
    for (let i = 0; i < 100; i++) store.preview('#ff00' + i.toString(16).padStart(2, '0'));
    expect(builds).not.toHaveBeenCalled();
    vi.advanceTimersByTime(16);
    expect(builds).toHaveBeenCalledExactlyOnceWith({ seed: '#FF0063', dark: false, vivid: false });
    store.preview('#ff0063');
    vi.advanceTimersByTime(16);
    expect(builds).toHaveBeenCalledTimes(1);
    expect(root.vars.get('--primary')).not.toBe(original);
    query.change(true);
    expect(builds).toHaveBeenLastCalledWith({ seed: '#FF0063', dark: true, vivid: false });
    query.change(false);
    store.preview('#ffff00');
    store.preview(undefined);
    vi.advanceTimersByTime(16);
    expect(root.vars.get('--primary')).toBe(original);
    store.set({ seed: store.state.seed });
    expect(writes).not.toHaveBeenCalled();
    store.preview('#123456');
    vi.advanceTimersByTime(16);
    expect(writes).not.toHaveBeenCalled();
    store.set({ seed: '#123456' });
    expect(writes.mock.calls.map(([key]) => key)).toEqual([THEME_STORAGE_KEY, THEME_CACHE_KEY]);
    expect(new ThemeStore(storage, query, fakeRoot()).state.seed).toBe('#123456');
    store.preview('#ff9900');
    store.set({ skin: 'synth' });
    const primary = root.vars.get('--primary');
    vi.advanceTimersByTime(16);
    expect(root.vars.get('--primary')).toBe(primary);
  } finally {
    store.dispose();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  }
});
