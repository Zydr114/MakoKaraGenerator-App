// 声学分析主线程引擎：管理 Web Worker 生命周期、Tile LRU 缓存、实时色带 LUT 重着色与 Observable 通知。

import { ObservableValue } from '../../client';
import type { SpectrogramColorMap } from '../timeline/timeline-preferences';
import {
  buildSpectrogramLut,
  colorizeSpectrogramToRgba,
  queryRmsPyramidColumns,
  queryWorldAlignedPyramid,
  type ColumnWaveform,
  type WorldAlignedWaveform,
} from './audio-analysis-dsp';
import {
  STFT_TILE_DURATION_US,
  type AudioAnalysisRequest,
  type AudioAnalysisResponse,
  type AudioAnalysisSource,
  type PcmSliceData,
  type PitchContourData,
  type SpectrogramMatrix,
  type WaveformPyramidData,
} from './audio-analysis-protocol';

export interface AnalysisWorkerLike {
  postMessage(message: AudioAnalysisRequest, transfer?: Transferable[]): void;
  addEventListener(type: 'message', listener: (event: { data: AudioAnalysisResponse }) => void): void;
  addEventListener(type: 'error', listener: (event: { message?: string }) => void): void;
  terminate(): void;
}

export interface RenderedSpectrogramTile {
  startUs: number;
  endUs: number;
  image: ImageBitmap | HTMLCanvasElement;
}

export interface AudioAnalysisOptions {
  /** 惰性解码器：仅在真正需要高级声学分析且尚未绑定 AudioBuffer 时调用，与 AudioController 共享预算与缓存。 */
  decodeAudio?: (() => Promise<AudioBuffer>) | undefined;
  /** 测试可注入假 Worker；默认在浏览器中创建模块 Worker。 */
  createWorker?: (() => AnalysisWorkerLike) | undefined;
  /** 最大保留原始 STFT Tile 数量（每 Tile 10s）。 */
  maxCachedTiles?: number | undefined;
  /** 最大保留着色后的 ImageBitmap 数量。 */
  maxCachedBitmaps?: number | undefined;
}

const DEFAULT_MAX_TILES = 24;
const DEFAULT_MAX_BITMAPS = 24;
const MAX_PCM_SLICES = 4;

class LruCache<K, V> {
  private readonly map = new Map<K, V>();
  constructor(
    private readonly capacity: number,
    private readonly onEvict?: (value: V) => void,
  ) {}

  get(key: K): V | undefined {
    const val = this.map.get(key);
    if (val === undefined) return undefined;
    this.map.delete(key);
    this.map.set(key, val);
    return val;
  }

  has(key: K): boolean {
    return this.map.has(key);
  }

  set(key: K, value: V): void {
    const prev = this.map.get(key);
    if (prev !== undefined) {
      this.map.delete(key);
      if (prev !== value) this.onEvict?.(prev);
    }
    this.map.set(key, value);
    while (this.map.size > this.capacity) {
      const oldestKey = this.map.keys().next().value;
      if (oldestKey === undefined) break;
      const oldestVal = this.map.get(oldestKey)!;
      this.map.delete(oldestKey);
      this.onEvict?.(oldestVal);
    }
  }

  clear(): void {
    for (const val of this.map.values()) this.onEvict?.(val);
    this.map.clear();
  }
}

function closeRenderedImage(image: ImageBitmap | HTMLCanvasElement): void {
  if (typeof ImageBitmap !== 'undefined' && image instanceof ImageBitmap) {
    image.close();
  }
}

function renderMatrixToCanvas(matrix: SpectrogramMatrix, lut: Uint8ClampedArray): HTMLCanvasElement | undefined {
  if (typeof document === 'undefined' || matrix.columns <= 0 || matrix.bands <= 0) return undefined;
  const canvas = document.createElement('canvas');
  canvas.width = matrix.columns;
  canvas.height = matrix.bands;
  const ctx = canvas.getContext('2d');
  if (!ctx) return undefined;
  const rgba = colorizeSpectrogramToRgba(matrix, lut);
  const imageData = new ImageData(new Uint8ClampedArray(rgba), matrix.columns, matrix.bands);
  ctx.putImageData(imageData, 0, 0);
  return canvas;
}

export class AudioAnalysisEngine {
  /** 每次有新分析产物（金字塔、频谱 Tile、瞬态、音高或 PCM 切片）就绪时递增，驱动画布重绘。 */
  readonly version$ = new ObservableValue(0);

  private readonly decodeAudio?: (() => Promise<AudioBuffer>) | undefined;
  private readonly createWorker?: (() => AnalysisWorkerLike) | undefined;
  private worker?: AnalysisWorkerLike | undefined;
  private generation = 0;
  private disposed = false;

