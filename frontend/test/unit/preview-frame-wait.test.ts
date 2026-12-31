import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MakoClient, staticBootstrapProvider } from '../../src/client';
import { generation, micros, revision, sequence, type BackendEvent, type PreviewSessionStateResponse } from '../../src/protocol';

const target = { generation: '4', sourceRevision: revision('7'), requestSeq: sequence(3) };

function state(seq: number): PreviewSessionStateResponse {
  const size = { width: 64, height: 64 };
  const previewGeneration = generation('4');
  const source = { kind: 'project', sourceId: 'project', sourceRevision: revision('7') };
  return { session: {
    previewId: 'p', source, previewGeneration, size, alphaMode: 'opaque', state: 'ready',
    previewKind: 'project', committable: false, renderBackend: 'cpu', protocolVersion: '1',
    limits: {
      maxWidth: 1280, maxHeight: 720, maxInFlightRequests: 1, maxRetainedFrames: 1, maxRetainedFrameBytes: 4096,
      frameLeaseLifetimeSeconds: 60, maxDiagnosticsPageSize: 20, maxRawFrameBytes: 4096,
    },
    latestFrame: {
      frameId: 'frame-' + seq, previewId: 'p', previewGeneration, sourceRevision: source.sourceRevision,
      requestSeq: sequence(seq), timeUs: micros(0), ...size, alphaMode: 'opaque', renderBackend: 'cpu',
      content: { handleId: 'h', contentType: 'image/png', sizeBytes: 1, sha256: 'a'.repeat(64),
        expiresAtUtc: '2026-12-31T23:59:59Z', contentUrl: '/frame' },
    },
  } };
}

function fixture() {
  const client = MakoClient.create(staticBootstrapProvider({ baseUrl: 'http://127.0.0.1:4000', bootstrapToken: 'boot-token' }), { environment: null });
  let complete!: (snapshot: PreviewSessionStateResponse) => void;
  const pending = new Promise<PreviewSessionStateResponse>(resolve => { complete = resolve; });
  const get = vi.spyOn(client.preview, 'get').mockReturnValueOnce(pending).mockResolvedValue(state(3));
  const ready = (previewId = 'p') => client.emit('event', { type: 'preview.frameReady', preview: { previewId } } as BackendEvent);
  return { client, complete, get, ready };
}

describe('静帧的权威状态复查', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('GET 在途时收到一批帧提示，旧快照返回即合并补读一次', async () => {
    const { client, complete, get, ready } = fixture();
    const waiting = client.preview.waitForFrame('p', target);
    for (let i = 0; i < 60; i++) ready();
    expect(get).toHaveBeenCalledTimes(1);
    complete(state(2));
    await vi.advanceTimersByTimeAsync(0);
    expect(get).toHaveBeenCalledTimes(2);
    await expect(waiting).resolves.toMatchObject({ requestSeq: sequence(3) });
    ready();
    await vi.advanceTimersByTimeAsync(500);
    expect(get).toHaveBeenCalledTimes(2);
    client.dispose();
  });

  it('无关事件不触发补读，丢失事件仍按原周期轮询', async () => {
    const { client, complete, get, ready } = fixture();
    const waiting = client.preview.waitForFrame('p', target);
    ready('other');
    complete(state(2));
    await vi.advanceTimersByTimeAsync(499);
    expect(get).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await expect(waiting).resolves.toMatchObject({ requestSeq: sequence(3) });
    expect(get).toHaveBeenCalledTimes(2);
    client.dispose();
  });

  it('已经中止的等待不发 GET，也不遗留定时器', async () => {
    const { client, get } = fixture();
    const signal = AbortSignal.abort();
    await expect(client.preview.waitForFrame('p', target, { signal })).rejects.toMatchObject({ name: 'AbortError' });
    expect(get).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    client.dispose();
  });

  it('已取得目标帧或等待中止时清除积压提示', async () => {
    const { client, complete, get, ready } = fixture();
    const waiting = client.preview.waitForFrame('p', target);
    ready();
    complete(state(3));
    await waiting;
    expect(get).toHaveBeenCalledTimes(1);

    const abort = new AbortController();
    const cancelled = client.preview.waitForFrame('p', target, { signal: abort.signal });
    ready();
    abort.abort();
    await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });
    await vi.advanceTimersByTimeAsync(500);
    expect(get).toHaveBeenCalledTimes(2);
    client.dispose();
  });
});
