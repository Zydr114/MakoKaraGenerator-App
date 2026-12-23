import { it, expect } from 'vitest';
import { alignReading, fallbackSingleKanjiReading, indexReadings } from '../../src/editor/phonetics/reading';
import { lookupStaticKanjiReadings } from '../../src/editor/phonetics/kanji-readings';
import { singingDefaults } from '../../src/editor/phonetics/mora-splitter';
import { annotate, annotateDetailed, planPreparedLine, planReading, planTimedLineRuby } from '../../src/editor/phonetics/annotate';
import { JapaneseFuriganaService, type FuriganaSpan } from '../../src/editor/phonetics/japanese-furigana';
import { DEFAULT_TIMING_PREFERENCES as prefs } from '../../src/editor/phonetics/timing-preferences';
import type { EditorLine } from '../../src/editor/model/lyrics';
import { RUBY_EDIT_BATCH_SIZE } from '../../src/editor/model/edit-batches';
import { AnalysisRun } from '../../src/editor/phonetics/singing';
import { EditorSession } from '../../src/editor/session/editor-session';
import { revision, type ProjectEditCommand } from '../../src/protocol';

function span(surface: string, ...rubySegments: string[]): FuriganaSpan {
  return rubySegments.length ? { surface, rubySegments, source: 'kuromoji', isKanji: true }
    : { surface, source: 'none', isKanji: false };
}

function makeLine(id: string, texts: string[], timed = false): EditorLine {
  return { id, branchId: 'b', text: texts.join(''), ruby: [], tokens: texts.map((text, i) => ({
    text, id: `${id}-${i}`, lineId: id, ...(timed && { startUs: i * 100, endUs: (i + 1) * 100 }),
  })) };
}

it.each([
  ['世界','せ/かい'], ['運命','うん/めい'], ['永遠','えい/えん'], ['希望','き/ぼう'], ['絶望','ぜつ/ぼう'],
  ['学校','がっ/こう'], ['失敗','しっ/ぱい'], ['笑顔','え/がお'], ['大切','たい/せつ'], ['東京','とう/きょう'],
  ['春風','はる/かぜ'], ['完璧','かん/ぺき'], ['青春','せい/しゅん'], ['記憶','き/おく'], ['奇跡','き/せき'],
  ['出発','しゅっ/ぱつ'], ['心配','しん/ぱい'], ['一本','いっ/ぽん'], ['日本','に/ほん'], ['日本','にっ/ぽん'],
  ['十本','じっ/ぽん'], ['十本','じゅっ/ぽん'],
])('静态音训与促音、半浊音对齐 %s %s', (surface, pattern) => {
  const readings = pattern.split('/');
  const parts = alignReading(span(surface, readings.join('')), {}, {}, lookupStaticKanjiReadings);
  expect(parts.map(s => s.surface)).toEqual([...surface]);
  expect(parts.map(s => s.rubySegments?.join(''))).toEqual(readings);
});

it.each([['今日','きょう'], ['大人','おとな'], ['二人','ふたり'], ['昨日','きのう'], ['明日','あした'],
  ['時計','とけい'], ['眼鏡','めがね'], ['田舎','いなか'], ['紅葉','もみじ'], ['学運','がっうん']])('保留熟字训或不成立的促音 %s', (surface, reading) => {
  expect(alignReading(span(surface, reading), {}, {}, lookupStaticKanjiReadings).map(s => s.surface)).toEqual([surface]);
});

it('只保留歧义中段，单字回退优先使用唯一词典音', () => {
  expect(indexReadings('')).toEqual({});
  expect(alignReading(span('世甲乙界','せあいうかい'), { 甲: ['あ','あい'], 乙: ['いう','う'] }, {}, lookupStaticKanjiReadings).map(s => s.surface)).toEqual(['世','甲乙','界']);
  expect(fallbackSingleKanjiReading('鬱', { 鬱: ['うつ'] }, lookupStaticKanjiReadings)).toBe('うつ');
  expect(fallbackSingleKanjiReading('凛', {}, lookupStaticKanjiReadings)).toBe('りん');
  for (const ch of ['鬱','悲','唱','凛凛','あ']) expect(fallbackSingleKanjiReading(ch, {}, lookupStaticKanjiReadings)).toBeUndefined();
});

