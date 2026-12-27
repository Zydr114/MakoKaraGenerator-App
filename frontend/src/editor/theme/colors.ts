// 应用配色接口。每套风格必须独立提供所有 CSS、Canvas 和语法高亮角色的 #RRGGBB 值。
export const COLOR_ROLES = [
  'primary', 'on-primary', 'primary-container', 'on-primary-container',
  'secondary', 'on-secondary', 'secondary-container', 'on-secondary-container',
  'tertiary', 'on-tertiary', 'tertiary-container', 'on-tertiary-container',
  'error', 'on-error', 'error-container', 'on-error-container',
  'surface', 'surface-low', 'surface-high', 'surface-highest', 'on-surface', 'on-surface-variant',
  'outline', 'outline-variant', 'inverse-surface', 'inverse-on-surface', 'inverse-primary',
  'panel', 'desk', 'field', 'line', 'dialog', 'dialog-field',
  'stage', 'stage-high', 'stage-line', 'stage-ink2', 'stage-ink3', 'ink-faint', 'control-border',
  'wave', 'wave-on', 'clip2', 'clip2-bar', 'frame-sel', 'frame-sel-ink',
  'ok', 'ok-container', 'warn', 'warn-container', 'info', 'info-container',
  'code-keyword', 'code-string', 'code-comment', 'code-number',
  'code-type', 'code-definition', 'code-meta', 'code-builtin',
] as const;

export type ColorRole = (typeof COLOR_ROLES)[number];
export type ColorRoles = Record<ColorRole, string>;

export interface SchemeInput {
  seed: string;
  dark: boolean;
  vivid: boolean;
}

export interface SkinPalette {
  readonly defaultSeed: string;
  readonly presets: readonly (readonly [hex: string, name: string])[];
  readonly buildScheme: (input: SchemeInput) => ColorRoles;
}

/** 解析 #RRGGBB（大小写都行，可省略 #）；不合法返回 undefined。结果是大写的 #RRGGBB。 */
export function normalizeSeed(text: string): string | undefined {
  const match = /^#?([0-9a-f]{6})$/i.exec(text.trim());
  return match ? `#${match[1]!.toUpperCase()}` : undefined;
}

/**
 * 写到 `<html>` 上的变量串：每个角色一个颜色变量，另加一份 `--角色-rgb`（逗号分隔的三元组），
 * 给 canvas 和要叠透明度的地方用。
 */
export function schemeCss(roles: ColorRoles): string {
  let css = '';
  for (const [role, hex] of Object.entries(roles)) {
    const n = Number.parseInt(hex.slice(1), 16);
    css += `--${role}:${hex};--${role}-rgb:${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255};`;
  }
  return css;
}
