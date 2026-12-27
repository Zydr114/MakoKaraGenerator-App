import { describe, expect, it } from 'vitest';
import { md3Palette } from '../../src/editor/theme/skins/md3/scheme';
import { contrastRatio, mixRgb, parseRgbTriplet, rgbCss, type Rgb } from '../../src/editor/theme/rgb';
import { buildTimelinePalette } from '../../src/editor/theme/timeline';

function schemeVars(seed: string, dark: boolean, vivid = false): (name: string) => string {
  const roles = md3Palette.buildScheme({ seed, dark, vivid });
  const map = new Map<string, string>();
  map.set('--font', 'Roboto, sans-serif');
  for (const [role, hex] of Object.entries(roles)) {
    const n = Number.parseInt(hex.slice(1), 16);
    map.set(`--${role}`, hex);
    map.set(`--${role}-rgb`, `${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}`);
  }
  return (name) => map.get(name) ?? '';
}

function parseColorRgba(css: string): Rgb {
  const m = /rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/.exec(css);
  if (!m) throw new Error(`Invalid rgb(a) color: ${css}`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

describe('M3 强类型时间轴调色板', () => {
  it('parseRgbTriplet 与 mixRgb 严格产出有效 Rgb 元组，绝不退化为死灰', () => {
    expect(parseRgbTriplet('10, 20, 30')).toEqual([10, 20, 30]);
    expect(parseRgbTriplet('bad', [1, 2, 3])).toEqual([1, 2, 3]);
    expect(mixRgb([100, 200, 50], [0, 100, 150], 0.5)).toEqual([50, 150, 100]);
    expect(rgbCss([10, 20, 30], 0.5)).toBe('rgba(10, 20, 30, 0.500)');
  });

  it.each([
    ['#019BFE', false],
    ['#019BFE', true],
    ['#E91E63', false],
    ['#E91E63', true],
    ['#2E7D32', false],
    ['#2E7D32', true],
  ])('种子色 %s (dark=%s) 在普通与频谱底色下均保持有效 M3 色彩与高文字对比度', (seed, dark) => {
    const normal = buildTimelinePalette(schemeVars(seed, dark), { spectrogramBackdrop: false });
    expect(normal.isDarkSurface).toBe(dark);
    expect(normal.fonts.line.css).toBe('500 11.5px Roboto, sans-serif');

    // 非死灰：表面与选中胶囊不等于 [128,128,128]
    const surfaceRgb = parseColorRgba(normal.surface);
    const selectedBg = parseColorRgba(normal.tokenCapsuleSelectedFill);
    const selectedText = parseColorRgba(normal.tokenCapsuleSelectedText);
    expect(surfaceRgb).not.toEqual([128, 128, 128]);
    expect(selectedBg).not.toEqual([128, 128, 128]);
    expect(contrastRatio(selectedBg, selectedText)).toBeGreaterThanOrEqual(3.0);

    // 频谱深色模式下胶囊自动切换暗底亮字，确保 >= 7:1 极高可读性
    const spec = buildTimelinePalette(schemeVars(seed, dark), { spectrogramBackdrop: true });
    const specCapsuleBg = parseColorRgba(spec.tokenCapsuleFill);
    const specCapsuleText = parseColorRgba(spec.tokenCapsuleText);
    expect(contrastRatio(specCapsuleBg, specCapsuleText)).toBeGreaterThanOrEqual(7.0);

    // 频谱叠加波形、人声波形与 F0 音高线对其深色护边外晕保持极高局部边缘对比度
    const halo = parseColorRgba(spec.waveOverlayHalo);
    expect(contrastRatio(halo, parseColorRgba(spec.waveOverlayStroke))).toBeGreaterThanOrEqual(12.0);
    expect(contrastRatio(halo, parseColorRgba(spec.waveOverlayVocalStroke))).toBeGreaterThanOrEqual(12.0);
    expect(contrastRatio(parseColorRgba(spec.pitchGlow), parseColorRgba(spec.pitchStroke))).toBeGreaterThanOrEqual(12.0);

    // 亮色/暗色 + 频谱模式下，多分支参考轨与片段轨仍保持当前 M3 表面与高对比度文字，绝不出现黑底或白底白字
    const branchBg = parseColorRgba(spec.trackSurface);
    const branchPill = parseColorRgba(spec.branchLineFill);
    const branchText = parseColorRgba(spec.trackText);
    const branchRubyBg = parseColorRgba(spec.branchRubyFill);
    const branchRubyText = parseColorRgba(spec.branchRubyText);
    expect(branchBg).toEqual(surfaceRgb);
    expect(contrastRatio(branchPill, branchText)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(branchRubyBg, branchRubyText)).toBeGreaterThanOrEqual(4.5);
  });
});
