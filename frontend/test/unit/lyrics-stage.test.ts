import { describe, expect, it } from 'vitest';
import { computeGhostMap } from '../../src/editor/lyrics/LyricsStageCanvas';
import { compileWipeSchedule, paintWipeSchedule } from '../../src/editor/lyrics/wipe-schedule';
import type { LyricBranchSummary } from '../../src/protocol';
import { lineAt, type EditorLine } from '../../src/editor/model/lyrics';
import { rubyOf } from '../../src/editor/model/ruby-segments';
import { fromLyricTime, toMicros } from '../../src/editor/model/time';
import { classifyToken } from '../../src/editor/model/token-semantics';
import {
  computeFullTextDiff,
  parseInlineRubyLine,
  serializeBranchText,
  serializeLineWithInlineRuby,
} from '../../src/editor/lyrics/full-text-diff';
import {
  collectBranchBeats,
  computeMonotonicStrikeUs,
  computeRubySegmentWipeProgress,
  computeTokenWipeProgress,
  computeUntimedBridgeFill,
  findBeatIndexForSelection,
  firstBeatSelectionForLine,
  lineHasAnyTiming,
  lineHasChildTiming,
  timingSelection,
  resolveTimingKeyAction,
  stepBranchBeat,
  stepContentToken,
} from '../../src/editor/lyrics/timing-keymap';

function makeLine(overrides: Partial<EditorLine> & { id: string; text: string }): EditorLine {
  return {
    branchId: 'primary',
    tokens: [],
    ruby: [],
    ...overrides,
  };
}

