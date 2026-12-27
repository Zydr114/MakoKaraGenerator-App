import { describe, expect, it } from 'vitest';
import { COLOR_ROLES, type ColorRole } from '../../src/editor/theme/colors';
import { contrastRatio, type Rgb } from '../../src/editor/theme/rgb';
import { macosPalette } from '../../src/editor/theme/skins/macos/scheme';

const { defaultSeed, presets, buildScheme } = macosPalette;
const seeds = [...presets.map(([value]) => value), '#000000', '#ffffff', '#00ffff', '#ff00ff', '#808080'];

function color(hex: string): Rgb {
  const n = Number.parseInt(hex.slice(1), 16);
  return [n >> 16, (n >> 8) & 255, n & 255];
}

describe('macOS 皮肤', () => {
  it('系统蓝、预设、自定义和非法输入各自解析，窗口保持中性色', () => {
    expect(defaultSeed).toBe('#007AFF');
    expect(presets[0]?.[0]).toBe(defaultSeed);
    const get = (seed: string, vivid = false) => buildScheme({ seed, dark: false, vivid });
    const blue = get(defaultSeed);
    expect(get('invalid')).toEqual(blue);
    expect(get(' 007aff ')).toEqual(blue);
    expect(get('#e03f9d').primary).not.toBe(blue.primary);
    expect(get('#e03f9d').panel).toBe(blue.panel);
    expect(get(defaultSeed, true)['secondary-container']).not.toBe(blue['secondary-container']);
  });

  for (const dark of [false, true]) {
    for (const vivid of [false, true]) {
      it(`完整的角色、可读的文本与控件边界 dark=${dark} vivid=${vivid}`, () => {
        for (const seed of seeds) {
          const roles = buildScheme({ seed, dark, vivid });
          expect(Object.keys(roles).sort()).toEqual([...COLOR_ROLES].sort());
          for (const value of Object.values(roles)) expect(value).toMatch(/^#[0-9a-f]{6}$/);
          const verify = (fg: ColorRole, bg: ColorRole, min = 4.5) =>
            expect(contrastRatio(color(roles[fg]), color(roles[bg])), `${seed} ${fg}/${bg}`).toBeGreaterThanOrEqual(min);
          for (const role of ['primary', 'secondary', 'tertiary', 'error'] as const) {
            verify(`on-${role}`, role);
            verify(`on-${role}-container`, `${role}-container`);
          }
          for (const role of ['ok', 'warn', 'info', 'error'] as const) verify(role, `${role}-container`);
          verify('frame-sel-ink', 'frame-sel');
          verify('inverse-primary', 'inverse-surface');
          verify('stage-ink3', 'stage');
          verify('stage-ink3', 'stage-high');
          const syntax = COLOR_ROLES.filter(role => role.startsWith('code-'));
          expect(new Set(syntax.map(role => roles[role])).size).toBe(syntax.length);
          for (const surface of ['panel', 'surface', 'field', 'dialog', 'dialog-field', 'stage', 'surface-high'] as const) {
            verify('control-border', surface, 3);
            for (const ink of ['primary', 'ink-faint', 'ok', 'warn', 'info', 'on-surface-variant', ...syntax] as const) verify(ink, surface);
          }
        }
      });
    }
  }
});
