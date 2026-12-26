import { expect, it } from 'vitest';
import { lineCoverage, timingGuide } from '../../src/editor/lyrics/timing-guide';
import type { EditorLine } from '../../src/editor/model/lyrics';
import { toMicros } from '../../src/editor/model/time';

function line(id: string, text: string, count = 0): EditorLine {
  return { id, branchId: 'primary', text, ruby: [],
    tokens: Array.from(text, (t, index) => ({ text: t, lineId: id, id: id + index,
      ...(index < count && { startUs: 100 * index, endUs: 100 * index + 80 }) })) };
}
it('按会话数据区分空、纯文字、只有句首的普通 LRC、部分已打与完整逐字', () => {
  const untimed = line('a', '天亮了');
  expect(timingGuide([]).kind).toBe('empty');
  expect(timingGuide([line('b', '   ！')]).kind).toBe('empty');
  expect(timingGuide([untimed])).toMatchObject({ kind: 'plain', first: { tokenId: 'a0' } });
  expect(timingGuide([{ ...untimed, startUs: 0 }]).kind).toBe('lineTimes');
  const ready = { ...line('c', '星光落！', 3), startUs: 0, endUs: 300 };
  expect(timingGuide([ready])).toMatchObject({ kind: 'ready', previewUs: 140 });
  expect(timingGuide([ready, line('d', '，白云', 2)])).toMatchObject({
    kind: 'gap', number: 2, gap: { selection: { lineId: 'd', tokenId: 'd2' }, label: '云', nearUs: 180 },
  });
  expect(timingGuide([untimed, ready])).toMatchObject({ kind: 'gap', number: 1, gap: { label: '天' } });
  expect(timingGuide([{ ...ready, endUs: 0 }]).kind).toBe('lineRange');
  expect(lineCoverage(ready)).toBe(lineCoverage(ready));
});
it('单边端点、无效范围不能当作完整时间，缺失的正文或多拍读音定位到实际拍', () => {
  const first = line('a', '光');
  expect(timingGuide([{ ...first, tokens: [{ ...first.tokens[0]!, startUs: 30 }] }])).toMatchObject({ kind: 'gap', gap: { label: '光' } });
  const withRuby: EditorLine = { ...line('a', '光', 1), startUs: 0, endUs: 100, ruby: [
    { id: 'r', baseTokenId: 'a0', text: 'ひかり', alignment: 'center', relativeScale: .5, gapPx: 2,
      segments: ['ひ', 'か', 'り'].map((text, i) => ({ id: String(i), text, time: i ? {} :
        { startUs: toMicros(0), endUs: toMicros(20) }, timingStatus: i ? 'missing' : 'edited' })) },
  ] };
  expect(timingGuide([withRuby])).toMatchObject({ kind: 'gap', gap: { selection: { segmentId: '1' }, label: 'か', nearUs: 20 } });
  const untimedRuby = { ...withRuby.ruby[0]!, segments: withRuby.ruby[0]!.segments.map(seg => ({ ...seg, time: {} })) };
  expect(timingGuide([{ ...withRuby, ruby: [untimedRuby] }]).kind).toBe('ready');
});