describe('Phase 3: 拍点序列与词元语义导航', () => {
  const sampleLines: EditorLine[] = [
    makeLine({
      id: 'L1',
      text: '「二人 で」',
      tokens: [
        { id: 'T0', lineId: 'L1', text: '「', status: 'missing' },
        { id: 'T1', lineId: 'L1', text: '二人', status: 'missing' },
        { id: 'T2', lineId: 'L1', text: ' ', status: 'missing' },
        { id: 'T3', lineId: 'L1', text: 'で', status: 'missing' },
        { id: 'T4', lineId: 'L1', text: '」', status: 'missing' },
      ],
      ruby: [
        {
          id: 'R1',
          baseTokenId: 'T1',
          text: 'ふたり',
          relativeScale: 0.5,
          gapPx: 2,
          alignment: 'center',
          segments: [
            { id: 'S1', text: 'ふ', time: {}, timingStatus: 'missing' },
            { id: 'S2', text: 'た', time: {}, timingStatus: 'missing' },
            { id: 'S3', text: 'り', time: {}, timingStatus: 'missing' },
          ],
        },
      ],
    }),
    makeLine({
      id: 'L2',
      text: 'Hello world',
      tokens: [
        { id: 'T5', lineId: 'L2', text: 'Hello', status: 'missing' },
        { id: 'T6', lineId: 'L2', text: ' ', status: 'missing' },
        { id: 'T7', lineId: 'L2', text: 'world', status: 'missing' },
      ],
    }),
  ];

  it('合并成一段后仍打注音，旧父时间仅供显示，不迁移到段内', () => {
    const line = structuredClone(sampleLines[0]!);
    Object.assign(line.tokens[1]!, { startUs: 100, endUs: 200, status: 'estimated' });
    line.ruby[0]!.segments.splice(0, 3, { id: 'merged', text: 'ふたり', time: {}, timingStatus: 'missing' });
    const beats = collectBranchBeats([line]);
    const selection = { lineId: 'L1', tokenId: 'T1', segmentId: 'merged' };
    expect(firstBeatSelectionForLine(line)).toEqual(selection);
    expect(timingSelection(line, { ...selection, segmentId: 'S3' })).toEqual(selection);
    expect(stepBranchBeat(beats, beats[1]!.selection, -1)?.target).toMatchObject({ ...selection, rubyId: 'R1' });
    expect(beats[0]).toMatchObject({ startUs: 100, endUs: 200, isPhraseEnd: true });
    expect(lineHasChildTiming(line)).toBe(true);
    expect(computeTokenWipeProgress(line.tokens[1]!, line.ruby[0], 150)).toBe(.5);
    expect(line.ruby[0]!.segments[0]!.time).toEqual({});
  });

  it('collectBranchBeats 自动跳过空白与标点，展开多拍注音，并准确标注停顿收尾提示', () => {
    const beats = collectBranchBeats(sampleLines);
    expect(beats.map((b) => `${b.tokenId}${b.segmentId ? `:${b.segmentId}` : ''}`)).toEqual([
      'T1:S1',
      'T1:S2',
      'T1:S3',
      'T3',
      'T5',
      'T7',
    ]);

    // CJK 后紧接空格 -> 二人 具有停顿提示 ○，且只挂在最后一个注音拍 S3 上！
    expect(beats[0]!.isPhraseEnd).toBe(false);
    expect(beats[1]!.isPhraseEnd).toBe(false);
    expect(beats[2]!.isPhraseEnd).toBe(true);
    // 行末实义词元 で -> isPhraseEnd = true
    expect(beats[3]!.isPhraseEnd).toBe(true);
    // 英文单词间单个半角空格 -> Hello 不是停顿提示，world 是行末
    expect(beats[4]!.isPhraseEnd).toBe(false);
    expect(beats[5]!.isPhraseEnd).toBe(true);
  });

  it('findBeatIndexForSelection、stepContentToken 与 stepBranchBeat 正确跨行与跳空白', () => {
    const beats = collectBranchBeats(sampleLines);
    expect(findBeatIndexForSelection(beats, { lineId: 'L1', tokenId: 'T1', segmentId: 'S2' })).toBe(1);
    expect(findBeatIndexForSelection(beats, { lineId: 'L1', tokenId: 'T1' })).toBe(0);
    expect(findBeatIndexForSelection(beats, { lineId: 'L2' })).toBe(4);

    // stepContentToken skips 「, space, 」, space
    expect(stepContentToken(sampleLines, { lineId: 'L1', tokenId: 'T1' }, 1)).toEqual({ lineId: 'L1', tokenId: 'T3' });
    expect(stepContentToken(sampleLines, { lineId: 'L1', tokenId: 'T3' }, 1)).toEqual({ lineId: 'L2', tokenId: 'T5' });
    expect(stepContentToken(sampleLines, { lineId: 'L2', tokenId: 'T5' }, 1)).toEqual({ lineId: 'L2', tokenId: 'T7' });
    expect(stepContentToken(sampleLines, { lineId: 'L2', tokenId: 'T5' }, -1)).toEqual({ lineId: 'L1', tokenId: 'T3' });

    expect(stepBranchBeat(beats, { lineId: 'L1', tokenId: 'T1', segmentId: 'S1' }, 1)?.segmentId).toBe('S2');
    expect(stepBranchBeat(beats, { lineId: 'L1', tokenId: 'T1', segmentId: 'S3' }, 1)?.tokenId).toBe('T3');
  });
});