it('混合表记可注音，准备阶段按词界切假名和英文并保留完整读音区间', () => {
  const row = [span('一','いっ'),span('ヶ月','か','げ','つ'),span('〆切','しめ','きり'),span('１月','いち','がつ')];
  const line = makeLine('l', [...'一ヶ月〆切１月']);
  expect(planReading(line,row)?.rubyByTokenIndex.size).toBe(4);
  expect(planPreparedLine(line,row,prefs)?.tokenTexts).toEqual(['一','ヶ月','〆切','１月']);
  const plain = makeLine('p',['ているmusic']);
  expect(planPreparedLine(plain,[span(plain.text)],{ ...prefs, singing: { ...singingDefaults, long: true } },
    () => ['mu','sic'], ['て','いる','music'])).toEqual({ tokenTexts: ['て','い','る','mu','sic'], rubyByTokenIndex: new Map() });
});

it('纯假名准备只写重切，按读回结果统计', async () => {
  const lines = [makeLine('l', ['ている'])];
  const rev = revision('1');
  const session = { state: { lines, branchId: 'b', linesRevision: rev }, latestRevision: rev, linesOf: () => lines,
    refresh() {}, applyEdits(edits: ProjectEditCommand[]) {
      const edit = edits[0];
      if (edit?.type !== 'lyrics.resplitLine') throw new Error('Unexpected prepare command');
      lines[0] = makeLine('l', edit.segments);
      return { applied: 1 };
    } };
  const run = new AnalysisRun(session as unknown as EditorSession, 'branch');
  const report = await annotateDetailed(run, [[span('ている')]], { prepare: {
    prefs: { ...prefs, singing: { ...singingDefaults, long: true } }, morphemeSurfaces: [['て','いる']],
  } });
  expect(lines[0]!.tokens.map(t => t.text)).toEqual(['て','い','る']);
  expect(report).toMatchObject({ resplitOnly: 1, summary: '仅重切 1 行', unannotatedSpots: [] });
});

it('已计时词元仅接受完整连续的注音，不重切也不跨空隙', () => {
  const line = makeLine('l',['𠮷','世界','今','日','夢の'],true);
  const row = [span('𠮷'),span('世','せ'),span('界','か','い'),span('今日','きょう'),span('夢','ゆ','め'),span('の')];
  const before = structuredClone(line);
  expect(planTimedLineRuby(line,row)).toEqual([{ type:'lyrics.setRubySegments', target:{ branchId:'b',lineId:'l',tokenId:'l-1' }, segments:['せ','か','い'] }]);
  expect(line).toEqual(before);
  expect(planTimedLineRuby(line,row.slice(1))).toEqual([]);
});

it('真实 applyEdits 将合并注音分批为 80、80、1，读回计时行及未注音位置', async () => {
  const line = makeLine('l', [...Array<string>(160).fill('世'),'悲','爱']);
  const timed = makeLine('t',['世界','今','日'],true);
  const lines = [line,timed];
  const sizes: number[] = [];
  const rev = revision('1');
  const session = { state: { lines, branchId:'b', linesRevision:rev }, latestRevision:rev, linesOf:() => lines,
    refresh() {}, applyEdits: EditorSession.prototype.applyEdits,
    command({ edits }: { edits: ProjectEditCommand[] }) {
      sizes.push(edits.length);
      for (const edit of edits) {
        if (edit.type !== 'lyrics.setRubySegments') throw new Error(edit.type);
        const { lineId, tokenId } = edit.target;
        lines.find(l => l.id === lineId)!.ruby.push({ id: tokenId, baseTokenId: tokenId, text: edit.segments.join(''),
          relativeScale: 0.5, gapPx: 0, alignment: 'center', segments: edit.segments.map((text,i) => ({ id: String(i), text, time: {}, timingStatus: 'missing' })) });
      }
      return { previousRevision: rev, projectRevision: rev };
    } };
  const run = new AnalysisRun(session as unknown as EditorSession,'branch');
  const row = [span('世','せ'),span('界','か','い'),span('今日','きょう')];
  const report = await annotateDetailed(run, [[...Array<FuriganaSpan>(160).fill(span('世','せ')),span('悲'),span('爱')]], { timedSpans:[row] });
  expect(RUBY_EDIT_BATCH_SIZE).toBe(80);
  expect(sizes).toEqual([80,80,1]);
  expect(planTimedLineRuby(timed,row)).toEqual([]);
  expect(report).toMatchObject({ completed:1, timedAnnotated:1, skipped:0, summary:'完成 1 行，已计时补注 1 行', unannotatedSpots:[
    { surface:'悲', reason:'oov', lineIndex:0, tokenId:'l-160' }, { surface:'爱', reason:'simplified' },
    { surface:'今日', reason:'timed-mismatch', lineIndex:1, tokenId:'t-1' },
  ] });
});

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
  const split = (surface: string, reading: string) => alignReading({ surface, rubySegments: [reading], source: 'kuromoji', isKanji: true }, index, { singing: singingDefaults }, lookupStaticKanjiReadings);
  expect(split('世界','せかい').map(s => s.rubySegments)).toEqual([['せ'],['か','い']]);
  expect(split('物語','ものがたり').map(s => s.surface)).toEqual(['物','語']);
  expect(split('時々','ときどき').map(s => s.rubySegments)).toEqual([['と','き'],['ど','き']]);
  expect(split('今日','きょう')).toHaveLength(1);
  expect(split('大人','おとな')).toHaveLength(1);
});

