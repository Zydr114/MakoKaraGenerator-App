import { describe, expect, it, vi } from 'vitest';
import { BackendError, type MakoClient } from '../../src/client';
import type {
  DesktopPreviewBridge,
  DesktopPreviewEvent,
  GpuPlaybackState,
  GpuPreviewCreateInput,
  GpuPreviewReplaceInput,
  GpuPreviewStreamState,
  TemplatePreviewInput,
  TemplatePreviewOptionsResponse,
  TemplateSummary,
  WorkshopSimulatedPerformers,
} from '../../src/protocol';
import { flushDesktopPreviewOperations } from '../../src/editor/preview/gpu-preview-controller';
import { TEMPLATE_PREVIEW } from '../../src/editor/library/template-thumbnails';
import { TEMPLATE_PREVIEW_OPTIONS, TemplateWorkshop, WORKSHOP_DEFAULT_TIME_US, WORKSHOP_DURATION_US } from '../../src/editor/library/template-workshop';

const summary = (templateId: string, revision: string): TemplateSummary => ({
  templateId,
  name: templateId,
  kind: 'line',
  templateRevision: revision,
  properties: [],
  hasEffectRecipes: false,
  hasPackageMaterials: false,
  hasPackages: false,
});

const options = (): TemplatePreviewOptionsResponse => ({
  source: { kind: 'template', sourceId: 's', sourceRevision: 'sr' } as never,
  samples: [
    { sampleId: 'workshop-single-line-v1', multiLine: false, durationUs: '5000000', targets: [{ key: 'line', binding: { kind: 'line', ids: [], includeDescendants: false } }, { key: 'clip', binding: { kind: 'clip', ids: [], includeDescendants: false } }] },
    { sampleId: 'workshop-multi-line-v1', multiLine: true, durationUs: '5000000', targets: [{ key: 'line', binding: { kind: 'line', ids: [], includeDescendants: false } }, { key: 'clip', binding: { kind: 'clip', ids: [], includeDescendants: false } }] },
  ],
  materialSlots: [
    { slot: 'unsungFill', editable: true, selected: false, present: true, material: null },
    { slot: 'sungFill', editable: true, selected: false, present: true, material: null },
  ],
  defaultSampleId: 'workshop-single-line-v1',
  protocolVersion: '1',
});