describe('Phase 3: 契约 B1 分段扫字进度与无时间桥接', () => {
  it('多拍注音按字素数权重做分段插值，并在拍间空隙保持原位', () => {
    const token = { startUs: 1_000_000, endUs: 3_000_000 };
    const ruby = {
      id: 'R1',
      baseTokenId: 'T1',
      text: 'きょう',
      relativeScale: 0.5,
      gapPx: 2,
      alignment: 'center' as const,
      segments: [
        // きょ (2 graphemes, weight 2/3) in [1.0s, 1.8s]
        { id: 'S1', text: 'きょ', time: { startUs: toMicros(1_000_000), endUs: toMicros(1_800_000) }, timingStatus: 'edited' as const },
        // う (1 grapheme, weight 1/3) in [2.0s, 3.0s] (200ms inter-beat gap)
        { id: 'S2', text: 'う', time: { startUs: toMicros(2_000_000), endUs: toMicros(3_000_000) }, timingStatus: 'edited' as const },
      ],
    };

    expect(computeTokenWipeProgress(token, ruby, 500_000)).toBe(0);
    // Midpoint of first segment => half of 2/3 = 1/3
    expect(computeTokenWipeProgress(token, ruby, 1_400_000)).toBeCloseTo(1 / 3, 5);
    // Inside inter-beat silent gap [1.8s, 2.0s] => stays at 2/3
    expect(computeTokenWipeProgress(token, ruby, 1_900_000)).toBeCloseTo(2 / 3, 5);
    // Midpoint of second segment => 2/3 + 0.5 * 1/3 = 5/6
    expect(computeTokenWipeProgress(token, ruby, 2_500_000)).toBeCloseTo(5 / 6, 5);
    expect(computeTokenWipeProgress(token, ruby, 3_200_000)).toBe(1);
  });

  it('无时间空白与标点按规则跟亮，未定时实义字绝不跟亮', () => {
    const tokens = [
      { id: 'T0', lineId: 'L1', text: '「', status: 'missing' as const },
      { id: 'T1', lineId: 'L1', text: 'あ', startUs: 1_000_000, endUs: 1_500_000, status: 'edited' as const },
      { id: 'T2', lineId: 'L1', text: ' ', status: 'missing' as const },
      { id: 'T3', lineId: 'L1', text: 'い', status: 'missing' as const }, // untimed content!
      { id: 'T4', lineId: 'L1', text: '」', status: 'missing' as const },
    ];

    // Leading punct 「 bridges to first timed token T1.startUs (1.0s)
    expect(computeUntimedBridgeFill(tokens, 0, 900_000)).toBe(0);
    expect(computeUntimedBridgeFill(tokens, 0, 1_000_000)).toBe(1);

    // Mid space bridges to preceding timed token T1.endUs (1.5s)
    expect(computeUntimedBridgeFill(tokens, 2, 1_400_000)).toBe(0);
    expect(computeUntimedBridgeFill(tokens, 2, 1_500_000)).toBe(1);

    // Untimed content token NEVER bridges
    expect(computeUntimedBridgeFill(tokens, 3, 2_000_000)).toBe(0);
    expect(computeTokenWipeProgress(tokens[3]!, undefined, 2_000_000)).toBe(0);

    // Trailing punct 」 bridges to nearest preceding timed token T1.endUs (1.5s)
    expect(computeUntimedBridgeFill(tokens, 4, 1_500_000)).toBe(1);
  });
});

