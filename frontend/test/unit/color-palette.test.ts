import { afterEach, expect, it, vi } from 'vitest';
import { revision } from '../../src/protocol';
import { clearRecentColors, projectPalette, recentColors, rememberColor, stylePalette } from '../../src/editor/model/color-palette';
import { gradientFrom } from '../../src/editor/model/template-groups';
import { STYLE } from '../support/appearance';

afterEach(() => vi.unstubAllGlobals());

it('preserves sources, gradient stops and typed performer fallbacks', () => {
  const style = structuredClone(STYLE);
  style.unsung.fill = gradientFrom({ red: 0, green: 1, blue: 2, alpha: 127 });
  style.sung.fill = { kind: 'expression', expression: 'performer.color ?? #12345680' };
  expect(stylePalette(style)).toEqual(expect.arrayContaining([
    { name: '已唱填充 · 回退色', hex: '#12345680' },
    { name: '未唱填充 · 色标 1', hex: '#0001027f' },
  ]));
});

it('isolates revisions and sessions, ignores aborted data and caches only successful batches', async () => {
  const first = revision('1');
  const read = vi.fn(async () => ({ projectSessionId: 'a', projectRevision: first, colors: [
    { source: 'line', color: { red: 0, green: 1, blue: 2, alpha: 127 } },
    { source: 'token', color: { red: 0, green: 1, blue: 2, alpha: 128 } },
  ] }));
  const load = projectPalette('a', first, read);
  const abort = new AbortController();
  const pending = load(abort.signal);
  abort.abort();
  await expect(pending).rejects.toThrow();
  const { signal } = new AbortController();
  expect(await load(signal)).toEqual([{ name: 'line', hex: '#0001027f' }, { name: 'token', hex: '#00010280' }]);
  await load(signal);
  expect(read).toHaveBeenCalledTimes(2);
  await expect(projectPalette('b', first, read)(signal)).rejects.toThrow();
  await expect(projectPalette('a', revision('2'), read)(signal)).rejects.toThrow();
});

it('keeps 16 normalized colors with a fallback when storage is unavailable', () => {
  let raw = 'bad';
  vi.stubGlobal('localStorage', { getItem: () => raw, setItem: (_k: string, value: string) => { raw = value; } });
  expect(recentColors()).toEqual([]);
  for (let i = 0; i < 17; i++) rememberColor('#ffffff' + i.toString(16).padStart(2, '0'));
  expect(recentColors()).toHaveLength(16);
  expect(recentColors().at(-1)).toBe('#ffffff01');
  rememberColor('FFFFFF04');
  expect(recentColors()[0]).toBe('#ffffff04');
  vi.stubGlobal('localStorage', undefined);
  rememberColor('#fff');
  rememberColor('#ffffffff');
  expect(recentColors()).toEqual(['#ffffff']);
  clearRecentColors();
  expect(recentColors()).toEqual([]);
});
