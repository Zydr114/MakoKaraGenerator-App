// @vitest-environment happy-dom
import { act, createRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ObservableValue } from '../../src/client';
import type { AudioController, AudioState } from '../../src/editor/audio/audio-controller';
import type { RecoveringState } from '../../src/editor/lyrics/beat-recorder';
import { indexLyrics } from '../../src/editor/lyrics/edit-selection';
import { LyricsStageCanvas } from '../../src/editor/lyrics/LyricsStageCanvas';
import {
  computeRubySegmentWipeProgress,
  computeTokenWipeProgress,
  computeUntimedBridgeFill,
} from '../../src/editor/lyrics/timing-keymap';
import { compileWipeSchedule, paintWipeSchedule } from '../../src/editor/lyrics/wipe-schedule';
import { lineAt, type EditorLine } from '../../src/editor/model/lyrics';
import { buildPerformerMarkers } from '../../src/editor/model/performers';
import { rubyOf } from '../../src/editor/model/ruby-segments';
import { fromLyricTime, toMicros } from '../../src/editor/model/time';
import { classifyToken } from '../../src/editor/model/token-semantics';
import type { EditorSession, EditorState } from '../../src/editor/session/editor-session';

const cleanup: Array<() => void> = [];
afterEach(() => {
  cleanup.splice(0).forEach((fn) => fn());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

class FakeAudioController {
  readonly state$ = new ObservableValue<AudioState>({
    status: 'ready',
    durationUs: 300_000_000,
    playing: false,
    rate: 1,
    preservePitch: true,
  });
  readonly timelineReset$ = new ObservableValue(0);
  private currentUs = 0;

  get playing(): boolean {
    return this.state$.get().playing;
  }

  get state(): AudioState {
    return this.state$.get();
  }

  playheadUs(): number {
    return this.currentUs;
  }

  setPlayhead(us: number): void {
    this.currentUs = us;
  }

  setPlaying(playing: boolean): void {
    this.state$.set({ ...this.state$.get(), playing });
  }

  seek(us: number): void {
    this.currentUs = us;
    this.timelineReset$.set(this.timelineReset$.get() + 1);
  }
}

/** 构造确定性歌曲数据：lineCount 行 × 20 tokens（50% 含多段注音，含前导/句中/行尾标点与空白桥接）。 */
function buildRubyDenseSong(lineCount: number): EditorLine[] {
  const lines: EditorLine[] = [];
  const lineDurationUs = 2_400_000; // 2.4s / line
  const lineGapUs = 100_000; // 0.1s gap between lines

  for (let li = 0; li < lineCount; li++) {
    const lineId = `L${li}`;
    const lineStart = li * (lineDurationUs + lineGapUs);
    const lineEnd = lineStart + lineDurationUs;
    const tokens: EditorLine['tokens'] = [];
    const ruby: EditorLine['ruby'] = [];

    // 20 tokens per line:
    // idx 0: leading punct 「
    // idx 1..18: alternating 10 content tokens (5 with 3-segment ruby, 5 plain) and 8 spaces/punct
    // idx 19: trailing punct 」
    let contentSlot = 0;
    const contentStepUs = Math.floor(lineDurationUs / 10);

    for (let ti = 0; ti < 20; ti++) {
      const tokenId = `L${li}_T${ti}`;
      if (ti === 0) {
        tokens.push({ id: tokenId, lineId, text: '「', status: 'missing' });
      } else if (ti === 19) {
        tokens.push({ id: tokenId, lineId, text: '」', status: 'missing' });
      } else if (ti % 2 === 0 && ti < 18) {
        tokens.push({ id: tokenId, lineId, text: ti % 4 === 0 ? '、' : ' ', status: 'missing' });
      } else {
        const startUs = lineStart + contentSlot * contentStepUs;
        const endUs = startUs + contentStepUs - 10_000;
        const hasMultiRuby = contentSlot % 2 === 0; // 50% of content tokens have multi-segment ruby
        tokens.push({
          id: tokenId,
          lineId,
          text: hasMultiRuby ? '二人' : 'あ',
          startUs,
          endUs,
          status: 'edited',
        });
        if (hasMultiRuby) {
          const segSpan = Math.floor((endUs - startUs) / 3);
          ruby.push({
            id: `L${li}_R${ti}`,
            baseTokenId: tokenId,
            text: 'ふたり',
            relativeScale: 0.5,
            gapPx: 2,
            alignment: 'center',
            segments: [
              {
                id: `L${li}_S${ti}_0`,
                text: 'ふ',
                time: { startUs: toMicros(startUs), endUs: toMicros(startUs + segSpan - 5_000) },
                timingStatus: 'edited',
              },
              {
                id: `L${li}_S${ti}_1`,
                text: 'た',
                time: { startUs: toMicros(startUs + segSpan), endUs: toMicros(startUs + 2 * segSpan - 5_000) },
                timingStatus: 'edited',
              },
              {
                id: `L${li}_S${ti}_2`,
                text: 'り',
                time: { startUs: toMicros(startUs + 2 * segSpan), endUs: toMicros(endUs) },
                timingStatus: 'edited',
              },
            ],
          });
        }
        contentSlot++;
      }
    }

    lines.push({
      branchId: 'main',
      id: lineId,
      text: tokens.map((t) => t.text).join(''),
      startUs: lineStart,
      endUs: lineEnd,
      status: 'edited',
      tokens,
      ruby,
    });
  }

  return lines;
}

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx]!;
}