describe('Phase 3: 模式 M1 快捷键与高速轮指保护', () => {
  const key = (k: string, extra: Partial<Parameters<typeof resolveTimingKeyAction>[0]> = {}) => ({
    key: k,
    code: '',
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    repeat: false,
    ...extra,
  });

  it('打轴模式下正确解析 J/K 连打、L 收尾、Backspace/G 纯撤回、Shift+Backspace 清本行、Q/W 变速、Z/X 寻轨、F2 注音', () => {
    expect(resolveTimingKeyAction(key('j'), 'timing')).toEqual({ kind: 'strikeBeat' });
    expect(resolveTimingKeyAction(key('K'), 'timing')).toEqual({ kind: 'strikeBeat' });
    expect(resolveTimingKeyAction(key('j', { repeat: true }), 'timing')).toBeNull();
    expect(resolveTimingKeyAction(key('l'), 'timing')).toEqual({ kind: 'closeBeat' });
    expect(resolveTimingKeyAction(key('Backspace'), 'timing')).toEqual({ kind: 'undoBeat' });
    expect(resolveTimingKeyAction(key('g'), 'timing')).toEqual({ kind: 'undoBeat' });
    expect(resolveTimingKeyAction(key('Backspace', { shiftKey: true }), 'timing')).toEqual({ kind: 'clearLineTiming' });
    expect(resolveTimingKeyAction(key('Backspace', { shiftKey: true, repeat: true }), 'timing')).toBeNull();
    expect(resolveTimingKeyAction(key('q'), 'timing')).toEqual({ kind: 'speedDown', fine: false });
    expect(resolveTimingKeyAction(key('W', { shiftKey: true }), 'timing')).toEqual({ kind: 'speedUp', fine: true });
    expect(resolveTimingKeyAction(key('z'), 'timing')).toEqual({ kind: 'seekBack' });
    expect(resolveTimingKeyAction(key('x'), 'timing')).toEqual({ kind: 'seekForward' });
    expect(resolveTimingKeyAction(key('F2'), 'timing')).toEqual({ kind: 'openRubyPopover' });
    expect(resolveTimingKeyAction(key('ArrowLeft'), 'timing')).toEqual({ kind: 'prevBeat' });
    expect(resolveTimingKeyAction(key('ArrowRight'), 'timing')).toEqual({ kind: 'nextBeat' });
    expect(resolveTimingKeyAction(key('ArrowLeft', { altKey: true }), 'timing')).toEqual({ kind: 'prevToken' });
    expect(resolveTimingKeyAction(key('ArrowRight', { altKey: true }), 'timing')).toEqual({ kind: 'nextToken' });
    expect(resolveTimingKeyAction(key('['), 'timing')).toEqual({ kind: 'splitRubyBeat' });
    expect(resolveTimingKeyAction(key(']'), 'timing')).toEqual({ kind: 'mergeRubyBeat' });
  });

  it('lineHasAnyTiming、lineHasChildTiming 与 firstBeatSelectionForLine 正确识别行/词元/注音时间', () => {
    const emptyLine = makeLine({ id: 'E1', text: 'abc', tokens: [{ id: 't0', lineId: 'E1', text: 'abc' }] });
    expect(lineHasAnyTiming(emptyLine)).toBe(false);
    expect(lineHasChildTiming(emptyLine)).toBe(false);

    const lineOnlyTimed = makeLine({
      id: 'E2',
      text: 'abc',
      startUs: 1_000_000,
      endUs: 2_000_000,
      tokens: [{ id: 't0', lineId: 'E2', text: 'abc' }],
    });
    expect(lineHasAnyTiming(lineOnlyTimed)).toBe(true);
    expect(lineHasChildTiming(lineOnlyTimed)).toBe(false);

    const rubyTimed = makeLine({
      id: 'E3',
      text: '二人',
      tokens: [{ id: 't0', lineId: 'E3', text: '二人' }],
      ruby: [
        {
          id: 'r0',
          baseTokenId: 't0',
          text: 'ふたり',
          relativeScale: 0.5,
          gapPx: 2,
          alignment: 'center',
          segments: [
            { id: 's0', text: 'ふ', time: { startUs: toMicros(1_000_000), endUs: toMicros(1_200_000) }, timingStatus: 'edited' },
            { id: 's1', text: 'た', time: {}, timingStatus: 'missing' },
          ],
        },
      ],
    });
    expect(lineHasAnyTiming(rubyTimed)).toBe(true);
    expect(lineHasChildTiming(rubyTimed)).toBe(true);
    expect(firstBeatSelectionForLine(rubyTimed)).toEqual({ lineId: 'E3', tokenId: 't0', segmentId: 's0' });
  });

  it('编辑模式下 L 翻转停顿、Enter 断行、Shift+Enter 合行、Ctrl+Enter 行内改词、Alt+方向键微调帧', () => {
    expect(resolveTimingKeyAction(key('l'), 'edit')).toEqual({ kind: 'togglePhraseEndHint' });
    expect(resolveTimingKeyAction(key('Enter'), 'edit')).toEqual({ kind: 'splitLine' });
    expect(resolveTimingKeyAction(key('Enter', { shiftKey: true }), 'edit')).toEqual({ kind: 'mergeLines' });
    expect(resolveTimingKeyAction(key('Enter', { ctrlKey: true }), 'edit')).toEqual({ kind: 'inlineEditLine' });
    expect(resolveTimingKeyAction(key('Delete'), 'edit')).toEqual({ kind: 'clearSelectedTiming' });
    expect(resolveTimingKeyAction(key('j'), 'edit')).toEqual({ kind: 'openStageMenu' });
    expect(resolveTimingKeyAction(key('ContextMenu'), 'edit')).toEqual({ kind: 'openStageMenu' });
    expect(resolveTimingKeyAction(key('F10', { shiftKey: true }), 'edit')).toEqual({ kind: 'openStageMenu' });
    expect(resolveTimingKeyAction(key('F10', { shiftKey: true }), 'timing')).toEqual({ kind: 'openStageMenu' });
    expect(resolveTimingKeyAction(key('ContextMenu'), 'timing')).toEqual({ kind: 'openStageMenu' });
    expect(resolveTimingKeyAction(key('ContextMenu'), 'quickEdit')).toBeNull();
    expect(resolveTimingKeyAction(key('ArrowLeft'), 'edit')).toEqual({ kind: 'prevToken' });
    expect(resolveTimingKeyAction(key('ArrowRight'), 'edit')).toEqual({ kind: 'nextToken' });
    expect(resolveTimingKeyAction(key('ArrowLeft', { altKey: true }), 'edit')).toEqual({ kind: 'nudgeTime', frameDelta: -1 });
    expect(resolveTimingKeyAction(key('ArrowRight', { altKey: true }), 'edit')).toEqual({ kind: 'nudgeTime', frameDelta: 1 });
    expect(resolveTimingKeyAction(key('ArrowUp', { altKey: true }), 'edit')).toEqual({ kind: 'nudgeTime', frameDelta: -1 });
    expect(resolveTimingKeyAction(key('ArrowDown', { altKey: true }), 'edit')).toEqual({ kind: 'nudgeTime', frameDelta: 1 });
  });

  it('全文快编模式完全让出所有按键，且支持自定义快捷键覆盖', () => {
    expect(resolveTimingKeyAction(key('j'), 'quickEdit')).toBeNull();
    expect(resolveTimingKeyAction(key('F2'), 'quickEdit')).toBeNull();

    expect(resolveTimingKeyAction(key('d'), 'timing', { strikeBeat: ['d', 'f'] })).toEqual({ kind: 'strikeBeat' });
    expect(resolveTimingKeyAction(key('j'), 'timing', { strikeBeat: ['d', 'f'] })).toBeNull();

    expect(resolveTimingKeyAction(key('a'), 'timing', { prevBeat: ['a'], nextBeat: ['d'] })).toEqual({ kind: 'prevBeat' });
    expect(resolveTimingKeyAction(key('ArrowLeft'), 'timing', { prevBeat: ['a'], nextBeat: ['d'] })).toBeNull();
    expect(resolveTimingKeyAction(key('ArrowLeft', { altKey: true }), 'timing', { prevBeat: ['a'], nextBeat: ['d'] })).toEqual({ kind: 'prevToken' });

    expect(resolveTimingKeyAction(key('h', { altKey: true }), 'timing', { prevToken: ['h'], nextToken: ['n'] })).toEqual({ kind: 'prevToken' });
    expect(resolveTimingKeyAction(key('h'), 'edit', { prevToken: ['h'], nextToken: ['n'] })).toEqual({ kind: 'prevToken' });
    expect(resolveTimingKeyAction(key('ArrowLeft'), 'edit', { prevToken: ['h'], nextToken: ['n'] })).toBeNull();
  });

  it('computeMonotonicStrikeUs 应用延迟补偿并保证极快轮指严格递增', () => {
    // 50ms latency compensation => 1.000s becomes 0.950s
    const t1 = computeMonotonicStrikeUs(1_000_000, 50, null);
    expect(t1).toBe(950_000);
    // Second rapid tap at identical audio tick => bumped by +1ms
    const t2 = computeMonotonicStrikeUs(1_000_000, 50, t1);
    expect(t2).toBe(951_000);
    // Clamp non-negative near 0
    expect(computeMonotonicStrikeUs(20_000, 100, null)).toBe(0);
  });
});

