import { describe, expect, it } from 'vitest';
import { annotateDetailed } from '../../src/editor/phonetics/annotate';
import {
  resolveLineFuriganaFromRaw,
  type FuriganaSpan,
  type RawLineFuriganaTokenization,
} from '../../src/editor/phonetics/japanese-furigana';
import { SINGING_PRESETS } from '../../src/editor/phonetics/mora-splitter';
import { parseCmu } from '../../src/editor/phonetics/english';
import {
  captureLineSnapshot,
  planLinePhonetics,
  rubyConflictKey,
  snapshotMatchesLine,
} from '../../src/editor/phonetics/planner';
import { AnalysisRun } from '../../src/editor/phonetics/singing';
import { DEFAULT_TIMING_PREFERENCES as basePrefs } from '../../src/editor/phonetics/timing-preferences';
import type { EditorLine } from '../../src/editor/model/lyrics';
import type { EditorSession } from '../../src/editor/session/editor-session';
import { micros, revision, type ProjectEditCommand } from '../../src/protocol';

function makeLine(
  id: string,
  tokens: string[],
  options?: {
    branchId?: string;
    timed?: boolean;
    ruby?: Array<{ tokenIndex: number; segments: string[]; timed?: boolean }>;
  },
): EditorLine {
  const branchId = options?.branchId ?? 'main';
  const builtTokens = tokens.map((text, i) => ({
    id: `${id}-t${i}`,
    lineId: id,
    text,
    ...(options?.timed ? { startUs: i * 1000, endUs: (i + 1) * 1000 } : {}),
  }));
  const ruby = (options?.ruby ?? []).map((r) => {
    const tok = builtTokens[r.tokenIndex]!;
    return {
      id: `r-${tok.id}`,
      baseTokenId: tok.id,
      text: r.segments.join(''),
      relativeScale: 0.5,
      gapPx: 0,
      alignment: 'center' as const,
      segments: r.segments.map((text, si) => ({
        id: `${tok.id}-s${si}`,
        text,
        time: r.timed ? { startUs: micros(String(si * 200)), endUs: micros(String((si + 1) * 200)) } : {},
        timingStatus: r.timed ? ('edited' as const) : ('missing' as const),
      })),
    };
  });
  return {
    id,
    branchId,
    text: tokens.join(''),
    tokens: builtTokens,
    ruby,
  };
}