describe('LyricsStageCanvas 暂停态零空转、按需同步绘制与零逐帧字素切分回归测试', () => {
  function mountStage(initialLines: EditorLine[], audio: FakeAudioController, initialRecovering: RecoveringState | null = null) {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);

    let nextFrameId = 1;
    const rafCallbacks = new Map<number, FrameRequestCallback>();
    const requestFrame = vi.fn((cb: FrameRequestCallback) => {
      const id = nextFrameId++;
      rafCallbacks.set(id, cb);
      return id;
    });
    const cancelFrame = vi.fn((id: number) => {
      rafCallbacks.delete(id);
    });
    vi.stubGlobal('requestAnimationFrame', requestFrame);
    vi.stubGlobal('cancelAnimationFrame', cancelFrame);

    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    cleanup.push(() => {
      act(() => root.unmount());
      host.remove();
    });

    let setLinesExternal!: (next: EditorLine[]) => void;
    let setRecoveringExternal!: (next: RecoveringState | null) => void;
    let setModeExternal!: (next: 'timing' | 'edit') => void;

    function Harness() {
      const [lines, setLines] = useState(initialLines);
      const [recovering, setRecovering] = useState<RecoveringState | null>(initialRecovering);
      const [mode, setMode] = useState<'timing' | 'edit'>('timing');
      setLinesExternal = setLines;
      setRecoveringExternal = setRecovering;
      setModeExternal = setMode;

      const state = {
        lines,
        branchId: 'main',
        linesByBranch: { main: lines },
        selection: { lineId: lines[0]?.id ?? 'L0' },
        pendingCommands: 0,
      } as unknown as EditorState;
      const session = {
        state,
        applyEdits: vi.fn(async () => ({ applied: 0 })),
        command: vi.fn(async () => ({ changed: false })),
        supportsCommand: () => true,
      } as unknown as EditorSession;
      const noop = () => {};

      return (
        <LyricsStageCanvas
          state={state}
          session={session}
          marked={new Set()}
          mark={noop}
          index={indexLyrics(lines)}
          editTokens={null}
          setEditTokens={noop}
          performerMarkers={buildPerformerMarkers(undefined, lines, [])}
          mode={mode}
          audio={audio as unknown as AudioController}
          scrollMode="free"
          stageFontSize={42}
          openBeat={null}
          recovering={recovering}
          onSelect={noop}
          openStageMenuRef={createRef()}
          inlineEditingLineId={null}
          onInlineEditLine={noop}
          onOpenRubyPopover={noop}
          lineActions={{ run: noop, openLink: noop }}
          onClearLineTiming={noop}
          openPerformers={noop}
          stageRootRef={createRef()}
        />
      );
    }

    act(() => root.render(<Harness />));

    const flushFrame = () => {
      const entries = [...rafCallbacks.entries()];
      rafCallbacks.clear();
      for (const [, cb] of entries) cb(performance.now());
    };

    return {
      host,
      requestFrame,
      cancelFrame,
      pendingFrames: () => rafCallbacks.size,
      flushFrame,
      setLines: (next: EditorLine[]) => act(() => setLinesExternal(next)),
      setRecovering: (next: RecoveringState | null) => act(() => setRecoveringExternal(next)),
      setMode: (next: 'timing' | 'edit') => act(() => setModeExternal(next)),
    };
  }

  it('暂停状态下 rAF 回调次数为 0；跳转、编辑歌词与切换 recovering 均同步重绘且不启动 rAF', () => {
    const song = buildRubyDenseSong(3);
    const audio = new FakeAudioController();
    const { host, requestFrame, cancelFrame, pendingFrames, setLines, setRecovering } = mountStage(song, audio);

    // 1) 初始暂停挂载：0 次 rAF 调度
    expect(requestFrame).toHaveBeenCalledTimes(0);
    expect(pendingFrames()).toBe(0);

    // 2) 暂停状态下跳转至第 2 行中段：同步更新 --wipe 与 data-singing，依然 0 次 rAF
    const line1Start = song[1]!.startUs!;
    audio.seek(line1Start + 500_000);
    expect(requestFrame).toHaveBeenCalledTimes(0);
    const line1El = host.querySelector<HTMLElement>('[data-stage-line="L1"]')!;
    expect(line1El.dataset.singing).toBe('1');
    const line0Tok1 = host.querySelector<HTMLElement>('[data-wipe-tok][data-li="0"][data-ti="1"]')!;
    expect(line0Tok1.style.getPropertyValue('--wipe')).toBe('100.00%');

    // 3) 暂停状态下切换 recovering：recoverBannerRef 立即同步更新为 paused 文案，0 次 rAF
    setRecovering({
      target: { branchId: 'main', lineId: 'L1', tokenId: 'L1_T1' },
      readyAtUs: line1Start + 400_000,
      hasPrior: true,
    });
    expect(requestFrame).toHaveBeenCalledTimes(0);
    const recEl = host.querySelector<HTMLElement>('[data-rec-state]');
    expect(recEl?.dataset.recState).toBe('paused');
    expect(recEl?.textContent).toContain('已撤回');

    // 4) 暂停状态下修改 state.lines（清空第 1 行时间）：同步重编译并立即复位为 0.00%，0 次 rAF
    const edited = structuredClone(song);
    edited[0]!.tokens.forEach((t) => {
      delete t.startUs;
      delete t.endUs;
    });
    edited[0]!.ruby = [];
    setLines(edited);
    expect(requestFrame).toHaveBeenCalledTimes(0);
    const updatedLine0Tok1 = host.querySelector<HTMLElement>('[data-wipe-tok][data-li="0"][data-ti="1"]')!;
    expect(updatedLine0Tok1.style.getPropertyValue('--wipe')).toBe('0.00%');
    expect(cancelFrame).toHaveBeenCalledTimes(0);
  });

  it('播放启动 rAF 且播放帧内 Intl.Segmenter 调用次数为 0；暂停或切回 edit 模式立即取消 rAF', () => {
    const song = buildRubyDenseSong(5);
    const audio = new FakeAudioController();
    const { host, requestFrame, cancelFrame, pendingFrames, flushFrame, setMode } = mountStage(song, audio, {
      target: { branchId: 'main', lineId: 'L0', tokenId: 'L0_T1' },
      readyAtUs: 300_000,
      hasPrior: true,
    });

    expect(requestFrame).toHaveBeenCalledTimes(0);

    // 开始播放后监听 Intl.Segmenter.prototype.segment
    const segmentSpy = vi.spyOn(Intl.Segmenter.prototype, 'segment');
    audio.setPlaying(true);
    expect(requestFrame).toHaveBeenCalledTimes(1);
    expect(pendingFrames()).toBe(1);

    // 模拟 30 帧顺序播放推进
    for (let f = 1; f <= 30; f++) {
      audio.setPlayhead(f * 50_000);
      flushFrame();
    }
    expect(segmentSpy).toHaveBeenCalledTimes(0);

    const recEl = host.querySelector<HTMLElement>('[data-rec-state]');
    expect(recEl?.dataset.recState).toBe('ready');

    // 暂停音频：立即取消 rAF 且不再继续调度
    const rafCountAtPause = requestFrame.mock.calls.length;
    audio.setPlaying(false);
    expect(cancelFrame).toHaveBeenCalledTimes(1);
    expect(pendingFrames()).toBe(0);
    expect(recEl?.dataset.recState).toBe('paused');
    expect(requestFrame).toHaveBeenCalledTimes(rafCountAtPause);

    // 再次播放并切换回 edit 模式：立即取消 rAF 并清除 data-singing
    audio.setPlaying(true);
    expect(pendingFrames()).toBe(1);
    setMode('edit');
    expect(pendingFrames()).toBe(0);
    expect(host.querySelectorAll('[data-singing]').length).toBe(0);
  });
});