  private status: 'idle' | 'initializing' | 'ready' | 'unavailable' = 'idle';
  private unavailableReason?: string | undefined;
  private attached = false;
  private initStarted = false;

  private sampleRate = 0;
  private sampleCount = 0;
  private channelCount = 0;

  private readonly pyramids = new Map<AudioAnalysisSource, WaveformPyramidData>();
  private readonly requestedPyramids = new Set<AudioAnalysisSource>();

  private overviewMatrix?: SpectrogramMatrix | undefined;
  private overviewRequested = false;

  private readonly tileMatrices: LruCache<number, SpectrogramMatrix>;
  private readonly inflightTiles = new Set<number>();

  private readonly bitmapCache: LruCache<string, RenderedSpectrogramTile>;
  private readonly bitmapPending = new Set<string>();
  private readonly lutCache = new Map<string, Uint8ClampedArray>();

  private onsetsUs?: Float64Array | undefined;
  private onsetsRequested = false;

  private pitchContour?: PitchContourData | undefined;
  private pitchRequested = false;

  private readonly pcmSlices = new LruCache<string, PcmSliceData>(MAX_PCM_SLICES);
  private lastPcmSlice?: PcmSliceData | undefined;
  private pcmRequestSeq = 0;
  private readonly pendingPcmRequests = new Map<number, string>();
  private readonly pendingPostInit: AudioAnalysisRequest[] = [];

  constructor(options: AudioAnalysisOptions = {}) {
    this.decodeAudio = options.decodeAudio;
    this.createWorker = options.createWorker;
    this.tileMatrices = new LruCache(options.maxCachedTiles ?? DEFAULT_MAX_TILES);
    this.bitmapCache = new LruCache(options.maxCachedBitmaps ?? DEFAULT_MAX_BITMAPS, (item) =>
      closeRenderedImage(item.image),
    );
  }

  get state(): 'idle' | 'initializing' | 'ready' | 'unavailable' {
    return this.status;
  }

  get reason(): string | undefined {
    return this.unavailableReason;
  }

  get audioInfo(): { sampleRate: number; sampleCount: number; channelCount: number } {
    return { sampleRate: this.sampleRate, sampleCount: this.sampleCount, channelCount: this.channelCount };
  }

  /** 直接绑定已解码的 AudioBuffer（与 AudioController 共享解码结果，零重复解码）。 */
  attachBuffer(buffer: AudioBuffer): void {
    if (this.disposed || this.attached || this.status === 'unavailable') return;
    const worker = this.ensureWorker();
    if (!worker) return;

    this.attached = true;
    this.status = 'initializing';
    const generation = ++this.generation;
    const count = Math.min(2, Math.max(1, buffer.numberOfChannels));
    const channels: Float32Array[] = [];
    const transfer: Transferable[] = [];
    for (let i = 0; i < count; i++) {
      // 复制一份安全 Transferable 缓冲，不破坏 AudioBuffer 原始通道数据
      const copy = buffer.getChannelData(i).slice();
      channels.push(copy);
      transfer.push(copy.buffer);
    }
    this.sampleRate = buffer.sampleRate;
    this.sampleCount = channels[0]?.length ?? 0;
    this.channelCount = count;
    worker.postMessage({ type: 'init', generation, sampleRate: buffer.sampleRate, channels }, transfer);
  }

  /** 按需触发惰性解码与 Worker 初始化；失败时安全降级为 unavailable。 */
  ensureInitialized(): void {
    if (this.disposed || this.attached || this.initStarted || this.status === 'unavailable') return;
    if (!this.decodeAudio) return;
    if (!this.ensureWorker()) return;

    this.initStarted = true;
    this.status = 'initializing';
    void this.decodeAudio()
      .then((buffer) => {
        if (this.disposed) return;
        this.attachBuffer(buffer);
      })
      .catch((error: unknown) => {
        if (this.disposed) return;
        this.status = 'unavailable';
        this.unavailableReason = error instanceof Error ? error.message : String(error);
        this.bump();
      });
  }

