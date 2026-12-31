// 成片预览换设备（渲染设备设计 §2.3）：创建带偏好、偏好变了先换设备再取帧、设备错误后停住。
// 会话一定关闭：创建在途时释放、等帧时释放、代次冲突丢弃会话，都关掉服务端会话（W7 验收发现的名额泄漏）。

import { describe, expect, it, vi } from 'vitest';
import { BackendError, OutcomeUnknownError, PreviewFailedError, type MakoClient } from '../../src/client';
import { generation, revision, type CreatePreviewInput, type PreviewFrameRequestInput, type PreviewRenderBackendInput, type RenderBackend } from '../../src/protocol';
import { PreviewController } from '../../src/editor/preview/preview-controller';

const UNAVAILABLE = { code: 'taskUnavailable', message: 'GPU device unavailable', field: 'renderBackend', failureCode: 'RenderBackendUnavailable', protocolVersion: '1' as const };

/** 只实现预览控制器用到的几个方法；换设备成功时代次加一。gate 让创建或等帧停在半路。 */
function fakeClient(
  options: {
    createFails?: () => boolean;
    switchFails?: () => boolean;
    createGate?: Promise<void>;
    frameGate?: Promise<void>;
    frameFails?: () => BackendError | PreviewFailedError | undefined;
    /** 诊断页的条目；缺省时假客户端没有 diagnostics 方法（读失败不提示）。 */
    diagnostics?: () => { code: string; message: string }[];
  } = {},
) {
  const calls: string[] = [];
  let generation = 1;
  let sessions = 0;
  let previewId = 'v1';
  let backend: RenderBackend = 'cpu';
  const client = {
    preview: {
      create: async (input: CreatePreviewInput) => {
        calls.push(`create ${input.renderBackend ?? '默认'}`);
        await options.createGate;
        if (options.createFails?.()) throw new BackendError(422, UNAVAILABLE);
        backend = input.renderBackend ?? 'cpu';
        previewId = `v${++sessions}`;
        return { previewId, previewGeneration: String(generation), renderBackend: backend };
      },
      setRenderBackend: async (_id: string, input: PreviewRenderBackendInput) => {
        calls.push(`switch ${input.expectedPreviewGeneration} ${input.renderBackend}`);
        if (options.switchFails?.()) throw new BackendError(422, UNAVAILABLE);
        if (input.renderBackend !== backend) generation++;
        backend = input.renderBackend;
        return { previewId: 'v1', previewGeneration: String(generation), renderBackend: backend };
      },
      requestFrame: async (_id: string, input: PreviewFrameRequestInput) => {
        calls.push(`frame ${input.previewGeneration} ${input.intent}`);
        const failure = options.frameFails?.();
        if (failure) throw failure;
        return { previewGeneration: input.previewGeneration };
      },
      waitForFrame: async (_id: string, _expect: unknown, opts: { signal?: AbortSignal }) => {
        const aborted = new Promise<never>((_, reject) =>
          opts.signal?.addEventListener('abort', () => reject(new DOMException('已中止', 'AbortError')), { once: true }),
        );
        await Promise.race([options.frameGate, aborted]);
        return { renderBackend: backend, content: { contentUrl: '/frame' } };
      },
      replaceInput: async (_id: string, input: { expectedPreviewGeneration: string; expectedSourceRevision: string; source: { sourceRevision: string } }) => {
        calls.push(`replace ${input.expectedPreviewGeneration} ${input.expectedSourceRevision}->${input.source.sourceRevision}`);
        generation++;
        return { previewGeneration: String(generation) };
      },
      closeBestEffort: async (id: string, input: { expectedPreviewGeneration: string }) => {
        calls.push(`close ${id} ${input.expectedPreviewGeneration}`);
      },
      ...(options.diagnostics && { diagnostics: async () => ({ diagnostics: options.diagnostics!() }) }),
    },
    fetchBinary: async () => ({ blob: new Blob(['png']) }),
  } as unknown as MakoClient;
  return { client, calls };
}

