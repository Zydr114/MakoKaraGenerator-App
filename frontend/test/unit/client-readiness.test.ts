import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MakoClient,
  MemoryIdentityStore,
  staticBootstrapProvider,
  type BootstrapProvider,
  type MakoSnapshot,
} from '../../src/client';
import { createFakeFetch, installFakeBackend, json, networkFailure, problem, sseResponse, type FakeRequest } from '../support/fake-fetch';

const bootstrap = { baseUrl: 'http://127.0.0.1:4000', bootstrapToken: 'boot-token' };
const clients: MakoClient[] = [];

afterEach(() => {
  for (const client of clients.splice(0)) client.dispose();
  vi.useRealTimers();
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

function setup(provider: BootstrapProvider = staticBootstrapProvider(bootstrap)) {
  const fake = createFakeFetch();
  const backend = installFakeBackend(fake);
  const store = new MemoryIdentityStore();
  const client = MakoClient.create(provider, { fetch: fake.fetch, identityStore: store, environment: null });
  clients.push(client);
  const ready: MakoSnapshot[] = [];
  client.state$.subscribe((snapshot) => {
    if (snapshot.state === 'ready') ready.push(snapshot);
  });
  const pause = (method: string, path: string) => {
    const started = deferred<FakeRequest>();
    const reply = deferred<Response>();
    fake.route(method, path, (request) => {
      started.resolve(request);
      return reply.promise;
    });
    return { started: started.promise, reply: reply.resolve };
  };
  const streams = () => fake.calls.filter((request) => request.path === '/api/v1/events');
  return { client, backend, store, fake, ready, pause, streams };
}

describe('MakoClient 连接就绪', () => {
  it.each(['/api/v1/capabilities', '/api/v1/clients/client-1/state'])('%s 返回 400：释放半连接，重试复用身份', async (path) => {
    vi.useFakeTimers();
    const { client, fake, backend, ready, streams } = setup();
    fake.route('GET', path, () => problem(400, 'invalidRequest'));
    await expect(client.initialize()).rejects.toMatchObject({ status: 400 });
    expect(ready).toEqual([]);
    expect(client.state$.get()).toMatchObject({ state: 'failed', reason: expect.stringContaining('invalidRequest'), events: { status: 'stopped' } });
    expect(client.baseUrl).toBeUndefined();
    expect(streams()).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(50_000);
    expect(backend.heartbeats).toBe(0);

    const recovered = installFakeBackend(fake, backend);
    await Promise.all([client.reinitialize(), client.initialize()]);
    expect(recovered.registrations).toBe(1);
    expect(recovered.resumes).toBe(1);
    expect(streams()).toHaveLength(1);
    expect(ready[0]).toMatchObject({ productVersion: '0.75.1', events: { status: 'connecting', cursor: 'host-A:client-1:0' } });
  });

  it('重新登记和并发重连只启动一次，读完状态并启动 SSE 前不能编辑', async () => {
    const { client, backend, ready, pause, streams } = setup();
    await client.initialize();
    ready.length = 0;
    const state = pause('GET', '/api/v1/clients/client-2/state');
    const pending = client.registerNew();
    await state.started;
    const other = client.reinitialize();
    expect(client.state$.get().state).toBe('connecting');
    expect(ready).toEqual([]);
    expect(streams()[0]?.signal?.aborted).toBe(true);
    await expect(client.files.roots()).rejects.toMatchObject({ state: 'connecting' });
    state.reply(json(200, { eventCursor: 'host-A:client-2:5', sessions: [{ projectSessionId: 'p', projectRevision: '7', audioDurationUs: 1 }] }));
    await Promise.all([pending, other]);
    expect(backend.registrations).toBe(2);
    expect(backend.resumes).toBe(0);
    expect(client.projects.knownRevision('p')).toBe('7');
    expect(ready[0]?.events.cursor).toBe('host-A:client-2:5');
    expect(streams()).toHaveLength(2);
    expect(streams()[1]?.headers.get('last-event-id')).toBe('host-A:client-2:5');
  });

  it('重新登记后读取状态失败也会释放连接，保留可重试的失败原因', async () => {
    const { client, fake, ready, streams } = setup();
    await client.initialize();
    ready.length = 0;
    fake.route('GET', '/api/v1/clients/client-2/state', () => problem(400, 'invalidRequest'));
    await expect(client.registerNew()).rejects.toMatchObject({ status: 400 });
    expect(ready).toEqual([]);
    expect(client.state$.get().state).toBe('failed');
    expect(streams()).toHaveLength(1);
    expect(streams()[0]?.signal?.aborted).toBe(true);
  });

  it('能力请求瞬断时保持连接中，SSE 瞬断则独立退避并续接', async () => {
    vi.useFakeTimers();
    const { client, fake, ready, streams } = setup();
    let attempts = 0;
    fake.route('GET', '/api/v1/capabilities', () => attempts++ === 0
      ? networkFailure()
      : json(200, { serverTimeUtc: '2026-10-16T10:00:00Z', productVersion: 'test' }));
    fake.route('GET', '/api/v1/events', () => streams().length === 1 ? networkFailure() : sseResponse().response);
    const pending = client.initialize();
    await vi.advanceTimersByTimeAsync(0);
    expect(attempts).toBe(1);
    expect(client.state$.get().state).toBe('connecting');
    expect(ready).toEqual([]);
    await vi.advanceTimersByTimeAsync(250);
    await pending;
    expect(client.state$.get()).toMatchObject({ state: 'ready', events: { status: 'waiting' } });
    await vi.advanceTimersByTimeAsync(1000);
    expect(client.state$.get()).toMatchObject({ state: 'ready', events: { status: 'open' } });
    expect(streams()).toHaveLength(2);
  });

  it('旧连接的探测结果既不阻塞新探测，也不清除新连接的身份', async () => {
    const wait = deferred<typeof bootstrap>();
    let calls = 0;
    const { client, store } = setup({ get: async () => ++calls === 2 ? wait.promise : bootstrap });
    await client.initialize();
    const oldProbe = client.probeServer();
    await client.reinitialize();
    const newProbe = client.probeServer();
    wait.resolve({ ...bootstrap, baseUrl: 'http://127.0.0.1:4001' });
    await Promise.all([oldProbe, newProbe]);
    expect(calls).toBe(4);
    expect(store.load('host-A')?.clientId).toBe('client-1');
    expect(client.state$.get().state).toBe('ready');
  });

  it('SSE 响应头在销毁后才到达时释放正文流，不能误触发失败重试', async () => {
    vi.useFakeTimers();
    const { client, pause } = setup();
    const events = pause('GET', '/api/v1/events');
    const cancel = vi.fn();
    await client.initialize();
    expect(client.state$.get()).toMatchObject({ state: 'ready', events: { status: 'connecting' } });
    client.dispose();
    events.reply(new Response(new ReadableStream({ cancel })));
    await vi.advanceTimersByTimeAsync(0);
    expect(cancel).toHaveBeenCalledOnce();
    expect(client.state$.get()).toMatchObject({ state: 'disposed', events: { status: 'stopped' } });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('启动信息晚于 dispose 返回时不能发起健康检查或登记', async () => {
    const wait = deferred<typeof bootstrap>();
    const started = deferred<void>();
    const { client, fake, ready } = setup({ get: () => { started.resolve(); return wait.promise; } });
    const pending = client.initialize();
    await started.promise;
    client.dispose();
    wait.resolve(bootstrap);
    await expect(pending).rejects.toThrow();
    expect(fake.calls).toEqual([]);
    expect(ready).toEqual([]);
    await expect(client.initialize()).rejects.toMatchObject({ state: 'disposed' });
  });

  it.each([
    ['GET', '/api/v1/health/live', { hostInstanceId: 'host-A' }],
    ['POST', '/api/v1/clients', { hostInstanceId: 'host-A', clientId: 'late', resumeToken: 'late' }],
    ['GET', '/api/v1/clients/client-1/state', { sessions: [{ projectSessionId: 'late', projectRevision: '1', audioDurationUs: 1 }] }],
  ] as const)('dispose 中止 %s %s，迟到的成功响应不能恢复身份、队列或事件订阅', async (method, path, body) => {
    const { client, fake, ready, store, pause } = setup();
    const barrier = pause(method, path);
    const pending = client.initialize();
    const request = await barrier.started;
    client.dispose();
    store.save('host-A', { clientId: 'new', resumeToken: 'new' });
    const snapshot = client.state$.get();
    barrier.reply(json(200, body));
    await expect(pending).rejects.toThrow();
    expect(request.signal?.aborted).toBe(true);
    expect(fake.calls.at(-1)).toBe(request);
    expect(store.load('host-A')?.clientId).toBe('new');
    expect(client.projects.knownRevision('late')).toBeUndefined();
    expect(client.state$.get()).toBe(snapshot);
    expect(ready).toEqual([]);
  });
});