  /** 查询双层 Peak+RMS 波形列；若尚未计算则自动异步请求并在就绪时通过 version$ 通知。 */
  queryWaveformColumns(
    source: AudioAnalysisSource,
    channelMode: 'mono' | 'stereo',
    startUs: number,
    usPerPx: number,
    columns: number,
  ): { mono: ColumnWaveform; stereo?: [ColumnWaveform, ColumnWaveform] | undefined } | undefined {
    const pyramid = this.pyramids.get(source);
    if (!pyramid) {
      this.requestWaveform(source);
      return undefined;
    }
    const mono = queryRmsPyramidColumns(
      pyramid.mono,
      pyramid.sampleRate,
      pyramid.sampleCount,
      startUs,
      usPerPx,
      columns,
    );
    if (channelMode === 'stereo' && pyramid.stereo) {
      const left = queryRmsPyramidColumns(
        pyramid.stereo[0],
        pyramid.sampleRate,
        pyramid.sampleCount,
        startUs,
        usPerPx,
        columns,
      );
      const right = queryRmsPyramidColumns(
        pyramid.stereo[1],
        pyramid.sampleRate,
        pyramid.sampleCount,
        startUs,
        usPerPx,
        columns,
      );
      return { mono, stereo: [left, right] };
    }
    return { mono };
  }

  /**
   * 按世界时间固定网格查询 Peak+RMS 波形，避免固定播放头平滑滚屏时的列相位混叠抖动。
   */
  queryWorldAlignedWaveform(
    source: AudioAnalysisSource,
    channelMode: 'mono' | 'stereo',
    startUs: number,
    endUs: number,
    usPerPx: number,
    targetSpacingPx = 1.5,
  ): { mono: WorldAlignedWaveform; stereo?: [WorldAlignedWaveform, WorldAlignedWaveform] | undefined } | undefined {
    const pyramid = this.pyramids.get(source);
    if (!pyramid) {
      this.requestWaveform(source);
      return undefined;
    }
    const mono = queryWorldAlignedPyramid(
      pyramid.mono,
      pyramid.sampleRate,
      pyramid.sampleCount,
      startUs,
      endUs,
      usPerPx,
      targetSpacingPx,
    );
    if (channelMode === 'stereo' && pyramid.stereo) {
      const left = queryWorldAlignedPyramid(
        pyramid.stereo[0],
        pyramid.sampleRate,
        pyramid.sampleCount,
        startUs,
        endUs,
        usPerPx,
        targetSpacingPx,
      );
      const right = queryWorldAlignedPyramid(
        pyramid.stereo[1],
        pyramid.sampleRate,
        pyramid.sampleCount,
        startUs,
        endUs,
        usPerPx,
        targetSpacingPx,
      );
      return { mono, stereo: [left, right] };
    }
    return { mono };
  }

  /** 高倍缩放时获取包含当前视口的原始 PCM 采样切片（未命中时异步请求并先返回最近可用切片）。 */
  queryPcmSlice(
    source: AudioAnalysisSource,
    startUs: number,
    endUs: number,
    maxPoints: number,
  ): PcmSliceData | undefined {
    if (this.status !== 'ready' || this.sampleRate <= 0) {
      this.ensureInitialized();
      return undefined;
    }
    const clampedStartUs = Math.max(0, startUs);
    const clampedEndUs = Math.max(clampedStartUs, endUs);
    const startSample = Math.max(0, Math.floor((clampedStartUs / 1_000_000) * this.sampleRate));
    const endSample = Math.min(this.sampleCount, Math.ceil((clampedEndUs / 1_000_000) * this.sampleRate));
    if (endSample <= startSample) return undefined;

    // 量化请求边界（按 1/4 视口扩展缓冲区），减少平滑拖动时的高频重复切片请求
    const span = Math.max(64, endSample - startSample);
    const pad = Math.round(span * 0.35);
    const reqStart = Math.max(0, startSample - pad);
    const reqEnd = Math.min(this.sampleCount, endSample + pad);
    const bucketSize = Math.max(64, Math.pow(2, Math.floor(Math.log2(span))));
    const key = `${source}:${Math.floor(reqStart / bucketSize)}:${Math.ceil(reqEnd / bucketSize)}:${Math.round(maxPoints / 256)}`;

    const exact = this.pcmSlices.get(key);
    if (exact) return exact;

    if (
      this.lastPcmSlice &&
      this.lastPcmSlice.source === source &&
      this.lastPcmSlice.startSample <= startSample &&
      this.lastPcmSlice.startSample + this.lastPcmSlice.mono.length * this.lastPcmSlice.strideSamples >= endSample
    ) {
      return this.lastPcmSlice;
    }

    const alreadyPending = [...this.pendingPcmRequests.values()].includes(key);
    if (!alreadyPending) {
      const requestId = ++this.pcmRequestSeq;
      this.pendingPcmRequests.set(requestId, key);
      this.send({
        type: 'requestPcmSlice',
        generation: this.generation,
        requestId,
        source,
        startSample: reqStart,
        endSample: reqEnd,
        maxPoints: Math.min(8192, Math.max(512, maxPoints * 2)),
      });
    }
    return this.lastPcmSlice?.source === source ? this.lastPcmSlice : undefined;
  }