describe('Phase 3: 全文快编 LCS Diff 与内联注音', () => {
  const existing: EditorLine[] = [
    makeLine({
      id: 'L1',
      text: '二人で歩こう',
      tokens: [
        { id: 'T1', lineId: 'L1', text: '二人' },
        { id: 'T2', lineId: 'L1', text: 'で' },
        { id: 'T3', lineId: 'L1', text: '歩' },
        { id: 'T4', lineId: 'L1', text: 'こう' },
      ],
      ruby: [
        {
          id: 'R1',
          baseTokenId: 'T1',
          text: 'ふたり',
          relativeScale: 0.5,
          gapPx: 2,
          alignment: 'center',
          segments: [
            { id: 'S1', text: 'ふ', time: {}, timingStatus: 'missing' },
            { id: 'S2', text: 'た', time: {}, timingStatus: 'missing' },
            { id: 'S3', text: 'り', time: {}, timingStatus: 'missing' },
          ],
        },
      ],
    }),
    makeLine({
      id: 'L2',
      text: '星降る夜に',
      tokens: [
        { id: 'T5', lineId: 'L2', text: '星' },
        { id: 'T6', lineId: 'L2', text: '降' },
        { id: 'T7', lineId: 'L2', text: 'る' },
        { id: 'T8', lineId: 'L2', text: '夜' },
        { id: 'T9', lineId: 'L2', text: 'に' },
      ],
    }),
    makeLine({
      id: 'L3',
      text: 'さよなら',
      tokens: [{ id: 'T10', lineId: 'L3', text: 'さよなら' }],
    }),
  ];

  it('行级 + 字素级 LCS 正确识别未变、修改、新增与删除行并保留 sourceLineId', () => {
    const draft = ['二人で歩こう', '星降る夜空に', '新しい行'].join('\n');
    const result = computeFullTextDiff(existing, draft);

    expect(result.stats.unchangedLines).toBe(1);
    expect(result.stats.modifiedLines).toBe(1);
    expect(result.stats.addedLines).toBe(1);
    expect(result.stats.removedLines).toBe(1);
    expect(result.stats.hasTextChanges).toBe(true);

    expect(result.diffLines).toEqual([
      { text: '二人で歩こう', sourceLineId: 'L1' },
      { text: '星降る夜空に', sourceLineId: 'L2' },
      { text: '新しい行' },
    ]);
    expect(result.removedLines.map((r) => r.lineId)).toEqual(['L3']);
  });

  it('内联注音双向序列化与解析准确无损', () => {
    expect(serializeLineWithInlineRuby(existing[0]!)).toBe('二人[ふ・た・り]で歩こう');
    expect(serializeBranchText(existing, false)).toBe('二人で歩こう\n星降る夜に\nさよなら');

    const parsed = parseInlineRubyLine('二人[ふ・た・り]で歩[ある]こう');
    expect(parsed.plainText).toBe('二人で歩こう');
    expect(parsed.spans).toEqual([
      { start: 0, length: 2, baseText: '二人', segments: ['ふ', 'た', 'り'] },
      { start: 3, length: 1, baseText: '歩', segments: ['あ', 'る'] },
    ]);
  });
});

