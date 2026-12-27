// 时间轴升级回归测试：覆盖高倍缩放 PCM 切片、STFT Tile LRU 与实时 LUT 重着色、
// 覆盖式声学舞台只读/编排/外观命中边界、固定播放头全流程状态转换与 M3 亮/暗/鲜明主题对比度。

import { describe, expect, it } from 'vitest';
import { AudioAnalysisEngine, type AnalysisWorkerLike } from '../../src/editor/audio/audio-analysis-engine';
import type { AudioAnalysisRequest, AudioAnalysisResponse } from '../../src/editor/audio/audio-analysis-protocol';
import { buildBranchTracks } from '../../src/editor/model/branch-tracks';
import {
  DEFAULT_PLAYHEAD_ANCHOR_RATIO,
  followFixedPlayhead,
  minimapPanToViewport,
  shrinkingFirst,
  snapTargetUs,
  viewportToMinimap,
  type Viewport,
} from '../../src/editor/model/timeline';
import {
  OVERLAY_MIN_STAGE_HEIGHT,
  computeOverlayStageGeometry,
  hitTestOverlayStage,
} from '../../src/editor/model/timeline-overlay-layout';
import {
  applyPlayheadViewport,
  createPlayheadFollowState,
  isPlayheadDetached,
  onManualBrowse,
  reattachPlayhead,
  setFixedPlayheadEnabled,
} from '../../src/editor/model/timeline-playhead';
import { md3Palette } from '../../src/editor/theme/skins/md3/scheme';
import { contrastRatio, type Rgb } from '../../src/editor/theme/rgb';
import { buildTimelinePalette } from '../../src/editor/theme/timeline';

class RecordingWorker implements AnalysisWorkerLike {
  readonly sent: AudioAnalysisRequest[] = [];
  private listeners: Array<(event: { data: AudioAnalysisResponse }) => void> = [];

  postMessage(message: AudioAnalysisRequest): void {
    this.sent.push(message);
  }

  addEventListener(type: 'message' | 'error', listener: (event: never) => void): void {
    if (type === 'message') {
      this.listeners.push(listener as unknown as (event: { data: AudioAnalysisResponse }) => void);
    }
  }

  emit(data: AudioAnalysisResponse): void {
    for (const listener of this.listeners) listener({ data });
  }

  terminate(): void {}
}