  /** 获取当前视口所需的高清频谱渲染切片（未就绪时自动降级展示全曲概览并异步加载缺失 Tile）。 */
  getSpectrogramRenderables(
    startUs: number,
    endUs: number,
    colorMap: SpectrogramColorMap,
    minDb: number,
    maxDb: number,
  ): {
    overview?: RenderedSpectrogramTile | undefined;
    tiles: RenderedSpectrogramTile[];
  } {
    if (this.status !== 'ready') {
      this.ensureInitialized();
      this.requestOverview();
      return { tiles: [] };
    }

    if (!this.overviewMatrix) this.requestOverview();
    const overview = this.overviewMatrix
      ? this.getOrRenderBitmap('overview', this.overviewMatrix, colorMap, minDb, maxDb)
      : undefined;

    const totalDurationUs = (this.sampleCount / Math.max(1, this.sampleRate)) * 1_000_000;
    const clampedStart = Math.max(0, startUs);
    const clampedEnd = Math.min(totalDurationUs, Math.max(clampedStart, endUs));
    const firstTile = Math.floor(clampedStart / STFT_TILE_DURATION_US);
    const lastTile = Math.floor(Math.max(0, clampedEnd - 1) / STFT_TILE_DURATION_US);

    const tiles: RenderedSpectrogramTile[] = [];
    // 当一次可视范围超过 80 秒（8 个 Tile）时只画概览，避免缩放全曲时一次性触发几十个高精 Tile
    const shouldFetchTiles = clampedEnd - clampedStart <= STFT_TILE_DURATION_US * 8;
    if (shouldFetchTiles && clampedEnd > clampedStart) {
      for (let tileIndex = firstTile; tileIndex <= lastTile; tileIndex++) {
        const matrix = this.tileMatrices.get(tileIndex);
        if (matrix) {
          const rendered = this.getOrRenderBitmap(`tile:${tileIndex}`, matrix, colorMap, minDb, maxDb);
          if (rendered) tiles.push(rendered);
        } else if (!this.inflightTiles.has(tileIndex)) {
          this.inflightTiles.add(tileIndex);
          this.send({ type: 'requestSpectrogramTile', generation: this.generation, tileIndex });
        }
      }
    }

    return { overview, tiles };
  }

  /** 获取瞬态 Onset 时间戳数组（微秒）；尚未计算时异步触发。 */
  getOnsetsUs(): Float64Array | undefined {
    if (this.onsetsUs) return this.onsetsUs;
    if (!this.onsetsRequested) {
      this.onsetsRequested = true;
      this.ensureInitialized();
      this.send({ type: 'requestOnsets', generation: this.generation });
    }
    return undefined;
  }

  /** 获取人声 F0 音高轮廓；尚未计算时异步触发。 */
  getPitchContour(): PitchContourData | undefined {
    if (this.pitchContour) return this.pitchContour;
    if (!this.pitchRequested) {
      this.pitchRequested = true;
      this.ensureInitialized();
      this.send({ type: 'requestPitch', generation: this.generation });
    }
    return undefined;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.generation++;
    this.worker?.terminate();
    this.worker = undefined;
    this.pyramids.clear();
    this.requestedPyramids.clear();
    this.tileMatrices.clear();
    this.inflightTiles.clear();
    this.bitmapCache.clear();
    this.bitmapPending.clear();
    this.lutCache.clear();
    this.pcmSlices.clear();
    this.pendingPcmRequests.clear();
    this.pendingPostInit.length = 0;
    this.overviewMatrix = undefined;
    this.onsetsUs = undefined;
    this.pitchContour = undefined;
    this.lastPcmSlice = undefined;
  }

  private requestWaveform(source: AudioAnalysisSource): void {
    if (this.requestedPyramids.has(source)) return;
    this.requestedPyramids.add(source);
    this.ensureInitialized();
    this.send({ type: 'requestWaveform', generation: this.generation, source });
  }

  private requestOverview(): void {
    if (this.overviewRequested) return;
    this.overviewRequested = true;
    this.send({ type: 'requestSpectrogramOverview', generation: this.generation });
  }