describe('打轴画布伴随行', () => {
  it('片头和常驻角标不参与时间重叠匹配，显式关联及独立翻译仍可见', () => {
    const branches: LyricBranchSummary[] = [
      { id: 'main', name: '主歌词', role: 'primary', timingMode: 'independent', lineCount: 2 },
      { id: 'info', name: '元数据', role: 'custom', timingMode: 'independent', lineCount: 3 },
      { id: 'trans', name: '译文', role: 'translation', timingMode: 'independent', lineCount: 2 },
    ];
    const lines = [
      makeLine({ branchId: 'main', id: 'a', text: 'A', startUs: 0, endUs: 8_000_000 }),
      makeLine({ branchId: 'main', id: 'b', text: 'B', startUs: 8_000_000, endUs: 15_000_000 }),
    ];
    const map = computeGhostMap({ branches, branchId: 'main', primaryBranchId: 'main', lines, linesByBranch: {
      main: lines,
      info: [
        makeLine({ branchId: 'info', id: 'intro', text: '片头', startUs: 0, endUs: 8_000_000 }),
        makeLine({ branchId: 'info', id: 'watermark', text: '角标', startUs: 0, endUs: 90_000_000 }),
        makeLine({ branchId: 'info', id: 'link', text: '仅关联 A', primaryLineId: 'a', startUs: 0, endUs: 90_000_000 }),
      ],
      trans: [
        makeLine({ branchId: 'trans', id: 'linked-trans', text: '译 A', primaryLineId: 'a' }),
        makeLine({ branchId: 'trans', id: 'timed-trans', text: '译 B', startUs: 8_000_000, endUs: 15_000_000 }),
      ],
    } });
    expect(map.get('a')?.map(item => item.lineId)).toEqual(['link', 'linked-trans']);
    expect(map.get('b')?.map(item => item.lineId)).toEqual(['timed-trans']);
  });
});

interface StubWipeEl {
  dataset: Record<string, string | undefined>;
  style: {
    props: Record<string, string>;
    setProperty: (name: string, value: string) => void;
  };
}

