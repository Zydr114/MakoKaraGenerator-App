import { it, expect } from 'vitest';
import { alignReading, indexReadings } from '../../src/editor/phonetics/reading';
import { singingDefaults } from '../../src/editor/phonetics/mora-splitter';
import { annotate, planReading } from '../../src/editor/phonetics/annotate';
import { AnalysisRun } from '../../src/editor/phonetics/singing';
import type { EditorSession } from '../../src/editor/session/editor-session';
import { revision } from '../../src/protocol';

it('只重切成功后可从新 ID 恢复，打轴中途修改后拒写', async () => {
  const line = { branchId:'b', id:'l', text:'今日', tokens:['今','日'].map(text => ({ text, id:text, lineId:'l' })), ruby:[] };
  const calls: unknown[] = [];
  const fake = { state:{ lines:[line], branchId:'b', linesRevision:revision('1') }, latestRevision:revision('1'), linesOf:() => [line],
    refresh() {}, applyEdits(edits: unknown[]) {
      calls.push(edits);
      if (calls.length === 1) line.tokens = [{ text:'今日', id:'new', lineId:'l' }];
      return { applied: calls.length === 1 ? 1 : 0 };
    } };
  const run = () => new AnalysisRun(fake as unknown as EditorSession, 'branch');
  const spans = [[{ surface:'今日', source:'kuromoji' as const, isKanji:true, rubySegments:['きょう'] }]];
  expect(await annotate(run(), spans)).toContain('仅重切 1');
  await annotate(run(), spans);
  expect(calls[2]).toMatchObject([{ type:'lyrics.setRubySegments', target:{ tokenId:'new' } }]);
  const stale = run();
  fake.latestRevision = revision('2');
  await expect(annotate(stale, spans)).rejects.toThrow('已变化');
  expect(calls).toHaveLength(3);
});

it('整词读音约束单字，支持连浊、迭代字与熟字训', () => {
  const index = indexReadings('界,名詞,,,,,,界,カイ\0物,名詞,,,,,,物,モノ\0語,名詞,,,,,,語,カタリ\0時,名詞,,,,,,時,トキ\0');
  const split = (surface: string, reading: string) => alignReading({ surface, rubySegments: [reading], source: 'kuromoji', isKanji: true }, index, { singing: singingDefaults });
  expect(split('世界','せかい').map(s => s.rubySegments)).toEqual([['せ'],['か','い']]);
  expect(split('物語','ものがたり').map(s => s.surface)).toEqual(['物','語']);
  expect(split('時々','ときどき').map(s => s.rubySegments)).toEqual([['と','き'],['ど','き']]);
  expect(split('今日','きょう')).toHaveLength(1);
  expect(split('大人','おとな')).toHaveLength(1);
});

it('重切只影响目标区间，保留英文手动切点和未标注的假名', () => {
  const tokens = ['mu','sic','きょう','今','日'].map((text,i) => ({ text, lineId:'l', id:String(i) }));
  const line = { branchId:'b', id:'l', text:'musicきょう今日', tokens, ruby:[] };
  const plan = planReading(line, [
    { surface:'musicきょう', source:'none', isKanji:false },
    { surface:'今日', source:'user-dict', isKanji:true, rubySegments:['きょ','う'] },
  ]);
  expect(plan?.tokenTexts).toEqual(['mu','sic','きょう','今日']);
  expect(plan?.rubyByTokenIndex.get(3)).toEqual(['きょ','う']);
});
