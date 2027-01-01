import { describe, expect, it } from 'vitest';
import {
  BackendError, CommandDiscardedError, MakoClient, MemoryIdentityStore, ProjectCommandQueue, staticBootstrapProvider,
} from '../../src/client';
import { createFakeFetch, installFakeBackend, json, sseResponse } from '../support/fake-fetch';
import { revision, type Revision } from '../../src/protocol';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const conflict = () => new BackendError(409, { code: 'revisionConflict', message: 'x', protocolVersion: '1' });

describe('ProjectCommandQueue', () => {
  it('同一工程串行执行，并用上一条结果的修订作为下一条的 expectedRevision', async () => {
    const queue = new ProjectCommandQueue({ readRevision: async () => revision('0') });
    const seen: string[] = [];
    let inFlight = 0;
    let maxInFlight = 0;
    const op = (next: string) => (expected: Revision) => {
      seen.push(expected);
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      return new Promise<{ rev: Revision }>((resolve) =>
        setTimeout(() => {
          inFlight--;
          resolve({ rev: revision(next) });
        }, 5),
      );
    };
    await Promise.all([
      queue.enqueue('p', op('1'), (r) => r.rev),
      queue.enqueue('p', op('2'), (r) => r.rev),
      queue.enqueue('p', op('3'), (r) => r.rev),
    ]);
    expect(seen).toEqual(['0', '1', '2']);
    expect(maxInFlight).toBe(1);
    expect(queue.knownRevision('p')).toBe('3');
  });

  it('不同工程互不阻塞', async () => {
    const queue = new ProjectCommandQueue({ readRevision: async () => revision('0') });
    const gate = deferred<void>();
    const a = queue.enqueue('a', () => gate.promise);
    const b = queue.enqueue('b', async () => 'b-done');
    await expect(b).resolves.toBe('b-done');
    gate.resolve();
    await a;
  });

  it('修订只单调前进：迟到的旧修订不覆盖新修订', () => {
    const queue = new ProjectCommandQueue({ readRevision: async () => revision('0') });
    queue.observeRevision('p', revision('5'));
    queue.observeRevision('p', revision('3'));
    expect(queue.knownRevision('p')).toBe('5');
    queue.observeRevision('p', revision('10'));
    expect(queue.knownRevision('p')).toBe('10');
  });

  it('等候首次摘要时收到更新的事件，发出的命令沿用最新修订', async () => {
    const summary = deferred<Revision>();
    const queue = new ProjectCommandQueue({ readRevision: () => summary.promise });
    const command = queue.enqueue('p', async (expected) => expected);
    queue.observeRevision('p', revision('5'));
    summary.resolve(revision('3'));
    await expect(command).resolves.toBe('5');
    expect(queue.knownRevision('p')).toBe('5');
  });

  it.each(['forget', 'reset'])('%s 在等候摘要时立即丢弃队首和后续命令，不影响同 ID 新队列', async (action) => {
    const summary = deferred<Revision>();
    const queue = new ProjectCommandQueue({ readRevision: () => summary.promise });
    const sent: string[] = [];
    const send = async (expected: Revision) => void sent.push(expected);
    const first = queue.enqueue('p', send);
    const second = queue.enqueue('p', send);
    expect(queue.pendingCount('p')).toBe(2);

    const discarded = Promise.allSettled([first, second]);
    if (action === 'forget') queue.forget('p');
    else queue.reset('重启');
    expect(queue.pendingCount('p')).toBe(0);
    queue.observeRevision('p', revision('1'));
    const fresh = queue.enqueue('p', send);
    // 旧摘要仍未返回。两个未发出的调用都应已被拒绝。
    await expect(Promise.race([discarded, fresh])).resolves.toEqual([
      { status: 'rejected', reason: expect.any(CommandDiscardedError) },
      { status: 'rejected', reason: expect.any(CommandDiscardedError) },
    ]);
    summary.resolve(revision('9'));
    await fresh;
    expect(sent).toEqual(['1']);
    expect(queue.knownRevision('p')).toBe('1');
  });

  it.each(['forget', 'reset'])('%s 保留已发命令的结果，但迟到的结果不能重建或更新队列', async (action) => {
    const response = deferred<Revision>();
    const queue = new ProjectCommandQueue({ readRevision: async () => revision('0') });
    queue.observeRevision('p', revision('5'));
    const command = queue.enqueue('p', () => response.promise, (rev) => rev);
    if (action === 'forget') queue.forget('p');
    else {
      queue.reset('重启');
      queue.observeRevision('p', revision('1'));
    }
    response.resolve(revision('6'));
    await expect(command).resolves.toBe('6');
    expect(queue.knownRevision('p')).toBe(action === 'forget' ? undefined : '1');
  });

  it('changed:false（nextRevision 返回 undefined）不更新修订', async () => {
    const queue = new ProjectCommandQueue({ readRevision: async () => revision('4') });
    await queue.enqueue('p', async () => ({ changed: false }), () => undefined);
    expect(queue.knownRevision('p')).toBe('4');
  });

  it('本地命令回执晚于其事件时仍然推进后续命令', async () => {
    const queue = new ProjectCommandQueue({ readRevision: async () => revision('1') });
    queue.observeRevision('p', revision('1'));
    const result = deferred<Revision>();
    const command = queue.enqueue('p', () => result.promise, (r) => r);
    const save = queue.enqueue('p', async (expected) => expected);
    queue.observeRevision('p', revision('2'));
    result.resolve(revision('2'));
    await command;
    await expect(save).resolves.toBe('2');
  });

  it.each([true, false])('Agent 抢先写入时，旧操作不跟随外部修订重放，本地 changed=%s', async (changed) => {
    const queue = new ProjectCommandQueue({ readRevision: async () => revision('1') });
    queue.observeRevision('p', revision('1'));
    const result = deferred<Revision>();
    const command = queue.enqueue('p', () => result.promise, (r) => changed ? r : undefined);
    const sent: string[] = [];
    const edit = queue.enqueue('p', async () => sent.push('edit'));
    const save = queue.enqueue('p', async () => sent.push('save'));
    queue.observeRevision('p', revision('3'));
    const fresh = queue.enqueue('p', async (expected) => sent.push('fresh:' + expected));
    result.resolve(revision('2'));
    await command;
    await expect(edit).rejects.toBeInstanceOf(CommandDiscardedError);
    await expect(save).rejects.toBeInstanceOf(CommandDiscardedError);
    await fresh;
    expect(sent).toEqual(['fresh:3']);
  });

  it('revisionConflict：抛给调用方，并清空尚未发出的命令', async () => {
    const queue = new ProjectCommandQueue({ readRevision: async () => revision('0') });
    const first = deferred<void>();
    const sent: string[] = [];
    const a = queue.enqueue('p', async () => {
      sent.push('a');
      await first.promise;
      throw conflict();
    });
    const b = queue.enqueue('p', async () => void sent.push('b'));
    const c = queue.enqueue('p', async () => void sent.push('c'));
    first.resolve();
    await expect(a).rejects.toMatchObject({ code: 'revisionConflict' });
    await expect(b).rejects.toBeInstanceOf(CommandDiscardedError);
    await expect(c).rejects.toBeInstanceOf(CommandDiscardedError);
    expect(sent).toEqual(['a']);
    // 队列可以继续使用。
    await expect(queue.enqueue('p', async () => 'after')).resolves.toBe('after');
  });

  it('不知道修订时先读取工程摘要', async () => {
    let reads = 0;
    const queue = new ProjectCommandQueue({
      readRevision: async () => {
        reads++;
        return revision('7');
      },
    });
    const expected = await queue.enqueue('p', async (rev) => rev);
    expect(expected).toBe('7');
    await queue.enqueue('p', async (rev) => rev);
    expect(reads).toBe(1);
  });

  it('其他错误不影响后续命令', async () => {
    const queue = new ProjectCommandQueue({ readRevision: async () => revision('0') });
    const a = queue.enqueue('p', async () => {
      throw new BackendError(422, { code: 'commandRejected', message: 'x', protocolVersion: '1' });
    });
    const b = queue.enqueue('p', async () => 'ok');
    await expect(a).rejects.toMatchObject({ code: 'commandRejected' });
    await expect(b).resolves.toBe('ok');
  });
});

