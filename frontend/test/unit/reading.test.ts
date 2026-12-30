import { it, expect } from 'vitest';
import { alignReading, fallbackSingleKanjiReading, indexReadings } from '../../src/editor/phonetics/reading';
import { lookupStaticKanjiReadings } from '../../src/editor/phonetics/kanji-readings';
import { singingDefaults } from '../../src/editor/phonetics/mora-splitter';
import { annotate, annotateDetailed, planPreparedLine, planReading, planTimedLineRuby } from '../../src/editor/phonetics/annotate';
import {
  extractNextJapaneseContext,
  JapaneseFuriganaService,
  resolveMorphemeReadings,
  splitJapanesePauseClauses,
  type FuriganaSpan,
} from '../../src/editor/phonetics/japanese-furigana';
import { tokenizeWithLatticeReanalysis, type KuromojiTokenizer } from '../../src/editor/phonetics/kuromoji-reanalysis';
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
  ['十本','じっ/ぽん'], ['十本','じゅっ/ぽん'], ['分間','ぷん/かん'],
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

it('旧字体只在查词副本中转换，按原字匹配用户词典，保留分词及已计时单字的 UTF-16 边界', async () => {
  const service = new JapaneseFuriganaService();
  Object.assign(service, {
    async request({ texts }: { texts: string[] }) {
      expect(texts).toEqual(['🎤学校', '嗤う']);
      return {
        tokensList: [
          [{ surface_form: '🎤' }, { surface_form: '学校', reading: 'ガッコウ' }],
          [{ surface_form: '嗤う', reading: 'ワラウ' }],
        ],
      };
    },
  });
  const text = '🎤學校燈嗤う';
  const [analysis] = await service.analyzeLinesDetailed([text], {
    userDictionary: [{ surface: '燈', segments: ['ひ'] }, { surface: '学', segments: ['まなぶ'] }],
  });
  expect(analysis?.morphemeSurfaces).toEqual(['🎤', '學校', '燈', '嗤う']);
  expect(analysis?.morphemes?.map((m) => m.surface_form)).toEqual(analysis?.morphemeSurfaces);
  expect(analysis?.spans.map((s) => s.surface).join('')).toBe(text);
  expect(analysis?.spans.find((s) => s.surface === '燈')?.source).toBe('user-dict');
  expect(planTimedLineRuby(makeLine('old', [...text], true), analysis!.spans)
    .map((e) => [e.target.tokenId, e.segments.join('')])).toEqual([
      ['old-1', 'がっ'], ['old-2', 'こう'], ['old-3', 'ひ'], ['old-4', 'わら'],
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

it('日语停顿切分保留可逆坐标，排除遮盖空格、英文连字符与片假名长音符', () => {
  expect(splitJapanesePauseClauses('　君の声').map((c) => [c.text, c.isPause])).toEqual([
    ['　', true],
    ['君の声', false],
  ]);
  expect(splitJapanesePauseClauses('―君の声').map((c) => [c.text, c.isPause])).toEqual([
    ['―', true],
    ['君の声', false],
  ]);
  expect(splitJapanesePauseClauses('愛してる  君を').map((c) => [c.text, c.isPause])).toEqual([
    ['愛してる', false],
    ['  ', true],
    ['君を', false],
  ]);
  // 排除语言遮盖生成的空格区间 [0, 3)
  expect(splitJapanesePauseClauses('   君の声', [{ start: 0, end: 3 }]).map((c) => [c.text, c.isPause])).toEqual([
    ['   君の声', false],
  ]);
  // 排除英文连字符 '-' 与片假名长音符 'ー'
  expect(splitJapanesePauseClauses('rock-n-roll スター').map((c) => [c.text, c.isPause])).toEqual([
    ['rock-n-roll スター', false],
  ]);
});

it('词形与上下文读音纠正：时间后「君」、人数「一人/二人」及反例保持，孤立「々」不猜读', () => {
  // 时间表达后的「君」：今君が、いつか君と、あの日君は -> キミ（并保留双候选）
  const imaKimi = resolveMorphemeReadings([
    { surface_form: '今', reading: 'イマ', pos: '名詞' },
    { surface_form: '君', reading: 'クン', pos: '名詞' },
    { surface_form: 'が', reading: 'ガ', pos: '助詞' },
  ]);
  expect(imaKimi[1]?.reading).toBe('キミ');
  expect(imaKimi[1]?.candidates).toEqual(['キミ', 'クン']);

  const itsukaKimi = resolveMorphemeReadings([
    { surface_form: 'いつか', reading: 'イツカ', pos: '名詞' },
    { surface_form: '君', reading: 'クン', pos: '名詞' },
    { surface_form: 'と', reading: 'ト', pos: '助詞' },
  ]);
  expect(itsukaKimi[1]?.reading).toBe('キミ');

  const anoHiKimi = resolveMorphemeReadings([
    { surface_form: 'あの', reading: 'アノ', pos: '連体詞' },
    { surface_form: '日', reading: 'ヒ', pos: '名詞' },
    { surface_form: '君', reading: 'クン', pos: '名詞' },
    { surface_form: 'は', reading: 'ハ', pos: '助詞' },
  ]);
  expect(anoHiKimi[2]?.reading).toBe('キミ');

  // 人名与固定词保持原读音：田中君、太郎君、諸君、君子、君達
  for (const name of ['田中', '太郎']) {
    const res = resolveMorphemeReadings([
      { surface_form: name, reading: 'タナカ', pos: '名詞' },
      { surface_form: '君', reading: 'クン', pos: '名詞' },
    ]);
    expect(res[1]?.reading).toBe('クン');
  }
  expect(resolveMorphemeReadings([{ surface_form: '諸君', reading: 'ショクン', pos: '名詞' }])[0]?.reading).toBe('ショクン');
  expect(resolveMorphemeReadings([{ surface_form: '君子', reading: 'クンシ', pos: '名詞' }])[0]?.reading).toBe('クンシ');
  expect(resolveMorphemeReadings([{ surface_form: '君達', reading: 'キミタチ', pos: '名詞' }])[0]?.reading).toBe('キミタチ');

  // 一人きり / 二人で -> ヒトリ / フタリ；十二人 / 二人三脚 / 一人前 保持原切分
  const hitoriKiri = resolveMorphemeReadings([
    { surface_form: '一', reading: 'イチ', pos: '名詞' },
    { surface_form: '人', reading: 'ニン', pos: '名詞' },
    { surface_form: 'きり', reading: 'キリ', pos: '名詞' },
  ]);
  expect(hitoriKiri.map((m) => [m.surface_form, m.reading])).toEqual([
    ['一人', 'ヒトリ'],
    ['きり', 'キリ'],
  ]);

  const futariDe = resolveMorphemeReadings([
    { surface_form: '二', reading: 'ニ', pos: '名詞' },
    { surface_form: '人', reading: 'ニン', pos: '名詞' },
    { surface_form: 'で', reading: 'デ', pos: '助動詞' },
  ]);
  expect(futariDe.map((m) => [m.surface_form, m.reading])).toEqual([
    ['二人', 'フタリ'],
    ['で', 'デ'],
  ]);

  const juuniNin = resolveMorphemeReadings([
    { surface_form: '十', reading: 'ジュウ', pos: '名詞' },
    { surface_form: '二', reading: 'ニ', pos: '名詞' },
    { surface_form: '人', reading: 'ニン', pos: '名詞' },
  ]);
  expect(juuniNin.map((m) => [m.surface_form, m.reading])).toEqual([
    ['十', 'ジュウ'],
    ['二', 'ニ'],
    ['人', 'ニン'],
  ]);

  const nininSankyaku = resolveMorphemeReadings([
    { surface_form: '二', reading: 'ニ', pos: '名詞' },
    { surface_form: '人', reading: 'ニン', pos: '名詞' },
    { surface_form: '三', reading: 'サン', pos: '名詞' },
    { surface_form: '脚', reading: 'キャク', pos: '名詞' },
  ]);
  expect(nininSankyaku.map((m) => [m.surface_form, m.reading])).toEqual([
    ['二', 'ニ'],
    ['人', 'ニン'],
    ['三', 'サン'],
    ['脚', 'キャク'],
  ]);

  // 孤立 々 不猜读
  expect(resolveMorphemeReadings([{ surface_form: '々', reading: '々', pos: '記号' }])[0]?.reading).toBeUndefined();
  expect(fallbackSingleKanjiReading('々', { 々: ['のま'] }, lookupStaticKanjiReadings)).toBeUndefined();
});

it('数量词音变保留原音为候选，异读、非量词和跨停顿语境保持原样', () => {
  const one = { surface_form: '一', reading: 'イチ', pos: '名詞' };
  const hatsu = { surface_form: '発', reading: 'ハツ', pos: '名詞' };
  const result = resolveMorphemeReadings([one, hatsu]);
  expect(result.map((m) => m.candidates)).toEqual([['イッ', 'イチ'], ['パツ', 'ハツ']]);
  expect(result[1]?.candidateInfos?.[0]?.source).toBe('context-rule');
  expect(one.reading).toBe('イチ');
  expect(hatsu.reading).toBe('ハツ');
  for (const words of [
    [one, { surface_form: '分', reading: 'ブン', pos: '名詞' }],
    [one, { surface_form: '発見', reading: 'ハッケン', pos: '名詞' }],
    [{ ...one, pos_detail_1: '人名' }, hatsu],
    [one, { surface_form: ' ', pos: '記号' }, hatsu],
  ]) expect(resolveMorphemeReadings(words)).toEqual(words);
});

it('保留词典的原始读音和候选顺序，不按特定词汇强制改读', () => {
  const after = { surface_form: '後', reading: 'ゴ', candidates: ['ゴ', 'アト'], pos: '名詞' };
  const ni = { surface_form: 'に', pos: '助詞' };
  const path = { surface_form: '道', reading: 'ドウ', candidates: ['ドウ', 'ミチ'], pos: '名詞' };
  const relative = { surface_form: '相対', reading: 'アイタイ', candidates: ['アイタイ', 'ソウタイ'] };
  for (const words of [
    [after, ni],
    [{ surface_form: '年', pos: '名詞' }, after, ni],
    [{ surface_form: '迷い', pos: '名詞' }, path],
    [relative, { surface_form: '性' }],
    [relative, { surface_form: 'する' }],
  ]) expect(resolveMorphemeReadings(words)).toEqual(words);
});

it('形容词词干支持叠音，可能连浊时不猜读', () => {
  expect(resolveMorphemeReadings([
    { surface_form: '甘', pos: '形容詞', basic_form: '甘い', reading: 'アマ' },
    { surface_form: '々', pos: '記号', reading: '々' },
  ])).toMatchObject([{ surface_form: '甘々', reading: 'アマアマ' }]);
  expect(resolveMorphemeReadings([
    { surface_form: '寒', pos: '形容詞', basic_form: '寒い', reading: 'サム' },
    { surface_form: '々', pos: '記号', reading: '々' },
  ])[1]?.reading).toBeUndefined();
});

it('已对齐的迭字符 々（時々、日々、人々）完整通过注音挂载、已计时补注与遗漏检查，孤立 々 不报错', async () => {
  const index = indexReadings('時,名詞,,,,,,時,トキ\0日,名詞,,,,,,日,ヒ\0人,名詞,,,,,,人,ヒト\0');
  const tokidoki = alignReading(span('時々', 'ときどき'), index, { singing: singingDefaults }, lookupStaticKanjiReadings);
  expect(tokidoki.map((s) => [s.surface, s.rubySegments, s.iterationHasBasis])).toEqual([
    ['時', ['と', 'き'], undefined],
    ['々', ['ど', 'き'], true],
  ]);

  // 1. 未计时挂载：時々 两个字都拿到注音
  const untimedLine = makeLine('u', ['時', '々', '々']);
  const plan = planReading(untimedLine, [...tokidoki, { surface: '々', isKanji: false, source: 'none' }]);
  expect(plan?.tokenTexts).toEqual(['時', '々', '々']);
  expect(plan?.rubyByTokenIndex.get(0)).toEqual(['と', 'き']);
  expect(plan?.rubyByTokenIndex.get(1)).toEqual(['ど', 'き']);
  expect(plan?.rubyByTokenIndex.has(2)).toBe(false);

  // 2. 已计时补注：々 也能正常补注
  const timedLine = makeLine('t', ['時', '々'], true);
  expect(planTimedLineRuby(timedLine, tokidoki)).toEqual([
    { type: 'lyrics.setRubySegments', target: { branchId: 'b', lineId: 't', tokenId: 't-0' }, segments: ['と', 'き'] },
    { type: 'lyrics.setRubySegments', target: { branchId: 'b', lineId: 't', tokenId: 't-1' }, segments: ['ど', 'き'] },
  ]);
});

it('合成格架夹具：通用名词+助词重分析在无本地词典的 CI 环境中稳定拆分高代价偏差整词并保护合法な形容词', () => {
  expect(extractNextJapaneseContext('  「闇を照らす」')).toBe('闇を照らす');
  expect(extractNextJapaneseContext('Hello world')).toBeUndefined();
  expect(extractNextJapaneseContext('光')).toBeUndefined();

  // 构造最小合成 Kuromoji 格架夹具：
  // 1) 「光が」: 整词 光が[コウガ](noEOS=4630) vs 光[ヒカリ](3000) + が[ガ](cost=400, cc=62) = 3462 -> delta=-1168 (触发重分析)
  // 2) 「静か」: 整词 静か[シズカ](noEOS=3641) vs 静[シズカ](4500) + か[カ](cost=600, cc=117) = 5217 -> delta=+1576 (保留整词)
  const featuresById: Record<string, string> = {
    '1': '光が,名詞,,,,,,光が,コウガ',
    '2': '光,名詞,,,,,,光,ヒカリ',
    '3': 'が,助詞,,,,,,が,ガ',
    '4': '静か,名詞,,,,,,静か,シズカ',
    '5': '静,名詞,,,,,,静,シズ',
    '6': 'か,助詞,,,,,,か,カ',
  };
  const makeMockTokenizer = (mode: 'hikari' | 'shizuka'): KuromojiTokenizer => {
    const wholeNode =
      mode === 'hikari'
        ? { name: 1, type: 'KNOWN', start_pos: 1, length: 2, surface_form: '光が', shortest_cost: 4630, left_id: 1, right_id: 1, cost: 4630 }
        : { name: 4, type: 'KNOWN', start_pos: 1, length: 2, surface_form: '静か', shortest_cost: 3641, left_id: 4, right_id: 4, cost: 3641 };
    const stemNode =
      mode === 'hikari'
        ? { name: 2, type: 'KNOWN', start_pos: 1, length: 1, surface_form: '光', shortest_cost: 3000, left_id: 2, right_id: 2, cost: 3000 }
        : { name: 5, type: 'KNOWN', start_pos: 1, length: 1, surface_form: '静', shortest_cost: 4500, left_id: 5, right_id: 5, cost: 4500 };
    const particleNode =
      mode === 'hikari'
        ? { name: 3, type: 'KNOWN', start_pos: 2, length: 1, surface_form: 'が', shortest_cost: 3462, left_id: 3, right_id: 3, cost: 400 }
        : { name: 6, type: 'KNOWN', start_pos: 2, length: 1, surface_form: 'か', shortest_cost: 5217, left_id: 6, right_id: 6, cost: 600 };

    return {
      token_info_dictionary: { getFeatures: (id: string) => featuresById[id] },
      unknown_dictionary: { getFeatures: () => undefined },
      formatter: {
        formatEntry: (_id: number, _pos: number, _type: string, cols: string[]) => ({
          surface_form: cols[0],
          pos: cols[1],
          pos_detail_1: cols[2] || '*',
          basic_form: cols[7] || '*',
          reading: cols[8] || '*',
        }),
      },
      getLattice: () => ({
        nodes_end_at: [[], [stemNode], [wholeNode, particleNode]],
      }),
      viterbi_searcher: {
        connection_costs: { get: () => 62 },
        search: () => [wholeNode],
      },
      tokenize: () => [],
    } as unknown as KuromojiTokenizer;
  };

  const hikari = tokenizeWithLatticeReanalysis(makeMockTokenizer('hikari'), '光が');
  expect(hikari.map((m) => [m.surface_form, m.pos, m.reading, m.start, m.end])).toEqual([
    ['光', '名詞', 'ヒカリ', 0, 1],
    ['が', '助詞', 'ガ', 1, 2],
  ]);
  expect(hikari[0]?.candidates).toEqual(['ヒカリ', 'コウ']);

  const shizuka = tokenizeWithLatticeReanalysis(makeMockTokenizer('shizuka'), '静か');
  expect(shizuka.map((m) => [m.surface_form, m.pos, m.reading])).toEqual([['静か', '名詞', 'シズカ']]);
});