describe('共享切分与注音规划（planner.ts）', () => {
  it('纯汉字「今日」复用分词结果：标准模式 2 拍（きょ / う），紧凑模式 1 拍（きょう），正文均保持单块', () => {
    const line = makeLine('l1', ['今', '日']);
    const raw: RawLineFuriganaTokenization = {
      parts: [{ text: '今日', morphemes: [{ surface_form: '今日', reading: 'キョウ' }] }],
      readings: {},
    };

    const stdSpans = resolveLineFuriganaFromRaw(raw, { singing: SINGING_PRESETS.standard }).spans;
    const cmpSpans = resolveLineFuriganaFromRaw(raw, { singing: SINGING_PRESETS.compact }).spans;

    const stdPlan = planLinePhonetics({
      line,
      lineIndex: 0,
      action: 'prepare',
      prefs: { ...basePrefs, singing: SINGING_PRESETS.standard },
      overrides: [],
      userDictionary: [],
      dictAvailability: { japanese: true, english: false },
      furiganaSpans: stdSpans,
      morphemeSurfaces: ['今日'],
    });
    const cmpPlan = planLinePhonetics({
      line,
      lineIndex: 0,
      action: 'prepare',
      prefs: { ...basePrefs, singing: SINGING_PRESETS.compact },
      overrides: [],
      userDictionary: [],
      dictAvailability: { japanese: true, english: false },
      furiganaSpans: cmpSpans,
      morphemeSurfaces: ['今日'],
    });

    expect(stdPlan.tokens.map((t) => t.text)).toEqual(['今日']);
    expect(stdPlan.tokens[0]?.rubySegments).toEqual(['きょ', 'う']);
    expect(stdPlan.stats).toMatchObject({ contentTokenCount: 1, rubyBeatCount: 2, rubyTokenCount: 1 });

    expect(cmpPlan.tokens.map((t) => t.text)).toEqual(['今日']);
    expect(cmpPlan.tokens[0]?.rubySegments).toEqual(['きょう']);
    expect(cmpPlan.stats).toMatchObject({ contentTokenCount: 1, rubyBeatCount: 1, rubyTokenCount: 1 });
  });

  it('三种操作语义分离：仅切分跳过已计时行且保护已有注音块；仅注音标出必要合并；切分并注音在已计时行走安全补注', () => {
    const untimed = makeLine('u1', ['今', '日', 'は', '見', 'ている']);
    const spans: FuriganaSpan[] = [
      { surface: '今日', rubySegments: ['きょ', 'う'], isKanji: true, source: 'kuromoji' },
      { surface: 'は', isKanji: false, source: 'none' },
      { surface: '見', rubySegments: ['み'], isKanji: true, source: 'kuromoji' },
      { surface: 'ている', isKanji: false, source: 'none' },
    ];

    const furiganaOnly = planLinePhonetics({
      line: untimed,
      lineIndex: 0,
      action: 'furigana',
      prefs: basePrefs,
      overrides: [],
      userDictionary: [],
      dictAvailability: { japanese: true, english: false },
      furiganaSpans: spans,
    });
    // 仅注音保留无关切点「ている」，只为「今日」合并边界并标注 merged
    expect(furiganaOnly.tokens.map((t) => t.text)).toEqual(['今日', 'は', '見', 'ている']);
    expect(furiganaOnly.tokens[0]?.boundaryChange).toBe('merged');
    expect(furiganaOnly.tokens[3]?.boundaryChange).toBe('unchanged');

    const timed = makeLine('t1', ['今日', 'は'], { timed: true });
    const splitTimed = planLinePhonetics({
      line: timed,
      lineIndex: 1,
      action: 'split',
      prefs: basePrefs,
      overrides: [],
      userDictionary: [],
      dictAvailability: { japanese: true, english: false },
    });
    expect(splitTimed.status).toBe('skipped-timed');
    expect(splitTimed.resplitSegments).toBeUndefined();

    const prepareTimed = planLinePhonetics({
      line: timed,
      lineIndex: 1,
      action: 'prepare',
      prefs: basePrefs,
      overrides: [],
      userDictionary: [],
      dictAvailability: { japanese: true, english: false },
      furiganaSpans: [
        { surface: '今日', rubySegments: ['きょ', 'う'], isKanji: true, source: 'kuromoji' },
        { surface: 'は', isKanji: false, source: 'none' },
      ],
    });
    expect(prepareTimed.resplitSegments).toBeUndefined();
    expect(prepareTimed.timedRubyEdits).toEqual([{ tokenId: 't1-t0', segments: ['きょ', 'う'] }]);
  });

  it('冲突保护：默认保留已有不同读音并列出差异，已计时注音在强制覆盖时仍保持不变', async () => {
    const line = makeLine('c1', ['今日', '世界'], {
      ruby: [
        { tokenIndex: 0, segments: ['こ', 'ん', 'に', 'ち'] },
        { tokenIndex: 1, segments: ['せ', 'か', 'い'], timed: true },
      ],
    });
    const spans: FuriganaSpan[] = [
      { surface: '今日', rubySegments: ['きょ', 'う'], isKanji: true, source: 'kuromoji' },
      { surface: '世界', rubySegments: ['わ', 'ー', 'る', 'ど'], isKanji: true, source: 'kuromoji' },
    ];

    const safePlan = planLinePhonetics({
      line,
      lineIndex: 0,
      action: 'prepare',
      prefs: basePrefs,
      overrides: [],
      userDictionary: [],
      dictAvailability: { japanese: true, english: false },
      furiganaSpans: spans,
    });
    expect(safePlan.conflicts).toHaveLength(2);
    expect(safePlan.conflicts[0]).toMatchObject({
      surface: '今日',
      existing: ['こ', 'ん', 'に', 'ち'],
      proposed: ['きょ', 'う'],
      reason: 'different-ruby',
    });
    expect(safePlan.conflicts[1]).toMatchObject({
      surface: '世界',
      reason: 'timed-ruby',
    });
    expect(safePlan.tokens[0]?.rubySegments).toEqual(['こ', 'ん', 'に', 'ち']);
    expect(safePlan.tokens[1]?.rubySegments).toEqual(['せ', 'か', 'い']);

    const overwritePlan = planLinePhonetics({
      line,
      lineIndex: 0,
      action: 'prepare',
      prefs: basePrefs,
      overrides: [],
      userDictionary: [],
      dictAvailability: { japanese: true, english: false },
      furiganaSpans: spans,
      overwriteConflicts: true,
    });
    // Untimed conflict is overwritten when user explicitly opts in; timed ruby stays protected.
    expect(overwritePlan.tokens[0]?.rubySegments).toEqual(['きょ', 'う']);
    expect(overwritePlan.tokens[1]?.rubySegments).toEqual(['せ', 'か', 'い']);
    expect(overwritePlan.conflicts).toHaveLength(1);
    expect(overwritePlan.conflicts[0]?.reason).toBe('timed-ruby');
  });

  it('预览规划与 annotateDetailed 批量执行读回结果严格一致，且输入快照能识别过期行', async () => {
    const rev = revision('1');
    const lines = [makeLine('l1', ['今', '日', '見ている'])];
    const spans: FuriganaSpan[] = [
      { surface: '今日', rubySegments: ['きょ', 'う'], isKanji: true, source: 'kuromoji' },
      { surface: '見', rubySegments: ['み'], isKanji: true, source: 'kuromoji' },
      { surface: 'ている', isKanji: false, source: 'none' },
    ];
    const morphemeSurfaces = ['今日', '見', 'て', 'いる'];

    const preview = planLinePhonetics({
      line: lines[0]!,
      lineIndex: 0,
      action: 'prepare',
      prefs: basePrefs,
      overrides: [],
      userDictionary: [],
      dictAvailability: { japanese: true, english: false },
      furiganaSpans: spans,
      morphemeSurfaces,
      revision: rev,
    });
    expect(snapshotMatchesLine(preview.snapshot, lines[0], rev)).toBe(true);
    expect(snapshotMatchesLine(preview.snapshot, { ...lines[0]!, text: '明日見ている' }, rev)).toBe(false);
    expect(snapshotMatchesLine(captureLineSnapshot(lines[0]!, 0, rev), lines[0], revision('2'))).toBe(false);

    const session = {
      state: { lines, branchId: 'main', linesRevision: rev },
      latestRevision: rev,
      linesOf: () => lines,
      refresh() {},
      applyEdits(edits: ProjectEditCommand[]) {
        for (const edit of edits) {
          if (edit.type === 'lyrics.resplitLine') {
            lines[0] = makeLine('l1', edit.segments);
          } else if (edit.type === 'lyrics.setRubySegments') {
            const tok = lines[0]!.tokens.find((t) => t.id === edit.target.tokenId)!;
            lines[0]!.ruby.push({
              id: `r-${tok.id}`,
              baseTokenId: tok.id,
              text: edit.segments.join(''),
              relativeScale: 0.5,
              gapPx: 0,
              alignment: 'center',
              segments: edit.segments.map((text, i) => ({
                id: `${tok.id}-s${i}`,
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
    const report = await annotateDetailed(run, [spans], {
      prepare: { prefs: basePrefs, morphemeSurfaces: [morphemeSurfaces] },
    });

    expect(report.completed).toBe(1);
    expect(lines[0]!.tokens.map((t) => t.text)).toEqual(preview.tokens.map((t) => t.text));
    const appliedRuby = lines[0]!.tokens.map(
      (t) => lines[0]!.ruby.find((r) => r.baseTokenId === t.id)?.segments.map((s) => s.text),
    );
    expect(appliedRuby).toEqual(preview.tokens.map((t) => t.rubySegments));
  });

  it('日语读音覆盖与英文人工切点覆盖权限完全分离：替换日语冲突不得改写英文人工切点，且支持同行重复英文词独立定位', () => {
    const cmu = parseCmu([
      'tonight T AH0 N AY1 T',
      'music M Y UW1 Z IH0 K',
      'beautiful B Y UW1 T AH0 F AH0 L',
    ].join('\n'));
    const prefs = { ...basePrefs, englishSyllables: true };
    // 复现样例：君の声 tonight，已有 君[く・ん] 与英文人工切点 ton / ight
    const line = makeLine('mix', ['君', 'の', '声', ' ', 'ton', 'ight'], {
      ruby: [{ tokenIndex: 0, segments: ['く', 'ん'] }],
    });
    const spans: FuriganaSpan[] = [
      { surface: '君', rubySegments: ['き', 'み'], isKanji: true, source: 'kuromoji' },
      { surface: 'の', isKanji: false, source: 'none' },
      { surface: '声', rubySegments: ['こ', 'え'], isKanji: true, source: 'kuromoji' },
      { surface: ' tonight', isKanji: false, source: 'none' },
    ];
    const morphemeSurfaces = ['君', 'の', '声', ' ', 'tonight'];

    // 1. 默认安全模式：日语冲突与英文切点冲突均保留，分别记录，且切分后的每个子词元都关联原词分析结果
    const safePlan = planLinePhonetics({
      line,
      lineIndex: 0,
      action: 'prepare',
      prefs,
      overrides: [],
      userDictionary: [],
      dictAvailability: { japanese: true, english: true },
      furiganaSpans: spans,
      morphemeSurfaces,
      englishDict: cmu,
    });
    expect(safePlan.tokens.map((t) => t.text)).toEqual(['君', 'の', '声', ' ', 'ton', 'ight']);
    expect(safePlan.tokens[0]?.rubySegments).toEqual(['く', 'ん']);
    expect(safePlan.conflicts).toHaveLength(1);
    expect(safePlan.englishConflicts).toHaveLength(1);
    expect(safePlan.englishConflicts[0]).toMatchObject({
      word: 'tonight',
      existingParts: ['ton', 'ight'],
      proposedParts: ['to', 'night'],
    });
    expect(safePlan.tokens[4]?.englishResult?.conflict).toBe(true);
    expect(safePlan.tokens[5]?.englishResult?.conflict).toBe(true);
    expect(safePlan.tokens[4]?.englishResult?.proposedParts).toEqual(['to', 'night']);

    // 2. 确认替换日语读音冲突（无论通过 overwriteRubyConflicts、confirmedRubyConflictKeys 还是旧别名 overwriteConflicts），
    //    英文人工切点 ton / ight 绝不被修改！
    const rubyOverwritePlan = planLinePhonetics({
      line,
      lineIndex: 0,
      action: 'prepare',
      prefs,
      overrides: [],
      userDictionary: [],
      dictAvailability: { japanese: true, english: true },
      furiganaSpans: spans,
      morphemeSurfaces,
      englishDict: cmu,
      overwriteRubyConflicts: true,
    });
    expect(rubyOverwritePlan.tokens.map((t) => t.text)).toEqual(['君', 'の', '声', ' ', 'ton', 'ight']);
    expect(rubyOverwritePlan.tokens[0]?.rubySegments).toEqual(['き', 'み']);
    expect(rubyOverwritePlan.englishConflicts).toHaveLength(1);

    const legacyAliasPlan = planLinePhonetics({
      line,
      lineIndex: 0,
      action: 'prepare',
      prefs,
      overrides: [],
      userDictionary: [],
      dictAvailability: { japanese: true, english: true },
      furiganaSpans: spans,
      morphemeSurfaces,
      englishDict: cmu,
      overwriteConflicts: true,
    });
    expect(legacyAliasPlan.tokens.map((t) => t.text)).toEqual(['君', 'の', '声', ' ', 'ton', 'ight']);
    expect(legacyAliasPlan.tokens[0]?.rubySegments).toEqual(['き', 'み']);

    const confirmedKeyPlan = planLinePhonetics({
      line,
      lineIndex: 0,
      action: 'prepare',
      prefs,
      overrides: [],
      userDictionary: [],
      dictAvailability: { japanese: true, english: true },
      furiganaSpans: spans,
      morphemeSurfaces,
      englishDict: cmu,
      confirmedRubyConflictKeys: new Set(safePlan.conflicts.map(rubyConflictKey)),
    });
    expect(confirmedKeyPlan.tokens.map((t) => t.text)).toEqual(['君', 'の', '声', ' ', 'ton', 'ight']);
    expect(confirmedKeyPlan.tokens[0]?.rubySegments).toEqual(['き', 'み']);

    // 3. 仅当显式授权 overwriteEnglishSplits: true 时，才允许替换英文人工切点（且不影响未授权的日语读音冲突）
    const enOverwriteOnlyPlan = planLinePhonetics({
      line,
      lineIndex: 0,
      action: 'prepare',
      prefs,
      overrides: [],
      userDictionary: [],
      dictAvailability: { japanese: true, english: true },
      furiganaSpans: spans,
      morphemeSurfaces,
      englishDict: cmu,
      overwriteEnglishSplits: true,
    });
    expect(enOverwriteOnlyPlan.tokens.map((t) => t.text)).toEqual(['君', 'の', '声', ' ', 'to', 'night']);
    expect(enOverwriteOnlyPlan.tokens[0]?.rubySegments).toEqual(['く', 'ん']); // 日语冲突仍保持保护

    // 4. 仅注音模式绝不触碰英文切点；仅切分模式默认保留英文人工切点
    const furiganaOnly = planLinePhonetics({
      line,
      lineIndex: 0,
      action: 'furigana',
      prefs,
      overrides: [],
      userDictionary: [],
      dictAvailability: { japanese: true, english: true },
      furiganaSpans: spans,
      englishDict: cmu,
      overwriteRubyConflicts: true,
    });
    expect(furiganaOnly.tokens.map((t) => t.text)).toEqual(['君', 'の', '声', ' ', 'ton', 'ight']);
    expect(furiganaOnly.englishConflicts).toHaveLength(0);

    const splitOnly = planLinePhonetics({
      line,
      lineIndex: 0,
      action: 'split',
      prefs,
      overrides: [],
      userDictionary: [],
      dictAvailability: { japanese: true, english: true },
      morphemeSurfaces,
      englishDict: cmu,
    });
    expect(splitOnly.tokens.map((t) => t.text)).toEqual(['君', 'の', '声', ' ', 'ton', 'ight']);
    expect(splitOnly.englishConflicts).toHaveLength(1);

    // 5. 同行重复英文单词不同切点互不覆盖：第一个手动 ton / ight 保留并标冲突，第二个未切 tonight 正常切为 to / night
    const dupLine = makeLine('dup', ['ton', 'ight', ' ', 'tonight']);
    const dupPlan = planLinePhonetics({
      line: dupLine,
      lineIndex: 0,
      action: 'split',
      prefs,
      overrides: [],
      userDictionary: [],
      dictAvailability: { japanese: false, english: true },
      englishDict: cmu,
    });
    expect(dupPlan.tokens.map((t) => t.text)).toEqual(['ton', 'ight', ' ', 'to', 'night']);
    expect(dupPlan.tokens[0]?.englishResult?.conflict).toBe(true);
    expect(dupPlan.tokens[1]?.englishResult?.conflict).toBe(true);
    expect(dupPlan.tokens[3]?.englishResult?.status).toBe('split');
    expect(dupPlan.tokens[4]?.englishResult?.status).toBe('split');
    expect(dupPlan.stats.english).toEqual({ splitWords: 1, preservedWords: 0, pendingWords: 1 });
  });

  it('日语候选读音从分词层完整传递到 PlannedToken 并随演唱预设同步分拍，仅将高歧义项列入 ambiguousReadings', () => {
    const line = makeLine('cand1', ['愛の光が']);
    const raw: RawLineFuriganaTokenization = {
      parts: [
        {
          text: '愛の光が',
          morphemes: [
            { surface_form: '愛', reading: 'アイ', pos: '名詞' },
            { surface_form: 'の', reading: 'ノ', pos: '助詞' },
            {
              surface_form: '光',
              reading: 'ヒカリ',
              pos: '名詞',
              candidates: ['ヒカリ', 'コウ'],
              candidateInfos: [
                { reading: 'ヒカリ', source: 'reanalysis', note: '名词+助词重分析' },
                { reading: 'コウ', source: 'whole-word-alt', surface: '光が', note: '原词典整词「光が」' },
              ],
            },
            { surface_form: 'が', reading: 'ガ', pos: '助詞' },
          ],
        },
      ],
      readings: {},
    };

    // 标准模式下 こう 为 2 拍（こ・う），紧凑模式下 こう 为 1 拍（こう）
    const stdAnalysis = resolveLineFuriganaFromRaw(raw, { singing: SINGING_PRESETS.standard });
    const cmpAnalysis = resolveLineFuriganaFromRaw(raw, { singing: SINGING_PRESETS.compact });

    const stdPlan = planLinePhonetics({
      line,
      lineIndex: 0,
      action: 'prepare',
      prefs: { ...basePrefs, singing: SINGING_PRESETS.standard },
      overrides: [],
      userDictionary: [],
      dictAvailability: { japanese: true, english: false },
      furiganaSpans: stdAnalysis.spans,
      morphemeSurfaces: stdAnalysis.morphemeSurfaces,
    });
    const hikariStd = stdPlan.tokens.find((t) => t.text === '光');
    expect(hikariStd?.readingCandidates).toEqual([
      ['ひ', 'か', 'り'],
      ['こ', 'う'],
    ]);
    expect(hikariStd?.readingCandidateDetails?.[1]).toMatchObject({
      source: 'whole-word-alt',
      surface: '光が',
    });
    // 明确重分析结果不机械标为待确认
    expect(stdPlan.ambiguousReadings).toEqual([]);

    const cmpPlan = planLinePhonetics({
      line,
      lineIndex: 0,
      action: 'prepare',
      prefs: { ...basePrefs, singing: SINGING_PRESETS.compact },
      overrides: [],
      userDictionary: [],
      dictAvailability: { japanese: true, english: false },
      furiganaSpans: cmpAnalysis.spans,
      morphemeSurfaces: cmpAnalysis.morphemeSurfaces,
    });
    const hikariCmp = cmpPlan.tokens.find((t) => t.text === '光');
    expect(hikariCmp?.readingCandidates).toEqual([
      ['ひ', 'か', 'り'],
      ['こう'],
    ]);

    // 真正存在歧义（needsConfirmation: true）时进入 ambiguousReadings 与 pendingConfirmations
    const ambLine = makeLine('amb1', ['桜君が']);
    const ambRaw: RawLineFuriganaTokenization = {
      parts: [
        {
          text: '桜君が',
          morphemes: [
            { surface_form: '桜', reading: 'サクラ', pos: '名詞' },
            { surface_form: '君', reading: 'クン', pos: '名詞' },
            { surface_form: 'が', reading: 'ガ', pos: '助詞' },
          ],
        },
      ],
      readings: {},
    };
    const ambAnalysis = resolveLineFuriganaFromRaw(ambRaw, { singing: SINGING_PRESETS.standard });
    const ambPlan = planLinePhonetics({
      line: ambLine,
      lineIndex: 0,
      action: 'prepare',
      prefs: basePrefs,
      overrides: [],
      userDictionary: [],
      dictAvailability: { japanese: true, english: false },
      furiganaSpans: ambAnalysis.spans,
      morphemeSurfaces: ambAnalysis.morphemeSurfaces,
    });
    expect(ambPlan.ambiguousReadings).toHaveLength(1);
    expect(ambPlan.ambiguousReadings[0]).toMatchObject({
      surface: '君',
      preferred: ['く', 'ん'],
    });
    expect(ambPlan.pendingConfirmations.some((msg) => msg.includes('待核对日语读音歧义'))).toBe(true);
  });

  it('受保护区间与用户词典全覆盖不触发多余词典需求（CMUdict / NAIST-jdic），部分受保护时仍按未保护词正确要求词典', () => {
    const enPrefs = { ...basePrefs, englishSyllables: true };

    // 1. 已完整挂载人工注音的 music：开启英文音节切分、未装 CMUdict 时，不应提示缺少 CMUdict
    const protectedMusic = makeLine('pm1', ['music'], {
      ruby: [{ tokenIndex: 0, segments: ['みゅ', 'ー', 'じ', 'っ', 'く'] }],
    });
    for (const action of ['split', 'prepare'] as const) {
      const plan = planLinePhonetics({
        line: protectedMusic,
        lineIndex: 0,
        action,
        prefs: enPrefs,
        overrides: [],
        userDictionary: [],
        dictAvailability: { japanese: false, english: false },
      });
      expect(plan.missingDictionaries, action).toEqual([]);
      expect(plan.languageAnalysis.hasEligibleEnglish, action).toBe(false);
    }

    // 2. 混合行：music 受保护，beautiful 未受保护 -> 仍需要 CMUdict
    const partialProtected = makeLine('pm2', ['music', ' ', 'beautiful'], {
      ruby: [{ tokenIndex: 0, segments: ['みゅ', 'ー', 'じ', 'っ', 'く'] }],
    });
    const partialPlan = planLinePhonetics({
      line: partialProtected,
      lineIndex: 0,
      action: 'split',
      prefs: enPrefs,
      overrides: [],
      userDictionary: [],
      dictAvailability: { japanese: false, english: false },
    });
    expect(partialPlan.missingDictionaries).toEqual(['english']);
    expect(partialPlan.languageAnalysis.segments.find((s) => s.text === 'music')?.allowEnglishSplit).toBe(false);
    expect(partialPlan.languageAnalysis.segments.find((s) => s.text === 'beautiful')?.allowEnglishSplit).toBe(true);

    // 3. 仅注音模式绝不要求英文词典
    const furiganaEn = planLinePhonetics({
      line: makeLine('en-only', ['Beautiful', ' ', 'Music']),
      lineIndex: 0,
      action: 'furigana',
      prefs: enPrefs,
      overrides: [],
      userDictionary: [],
      dictAvailability: { japanese: false, english: false },
    });
    expect(furiganaEn.missingDictionaries).toEqual([]);

    // 4. 已计时行且所有汉字均已有计时注音 -> 无需日语或英文词典
    const timedDone = makeLine('td1', ['今日', ' ', 'music'], {
      timed: true,
      ruby: [{ tokenIndex: 0, segments: ['きょ', 'う'], timed: true }],
    });
    const timedPlan = planLinePhonetics({
      line: timedDone,
      lineIndex: 0,
      action: 'prepare',
      prefs: enPrefs,
      overrides: [],
      userDictionary: [],
      dictAvailability: { japanese: false, english: false },
    });
    expect(timedPlan.missingDictionaries).toEqual([]);

    // 5. 用户词典已完全覆盖全部汉字（本気で + 本気=ま・じ）：未装 NAIST-jdic 也能直接完成注音，不要求下载日语词典
    const userCoveredLine = makeLine('uc1', ['本', '気', 'で']);
    const userDict = [{ surface: '本気', segments: ['ま', 'じ'] }];
    const userCoveredPlan = planLinePhonetics({
      line: userCoveredLine,
      lineIndex: 0,
      action: 'furigana',
      prefs: basePrefs,
      overrides: [],
      branchLanguage: 'ja',
      userDictionary: userDict,
      dictAvailability: { japanese: false, english: false },
    });
    expect(userCoveredPlan.missingDictionaries).toEqual([]);
    expect(userCoveredPlan.estimated).toBe(false);
    expect(userCoveredPlan.tokens.map((t) => [t.text, t.rubySegments])).toEqual([
      ['本気', ['ま', 'じ']],
      ['で', undefined],
    ]);

    // 6. 用户词典仅覆盖部分汉字（本気の世界）：世界 仍需要 NAIST-jdic
    const partialUserPlan = planLinePhonetics({
      line: makeLine('uc2', ['本気の世界']),
      lineIndex: 0,
      action: 'furigana',
      prefs: basePrefs,
      overrides: [],
      branchLanguage: 'ja',
      userDictionary: userDict,
      dictAvailability: { japanese: false, english: false },
    });
    expect(partialUserPlan.missingDictionaries).toEqual(['japanese']);
  });
});