const settled = (controller: PreviewController) =>
  vi.waitFor(() => expect(['ready', 'error']).toContain(controller.state$.get().status));

describe('成片预览换设备', () => {
  it('创建时带偏好；偏好变了先用当前代次换设备，再在新代次上取帧', async () => {
    const { client, calls } = fakeClient();
    const controller = new PreviewController(client, 'p1', { width: 320, height: 180 }, { request: 'cpu', target: 'cpu' });
    controller.show(500_000, revision('3'));
    await settled(controller);
    expect(controller.state$.get().frameBackend).toBe('cpu');

    controller.setRenderBackend({ request: 'gpu', target: 'gpu' });
    await vi.waitFor(() => expect(controller.state$.get().frameBackend).toBe('gpu'));
    expect(calls).toEqual(['create cpu', 'frame 1 playback', 'switch 1 gpu', 'frame 2 playback']);
    controller.dispose();
  });

  it('媒体特征分析推进：同一修订重新固定输入并重画当前时刻', async () => {
    const { client, calls } = fakeClient();
    const controller = new PreviewController(client, 'p1', { width: 320, height: 180 });
    controller.refreshInput();
    controller.show(250_000, revision('3'));
    await settled(controller);
    controller.refreshInput();
    await vi.waitFor(() => expect(calls).toContain('frame 2 playback'));
    expect(calls).toEqual(['create 默认', 'frame 1 playback', 'replace 1 3->3', 'frame 2 playback']);
    controller.dispose();
  });

  it.each(['rejected', 'revisionConflict'] as const)('同修订媒体换源失败后，下一次定位先重试输入 (%s)', async reason => {
    const { client, calls } = fakeClient();
    const failure = reason === 'revisionConflict'
      ? new BackendError(409, { code:'revisionConflict', message:'过期', protocolVersion:'1' })
      : new BackendError(503, { code:'taskUnavailable', message:'临时不可用', protocolVersion:'1' });
    const replace = vi.spyOn(client.preview, 'replaceInput').mockRejectedValueOnce(failure);
    const controller = new PreviewController(client, 'p1', { width: 320, height: 180 });
    try {
      controller.show(250_000, revision('3'));
      await settled(controller);
      controller.refreshInput();
      await vi.waitFor(() => expect(replace).toHaveBeenCalledOnce());
      await settled(controller);
      expect(calls).toEqual(['create 默认', 'frame 1 playback']);
      // 409 后仍保留旧图，跳到完全相同的时刻也不能复用过期输入。
      controller.show(reason === 'revisionConflict' ? 250_000 : 350_000, revision('3'));
      await settled(controller);
      expect(replace).toHaveBeenCalledTimes(2);
      expect(calls).toEqual(['create 默认', 'frame 1 playback', 'replace 1 3->3', 'frame 2 playback']);
      expect(controller.state$.get().status).toBe('ready');
      controller.show(controller.state$.get().frameTimeUs!, revision('3'));
      await settled(controller);
      expect(calls).toHaveLength(4); // 输入已确认，原位置重复定位仍复用画面。
    } finally {
      controller.dispose();
    }
  });

  it('媒体换源结果未知时关闭旧会话，下一次定位重新捕获输入', async () => {
    const { client, calls } = fakeClient();
    const replace = vi.spyOn(client.preview, 'replaceInput').mockRejectedValueOnce(
      new OutcomeUnknownError('replace-1', new Error('断开连接')));
    const controller = new PreviewController(client, 'p1', { width:320, height:180 });
    try {
      controller.show(250_000, revision('3'));
      await settled(controller);
      controller.refreshInput();
      await vi.waitFor(() => expect(controller.state$.get().status).toBe('error'));
      expect(calls.at(-1)).toBe('close v1 1');
      controller.show(350_000, revision('3'));
      await settled(controller);
      expect(replace).toHaveBeenCalledOnce();
      expect(calls).toEqual(['create 默认', 'frame 1 playback', 'close v1 1', 'create 默认', 'frame 1 playback']);
      expect(controller.state$.get()).toMatchObject({ status:'ready', frameTimeUs:350_000 });
    } finally {
      controller.dispose();
    }
  });

  it('同修订换源期间再次收到媒体通知时，重新固定输入后只绘制最后一帧', async () => {
    const { client, calls } = fakeClient();
    const replace = client.preview.replaceInput;
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    const started = vi.spyOn(client.preview, 'replaceInput').mockImplementationOnce(async (...args) => {
      await pending;
      return replace(...args);
    });
    const controller = new PreviewController(client, 'p1', { width:320, height:180 });
    try {
      controller.show(250_000, revision('3'));
      await settled(controller);
      controller.refreshInput();
      await vi.waitFor(() => expect(started).toHaveBeenCalledOnce());
      controller.refreshInput();
      release();
      await settled(controller);
      expect(calls).toEqual(['create 默认', 'frame 1 playback', 'replace 1 3->3', 'replace 2 3->3', 'frame 3 playback']);
    } finally {
      release();
      controller.dispose();
    }
  });

  it('跟随默认时创建不带字段；目标就是会话的设备时不换', async () => {
    const { client, calls } = fakeClient();
    const controller = new PreviewController(client, 'p1', { width: 320, height: 180 });
    controller.show(0, revision('3'));
    await settled(controller);
    controller.setRenderBackend({ request: undefined, target: 'cpu' });
    controller.show(100_000, revision('3'));
    await vi.waitFor(() => expect(controller.state$.get().frameTimeUs).toBe(100_000));
    expect(calls).toEqual(['create 默认', 'frame 1 playback', 'frame 1 playback']);
    controller.dispose();
  });

  it('换设备失败：保留旧帧并停住，不再取帧；改回原设备后照常取帧', async () => {
    const { client, calls } = fakeClient({ switchFails: () => true });
    const controller = new PreviewController(client, 'p1', { width: 320, height: 180 }, { request: 'cpu', target: 'cpu' });
    controller.show(0, revision('3'));
    await settled(controller);

    controller.setRenderBackend({ request: 'gpu', target: 'gpu' });
    await vi.waitFor(() => expect(controller.state$.get().deviceBlocked).toBe(true));
    const state = controller.state$.get();
    expect(state.frameUrl).toBeDefined();
    expect(state.frameBackend).toBe('cpu');
    expect(state.error).toBe('没有换到 GPU：渲染设备不可用：GPU device unavailable（RenderBackendUnavailable）。画面是 CPU 渲染的最后一帧。');

    controller.show(200_000, revision('3'));
    await settled(controller);
    expect(calls).toEqual(['create cpu', 'frame 1 playback', 'switch 1 gpu']);

    controller.setRenderBackend({ request: 'cpu', target: 'cpu' });
    await vi.waitFor(() => expect(controller.state$.get().status).toBe('ready'));
    expect(controller.state$.get().frameTimeUs).toBe(200_000);
    expect(calls.at(-1)).toBe('frame 1 playback');
    controller.dispose();
  });

  it.each(['create', 'switch'] as const)('%s 的旧设备错误不锁定新偏好和最新修订', async operation => {
    let failures = operation === 'create' ? 1 : 0;
    const { client } = fakeClient({
      createFails: () => failures-- > 0,
      switchFails: () => true,
    });
    const cpu = { request: 'cpu', target: 'cpu' } as const;
    const gpu = { request: 'gpu', target: 'gpu' } as const;
    const controller = new PreviewController(client, 'p1', { width: 320, height: 180 }, operation === 'create' ? gpu : cpu);
    try {
      controller.show(0, revision('3'));
      if (operation === 'switch') {
        await settled(controller);
        controller.setRenderBackend(gpu);
      }
      controller.setRenderBackend(cpu);
      controller.show(7_201_000_001, revision('4'));
      await settled(controller);
      expect(controller.state$.get()).toMatchObject({
        status: 'ready', frameBackend: 'cpu', frameRevision: '4', frameTimeUs: 7_201_000_001,
      });
      expect(controller.state$.get().deviceBlocked).toBeUndefined();
    } finally { controller.dispose(); }
  });

  it('创建时设备不可用：停住不重复创建，重试才再建', async () => {
    let fail = true;
    const { client, calls } = fakeClient({ createFails: () => fail });
    const controller = new PreviewController(client, 'p1', { width: 320, height: 180 }, { request: 'gpu', target: 'gpu' });
    controller.show(0, revision('3'));
    await vi.waitFor(() => expect(controller.state$.get().deviceBlocked).toBe(true));
    expect(controller.state$.get().error).toBe('渲染设备不可用：GPU device unavailable（RenderBackendUnavailable）。可以在顶栏改用别的渲染设备。');
    controller.show(100_000, revision('3'));
    await settled(controller);
    expect(calls).toEqual(['create gpu']);

    fail = false;
    controller.retry();
    await vi.waitFor(() => expect(controller.state$.get().status).toBe('ready'));
    expect(calls).toEqual(['create gpu', 'create gpu', 'frame 1 playback']);
    controller.dispose();
  });
});

