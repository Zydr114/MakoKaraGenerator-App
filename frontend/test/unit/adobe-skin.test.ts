import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { COLOR_ROLES, type ColorRole } from '../../src/editor/theme/colors';
import { contrastRatio, type Rgb } from '../../src/editor/theme/rgb';
import { adobePalette } from '../../src/editor/theme/skins/adobe/scheme';
import { buildTimelinePalette } from '../../src/editor/theme/timeline';

const { defaultSeed, presets, buildScheme } = adobePalette;

function rgb(hex: string): Rgb {
  const n = Number.parseInt(hex.slice(1), 16);
  return [n >> 16, (n >> 8) & 255, n & 255];
}

describe('Adobe 紧凑工作台', () => {
  it('工作区与时间轴同步放大文字，控件保留紧凑尺寸', () => {
    const css = readFileSync(new URL('../../src/editor/theme/skins/adobe/tokens.css', import.meta.url), 'utf8');
    const sizes = Object.fromEntries([...css.matchAll(/--([a-z-]+):\s*([\d.]+)px;/g)].map(([, key, value]) => [key, Number(value)]));
    expect(sizes).toMatchObject({
      'fs-xs': 12.1, 'fs-sm': 13.2, fs: 13.2, 'fs-lg': 14.3, 'fs-title': 15.4, 'fs-dialog': 16.5,
      'control-sm': 24, control: 26, 'target-min': 24,
    });
    const { fonts } = buildTimelinePalette(() => '', { skin: 'adobe', spectrogramBackdrop: false });
    expect(fonts.line.px).toBe(sizes.fs);
    expect(fonts.token.px).toBe(sizes.fs);
    expect(fonts.ruler.px).toBe(sizes['fs-xs']);
  });

  it('钴蓝为初始强调色，旧标志紫可选，面板不会随用户选色偏色', () => {
    expect(defaultSeed).toBe('#057AD4');
    expect(presets[0]?.[0]).toBe(defaultSeed);
    expect(presets).toContainEqual(['#873AFB', '标志紫']);
    for (const dark of [false, true]) {
      const original = buildScheme({ seed: defaultSeed, dark, vivid: false });
      expect(buildScheme({ seed: '873afb', dark, vivid: false }).secondary).toBe('#873afb');
      expect(buildScheme({ seed: 'bad', dark, vivid: false })).toEqual(original);
      expect(buildScheme({ seed: '057ad4', dark, vivid: false })).toEqual(original);
      const bright = buildScheme({ seed: defaultSeed, dark, vivid: true });
      expect(bright['primary-container']).not.toEqual(original['primary-container']);
      expect(bright['code-keyword']).not.toEqual(original['code-keyword']);
      const custom = buildScheme({ seed: '#ee7733', dark, vivid: true });
      expect(custom.primary).not.toEqual(original.primary);
      for (const key of ['panel', 'surface', 'stage', 'desk', 'dialog', 'field'] as const) {
        expect(custom[key]).toEqual(original[key]);
        expect(new Set(rgb(custom[key])).size).toBe(1);
      }
    }
  });

  it('预设与极端种子色在各模式下都有完整的角色及足够的文字和边框对比度', () => {
    const seeds = [...presets.map(([hex]) => hex), '#000000', '#FFFFFF', '#777777', '#00FF00', '#FFFF00', '#0000FF'];
    const code = COLOR_ROLES.filter(name => name.startsWith('code-'));
    for (const seed of seeds) {
      for (const dark of [false, true]) {
        for (const vivid of [false, true]) {
          const roles = buildScheme({ seed, dark, vivid });
          expect(Object.keys(roles).sort()).toEqual([...COLOR_ROLES].sort());
          expect(Object.values(roles).every(hex => /^#[0-9a-f]{6}$/.test(hex))).toBe(true);
          expect(new Set(code.map(key => roles[key])).size).toBe(code.length);
          const check = (ink: ColorRole, background: ColorRole, min = 4.5) => {
            const ratio = contrastRatio(rgb(roles[ink]), rgb(roles[background]));
            expect(ratio, `${seed} dark=${dark} vivid=${vivid} ${ink}/${background}`).toBeGreaterThanOrEqual(min);
          };
          for (const name of ['primary', 'secondary', 'tertiary', 'error'] as const) {
            check(`on-${name}`, name);
            check(`on-${name}-container`, `${name}-container`);
          }
          for (const name of ['ok', 'warn', 'error', 'info'] as const) check(name, `${name}-container`);
          for (const bg of ['surface', 'panel', 'dialog', 'field', 'dialog-field'] as const) {
            for (const name of [...code, 'primary', 'ink-faint', 'ok', 'warn', 'error', 'info'] as const) check(name, bg);
          }
          for (const bg of ['stage', 'stage-high'] as const) {
            check('stage-ink3', bg);
            check('tertiary', bg);
          }
          for (const bg of ['surface', 'surface-high', 'panel', 'dialog', 'stage'] as const) check('control-border', bg, 3);
          check('frame-sel-ink', 'frame-sel');
        }
      }
    }
  });
});