it('MakoClient 收到 project.closed 后迟到的首次摘要与读模型都不能重建队列或触发写请求', async () => {
  const fake = createFakeFetch();
  installFakeBackend(fake);
  const events = sseResponse();
  fake.route('GET', '/api/v1/events', () => events.response);
  const client = await MakoClient.connect(staticBootstrapProvider({ baseUrl: 'http://127.0.0.1:4000', bootstrapToken: 'boot-token' }), {
    fetch: fake.fetch, identityStore: new MemoryIdentityStore(), environment: null,
  });
  const gate = deferred<void>();
  try {
    const summary = { projectSessionId: 'p', projectRevision: '3', audioDurationUs: 1000 };
    const path = '/api/v1/project-sessions/p';
    fake.route('GET', path, async () => { await gate.promise; return json(200, summary); });
    fake.route('GET', path + '/history', async () => { await gate.promise; return json(200, { projectRevision: '4' }); });
    const command = Promise.allSettled([client.projects.undo('p')]);
    const reads = Promise.all([client.projects.get('p'), client.projects.history('p')]);
    expect(fake.calls.filter((c) => c.path === path)).toHaveLength(2);
    const closed = deferred<void>();
    client.on('event', () => closed.resolve());
    const event = { eventSeq: '1', eventCursor: 'host-A:client-1:1', hostInstanceId: 'host-A', type: 'project.closed', summary };
    events.push(`id: 1\nevent: project.closed\ndata: ${JSON.stringify(event)}\n\n`);
    await closed.promise;
    gate.resolve();
    await reads;
    await expect(command).resolves.toEqual([{ status: 'rejected', reason: expect.any(CommandDiscardedError) }]);
    expect(client.projects.knownRevision('p')).toBeUndefined();
    expect(fake.calls.some((c) => c.path.endsWith('/commands'))).toBe(false);
  } finally {
    gate.resolve();
    client.dispose();
    events.close();
  }
});