function harness(failHotSwap = false, hotGate?: Promise<void>) {
  let nextStreamId = 0;
  let rev = 1;
  const listeners = new Set<(event: DesktopPreviewEvent) => void>();
  const streams = new Map<string, GpuPreviewStreamState>();
  const log = {
    gpuCreates: [] as GpuPreviewCreateInput[],
    gpuReplaces: [] as GpuPreviewReplaceInput[],
    replacedStreamIds: [] as string[],
    gpuCloses: [] as string[],
    staticCreates: 0,
    staticInputs: [] as TemplatePreviewInput[],
    staticCloses: [] as string[],
    staticFrames: [] as { timeUs: string; inspect: boolean }[],
    playbacks: [] as GpuPlaybackState[],
    attaches: [] as string[],
    detaches: 0,
  };
  const client = {
    capabilities: async () => ({ features: [TEMPLATE_PREVIEW, TEMPLATE_PREVIEW_OPTIONS, 'preview.gpu-streams'] }),
    templates: {
      previewOptions: async () => options(),
    },
    gpuPreview: {
      create: async (input: GpuPreviewCreateInput): Promise<GpuPreviewStreamState> => {
        log.gpuCreates.push(input);
        const id = `gs-${++nextStreamId}`;
        rev = 1;
        const state: GpuPreviewStreamState = {
          streamId: id,
          streamRevision: String(rev),
          inputGeneration: String(rev),
          registrationState: 'ready',
          source: input.source ?? { kind: 'template', sourceId: 'tpl', sourceRevision: 'r1', templateSample: { sampleId: input.templateSource!.sampleId, targetKey: input.templateSource!.targetKey ?? 'line' } },
          size: input.size,
          alphaMode: input.alphaMode,
          api: input.api,
          transport: input.api === 'cpu' ? 'shm' : 'dma-buf',
          producerEpoch: String(rev),
          poolGeneration: '1',
          slotCount: 3,
          allocationBytes: 4096,
          lastAppliedControlSeq: 0,
          textureAlphaMode: 'premultiplied',
        };
        streams.set(id, state);
        return state;
      },
      replaceInput: async (streamId: string, input: GpuPreviewReplaceInput): Promise<GpuPreviewStreamState> => {
        log.replacedStreamIds.push(streamId);
        log.gpuReplaces.push(input);
        if (hotGate) await hotGate;
        const prev = streams.get(streamId)!;
        rev++;
        const next: GpuPreviewStreamState = {
          ...prev,
          streamRevision: String(rev),
          inputGeneration: String(rev),
          producerEpoch: failHotSwap || hotGate ? prev.producerEpoch : String(rev),
          source: input.source ?? { kind: 'template', sourceId: 'tpl', sourceRevision: `r${rev}`, templateSample: { sampleId: input.templateSource!.sampleId, targetKey: input.templateSource!.targetKey ?? 'line' } },
        };
        if (failHotSwap) {
          listeners.forEach(fn => fn({ type:'failed', streamId, producerEpoch:next.producerEpoch,
            inputGeneration:next.inputGeneration, code:'newTemplateFailure' }));
        }
        streams.set(streamId, next);
        return next;
      },
      list: async () => ({ streams: [...streams.values()], protocolVersion: '1' as const }),
      read: async (id: string) => streams.get(id)!,
      close: async (id: string) => {
        log.gpuCloses.push(id);
        const prev = streams.get(id)!;
        streams.delete(id);
        return { ...prev, registrationState: 'closed' };
      },
    },
    preview: {
      createTemplatePreview: async (input: TemplatePreviewInput) => {
        log.staticInputs.push(input);
        log.staticCreates++;
        return { previewId: `static-${log.staticCreates}`, previewGeneration: '1', source: { sourceRevision: 'sr' } };
      },
      requestFrame: async (_id: string, input: { timeUs: string; inspect?: boolean }) => {
        log.staticFrames.push({ timeUs: input.timeUs, inspect: !!input.inspect });
        return { previewGeneration: '1' };
      },
      waitForFrame: async (previewId: string, expect: { requestSeq: string }) => ({
        previewId,
        requestSeq: expect.requestSeq,
        content: { sha256: `${previewId}@${expect.requestSeq}` },
        inspectionUrl: '/inspect',
      }),
      fetchFrame: async (frame: { content: { sha256: string } }) => ({ blob: new Blob([frame.content.sha256]), sha256: frame.content.sha256, verified: true }),
      readInspection: async () => ({ frameId: 'f1', previewId: 'static-1', previewGeneration: '1', sourceRevision: 'sr', timeUs: '1500000', width: 640, height: 360, renderBackend: 'gpu', inspection: { prepared: true, width: 640, height: 360, lines: [], tokens: [], anchors: [], metrics: { wallMs: 1 } } }),
      closeBestEffort: async (id: string) => { log.staticCloses.push(id); },
    },
  } as unknown as MakoClient;

  const bridge: DesktopPreviewBridge = {
    consumerId: async () => 'a'.repeat(32),
    acceptanceEnabled: async () => false,
    injectAcceptanceFailure: async () => undefined,
    setAcceptanceVisibility: async () => undefined,
    attachPreview: async (streamId, gen) => {
      log.attaches.push(`${streamId}:${gen}`);
    },
    setPlaybackState: async (state) => {
      log.playbacks.push(state);
      const current = [...streams.values()][0];
      if (current) {
        const event: DesktopPreviewEvent = {
          type: 'drawn',
          streamId: current.streamId,
          producerEpoch: current.producerEpoch,
          inputGeneration: current.inputGeneration,
          timelineResetId: state.timelineResetId,
          timeUs: state.mediaTimeUs,
        };
        listeners.forEach((fn) => fn(event));
      }
      return { controlSeq: log.playbacks.length };
    },
    readPreviewState: async () => ({}),
    detachPreview: async () => {
      log.detaches++;
    },
    onPreviewState: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };

  const draw = (timeUs: number) => {
    const stream = [...streams.values()][0]!;
    const { timelineResetId } = log.playbacks.at(-1)!;
    listeners.forEach(listener => listener({ type: 'drawn', streamId: stream.streamId, producerEpoch: stream.producerEpoch,
      inputGeneration: stream.inputGeneration, timelineResetId, timeUs }));
  };
  return { client, bridge, log, draw, emit: (event: DesktopPreviewEvent) => listeners.forEach(fn => fn(event)) };
}