function makeStubDomForLines(lines: readonly EditorLine[]) {
  const tokenEls: StubWipeEl[] = [];
  const rubyEls: StubWipeEl[] = [];

  for (let li = 0; li < lines.length; li++) {
    const line = lines[li]!;
    for (let ti = 0; ti < line.tokens.length; ti++) {
      const token = line.tokens[ti]!;
      const kind = classifyToken(token.text);
      tokenEls.push({
        dataset: { li: String(li), ti: String(ti), kind },
        style: {
          props: {},
          setProperty(name: string, value: string) {
            this.props[name] = value;
          },
        },
      });
      if (kind === 'content') {
        const ruby = rubyOf(line, token.id);
        if (ruby) {
          for (let si = 0; si < ruby.segments.length; si++) {
            rubyEls.push({
              dataset: { li: String(li), ti: String(ti), si: String(si) },
              style: {
                props: {},
                setProperty(name: string, value: string) {
                  this.props[name] = value;
                },
              },
            });
          }
        }
      }
    }
  }

  const root = {
    querySelectorAll(selector: string) {
      if (selector === '[data-wipe-tok]') return tokenEls;
      if (selector === '[data-wipe-rseg]') return rubyEls;
      return [];
    },
  } as unknown as ParentNode;

  return { root, tokenEls, rubyEls };
}

function assertDomMatchesReference(
  lines: readonly EditorLine[],
  tokenEls: readonly StubWipeEl[],
  rubyEls: readonly StubWipeEl[],
  singingId: string | null,
  us: number,
) {
  const baseProgress = new Map<string, number>();
  for (const el of tokenEls) {
    const li = Number(el.dataset.li);
    const ti = Number(el.dataset.ti);
    const kind = el.dataset.kind;
    const line = lines[li]!;
    const token = line.tokens[ti]!;
    const progress =
      kind === 'content'
        ? computeTokenWipeProgress(token, rubyOf(line, token.id), us)
        : computeUntimedBridgeFill(line.tokens, ti, us);
    if (kind === 'content') baseProgress.set(`${li}:${ti}`, progress);
    const expectedPct = `${(progress * 100).toFixed(2)}%`;
    const expectedActive = progress > 0.001 && progress < 0.999 ? '1' : undefined;
    expect(el.style.props['--wipe']).toBe(expectedPct);
    expect(el.dataset.active).toBe(expectedActive);
  }

  for (const el of rubyEls) {
    const li = Number(el.dataset.li);
    const ti = Number(el.dataset.ti);
    const si = Number(el.dataset.si);
    const line = lines[li]!;
    const token = line.tokens[ti]!;
    const seg = rubyOf(line, token.id)!.segments[si]!;
    const fallback = baseProgress.get(`${li}:${ti}`) ?? 0;
    const progress = computeRubySegmentWipeProgress(fromLyricTime(seg.time), fallback, us);
    expect(el.style.props['--wipe']).toBe(`${(progress * 100).toFixed(2)}%`);
  }

  expect(singingId).toBe(lineAt(lines, us)?.id ?? null);
}