describe('成片预览优先响应定位和修订', () => {
  it('建会话期间多次跳转只请求最新一帧，分析完成后重新固定输入', async () => {
    const { client, calls } = fakeClient();
    const request = vi.spyOn(client.preview, 'requestFrame');
    const controller = new PreviewController(client, 'p1', { width: 320, height: 180 });
    controller.show(0, revision('3'));
    controller.show(900_000, revision('3'));
    controller.refreshInput();
    controller.show(100_000, revision('3'));
    await settled(controller);
    expect(calls).toEqual(['create 默认', 'replace 1 3->3', 'frame 2 playback']);
    expect(request.mock.calls[0]?.[1].timeUs).toBe('100000');
    expect(controller.state$.get().frameTimeUs).toBe(100_000);
    controller.dispose();
  });

  it.each(['wait', 'png', 'diagnostics'] as const)('新目标中止旧帧的 %s 读取，无需旧请求先完成', async stage => {
    const { client, calls } = fakeClient({ diagnostics: () => [] });
    let pending: AbortSignal | undefined;
    const hold = (signal?: AbortSignal) => new Promise<never>((_, reject) => {
      pending = signal;
      signal?.addEventListener('abort', () => reject(new DOMException('已中止', 'AbortError')), { once: true });
    });
    if (stage === 'wait') vi.spyOn(client.preview, 'waitForFrame').mockImplementationOnce((_id, _target, opts) => hold(opts?.signal));
    if (stage === 'png') vi.spyOn(client, 'fetchBinary').mockImplementationOnce((_url, opts) => hold(opts?.signal));
    if (stage === 'diagnostics') vi.spyOn(client.preview, 'diagnostics').mockImplementationOnce((_id, _cursor, _limit, signal) => hold(signal));
    const controller = new PreviewController(client, 'p1', { width: 320, height: 180 });
    try {
      const published: number[] = [];
      controller.state$.subscribe(state => { if (state.status === 'ready') published.push(state.frameTimeUs!); });
      controller.show(900_000, revision('3'));
      await vi.waitFor(() => expect(pending).toBeDefined());
      controller.show(300_000, revision('3'));
      expect(pending?.aborted).toBe(true);
      await vi.waitFor(() => expect(controller.state$.get().frameTimeUs).toBe(300_000));
      expect(calls).toEqual(['create 默认', 'frame 1 playback', 'frame 1 seek']);
      if (stage !== 'diagnostics') expect(published).not.toContain(900_000);
    } finally {
      controller.dispose();
    }
  });

  it('修订变化中止旧帧等待，复用会话和已确认代次', async () => {
    const { client, calls } = fakeClient();
    const wait = vi.spyOn(client.preview, 'waitForFrame').mockImplementationOnce((_id, _target, opts) =>
      new Promise((_, reject) => opts?.signal?.addEventListener('abort', () => reject(new Error('cancelled')), { once: true })));
    const controller = new PreviewController(client, 'p1', { width: 320, height: 180 });
    try {
      controller.show(900_000, revision('3'));
      await vi.waitFor(() => expect(wait).toHaveBeenCalledOnce());
      controller.show(900_000, revision('4'));
      expect(wait.mock.calls[0]?.[2]?.signal?.aborted).toBe(true);
      await settled(controller);
      expect(calls).toEqual(['create 默认', 'frame 1 playback', 'replace 1 3->4', 'frame 2 playback']);
      expect(controller.state$.get().frameRevision).toBe('4');
    } finally {
      controller.dispose();
    }
  });

  it('开始渲染的同步通知中重新定位时，不提交已过时的请求', async () => {
    const { client } = fakeClient();
    const controller = new PreviewController(client, 'p1', { width: 320, height: 180 });
    controller.show(0, revision('3'));
    await settled(controller);
    const request = vi.spyOn(client.preview, 'requestFrame');
    const off = controller.state$.subscribe(state => {
      if (state.status !== 'rendering') return;
      off();
      controller.show(7_200_000_007, revision('3'));
    });
    controller.show(3_600_000_003, revision('3'));
    await settled(controller);
    expect(request.mock.calls.map(([, input]) => input.timeUs)).toEqual(['7200000007']);
    controller.dispose();
  });

  it('暂停位置等于待发播放采样时，仍中止更早位置的静帧读取', async () => {
    const { client } = fakeClient();
    const wait = vi.spyOn(client.preview, 'waitForFrame').mockImplementationOnce((_id, _target, opts) =>
      new Promise((_, reject) => opts?.signal?.addEventListener('abort', () => reject(new Error('cancelled')), { once: true })));
    const controller = new PreviewController(client, 'p1', { width: 320, height: 180 });
    try {
      controller.show(0, revision('3'));
      await vi.waitFor(() => expect(wait).toHaveBeenCalledOnce());
      controller.show(500_000, revision('3'), 'playback');
      controller.show(500_000, revision('3'));
      expect(wait.mock.calls[0]?.[2]?.signal?.aborted).toBe(true);
      await settled(controller);
      expect(controller.state$.get().frameTimeUs).toBe(500_000);
    } finally { controller.dispose(); }
  });

  it('收到过时 seek 回执仍采用新代次，跳过旧帧读取并按最新接受的时间判断方向', async () => {
    const { client, calls } = fakeClient();
    const controller = new PreviewController(client, 'p1', { width: 320, height: 180 });
    controller.show(7_200_900_000, revision('3'));
    await settled(controller);
    const original = client.preview.requestFrame;
    const request = vi.spyOn(client.preview, 'requestFrame').mockImplementationOnce(async (...args) => ({
      ...await original(...args), previewGeneration: generation('2'),
    }));
    const wait = vi.spyOn(client.preview, 'waitForFrame');
    controller.show(7_200_300_001, revision('3'));
    controller.show(7_200_450_003, revision('3'));
    await vi.waitFor(() => expect(controller.state$.get().frameTimeUs).toBe(7_200_450_003));
    expect(calls).toEqual(['create 默认', 'frame 1 playback', 'frame 1 seek', 'frame 2 playback']);
    expect(request.mock.calls.map(([, input]) => input.timeUs)).toEqual(['7200300001', '7200450003']);
    expect(wait).toHaveBeenCalledOnce();
    expect(wait.mock.calls[0]?.[1]).toMatchObject({ generation: '2', requestSeq: '3' });
    controller.dispose();
  });

  it('播放取样仅合并队尾，渲染慢于采样周期时仍能显示进行中的帧', async () => {
    let release!: () => void;
    const { client } = fakeClient({ frameGate: new Promise<void>(resolve => { release = resolve; }) });
    const wait = vi.spyOn(client.preview, 'waitForFrame');
    const controller = new PreviewController(client, 'p1', { width: 320, height: 180 });
    const published = new Set<number>();
    controller.state$.subscribe(state => { if (state.status === 'ready') published.add(state.frameTimeUs!); });
    controller.show(0, revision('3'));
    await vi.waitFor(() => expect(wait).toHaveBeenCalledOnce());
    controller.show(500_000, revision('3'), 'playback');
    controller.show(1_000_000, revision('3'), 'playback');
    expect(wait.mock.calls[0]?.[2]?.signal?.aborted).toBe(false);
    release();
    await vi.waitFor(() => expect(controller.state$.get().frameTimeUs).toBe(1_000_000));
    expect([...published]).toEqual([0, 1_000_000]);
    controller.dispose();
  });
});

