// 首帧与运行时共用的风格身份。Vite 配置也会导入，保持此模块不依赖调色器、图标和浏览器。
export const SKIN_IDS = ['md3', 'fluent', 'adobe', 'macos', 'synth', 'pop'] as const;
export type SkinId = typeof SKIN_IDS[number];
export const DEFAULT_SKIN = 'md3' satisfies SkinId;
export const THEME_STORAGE_KEY = 'mako.theme';
export const THEME_CACHE_KEY = 'mako.theme-cache';
/** 缓存键为 版本:风格:种子色[:vivid]。调整动态配色输出时递增。 */
export const THEME_CACHE_VERSION = 'v3';

/** 开发服务器与生产构建都将常量直接写入首帧脚本，避免额外请求。 */
export function injectThemeBootstrap(html: string): string {
  return html.replace('__MAKO_DEFAULT_SKIN__', DEFAULT_SKIN)
    .replace('__MAKO_THEME_BOOTSTRAP__', JSON.stringify({
      skins: SKIN_IDS, prefsKey: THEME_STORAGE_KEY, cacheKey: THEME_CACHE_KEY, version: THEME_CACHE_VERSION,
    }));
}