describe('预编译擦除调度表与基准函数 1:1 等价性', () => {
  // 构造包含多段注音加权、拍间空隙、前导/句中/行尾桥接、未定时实义字、仅注音定时、零时长、乱序与重叠行的复杂曲目。
  const complexLines: EditorLine[] = [
    makeLine({
      id: 'L_overlap_first',
      text: '「今日 は」',
      startUs: 1_000_000,
      endUs: 4_000_000,
      tokens: [
        { id: 't0', lineId: 'L_overlap_first', text: '「' },
        { id: 't1', lineId: 'L_overlap_first', text: '今日', startUs: 1_000_000, endUs: 3_000_000, status: 'edited' },
        { id: 't2', lineId: 'L_overlap_first', text: ' ' },
        { id: 't3', lineId: 'L_overlap_first', text: 'は' }, // untimed content
        { id: 't4', lineId: 'L_overlap_first', text: '」' },
      ],
      ruby: [
        {
          id: 'r1',
          baseTokenId: 't1',
          text: 'きょう',
          relativeScale: 0.5,
          gapPx: 2,
          alignment: 'center',
          segments: [
            { id: 's1', text: 'きょ', time: { startUs: toMicros(1_000_000), endUs: toMicros(1_800_000) }, timingStatus: 'edited' },
            { id: 's2', text: 'う', time: { startUs: toMicros(2_000_000), endUs: toMicros(3_000_000) }, timingStatus: 'edited' },
          ],
        },
      ],
    }),
    // 与前一行重叠且开始时间更早（乱序），测试 lineAt 首次匹配文档序语义与窗口重叠。
    makeLine({
      id: 'L_earlier_start',
      text: 'あ,い',
      startUs: 500_000,
      endUs: 2_500_000,
      tokens: [
        { id: 't0', lineId: 'L_earlier_start', text: 'あ', startUs: 500_000, endUs: 500_000, status: 'edited' }, // zero-duration token
        { id: 't1', lineId: 'L_earlier_start', text: ',', startUs: 600_000, endUs: 900_000, status: 'edited' }, // timed punct
        { id: 't2', lineId: 'L_earlier_start', text: 'い', startUs: 1_500_000, endUs: 2_500_000, status: 'edited' },
      ],
    }),
    // 基础词元未定时但注音段定时 + 未定时行。
    makeLine({
      id: 'L_ruby_only_timed',
      text: '二人',
      tokens: [{ id: 't0', lineId: 'L_ruby_only_timed', text: '二人' }],
      ruby: [
        {
          id: 'r0',
          baseTokenId: 't0',
          text: 'ふたり',
          relativeScale: 0.5,
          gapPx: 2,
          alignment: 'center',
          segments: [
            { id: 's0', text: 'ふ', time: { startUs: toMicros(4_200_000), endUs: toMicros(4_600_000) }, timingStatus: 'edited' },
            { id: 's1', text: 'たり', time: {}, timingStatus: 'missing' },
          ],
        },
      ],
    }),
    // 零时长行 + 定时内容词元 + 单段未定时注音跟随父词元。
    makeLine({
      id: 'L_zero_line',
      text: '星',
      startUs: 5_000_000,
      endUs: 5_000_000,
      tokens: [{ id: 't0', lineId: 'L_zero_line', text: '星', startUs: 5_000_000, endUs: 6_000_000, status: 'edited' }],
      ruby: [
        {
          id: 'r0',
          baseTokenId: 't0',
          text: 'ほし',
          relativeScale: 0.5,
          gapPx: 2,
          alignment: 'center',
          segments: [{ id: 's0', text: 'ほし', time: {}, timingStatus: 'missing' }],
        },
      ],
    }),
  ];

  it('顺序播放（含边界点与微步推进）全程与基准函数完全一致', () => {
    const { root, tokenEls, rubyEls } = makeStubDomForLines(complexLines);
    const schedule = compileWipeSchedule(complexLines, root);

    // 关键边界 + 细粒度步进（0s ~ 6.5s）
    const timestamps: number[] = [];
    for (let us = 0; us <= 6_500_000; us += 100_000) timestamps.push(us);
    timestamps.push(499_999, 500_000, 500_001, 999_999, 1_000_000, 1_800_000, 1_900_000, 2_000_000, 2_999_999, 3_000_000);
    timestamps.sort((a, b) => a - b);

    for (let i = 0; i < timestamps.length; i++) {
      const us = timestamps[i]!;
      const singingId = paintWipeSchedule(schedule, us, i === 0);
      assertDomMatchesReference(complexLines, tokenEls, rubyEls, singingId, us);
    }
  });

  it('确定性随机跳转（含显式全量重绘与跨区间增量回退/前跳）与基准函数完全一致', () => {
    const { root, tokenEls, rubyEls } = makeStubDomForLines(complexLines);
    const schedule = compileWipeSchedule(complexLines, root);

    // LCG 确定性伪随机序列，覆盖前跳、回跳、重复时间点、边界与零点。
    let seed = 0x12345678;
    const nextRand = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 0x1_0000_0000;
    };

    for (let step = 0; step < 200; step++) {
      const us = step % 15 === 0
        ? [0, 500_000, 1_000_000, 1_800_000, 2_000_000, 3_000_000, 4_200_000, 5_000_000, 6_000_000][step % 9]!
        : Math.floor(nextRand() * 6_800_000);
      const forceFull = step === 0 || step % 7 === 0;
      const singingId = paintWipeSchedule(schedule, us, forceFull);
      assertDomMatchesReference(complexLines, tokenEls, rubyEls, singingId, us);
    }
  });
});