describe('成片预览会话一定关闭', () => {
  it('创建还没返回就释放：建好后立即关闭，不再取帧', async () => {
    let open!: () => void;
    const { client, calls } = fakeClient({ createGate: new Promise<void>((resolve) => (open = resolve)) });
    const controller = new PreviewController(client, 'p1', { width: 320, height: 180 });
    controller.show(0, revision('3'));
    await vi.waitFor(() => expect(calls).toEqual(['create 默认']));
    controller.dispose();
    open();
    await vi.waitFor(() => expect(calls).toEqual(['create 默认', 'close v1 1']));
  });

  it('等帧时释放：中止等待，按最新代次关闭', async () => {
    const { client, calls } = fakeClient({ frameGate: new Promise<void>(() => undefined) });
    const controller = new PreviewController(client, 'p1', { width: 320, height: 180 }, { request: 'cpu', target: 'cpu' });
    controller.show(0, revision('3'));
    await vi.waitFor(() => expect(calls).toEqual(['create cpu', 'frame 1 playback']));
    controller.dispose();
    await vi.waitFor(() => expect(calls.at(-1)).toBe('close v1 1'));
  });

  it('代次冲突：先关掉旧会话再重建', async () => {
    let conflicts = 1;
    const conflict = new BackendError(409, { code: 'previewGenerationConflict', message: 'stale', protocolVersion: '1' });
    const { client, calls } = fakeClient({ frameFails: () => (conflicts-- > 0 ? conflict : undefined) });
    const controller = new PreviewController(client, 'p1', { width: 320, height: 180 });
    controller.show(0, revision('3'));
    await vi.waitFor(() => expect(controller.state$.get().status).toBe('ready'));
    expect(calls).toEqual(['create 默认', 'frame 1 playback', 'close v1 1', 'create 默认', 'frame 1 playback']);
    controller.dispose();
    await vi.waitFor(() => expect(calls.at(-1)).toBe('close v2 1'));
  });

  it('缺背景兜底：每帧显示后读诊断页，有兜底就提示，下一帧没有就清掉', async () => {
    let page = [{ code: 'BackgroundMediaUnavailable', message: '背景媒体不可用' }, { code: 'GraphRuntimeWarning', message: '别的' }];
    const { client } = fakeClient({ diagnostics: () => page });
    const controller = new PreviewController(client, 'p1', { width: 320, height: 180 });
    controller.show(0, revision('3'));
    await vi.waitFor(() => expect(controller.state$.get().fallback).toContain('这一帧有 1 处'));
    page = [];
    controller.show(500_000, revision('3'));
    await vi.waitFor(() => expect(controller.state$.get().frameTimeUs).toBe(500_000));
    await vi.waitFor(() => expect(controller.state$.get().fallback).toBeUndefined());
    controller.dispose();
  });
});

it('静帧错误保留预算码与后端详情', async () => {
  const message = 'Evaluate，目标 token-1，写入 256 + 1 / 256';
  const { client } = fakeClient({ frameFails: () => new PreviewFailedError(
    { code: 'failed', protocolVersion: '1', message }, 'GraphOutputBudgetExceeded') });
  const controller = new PreviewController(client, 'p1', { width: 320, height: 180 });
  try {
    controller.show(500_000, revision('3'));
    await settled(controller);
    expect(controller.state$.get().error).toContain('GraphOutputBudgetExceeded');
    expect(controller.state$.get().error).toContain(message);
  } finally {
    controller.dispose();
  }
});
