// 界面主题偏好（界面改版 §2.2）：风格、各自的强调色、共用的明暗模式与强度。记在本机 localStorage，对所有工程生效。
// 算好的变量写到 <html> 上；同时缓存两套变量串，index.html 的内联脚本在 React 启动前先写上，首帧不闪。

import { ObservableValue } from '../../client';
import { normalizeSeed, schemeCss } from './colors';
import { DEFAULT_SKIN, SKIN_IDS, SKINS, isSkinId, type SkinId } from './skin';

export type ThemeMode = 'auto' | 'light' | 'dark';

export interface ThemePrefs {
  mode: ThemeMode;
  skin: SkinId;
  seeds: Readonly<Partial<Record<SkinId, string>>>;
  vivid: boolean;
}

export interface ThemeState extends ThemePrefs {
  seed: string;
  /** 实际用的是不是深色（跟随系统时取系统的）。 */
  dark: boolean;
}

export const DEFAULT_THEME: ThemePrefs = { mode: 'auto', skin: DEFAULT_SKIN, seeds: {}, vivid: false };
export const THEME_STORAGE_KEY = 'mako.theme';
/** 首帧缓存：{ key, light, dark }，每次应用主题时更新。index.html 的内联脚本按明暗取其中一份。 */
export const THEME_CACHE_KEY = 'mako.theme-cache';
/** 缓存键为 版本:风格:种子色[:vivid]。调整动态角色时同步递增 index.html 中的版本。 */
export const THEME_CACHE_VERSION = 'v3';

const MODES: readonly ThemeMode[] = ['auto', 'light', 'dark'];

/** 逐项解析偏好，哪项不合法就用默认值，整体不合法（不是 JSON 对象）就全用默认值。 */
export function parseThemePrefs(raw: string | null): ThemePrefs {
  let value: unknown;
  try {
    value = raw ? JSON.parse(raw) : undefined;
  } catch {
    value = undefined;
  }
  if (!value || typeof value !== 'object') return { ...DEFAULT_THEME };
  const { mode, seed, skin, seeds, vivid } = value as Record<string, unknown>;
  // 旧版单个 seed 仅属于原有的 MD3 风格。损坏的颜色独立忽略，保留其它风格的偏好。
  const saved = seeds && typeof seeds === 'object' ? seeds as Record<string, unknown> : { [DEFAULT_SKIN]: seed };
  const colors: Partial<Record<SkinId, string>> = {};
  for (const id of SKIN_IDS) {
    const rawSeed = saved[id];
    const color = typeof rawSeed === 'string' && normalizeSeed(rawSeed);
    if (color) colors[id] = color;
  }
  return {
    mode: MODES.includes(mode as ThemeMode) ? (mode as ThemeMode) : DEFAULT_THEME.mode,
    skin: isSkinId(skin) ? skin : DEFAULT_SKIN,
    seeds: colors,
    vivid: typeof vivid === 'boolean' ? vivid : DEFAULT_THEME.vivid,
  };
}

type ThemeStorage = Pick<Storage, 'getItem' | 'setItem'>;
type ColorSchemeQuery = Pick<MediaQueryList, 'matches' | 'addEventListener' | 'removeEventListener'>;
type ThemeRoot = { style: Pick<CSSStyleDeclaration, 'setProperty'>; dataset: DOMStringMap };

export class ThemeStore {
  readonly state$: ObservableValue<ThemeState>;
  private frame: number | undefined;
  private pending: string | undefined;
  private displayed: string | undefined;
  private cache: { key: string; light: string; dark: string } | undefined;

  constructor(
    private readonly storage: ThemeStorage | undefined,
    private readonly query: ColorSchemeQuery | undefined,
    private readonly root: ThemeRoot,
  ) {
    let raw: string | null = null;
    try {
      raw = storage?.getItem(THEME_STORAGE_KEY) ?? null;
    } catch {
      // 即使浏览器禁用持久存储，本次会话仍可切换风格。
    }
    this.state$ = new ObservableValue<ThemeState>(this.resolve(parseThemePrefs(raw)));
    this.query?.addEventListener('change', this.onSystemChange);
    this.apply();
  }

  get state(): ThemeState {
    return this.state$.get();
  }