function parseRgb(css: string): Rgb {
  const m = /rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/.exec(css);
  if (!m) throw new Error(`Expected rgb(a), got: ${css}`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

describe('时间轴回归测试：声学引擎缓存与高倍缩放 PCM', () => {
  it('切换频谱色带/dB 范围复用已缓存 Tile 矩阵，零重复 FFT 请求', () => {
    const worker = new RecordingWorker();
    const engine = new AudioAnalysisEngine({ createWorker: () => worker });
    const mockBuffer = {
      sampleRate: 44_100,
      numberOfChannels: 2,
      length: 44_100 * 15,
      getChannelData: () => new Float32Array(44_100 * 15),
    } as unknown as AudioBuffer;

    engine.attachBuffer(mockBuffer);
    worker.emit({
      type: 'ready',
      generation: 1,
      sampleRate: 44_100,
      sampleCount: 44_100 * 15,
      channelCount: 2,
    });

    // 首次请求 [0, 8s] 视口：触发概览与 Tile 0
    engine.getSpectrogramRenderables(0, 8_000_000, 'inferno', -85, -10);
    expect(worker.sent.filter((m) => m.type === 'requestSpectrogramTile' && m.tileIndex === 0)).toHaveLength(1);

    // Worker 返回 Tile 0 原始矩阵
    worker.emit({
      type: 'spectrogramTile',
      generation: 1,
      tileIndex: 0,
      matrix: { startUs: 0, endUs: 10_000_000, columns: 10, bands: 8, data: new Uint8Array(80).fill(180) },
    });

    // 切换为 viridis 与不同 dB 范围，不得再次请求 Tile 0 FFT
    engine.getSpectrogramRenderables(0, 8_000_000, 'viridis', -70, -10);
    engine.getSpectrogramRenderables(0, 8_000_000, 'turbo', -95, -5);
    expect(worker.sent.filter((m) => m.type === 'requestSpectrogramTile' && m.tileIndex === 0)).toHaveLength(1);

    // 高倍缩放请求原始 PCM 切片：缓存命中后复用，不重复向 Worker 发起相同切片请求
    expect(engine.queryPcmSlice('mix', 1_000_000, 1_200_000, 1000)).toBeUndefined();
    const pcmReqs = worker.sent.filter((m) => m.type === 'requestPcmSlice');
    expect(pcmReqs).toHaveLength(1);
    const req = pcmReqs[0]!;
    if (req.type === 'requestPcmSlice') {
      worker.emit({
        type: 'pcmSlice',
        generation: 1,
        slice: {
          requestId: req.requestId,
          source: 'mix',
          startSample: req.startSample,
          sampleRate: 44_100,
          strideSamples: 1,
          mono: new Float32Array(req.endSample - req.startSample),
        },
      });
    }
    const cached = engine.queryPcmSlice('mix', 1_050_000, 1_150_000, 1000);
    expect(cached).toBeDefined();
    expect(worker.sent.filter((m) => m.type === 'requestPcmSlice')).toHaveLength(1);

    engine.dispose();
  });

  it('并发 PCM 切片按 requestId 缓存，较早响应不会占用较新的请求键', () => {
    const worker = new RecordingWorker();
    const engine = new AudioAnalysisEngine({ createWorker: () => worker });
    const mockBuffer = {
      sampleRate: 44_100,
      numberOfChannels: 1,
      length: 44_100 * 15,
      getChannelData: () => new Float32Array(44_100 * 15),
    } as unknown as AudioBuffer;

    engine.attachBuffer(mockBuffer);
    worker.emit({
      type: 'ready',
      generation: 1,
      sampleRate: 44_100,
      sampleCount: 44_100 * 15,
      channelCount: 1,
    });

    engine.queryPcmSlice('mix', 1_000_000, 1_200_000, 1000);
    engine.queryPcmSlice('mix', 5_000_000, 5_200_000, 1000);
    const requests = worker.sent.filter((message) => message.type === 'requestPcmSlice');
    expect(requests).toHaveLength(2);
    const first = requests[0]!;
    const second = requests[1]!;
    if (first.type !== 'requestPcmSlice' || second.type !== 'requestPcmSlice') throw new Error('Expected PCM requests');

    worker.emit({
      type: 'pcmSlice',
      generation: 1,
      slice: {
        requestId: first.requestId,
        source: first.source,
        startSample: first.startSample,
        sampleRate: 44_100,
        strideSamples: 1,
        mono: new Float32Array(first.endSample - first.startSample),
      },
    });

    const pendingSecond = engine.queryPcmSlice('mix', 5_000_000, 5_200_000, 1000);
    expect(pendingSecond?.startSample).toBe(first.startSample);
    worker.emit({
      type: 'pcmSlice',
      generation: 1,
      slice: {
        requestId: second.requestId,
        source: second.source,
        startSample: second.startSample,
        sampleRate: 44_100,
        strideSamples: 1,
        mono: new Float32Array(second.endSample - second.startSample),
      },
    });

    const cachedSecond = engine.queryPcmSlice('mix', 5_000_000, 5_200_000, 1000);
    expect(cachedSecond?.startSample).toBe(second.startSample);
    engine.dispose();
  });
});

describe('时间轴回归测试：覆盖式舞台只读/编排/外观与联动提交顺序', () => {
  const viewport: Viewport = { startUs: 0, usPerPx: 10_000, widthPx: 1000 };

  it('只读模式（编排页/外观页）禁用边界拖拽与整行平移，但保留点选、片段轨点击与空白框选', () => {
    const geo = computeOverlayStageGeometry({ showRuby: false, clipTrackCount: 2, totalHeight: 160 });
    expect(geo.stage.height).toBeGreaterThanOrEqual(OVERLAY_MIN_STAGE_HEIGHT);

    const data = {
      lines: [{ id: 'l1', lineId: 'l1', startUs: 1_000_000, endUs: 3_000_000 }],
      tokens: [{ id: 't1', lineId: 'l1', tokenId: 't1', startUs: 1_000_000, endUs: 2_000_000 }],
      ruby: [],
      clipTracks: [
        [{ id: 'clip-1', bandId: 'clip-1', startUs: 500_000, endUs: 2_500_000 }],
        [{ id: 'lead-1', bandId: 'lead-1', startUs: 200_000, endUs: 800_000 }],
      ],
    };
    const readOnly = { lineEdge: false, lineShift: false, tokenEdge: false, rubyEdge: false };

    // 行顶条边界点下退化为 lineBody（shiftable: false）
    const lineHit = hitTestOverlayStage(geo, viewport, 100, geo.lineBar.top + 8, data, readOnly);
    expect(lineHit).toEqual({ kind: 'lineBody', line: data.lines[0], shiftable: false });

    // 核心声学区切分线处不命中 tokenEdge，而是 acousticEmpty（供外观页/编排页框选）
    const coreHit = hitTestOverlayStage(geo, viewport, 200, geo.acousticCore.top + 15, data, readOnly);
    expect(coreHit).toEqual({ kind: 'acousticEmpty', inLineBand: false });

    // 底部第二条轨（前奏轨）准确命中
    const leadInHit = hitTestOverlayStage(
      geo,
      viewport,
      50,
      geo.clipsTop + geo.clipTrackHeight + 8,
      data,
      readOnly,
    );
    expect(leadInHit).toEqual({ kind: 'clipTrack', trackIndex: 1, bandId: 'lead-1' });
  });

  it('跟随主歌词的行（follow=true）不可拖边界也不可整行平移', () => {
    const geo = computeOverlayStageGeometry({ showRuby: false, clipTrackCount: 0 });
    const followLine = { id: 'f1', lineId: 'f1', startUs: 1_000_000, endUs: 3_000_000, follow: true };
    const hit = hitTestOverlayStage(
      geo,
      viewport,
      100,
      geo.lineBar.top + 10,
      { lines: [followLine], tokens: [], ruby: [] },
      { lineEdge: true, lineShift: true, tokenEdge: true, rubyEdge: true },
    );
    expect(hit).toEqual({ kind: 'lineBody', line: followLine, shiftable: false });
  });

  it('共用边界向右/向左拖动时 shrinkingFirst 始终先缩小、再扩张', () => {
    const shared = [
      { id: 'left', edge: 'end' as const },
      { id: 'right', edge: 'start' as const },
    ];
    // 向右拖：右边先收缩起点
    expect(shrinkingFirst(shared, 2_000_000, 2_200_000).map((t) => t.id)).toEqual(['right', 'left']);
    // 向左拖：左边先收缩终点
    expect(shrinkingFirst(shared, 2_000_000, 1_800_000).map((t) => t.id)).toEqual(['left', 'right']);
  });
});

describe('时间轴回归测试：固定播放头与 Minimap 联动及多分支排序', () => {
  it('播放中拖 Minimap 触发脱锁，点击回到播放头后以 32% 锚点复锁', () => {
    const durationUs = 60_000_000;
    let vp: Viewport = { startUs: 0, usPerPx: 10_000, widthPx: 1000 };
    let followState = createPlayheadFollowState(true);

    // 播放至 10s，自动滚到 10s - 3.2s = 6.8s
    vp = applyPlayheadViewport(vp, 10_000_000, true, followState, durationUs);
    expect(vp.startUs).toBe(10_000_000 - 10_000_000 * DEFAULT_PLAYHEAD_ANCHOR_RATIO);

    // 拖动 Minimap 到 75% 处 → 脱锁，播放头前进至 11s 时视口不得弹回
    vp = minimapPanToViewport(0.75, vp, durationUs);
    followState = onManualBrowse(followState, true);
    expect(isPlayheadDetached(followState)).toBe(true);
    const detachedStart = vp.startUs;
    vp = applyPlayheadViewport(vp, 11_000_000, true, followState, durationUs);
    expect(vp.startUs).toBe(detachedStart);

    // Minimap 归一化窗口准确反映脱锁后的视口位置
    const mm = viewportToMinimap(vp, durationUs);
    expect(mm.clampedStartRatio).toBeGreaterThan(0.5);

    // 点击「回到播放头」复锁并回锚到 11s 的 32% 位置
    followState = reattachPlayhead(followState);
    vp = followFixedPlayhead(vp, 11_000_000, followState.anchorRatio);
    expect(vp.startUs).toBe(11_000_000 - 10_000_000 * DEFAULT_PLAYHEAD_ANCHOR_RATIO);

    // 关闭固定播放头后恢复非锁状态
    followState = setFixedPlayheadEnabled(followState, false);
    expect(followState.mode).toBe('off');
  });

  it('瞬态吸附边界与多分支空数据安全处理', () => {
    expect(snapTargetUs(1_000_000, { mode: 'onset', onsetsUs: new Float64Array(0), usPerPx: 5000 })).toEqual({
      us: 1_000_000,
      snappedTo: 'none',
    });
    expect(
      buildBranchTracks({ branches: undefined, primaryBranchId: undefined, activeBranchId: 'p', linesByBranch: {} }),
    ).toEqual([]);
  });

  it('M3 鲜明模式（vivid）与柔和模式在亮/暗与深色频谱下保持可读对比度', () => {
    for (const vivid of [false, true]) {
      for (const dark of [false, true]) {
        const roles = md3Palette.buildScheme({ seed: '#FF5722', dark, vivid });
        const vars = new Map<string, string>();
        for (const [role, hex] of Object.entries(roles)) {
          const n = Number.parseInt(hex.slice(1), 16);
          vars.set(`--${role}-rgb`, `${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}`);
        }
        const pal = buildTimelinePalette((name) => vars.get(name) ?? '', { spectrogramBackdrop: true });
        expect(contrastRatio(parseRgb(pal.lineBarFill), parseRgb(pal.lineBarText))).toBeGreaterThanOrEqual(7);
        expect(contrastRatio(parseRgb(pal.rubyCapsuleFill), parseRgb(pal.rubyCapsuleText))).toBeGreaterThanOrEqual(7);
      }
    }
  });
});