describe('样式库 60fps 桌面连续预览流', () => {
  it('试样播放头独立运行，逐帧确认不逐帧通知整个编辑页，定位立即更新', async () => {
    vi.useFakeTimers();
    const { client, bridge, draw } = harness();
    const workshop = new TemplateWorkshop(client, undefined, 0, () => performance.now(), {
      bridge, api: () => 'vulkan', enabled: () => true,
    });
    try {
      workshop.show({ kind: 'saved', libraryId: 'builtin', libraryRevision: 'r1', summary: summary('a', 'ta1') }, 'builtin|a');
      await vi.advanceTimersByTimeAsync(20);
      await flushDesktopPreviewOperations();
      workshop.play();
      await flushDesktopPreviewOperations();
      const published = vi.fn();
      workshop.state$.subscribe(published);
      for (let i = 1; i <= 60; i++) {
        vi.advanceTimersByTime(17);
        draw(WORKSHOP_DEFAULT_TIME_US + i * 17_000);
      }
      expect(published).toHaveBeenCalledTimes(12);
      workshop.seek(2_000_000);
      await flushDesktopPreviewOperations();
      expect(workshop.state.stream?.frameTimeUs).toBe(2_000_000);
    } finally {
      workshop.dispose();
      await flushDesktopPreviewOperations();
      vi.useRealTimers();
    }
  });

  it('试样等待画布期间释放，立即关闭尚未附着的流', async () => {
    vi.useFakeTimers();
    let draw: FrameRequestCallback | undefined;
    vi.stubGlobal('document', { getElementById:() => null });
    vi.stubGlobal('requestAnimationFrame',(callback: FrameRequestCallback) => { draw=callback; return 71; });
    const cancel = vi.fn();
    vi.stubGlobal('cancelAnimationFrame',cancel);
    const { client, bridge, log } = harness();
    const workshop = new TemplateWorkshop(client, undefined, 0, () => performance.now(), {
      bridge, api: () => 'vulkan', enabled: () => true,
    });
    try {
      workshop.show({ kind:'saved', libraryId:'builtin', libraryRevision:'r1', summary:summary('a', 'a') }, 'builtin|a');
      await vi.advanceTimersByTimeAsync(20);
      expect(draw).toBeDefined();
      workshop.dispose();
      expect(cancel).toHaveBeenCalledWith(71);
      await flushDesktopPreviewOperations();
      expect(log.gpuCloses).toEqual(['gs-1']);
      expect(log.attaches).toHaveLength(0);
    } finally {
      workshop.dispose();
      draw?.(performance.now());
      await flushDesktopPreviewOperations();
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it('试样换源等待期间允许拖动，保持附着，缺帧时对最新目标仅补发一次', async () => {
    vi.useFakeTimers();
    let finish!: () => void;
    const { client, bridge, log } = harness(false, new Promise<void>(resolve => { finish = resolve; }));
    const workshop = new TemplateWorkshop(client, undefined, 0, () => performance.now(), {
      bridge, api: () => 'cpu', enabled: () => true,
    });
    try {
      workshop.show({ kind:'saved', libraryId:'builtin', libraryRevision:'r1', summary:summary('a','a') }, 'builtin|a');
      await vi.advanceTimersByTimeAsync(20);
      await flushDesktopPreviewOperations();
      workshop.setTarget('clip');
      await vi.advanceTimersByTimeAsync(20);
      expect(log.gpuReplaces).toHaveLength(1);
      workshop.seek(1_800_000);
      workshop.seek(2_000_000);
      await vi.advanceTimersByTimeAsync(0);
      expect(log.playbacks.map(state => state.mediaTimeUs)).toEqual([WORKSHOP_DEFAULT_TIME_US, 2_000_000]);
      finish();
      await flushDesktopPreviewOperations();
      expect(log.playbacks).toHaveLength(2);
      await vi.advanceTimersByTimeAsync(20_000);
      await flushDesktopPreviewOperations();
      expect(log.playbacks.map(state => state.mediaTimeUs)).toEqual([WORKSHOP_DEFAULT_TIME_US, 2_000_000, 2_000_000]);
      expect(workshop.state.stream).toMatchObject({ status:'ready', frameTimeUs:2_000_000 });
      expect(log.attaches).toEqual(['gs-1:1']);
      expect(log.detaches).toBe(0);
    } finally {
      finish();
      workshop.dispose();
      await flushDesktopPreviewOperations();
      vi.useRealTimers();
    }
  });

  it.each(['排空', '流隔离', '进程停用'])('试样热更新 HTTP 503 与桌面失败通知交错时只重建安全的流 (%s)', async phase => {
    vi.useFakeTimers();
    const { client, bridge, log, emit } = harness();
    const workshop = new TemplateWorkshop(client, undefined, 0, () => performance.now(), {
      bridge, api: () => 'cpu', enabled: () => true,
    });
    const show = (id: string) => workshop.show({
      kind:'saved', libraryId:'builtin', libraryRevision:'r1', summary:summary(id, id),
    }, 'builtin|' + id);
    try {
      show('a');
      await vi.advanceTimersByTimeAsync(20);
      await flushDesktopPreviewOperations();
      vi.spyOn(client.gpuPreview, 'replaceInput').mockImplementationOnce(async streamId => {
        const stream = await client.gpuPreview.read(streamId);
        if (phase === '流隔离') {
          stream.quarantined = true;
          stream.failureCode = 'WorkerPackageProtocolInvalid';
        }
        if (phase === '进程停用') {
          emit({ type:'failed', streamId, producerEpoch:'1', inputGeneration:'2', previewDisabled:true,
            code:'预览已停用，请重启应用。', failureCode:'gpuDrainTimeout' });
        } else {
          emit({ type:'failed', streamId, producerEpoch:'1', inputGeneration:'1', code:'WorkerPackageProtocolInvalid' });
        }
        throw new BackendError(503, { code:'previewUnavailable', message:'换源失败',
          failureCode:'WorkerPackageProtocolInvalid', protocolVersion:'1' });
      });
      workshop.setTarget('clip');
      await vi.advanceTimersByTimeAsync(20);
      await flushDesktopPreviewOperations();
      if (phase === '排空') {
        expect(workshop.state.stream?.status).toBe('ready');
        expect(log.gpuCreates).toHaveLength(2);
        expect(log.gpuCreates[1]?.templateSource?.targetKey).toBe('clip');
        expect(log.gpuCloses).toEqual(['gs-1']);
      } else {
        expect(workshop.state.stream).toMatchObject({ status:'error', retryable:false,
          failureCode:phase === '流隔离' ? 'WorkerPackageProtocolInvalid' : 'gpuDrainTimeout' });
        workshop.retryStream();
        workshop.release('builtin|a');
        show('b');
        await vi.advanceTimersByTimeAsync(20);
        await flushDesktopPreviewOperations();
        expect(workshop.state.stream).toMatchObject({ status:'error', retryable:false });
        expect(log.gpuCreates).toHaveLength(1);
        expect(log.gpuCloses).toHaveLength(0);
        if (phase === '进程停用') expect(log.detaches).toBe(0);
      }
    } finally {
      workshop.dispose();
      await flushDesktopPreviewOperations();
      vi.useRealTimers();
    }
  });

  it('试样补发后仍无画面时可手动重建，画面恢复后清除重试提示', async () => {
    vi.useFakeTimers();
    const { client, bridge, log } = harness(false, Promise.resolve());
    const workshop = new TemplateWorkshop(client, undefined, 0, () => performance.now(), {
      bridge, api: () => 'cpu', enabled: () => true,
    });
    try {
      workshop.show({ kind:'saved', libraryId:'builtin', libraryRevision:'r1', summary:summary('a','a') }, 'builtin|a');
      await vi.advanceTimersByTimeAsync(20);
      await flushDesktopPreviewOperations();
      const noFrame = vi.spyOn(bridge, 'setPlaybackState').mockResolvedValue({ controlSeq:2 });
      workshop.setTarget('clip');
      await vi.advanceTimersByTimeAsync(10_000);
      await flushDesktopPreviewOperations();
      expect(workshop.state.stream).toMatchObject({ status:'loading', retryable:true });
      noFrame.mockRestore();
      workshop.retryStream();
      await flushDesktopPreviewOperations();
      expect(log.gpuCloses).toEqual(['gs-1']);
      expect(log.gpuCreates).toHaveLength(2);
      expect(workshop.state.stream?.status).toBe('ready');
      expect(workshop.state.stream?.retryable).toBeUndefined();
    } finally {
      workshop.dispose();
      await flushDesktopPreviewOperations();
      vi.useRealTimers();
    }
  });

  it('试样热更新先收到失败时，不再向已停止的 Worker 发送播放控制', async () => {
    vi.useFakeTimers();
    const { client, bridge, log } = harness(true);
    const workshop = new TemplateWorkshop(client, undefined, 0, () => performance.now(), {
      bridge, api: () => 'vulkan', enabled: () => true,
    });
    try {
      for (const id of ['a', 'b']) {
        workshop.show({ kind:'saved', libraryId:'builtin', libraryRevision:'r1', summary:summary(id, id) }, 'builtin|' + id);
        await vi.advanceTimersByTimeAsync(20);
        await flushDesktopPreviewOperations();
      }
      expect(workshop.state.stream).toMatchObject({ status:'error', failureCode:'newTemplateFailure' });
      expect(log.playbacks).toHaveLength(1);
    } finally {
      workshop.dispose();
      await flushDesktopPreviewOperations();
      vi.useRealTimers();
    }
  });

  it('默认走连续流零 PNG 拉取；切换模板/目标走原地热替换；切材质焦点零网络请求；60fps 试播与 5 秒循环/停尾', async () => {
    vi.useFakeTimers();
    try {
      let now = 0;
      const { client, bridge, log } = harness();
      const workshop = new TemplateWorkshop(client, undefined, 0, () => now, {
        bridge,
        api: () => 'vulkan',
        enabled: () => true,
      });

      workshop.show({ kind: 'saved', libraryId: 'builtin', libraryRevision: 'r1', summary: summary('a', 'ta1') }, 'builtin|a');
      await vi.advanceTimersByTimeAsync(20);
      await flushDesktopPreviewOperations();

      expect(workshop.state.streamMode).toBe(true);
      expect(log.staticCreates).toBe(0);
      expect(log.gpuCreates).toHaveLength(1);
      expect(log.gpuCreates[0]).toMatchObject({
        api: 'vulkan',
        templateSource: { sampleId: 'workshop-single-line-v1', targetKey: 'line' },
      });
      expect(log.playbacks.at(-1)).toMatchObject({ mode: 'paused', mediaTimeUs: WORKSHOP_DEFAULT_TIME_US, targetFps: 60 });
      expect(workshop.state.stream?.status).toBe('ready');

      // 模板试样切换材质焦点：不影响渲染内容，零网络请求、不重建或替换流。
      workshop.setMaterialSlot('sungFill');
      await vi.advanceTimersByTimeAsync(20);
      await flushDesktopPreviewOperations();
      expect(log.gpuCreates).toHaveLength(1);
      expect(log.gpuReplaces).toHaveLength(0);
      expect(workshop.state.echoedSlot).toBe('sungFill');

      // 切换模板与切换目标：复用同一条连续流（同一 Worker）走 PUT /source 原地热替换，不关闭重建！
      workshop.show({ kind: 'saved', libraryId: 'builtin', libraryRevision: 'r1', summary: summary('b', 'tb1') }, 'builtin|b');
      await vi.advanceTimersByTimeAsync(20);
      await flushDesktopPreviewOperations();
      expect(log.gpuCreates).toHaveLength(1);
      expect(log.gpuCloses).toHaveLength(0);
      expect(log.gpuReplaces).toHaveLength(1);

      workshop.setTarget('clip');
      await vi.advanceTimersByTimeAsync(20);
      await flushDesktopPreviewOperations();
      expect(log.gpuCreates).toHaveLength(1);
      expect(log.gpuReplaces).toHaveLength(2);
      expect(log.gpuReplaces[1]).toMatchObject({ templateSource: { targetKey: 'clip' } });

      // 60fps 试播与 5 秒自动停尾 / 循环。
      workshop.seek(4_500_000);
      await vi.advanceTimersByTimeAsync(0);
      await flushDesktopPreviewOperations();
      expect(log.playbacks.at(-1)).toMatchObject({ mode: 'paused', mediaTimeUs: 4_500_000 });

      workshop.play();
      await vi.advanceTimersByTimeAsync(0);
      await flushDesktopPreviewOperations();
      expect(workshop.state.playing).toBe(true);
      expect(log.playbacks.at(-1)).toMatchObject({ mode: 'playing', mediaTimeUs: 4_500_000, targetFps: 60 });

      now = 500;
      await vi.advanceTimersByTimeAsync(500);
      await flushDesktopPreviewOperations();
      expect(workshop.state.playing).toBe(false);
      expect(workshop.state.timeUs).toBe(WORKSHOP_DURATION_US);
      expect(log.playbacks.at(-1)).toMatchObject({ mode: 'paused', mediaTimeUs: WORKSHOP_DURATION_US });

      // 开启循环并播放：从 0 开始，满 5 秒无缝回到 0 继续 60fps 播放。
      workshop.setLoop(true);
      workshop.play();
      await vi.advanceTimersByTimeAsync(0);
      await flushDesktopPreviewOperations();
      expect(log.playbacks.at(-1)).toMatchObject({ mode: 'playing', mediaTimeUs: 0, targetFps: 60 });

      now = 5500;
      await vi.advanceTimersByTimeAsync(5000);
      await flushDesktopPreviewOperations();
      expect(workshop.state.playing).toBe(true);
      expect(log.playbacks.at(-1)).toMatchObject({ mode: 'playing', mediaTimeUs: 0, targetFps: 60 });

      // 打开检查模式（叠加层/成本）：关闭连续流，无缝切到静态检查会话；关闭检查恢复连续流。
      workshop.pause();
      workshop.setInspect(true);
      await vi.advanceTimersByTimeAsync(20);
      await flushDesktopPreviewOperations();
      expect(workshop.state.streamMode).toBe(false);
      expect(log.gpuCloses).toEqual(['gs-1']);
      expect(log.staticCreates).toBe(1);
      expect(log.staticFrames.at(-1)).toMatchObject({ inspect: true });

      workshop.setInspect(false);
      await vi.advanceTimersByTimeAsync(20);
      await flushDesktopPreviewOperations();
      expect(workshop.state.streamMode).toBe(true);
      expect(log.gpuCreates).toHaveLength(2);

      workshop.dispose();
      await vi.advanceTimersByTimeAsync(20);
      await flushDesktopPreviewOperations();
      expect(log.gpuCloses).toEqual(['gs-1', 'gs-2']);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('B-5b 工坊模拟演唱者', () => {
  const red = { red: 190, green: 28, blue: 78, alpha: 255 };
  const blue = { red: 38, green: 50, blue: 190, alpha: 128 };
  const selections: WorkshopSimulatedPerformers[] = [
    { mode: 'none' }, { mode: 'solo' }, { mode: 'duet' }, { mode: 'trio' },
    { mode: 'custom', colors: [red, blue] },
    { mode: 'custom', colors: [blue, red] },
    { mode: 'none' },
  ];

  it.each(['静态会话', 'GPU 连续流'] as const)('%s 传递预设与自定义色，替换旧输入并忽略重复选择', async (mode) => {
    vi.useFakeTimers();
    const { client, bridge, log } = harness();
    const gpu = mode === 'GPU 连续流';
    const workshop = new TemplateWorkshop(client, undefined, 0, () => 0,
      gpu ? { bridge, api: () => 'vulkan', enabled: () => true } : undefined);
    const settle = async () => {
      await vi.advanceTimersByTimeAsync(20);
      await flushDesktopPreviewOperations();
    };
    try {
      workshop.show({ kind: 'saved', libraryId: 'builtin', libraryRevision: 'r1', summary: summary('a', 'ta1') }, 'builtin|a');
      await settle();
      for (const selection of selections.slice(1)) {
        workshop.setSimulatedPerformers(selection);
        await settle();
        expect(workshop.state.simulatedPerformers).toEqual(selection);
        expect(gpu ? workshop.state.stream?.status : workshop.state.frame?.status).toBe('ready');
      }
      workshop.setSimulatedPerformers({ mode: 'none' });
      await settle();

      if (gpu) {
        expect(log.gpuCreates.map(input => input.templateSource?.simulatedPerformers)).toEqual(selections.slice(0, 1));
        expect(log.gpuReplaces.map(input => input.templateSource?.simulatedPerformers)).toEqual(selections.slice(1));
        expect(log.gpuReplaces.map(input => input.expectedStreamRevision)).toEqual(['1', '2', '3', '4', '5', '6']);
        expect(log.replacedStreamIds).toEqual(selections.slice(1).map(() => 'gs-1'));
        expect(log.gpuCloses).toEqual([]);
        expect(log.staticCreates).toBe(0);
      } else {
        expect(log.staticInputs.map(input => input.simulatedPerformers)).toEqual(selections);
        expect(log.staticCloses).toEqual(selections.slice(1).map((_, index) => `static-${index + 1}`));
        expect(log.gpuCreates).toEqual([]);
      }
    } finally {
      workshop.dispose();
      await settle();
      vi.useRealTimers();
    }
  });
});
