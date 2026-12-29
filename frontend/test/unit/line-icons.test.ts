import { describe, expect, it } from 'vitest';
import { ICON_NAMES } from '../../src/editor/theme/icons';
import { adobeIcons } from '../../src/editor/theme/skins/adobe/icons';
import { fluentIcons } from '../../src/editor/theme/skins/fluent/icons';
import { macosIcons } from '../../src/editor/theme/skins/macos/icons';
import { synthIcons } from '../../src/editor/theme/skins/synth/icons';
import { popIcons } from '../../src/editor/theme/skins/pop/icons';

const sets = { fluent: fluentIcons, adobe: adobeIcons, macos: macosIcons, synth: synthIcons, pop: popIcons };

describe('编辑器线条图标', () => {
  it.each(Object.entries(sets))('%s 为所有普通态和实心选中态提供 24 × 24 图形', (_, icons) => {
    expect(icons.viewBox).toBe('0 0 24 24');
    expect(icons.line).toMatchObject({ fill: 'none', stroke: 'currentColor' });
    expect(Object.keys(icons.paths).sort()).toEqual([...ICON_NAMES].sort());
    for (const name of ICON_NAMES) {
      const path = icons.paths[name]!;
      expect(path, name).toMatch(/^M[\d\s.,+MmaAcChHlLqQsStTvVZz-]+$/);
      if (name.endsWith('-fill')) expect(path, name).toMatch(/Z$/);
    }
  });

  it('各套风格分别定义笔画与主要导航图形', () => {
    expect(macosIcons.line!.strokeWidth).toBeLessThan(fluentIcons.line!.strokeWidth);
    expect(adobeIcons.line!.strokeLinejoin).toBe('miter');
    expect(synthIcons.line!.strokeLinecap).toBe('square');
    for (const name of ['lyrics', 'lyrics-fill', 'dashboard', 'dashboard-fill', 'style', 'style-fill'] as const) {
      expect(new Set(Object.values(sets).map(icons => icons.paths[name])).size, name).toBe(Object.keys(sets).length);
    }
  });
});