it('异步日语注音服务按需动态加载静态汉字读音表并产生一致的对齐与单字回退', async () => {
  const service = new JapaneseFuriganaService();
  // 注入模拟分词请求，验证 analyzeLinesDetailed 动态导入 kanji-readings.ts 后执行单字对齐与回退。
  (service as unknown as { request: (payload: { type: string; texts?: string[] }) => Promise<unknown> }).request = async () => ({
    id: 1,
    ok: true,
    tokensList: [
      [
        { surface_form: '世界', reading: 'セカイ' },
        { surface_form: '凛', reading: '*' },
      ],
    ],
    readings: {},
  });
  const [analysis] = await service.analyzeLinesDetailed(['世界凛']);
  expect(analysis?.spans.map((s) => [s.surface, s.rubySegments?.join(''), s.source])).toEqual([
    ['世', 'せ', 'kuromoji'],
    ['界', 'かい', 'kuromoji'],
    ['凛', 'りん', 'kanji-fallback'],
  ]);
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

it('混合行「我爱你，君の声」还原后中文不进入未注音列表，待确认语言单独统计，保留日语真实缺读音', async () => {
  const mixed = makeLine('m', ['我', '爱', '你', '，', '君', 'の', '悲']);
  const ambig = makeLine('a', ['世', '界']);
  const lines = [mixed, ambig];
  const rev = revision('1');
  const session = {
    state: { lines, branchId: 'b', linesRevision: rev },
    latestRevision: rev,
    linesOf: () => lines,
    refresh() {},
    applyEdits(edits: ProjectEditCommand[]) {
      for (const edit of edits) {
        if (edit.type === 'lyrics.resplitLine') {
          const idx = lines.findIndex((l) => l.id === edit.target.lineId);
          if (idx >= 0) lines[idx] = makeLine(edit.target.lineId, edit.segments);
        } else if (edit.type === 'lyrics.setRubySegments') {
          const target = lines.find((l) => l.id === edit.target.lineId)!;
          target.ruby.push({
            id: edit.target.tokenId,
            baseTokenId: edit.target.tokenId,
            text: edit.segments.join(''),
            relativeScale: 0.5,
            gapPx: 0,
            alignment: 'center',
            segments: edit.segments.map((text, i) => ({
              id: String(i),
              text,
              time: {},
              timingStatus: 'missing',
            })),
          });
        }
      }
      return { applied: edits.length };
    },
  };
  const run = new AnalysisRun(session as unknown as EditorSession, 'branch');
  const report = await annotateDetailed(run, [
    [
      { surface: '我爱你', source: 'none', isKanji: true, intentionallySkipped: true, skipReason: '中文片段' },
      { surface: '，', source: 'none', isKanji: false },
      { surface: '君', source: 'kuromoji', isKanji: true, rubySegments: ['き', 'み'] },
      { surface: 'の', source: 'none', isKanji: false },
      { surface: '悲', source: 'none', isKanji: true },
    ],
    [
      { surface: '世界', source: 'none', isKanji: true, ambiguousLanguage: true, skipReason: '待确认语言' },
    ],
  ]);

  // 中文「我爱你」绝不计入未注音；日语真实 OOV「悲」仍在未注音；待确认「世界」单独统计。
  expect(report.unannotatedSpots).toEqual([
    { lineId: 'm', lineIndex: 0, tokenId: 'm-6', surface: '悲', reason: 'oov' },
  ]);
  expect(report.ambiguousSpots).toEqual([
    { lineId: 'a', lineIndex: 1, surface: '世界', reason: '待确认语言' },
  ]);
  expect(report.summary).toContain('待确认语言 1 处');
});