describe('120 行注音密集歌曲微基准测试（600 帧模拟播放）', () => {
  interface BenchEl {
    dataset: Record<string, string | undefined>;
    style: {
      wipe: string;
      setProperty: (name: string, value: string) => void;
    };
  }

  function createBenchDom(lines: readonly EditorLine[]) {
    const tokenEls: BenchEl[] = [];
    const rubyEls: BenchEl[] = [];

    for (let li = 0; li < lines.length; li++) {
      const line = lines[li]!;
      for (let ti = 0; ti < line.tokens.length; ti++) {
        const token = line.tokens[ti]!;
        const kind = classifyToken(token.text);
        tokenEls.push({
          dataset: { li: String(li), ti: String(ti), kind },
          style: {
            wipe: '',
            setProperty(_name: string, value: string) {
              this.wipe = value;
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
                  wipe: '',
                  setProperty(_name: string, value: string) {
                    this.wipe = value;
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

  /** 基线实现：复现优化前 LyricsStageCanvas.tsx:L357-L401 的每帧全曲扫描逻辑。 */
  function runBaselineTick(
    lines: readonly EditorLine[],
    wipeTokens: Array<{ el: BenchEl; lineIndex: number; tokenIndex: number; kind: string; lastWipe: string; lastActive: boolean }>,
    wipeRubies: Array<{ el: BenchEl; lineIndex: number; tokenIndex: number; segmentIndex: number; lastWipe: string }>,
    us: number,
  ): string | null {
    const baseProgressByKey = new Map<string, number>();
    for (const item of wipeTokens) {
      const line = lines[item.lineIndex];
      const token = line?.tokens[item.tokenIndex];
      if (!line || !token) continue;
      let progress = 0;
      if (item.kind === 'content') {
        const ruby = rubyOf(line, token.id);
        progress = computeTokenWipeProgress(token, ruby, us);
        baseProgressByKey.set(`${item.lineIndex}:${item.tokenIndex}`, progress);
      } else {
        progress = computeUntimedBridgeFill(line.tokens, item.tokenIndex, us);
      }
      const pct = `${(progress * 100).toFixed(2)}%`;
      if (pct !== item.lastWipe) {
        item.el.style.setProperty('--wipe', pct);
        item.lastWipe = pct;
      }
      const active = progress > 0.001 && progress < 0.999;
      if (active !== item.lastActive) {
        if (active) item.el.dataset.active = '1';
        else delete item.el.dataset.active;
        item.lastActive = active;
      }
    }
    for (const item of wipeRubies) {
      const line = lines[item.lineIndex];
      const token = line?.tokens[item.tokenIndex];
      const ruby = line && token ? rubyOf(line, token.id) : undefined;
      const seg = ruby?.segments[item.segmentIndex];
      if (!seg) continue;
      const baseFallback = baseProgressByKey.get(`${item.lineIndex}:${item.tokenIndex}`) ?? 0;
      const progress = computeRubySegmentWipeProgress(fromLyricTime(seg.time), baseFallback, us);
      const pct = `${(progress * 100).toFixed(2)}%`;
      if (pct !== item.lastWipe) {
        item.el.style.setProperty('--wipe', pct);
        item.lastWipe = pct;
      }
    }
    return lineAt(lines, us)?.id ?? null;
  }

  it('120 行 × 20 tokens（50% 多段注音）600 帧顺序播放：tick 耗时下降 >= 80% 且 0 次 Intl.Segmenter 调用', () => {
    const song = buildRubyDenseSong(120);
    const frameCount = 600;
    const frameStepUs = 16_667; // ~60fps across 10s of song (4 lines)

    // 1) 基线测量
    const baseDom = createBenchDom(song);
    const baseTokens = baseDom.tokenEls.map((el) => ({
      el,
      lineIndex: Number(el.dataset.li),
      tokenIndex: Number(el.dataset.ti),
      kind: el.dataset.kind!,
      lastWipe: '',
      lastActive: false,
    }));
    const baseRubies = baseDom.rubyEls.map((el) => ({
      el,
      lineIndex: Number(el.dataset.li),
      tokenIndex: Number(el.dataset.ti),
      segmentIndex: Number(el.dataset.si),
      lastWipe: '',
    }));

    // Warmup JIT & 轻量计数器验证基线单帧 Intl.Segmenter 调用次数（避免 100 万次 mock.calls 扭曲耗时）
    const origSegment = Intl.Segmenter.prototype.segment;
    let baseSingleFrameSegmentCalls = 0;
    Intl.Segmenter.prototype.segment = function (input: string) {
      baseSingleFrameSegmentCalls++;
      return origSegment.call(this, input);
    };
    try {
      runBaselineTick(song, baseTokens, baseRubies, 0);
    } finally {
      Intl.Segmenter.prototype.segment = origSegment;
    }
    const baseSegmentCalls = baseSingleFrameSegmentCalls * frameCount;

    // 1) 基线 600 帧纯耗时测量
    const baseSamples: number[] = [];
    for (let f = 1; f <= frameCount; f++) {
      const us = f * frameStepUs;
      const t0 = performance.now();
      runBaselineTick(song, baseTokens, baseRubies, us);
      baseSamples.push(performance.now() - t0);
    }

    // 2) 预编译调度表 600 帧测量
    const optDom = createBenchDom(song);
    const schedule = compileWipeSchedule(song, optDom.root);

    // 首次全量绘制（等同挂载/跳转）
    paintWipeSchedule(schedule, 0, true);

    let optSegmentCalls = 0;
    Intl.Segmenter.prototype.segment = function (input: string) {
      optSegmentCalls++;
      return origSegment.call(this, input);
    };
    const optSamples: number[] = [];
    let totalVisitedLines = 0;
    try {
      for (let f = 1; f <= frameCount; f++) {
        const us = f * frameStepUs;
        const t0 = performance.now();
        paintWipeSchedule(schedule, us, false);
        optSamples.push(performance.now() - t0);
        totalVisitedLines += schedule.lastVisitedLineCount;
      }
    } finally {
      Intl.Segmenter.prototype.segment = origSegment;
    }

    // 校验最终帧 DOM 状态与基线 100% 一致
    for (let i = 0; i < baseDom.tokenEls.length; i++) {
      expect(optDom.tokenEls[i]!.style.wipe).toBe(baseDom.tokenEls[i]!.style.wipe);
      expect(optDom.tokenEls[i]!.dataset.active).toBe(baseDom.tokenEls[i]!.dataset.active);
    }
    for (let i = 0; i < baseDom.rubyEls.length; i++) {
      expect(optDom.rubyEls[i]!.style.wipe).toBe(baseDom.rubyEls[i]!.style.wipe);
    }

    baseSamples.sort((a, b) => a - b);
    optSamples.sort((a, b) => a - b);
    const baseP50 = percentile(baseSamples, 50);
    const baseP95 = percentile(baseSamples, 95);
    const optP50 = percentile(optSamples, 50);
    const optP95 = percentile(optSamples, 95);
    const p50Reduction = baseP50 > 0 ? ((baseP50 - optP50) / baseP50) * 100 : 100;
    const p95Reduction = baseP95 > 0 ? ((baseP95 - optP95) / baseP95) * 100 : 100;
    const avgVisitedLines = totalVisitedLines / frameCount;

    console.info(
      `[wipe-schedule benchmark] 120 lines x 20 tokens, 600 frames | ` +
        `baseline p50=${baseP50.toFixed(4)}ms p95=${baseP95.toFixed(4)}ms segmentCalls=${baseSegmentCalls} | ` +
        `optimized p50=${optP50.toFixed(4)}ms p95=${optP95.toFixed(4)}ms segmentCalls=${optSegmentCalls} | ` +
        `reduction p50=${p50Reduction.toFixed(1)}% p95=${p95Reduction.toFixed(1)}% avgVisitedLines=${avgVisitedLines.toFixed(2)}`,
    );

    expect(baseSegmentCalls).toBeGreaterThan(0);
    expect(optSegmentCalls).toBe(0);
    expect(avgVisitedLines).toBeLessThanOrEqual(2);
    expect(p50Reduction).toBeGreaterThanOrEqual(80);
    expect(p95Reduction).toBeGreaterThanOrEqual(80);
  }, 30_000);
});
