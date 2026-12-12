import { expect, it } from 'vitest';
import { singingSegments, validSegments, languageFor } from '../../src/editor/phonetics/singing';
import { DEFAULT_TIMING_PREFERENCES as prefs } from '../../src/editor/phonetics/timing-preferences';

it.each(['きゃ/く','ファ/イ/ト','ス/ター','きょう','せ/ん/せい','ほ/ん/とう','おお/きい','か/わ/いい','き/っ/て','ほ/ん',
  'きょう/世/界/beautiful/（/Yeah/）', 'ｷｮｳ/ /DON’T/ /café/！/中/文','か/、/ぁ/ /き/。/ょ'])('原文字素和演唱边界 %s', pattern => {
  const expected = pattern.split('/');
  expect(singingSegments(expected.join(''), prefs)).toEqual(expected);
});

it('各类合并可单独关闭，语言覆盖按层级解析', () => {
  expect(singingSegments('きゃんきって', { ...prefs, singing: { ...prefs.singing, yoon: false, nasal: true, stop: true } })).toEqual(['き','ゃん','きっ','て']);
  expect(singingSegments('きょう', { ...prefs, groupKana: false })).toEqual(['き','ょ','う']);
  expect(validSegments('が', ['か','゙'])).toBe(false);
  expect(languageFor('世界', ['auto', 'zh','ja'])).toBe('zh');
  expect(languageFor('世界', [])).toBe('ja');
});
