import { expect, it } from 'vitest';
import { splitPronunciation, parseCmu } from '../../src/editor/phonetics/english';
import { singingSegments } from '../../src/editor/phonetics/singing';
import { DEFAULT_TIMING_PREFERENCES } from '../../src/editor/phonetics/timing-preferences';

it('从 CMUdict 发音回映原文，不在拼写不明处猜测切点', () => {
  const dict = parseCmu(`beautiful B Y UW1 T AH0 F AH0 L
music M Y UW1 Z IH0 K
don't D OW1 N T
yeah Y AE1
wrong AE0 IH0`);
  const split = (w: string) => splitPronunciation(w, dict);
  expect(split('ＭＵＳＩＣ')).toEqual(['ＭＵ','ＳＩＣ']);
  expect(split('Don’t')).toEqual(['Don’t']);
  expect(split('unknown')).toEqual(['unknown']);
  expect(split('wrong')).toEqual(['wrong']);
  const original = 'きょう世界Beautiful（Yeah）';
  const parts = singingSegments(original, DEFAULT_TIMING_PREFERENCES, [], split);
  expect(parts).toEqual(['きょ','う','世','界','Beau','ti','ful','（','Yeah','）']);
  expect(parts.join('')).toBe(original);
});
