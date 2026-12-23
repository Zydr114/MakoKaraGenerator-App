import { describe, expect, it } from 'vitest';
import { annotateDetailed } from '../../src/editor/phonetics/annotate';
import {
  resolveLineFuriganaFromRaw,
  type FuriganaSpan,
  type RawLineFuriganaTokenization,
} from '../../src/editor/phonetics/japanese-furigana';
import { SINGING_PRESETS } from '../../src/editor/phonetics/mora-splitter';
import {
  captureLineSnapshot,
  planLinePhonetics,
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
});