  private ensureWorker(): AnalysisWorkerLike | undefined {
    if (this.worker) return this.worker;
    if (this.createWorker) {
      this.worker = this.createWorker();
    } else if (typeof Worker !== 'undefined') {
      try {
        this.worker = new Worker(new URL('./audio-analysis.worker.ts', import.meta.url), {
          type: 'module',
        }) as unknown as AnalysisWorkerLike;
      } catch (error) {
        this.status = 'unavailable';
        this.unavailableReason = error instanceof Error ? error.message : String(error);
        return undefined;
      }
    } else {
      this.status = 'unavailable';
      this.unavailableReason = '当前运行环境不支持 Web Worker';
      return undefined;
    }

    this.worker.addEventListener('message', (event) => this.handleResponse(event.data));
    this.worker.addEventListener('error', (event) => {
      if (this.disposed) return;
      this.status = 'unavailable';
      this.unavailableReason = event.message || '声学分析 Worker 运行异常';
      this.bump();
    });
    return this.worker;
  }

  private send(req: AudioAnalysisRequest): void {
    if (this.disposed || this.status === 'unavailable') return;
    if (this.status !== 'ready') {
      // 去重入队，待 Worker ready 后统一发出
      this.pendingPostInit.push(req);
      return;
    }
    this.worker?.postMessage({ ...req, generation: this.generation });
  }

  private handleResponse(res: AudioAnalysisResponse): void {
    if (this.disposed || res.generation !== this.generation) return;

    switch (res.type) {
      case 'ready': {
        this.status = 'ready';
        this.sampleRate = res.sampleRate;
        this.sampleCount = res.sampleCount;
        this.channelCount = res.channelCount;
        const queued = this.pendingPostInit.splice(0);
        for (const req of queued) {
          this.worker?.postMessage({ ...req, generation: this.generation });
        }
        this.bump();
        break;
      }
      case 'waveform': {
        this.pyramids.set(res.pyramid.source, res.pyramid);
        this.bump();
        break;
      }
      case 'pcmSlice': {
        this.lastPcmSlice = res.slice;
        const cacheKey = this.pendingPcmRequests.get(res.slice.requestId);
        if (cacheKey) this.pcmSlices.set(cacheKey, res.slice);
        this.pendingPcmRequests.delete(res.slice.requestId);
        this.bump();
        break;
      }
      case 'spectrogramOverview': {
        this.overviewMatrix = res.matrix;
        this.bump();
        break;
      }
      case 'spectrogramTile': {
        this.inflightTiles.delete(res.tileIndex);
        this.tileMatrices.set(res.tileIndex, res.matrix);
        this.bump();
        break;
      }
      case 'onsets': {
        this.onsetsUs = res.onsetsUs;
        this.bump();
        break;
      }
      case 'pitch': {
        this.pitchContour = res.contour;
        this.bump();
        break;
      }
      case 'error': {
        this.unavailableReason = res.message;
        this.bump();
        break;
      }
    }
  }

  private getLut(colorMap: SpectrogramColorMap, minDb: number, maxDb: number): Uint8ClampedArray {
    const key = `${colorMap}:${minDb}:${maxDb}`;
    let lut = this.lutCache.get(key);
    if (!lut) {
      if (this.lutCache.size > 16) this.lutCache.clear();
      lut = buildSpectrogramLut(colorMap, minDb, maxDb);
      this.lutCache.set(key, lut);
    }
    return lut;
  }

  private getOrRenderBitmap(
    id: string,
    matrix: SpectrogramMatrix,
    colorMap: SpectrogramColorMap,
    minDb: number,
    maxDb: number,
  ): RenderedSpectrogramTile | undefined {
    const cacheKey = `${id}:${colorMap}:${minDb}:${maxDb}`;
    const hit = this.bitmapCache.get(cacheKey);
    if (hit) return hit;

    const lut = this.getLut(colorMap, minDb, maxDb);
    const canvas = renderMatrixToCanvas(matrix, lut);
    if (!canvas) return undefined;

    const immediate: RenderedSpectrogramTile = {
      startUs: matrix.startUs,
      endUs: matrix.endUs,
      image: canvas,
    };
    this.bitmapCache.set(cacheKey, immediate);

    // 异步升级为 GPU 友好的 ImageBitmap，不阻塞首帧渲染
    if (typeof createImageBitmap === 'function' && !this.bitmapPending.has(cacheKey)) {
      this.bitmapPending.add(cacheKey);
      const gen = this.generation;
      void createImageBitmap(canvas)
        .then((bitmap) => {
          this.bitmapPending.delete(cacheKey);
          if (this.disposed || gen !== this.generation) {
            bitmap.close();
            return;
          }
          this.bitmapCache.set(cacheKey, { startUs: matrix.startUs, endUs: matrix.endUs, image: bitmap });
          this.bump();
        })
        .catch(() => {
          this.bitmapPending.delete(cacheKey);
        });
    }

    return immediate;
  }

  private bump(): void {
    if (!this.disposed) {
      this.version$.set(this.version$.get() + 1);
    }
  }
}
