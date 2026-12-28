import { describe, expect, it } from 'vitest';
import { COLOR_ROLES, type ColorRole } from '../../src/editor/theme/colors';
import { workspaceLayout } from '../../src/editor/theme/layout';
import { contrastRatio, type Rgb } from '../../src/editor/theme/rgb';
import { skinLayout } from '../../src/editor/theme/skin';
import { synthPalette } from '../../src/editor/theme/skins/synth/scheme';

const { defaultSeed, presets, buildScheme } = synthPalette;
const seeds = [...presets.map(([value]) => value), '#000000', '#ffffff', '#00ffff', '#ff00ff', '#808080'];

function color(hex: string): Rgb {
  const n = Number.parseInt(hex.slice(1), 16);
  return [n >> 16, (n >> 8) & 255, n & 255];
}

describe('Synth 工业皮肤', () => {
  it('注册扩展播控、状态灯与效果机架，仅外观页常驻快捷控件', () => {
    const layout = skinLayout('synth');
    expect(layout).toMatchObject({ transport: 'expanded', previewIndicators: true, inspector: { parameterControls: 'rack' } });
    expect(workspaceLayout(layout, 'appearance')).toMatchObject({ dock: 'separate', quickPanel: 'persistent' });
    for (const page of ['lyrics', 'orchestration', 'library'] as const) {
      expect(workspaceLayout(layout, page).quickPanel).toBeFalsy();
    }
  });

  it('信号橙、预设、自定义和非法输入各自解析，机身面板保持哑光中性色', () => {
    expect(defaultSeed).toBe('#EA4E1B');
    expect(presets[0]?.[0]).toBe(defaultSeed);
    const get = (seed: string, vivid = false) => buildScheme({ seed, dark: false, vivid });
    const orange = get(defaultSeed);
    expect(get('invalid')).toEqual(orange);
    expect(get(' ea4e1b ')).toEqual(orange);
    expect(get('#2e7cf6').primary).not.toBe(orange.primary);
    expect(get('#2e7cf6').panel).toBe(orange.panel);
    expect(get(defaultSeed, true)['secondary-container']).not.toBe(orange['secondary-container']);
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
