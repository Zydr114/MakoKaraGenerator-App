// 界面主题（界面改版 §2.2）：标准角色与 material-color-utilities 一致，偏好解析与回退，跟随系统，首帧缓存。

import { describe, expect, it } from 'vitest';
import { hexFromArgb } from '@material/material-color-utilities';
import { DEFAULT_SEED, STANDARD_ROLES, buildScheme, createScheme, normalizeSeed, schemeCss } from '../../src/editor/theme/scheme';
import { DEFAULT_THEME, THEME_CACHE_KEY, THEME_STORAGE_KEY, ThemeStore, parseThemePrefs } from '../../src/editor/theme/theme-store';

const GETTER: Record<string, string> = { 'surface-low': 'surfaceContainerLow', 'surface-high': 'surfaceContainerHigh', 'surface-highest': 'surfaceContainerHighest' };
const camel = (role: string) => GETTER[role] ?? role.replace(/-(\w)/g, (_, c: string) => c.toUpperCase());

describe('配色', () => {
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
    expect(parseThemePrefs('{"mode":"dark","seed":"#ff0000","vivid":true}')).toEqual({ mode: 'dark', seed: '#FF0000', vivid: true });
    expect(parseThemePrefs('{"mode":"dim","seed":"blue","vivid":1}')).toEqual(DEFAULT_THEME);
  });

  it('跟随系统，改偏好时写入本机并更新首帧缓存', () => {
    const storage = memoryStorage();
    const query = fakeQuery(false);
    const root = fakeRoot();
    const store = new ThemeStore(storage, query, root);
    expect(root.dataset.mode).toBe('light');
    expect(root.vars.get('--panel')).toBe('#ffffff');

    query.change(true);
    expect(store.state.dark).toBe(true);
    expect(root.dataset.mode).toBe('dark');

    store.set({ mode: 'light', seed: '8a5cf6' });
    expect(root.dataset.mode).toBe('light');
    expect(JSON.parse(storage.map.get(THEME_STORAGE_KEY)!)).toEqual({ mode: 'light', seed: '#8A5CF6', vivid: false });
    const cache = JSON.parse(storage.map.get(THEME_CACHE_KEY)!) as { light: string; dark: string };
    expect(cache.light).toContain(`--primary:${buildScheme({ seed: '#8A5CF6', dark: false, vivid: false }).primary};`);
    expect(cache.dark).toContain(`--primary:${buildScheme({ seed: '#8A5CF6', dark: true, vivid: false }).primary};`);

    // 选了浅色就不再跟随系统。
    query.change(false);
    query.change(true);
    expect(store.state.dark).toBe(false);
    store.dispose();
  });
});
