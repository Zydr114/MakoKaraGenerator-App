import { expect, it } from 'vitest';
import { lineCoverage, lineTimingStatus, statusCounts, timingGuide } from '../../src/editor/lyrics/timing-guide';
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
it('未打的整句与缺一拍区分开，只有真实的零点才定位到开头', () => {
  const ready = { ...line('a', '云', 1), startUs: 200, endUs: 500 };
  const next = line('b', '星亮了');
  expect(timingGuide([ready, next])).toMatchObject({
    kind: 'gap', number: 2, wholeLine: true, gap: { label: '星', nearUs: undefined },
  });
  expect(timingGuide([ready, { ...next, startUs: 0 }])).toMatchObject({
    kind: 'gap', wholeLine: true, gap: { nearUs: 0 },
  });
  expect(timingGuide([ready, line('b', '星亮了', 1)])).toMatchObject({
    kind: 'gap', wholeLine: false, gap: { label: '亮', nearUs: 80 },
  });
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

it('已修改的行只在字时间齐全且收尾后计完成，撤回补打、待收尾与静态翻译各自显示', () => {
  const ready: EditorLine = { ...line('a', '星亮！ ', 2), status: 'edited', startUs: 0, endUs: 200 };
  const partial: EditorLine = { ...line('b', '云走了', 1), status: 'edited', startUs: 0, endUs: 100 };
  const imported: EditorLine = { ...ready, id: 'c', status: 'imported' };
  const missing: EditorLine = { ...line('d', '雨'), status: 'missing' };
  const words = { needsWordTimes: true };
  const all = [ready, partial, imported, missing];
  expect(lineTimingStatus(partial, words)).toBe('incomplete');
  expect(lineTimingStatus(ready, { ...words, openId: 'a' })).toBe('open');
  expect(lineTimingStatus(ready, { ...words, openId: 'a', atLineEnd: true })).toBe('ending');
  expect(lineTimingStatus(ready, { ...words, openId: 'a', recoveringId: 'a' })).toBe('recovering');
  expect(statusCounts(all, { ...words, openId: 'a', recoveringId: 'b' })).toMatchObject({
    complete: 1, imported: 1, missing: 1, open: 1, recovering: 1, incomplete: 0,
  });
  expect(statusCounts(all, words)).toMatchObject({ complete: 2, imported: 1, missing: 1, incomplete: 1, open: 0 });
  expect(lineTimingStatus({ ...ready, status: 'invalid' }, { ...words, openId: 'a' })).toBe('invalid');
  expect(lineTimingStatus({ ...partial, tokens: line('b', '译文').tokens }, { needsWordTimes: false })).toBe('edited');
  expect(lineTimingStatus({ ...missing, primaryLineId: 'a' }, { needsWordTimes: false, followsPrimary: true })).toBe('following');
  expect(lineTimingStatus({ ...imported, endUs: 0 }, words)).toBe('incomplete');
  expect(lineTimingStatus({ ...imported, tokens: partial.tokens }, words)).toBe('incomplete');
  const mixed = { ...imported, tokens: imported.tokens.map((t, i) => i ? t : { ...t, status: 'edited' as const }) };
  expect(lineTimingStatus(mixed, words)).toBe('edited');
  expect(statusCounts([mixed], words)).toMatchObject({ complete: 1, imported: 0, estimated: 0 });
  expect(lineTimingStatus(mixed, { needsWordTimes: false })).toBe('importedReady');
});
