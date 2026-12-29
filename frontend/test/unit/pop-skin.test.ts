import { describe, expect, it } from 'vitest';
import { COLOR_ROLES, type ColorRole } from '../../src/editor/theme/colors';
import { contrastRatio, rgb } from '../../src/editor/theme/rgb';
import { SKINS } from '../../src/editor/theme/skin';
import { buildTimelinePalette } from '../../src/editor/theme/timeline';

const { buildScheme, defaultSeed, presets } = SKINS.pop.palette;

describe('Mako POP', () => {
  it('自选颜色只改主色系，紫色选区和粉色舞台保持独立', () => {
    const scheme = (seed: string) => buildScheme({ seed, dark: false, vivid: false });
    const blue = scheme(defaultSeed);
    expect(scheme('invalid')).toEqual(blue);
    const mint = scheme('#26c99f');
    expect(mint.primary).not.toBe(blue.primary);
    expect(mint.secondary).toBe(blue.secondary);
    expect(mint.tertiary).toBe(blue.tertiary);
  });

  it.each([false, true])('波形播放头与频谱分别选色 dark=%s', dark => {
    const scheme = buildScheme({ seed: defaultSeed, dark, vivid: true });
    const read = (name: string) => name === '--stage-rgb' || name === '--stage-high-rgb'
      ? rgb(scheme.stage).join(',') : '';
    const wave = buildTimelinePalette(read, { skin: 'pop', spectrogramBackdrop: false });
    const spec = buildTimelinePalette(read, { skin: 'pop', spectrogramBackdrop: true });
    expect(wave.playhead).toBe(dark ? '#ffe347' : '#d90869');
    expect(wave.waveRms).not.toBe(wave.waveRmsPlayed);
    expect(spec.playhead).toBe(buildTimelinePalette(read, { spectrogramBackdrop: true }).playhead);
  });

  for (const dark of [false, true]) {
    it(`预设和极端种子在两种强度下保持可读 dark=${dark}`, () => {
      for (const seed of [...presets.map(([value]) => value), '#000000', '#ffffff', '#ffff00', '#808080']) {
        const schemes = [false, true].map(vivid => buildScheme({ seed, dark, vivid }));
        expect(schemes[0]!['primary-container']).not.toBe(schemes[1]!['primary-container']);
        for (const roles of schemes) {
          expect(Object.keys(roles).sort()).toEqual([...COLOR_ROLES].sort());
          const verify = (fg: ColorRole, bg: ColorRole, min = 4.5) =>
            expect(contrastRatio(rgb(roles[fg]), rgb(roles[bg])), `${seed} ${fg}/${bg}`).toBeGreaterThanOrEqual(min);
          for (const role of ['primary', 'secondary', 'tertiary', 'error'] as const) {
            verify(`on-${role}`, role);
            verify(`on-${role}-container`, `${role}-container`);
          }
          for (const role of ['ok', 'warn', 'info', 'error'] as const) verify(role, `${role}-container`);
          verify('frame-sel-ink', 'frame-sel');
          verify('inverse-primary', 'inverse-surface');
          for (const surface of ['panel', 'surface', 'field', 'dialog', 'dialog-field', 'stage', 'stage-high', 'surface-high'] as const) {
            verify('control-border', surface, 3);
            for (const ink of ['primary', 'secondary', 'tertiary', 'ink-faint', 'on-surface', 'on-surface-variant',
              ...COLOR_ROLES.filter(role => role.startsWith('code-'))] as const) verify(ink, surface);
          }
        }
      }
    });
  }
});
