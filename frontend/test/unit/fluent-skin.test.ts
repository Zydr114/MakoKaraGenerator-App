import { describe, expect, it } from 'vitest';
import { COLOR_ROLES, type ColorRole } from '../../src/editor/theme/colors';
import { contrastRatio, type Rgb } from '../../src/editor/theme/rgb';
import { fluentPalette } from '../../src/editor/theme/skins/fluent/scheme';

const { buildScheme, defaultSeed, presets } = fluentPalette;
const seeds = [...presets.map(([hex]) => hex), '#010305', '#ff0088', '#ffff00', '#000000', '#ffffff'];

function rgb(hex: string): Rgb {
  const value = Number.parseInt(hex.slice(1), 16);
  return [value >> 16, (value >> 8) & 255, value & 255];
}

describe('Fluent UI', () => {
  it('默认微软蓝在深色背景上使用亮色阶，非预设种子色也能单独调色', () => {
    expect(defaultSeed).toBe('#0078D4');
    expect(presets[0]?.[0]).toBe(defaultSeed);
    for (const dark of [false, true]) {
      const defaults = buildScheme({ seed: defaultSeed, dark, vivid: false });
      expect(defaults.primary).toBe(dark ? '#60cdff' : '#0078d4');
      expect(buildScheme({ seed: ' 0078d4 ', dark, vivid: false })).toEqual(defaults);
      expect(buildScheme({ seed: 'invalid', dark, vivid: false })).toEqual(defaults);
      const custom = buildScheme({ seed: '#a345cd', dark, vivid: false });
      const vivid = buildScheme({ seed: '#a345cd', dark, vivid: true });
      expect(custom.primary).not.toBe(defaults.primary);
      expect(custom['secondary-container']).not.toBe(vivid['secondary-container']);
      expect(custom.panel).toBe(defaults.panel);
      expect(vivid.desk).toBe(defaults.desk);
      expect(vivid['frame-sel']).toBe(buildScheme({ seed: '#a345cd', dark: !dark, vivid: true })['frame-sel']);
    }
  });

  it.each(seeds)('%s 的明暗和强调强度组合均覆盖全部角色并保留文本、描边对比度', (seed) => {
    for (const dark of [false, true]) {
      for (const vivid of [false, true]) {
        const colors = buildScheme({ seed, dark, vivid });
        const check = (a: ColorRole, b: ColorRole, minimum = 4.5) => {
          expect(contrastRatio(rgb(colors[a]), rgb(colors[b])), `${a}/${b}, dark=${dark}, vivid=${vivid}`).toBeGreaterThanOrEqual(minimum);
        };
        for (const role of COLOR_ROLES) {
          expect(colors[role]).toMatch(/^#[0-9a-f]{6}$/);
          if (role.startsWith('code-') || role === 'ink-faint') {
            for (const bg of ['surface', 'field', 'panel', 'dialog', 'dialog-field'] as const) check(role, bg);
          }
        }
        for (const role of ['primary', 'secondary', 'tertiary', 'error'] as const) {
          check(role, `on-${role}`);
          check(`${role}-container`, `on-${role}-container`);
        }
        for (const role of ['ok', 'info', 'warn', 'error'] as const) {
          check(role, `${role}-container`);
          check(role, 'field');
        }
        for (const bg of ['panel', 'surface', 'surface-high', 'dialog', 'stage'] as const) check('control-border', bg, 3);
        check('primary', 'panel');
        check('secondary', 'desk');
        check('tertiary', 'stage');
        check('stage-ink3', 'stage');
        check('stage-ink3', 'stage-high');
        check('frame-sel', 'frame-sel-ink');
      }
    }
  });
});