  /** 瞬时主题只影响根节点。偏好、订阅者与首帧两套配色保持权威值。 */
  preview(seed: string | undefined) {
    const next = seed && normalizeSeed(seed);
    if (!next) {
      this.endPreview();
      return;
    }
    if (this.pending === next) return;
    this.pending = next;
    if (this.frame !== undefined) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = undefined;
      if (this.pending && this.pending !== (this.displayed ?? this.state.seed)) this.paintPreview(this.pending);
    });
  }

  private paintPreview(seed: string) {
    const { skin, dark, vivid } = this.state;
    this.displayed = seed;
    this.paint(schemeCss(SKINS[skin].palette.buildScheme({ seed, dark, vivid })));
  }

  private endPreview() {
    if (this.frame !== undefined) cancelAnimationFrame(this.frame);
    this.frame = this.pending = undefined;
    if (this.displayed !== undefined) {
      this.displayed = undefined;
      this.apply();
    }
  }

  set(patch: Partial<Pick<ThemeState, 'mode' | 'skin' | 'seed' | 'vivid'>>): void {
    this.endPreview();
    const current = this.state;
    const skin = patch.skin ?? current.skin;
    const seed = patch.seed && normalizeSeed(patch.seed);
    const next: ThemePrefs = {
      mode: patch.mode ?? current.mode,
      skin,
      seeds: seed ? { ...current.seeds, [skin]: seed } : current.seeds,
      vivid: patch.vivid ?? current.vivid,
    };
    const resolved = this.resolve(next);
    if (skin === current.skin && next.mode === current.mode && resolved.seed === current.seed && next.vivid === current.vivid) return;
    try {
      this.storage?.setItem(THEME_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // 本次切换照常生效。
    }
    this.state$.set(resolved);
    this.apply();
  }

  private resolve(prefs: ThemePrefs): ThemeState {
    const seed = prefs.seeds[prefs.skin] ?? SKINS[prefs.skin].palette.defaultSeed;
    return { ...prefs, seed, dark: this.resolveDark(prefs.mode) };
  }

  dispose(): void {
    this.endPreview();
    this.query?.removeEventListener('change', this.onSystemChange);
  }

  private readonly onSystemChange = () => {
    const dark = this.resolveDark(this.state.mode);
    if (dark === this.state.dark) return;
    this.state$.set({ ...this.state, dark });
    if (this.displayed) this.paintPreview(this.displayed);
    else this.apply();
  };

  private resolveDark(mode: ThemeMode): boolean {
    return mode === 'dark' || (mode === 'auto' && !!this.query?.matches);
  }

  private apply(): void {
    const { skin, seed, vivid, dark } = this.state;
    const key = `${THEME_CACHE_VERSION}:${skin}:${seed}${vivid ? ':vivid' : ''}`;
    if (this.cache?.key !== key) {
      const { buildScheme } = SKINS[skin].palette;
      this.cache = { key, light: schemeCss(buildScheme({ seed, vivid, dark: false })), dark: schemeCss(buildScheme({ seed, vivid, dark: true })) };
      try {
        this.storage?.setItem(THEME_CACHE_KEY, JSON.stringify(this.cache));
      } catch {
        // 存不下只影响首帧，忽略。
      }
    }
    this.paint(this.cache[dark ? 'dark' : 'light']);
  }

  private paint(css: string) {
    const { skin, dark } = this.state;
    for (const declaration of css.split(';')) {
      const colon = declaration.indexOf(':');
      if (colon > 0) this.root.style.setProperty(declaration.slice(0, colon), declaration.slice(colon + 1));
    }
    this.root.dataset.skin = skin;
    this.root.dataset.mode = dark ? 'dark' : 'light';
  }
}

let installed: ThemeStore | undefined;

/** 页面启动时调用一次：读偏好、写变量、跟随系统。 */
export function installTheme(): ThemeStore {
  if (installed) return installed;
  let storage: Storage | undefined;
  try {
    storage = window.localStorage;
  } catch {
    // 某些浏览器会在访问 localStorage 属性时直接抛出异常。
  }
  installed = new ThemeStore(storage, matchMedia('(prefers-color-scheme: dark)'), document.documentElement);
  return installed;
}

export function themeStore(): ThemeStore {
  if (!installed) throw new Error('主题还没有初始化（installTheme）。');
  return installed;
}
