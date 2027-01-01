// ProjectCommandQueue（设计 §3.6，按后端审查 F4 修订）。
// - 每个 projectSessionId 一条 FIFO 队列，同时只有一个需要 expectedRevision 的操作在途。
// - 入队时固定已知的 projectRevision。只有同一队列中前序操作的成功回执可以推进该基线。
// - 修订只单调前进：同一 host、同一工程内用十进制比较，迟到的旧事件／旧响应不能把修订倒退。
// - revisionConflict：清空该工程队列中尚未发出的操作并抛给调用方；W0 不自动重放。
// - changed:false 的响应不更新修订号。

import { isNewerRevision, type Revision } from '../protocol';
import { BackendError, CommandDiscardedError } from './errors';

interface Task {
  baseline: Revision | undefined;
  run: (expectedRevision: Revision) => Promise<unknown>;
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
}

interface Lane {
  revision: Revision | undefined;
  /** 队首保留到结算。等候摘要时仍可丢弃，执行 run 后必须保留回执。 */
  tasks: Task[];
  sent: boolean;
}

function advanceRevision(lane: Lane, revision: Revision): Revision {
  if (lane.revision === undefined || isNewerRevision(revision, lane.revision)) lane.revision = revision;
  return lane.revision;
}

function discardUnsent(lane: Lane, reason: unknown): void {
  for (const task of lane.tasks.splice(lane.sent ? 1 : 0)) task.reject(new CommandDiscardedError(reason));
}

export interface CommandQueueOptions {
  /** 队列还不知道修订时读取工程摘要。 */
  readRevision: (projectSessionId: string) => Promise<Revision>;
}

export class ProjectCommandQueue {
  private readonly lanes = new Map<string, Lane>();
  private readonly readRevision: (projectSessionId: string) => Promise<Revision>;

  constructor(options: CommandQueueOptions) {
    this.readRevision = options.readRevision;
  }

  /** 记录观察到的修订（创建、摘要、命令响应、project.* 事件）。只接受更新的值。 */
  observeRevision(projectSessionId: string, revision: Revision): void {
    advanceRevision(this.lane(projectSessionId), revision);
  }

  /** 在请求发出前绑定当前队列。关闭或重置后，即使会话 ID 复用，旧响应也不能写入新队列。 */
  revisionObserver(projectSessionId: string): (revision: Revision) => void {
    const lane = this.lane(projectSessionId);
    return (revision) => {
      if (this.lanes.get(projectSessionId) === lane) advanceRevision(lane, revision);
    };
  }

  knownRevision(projectSessionId: string): Revision | undefined {
    return this.lanes.get(projectSessionId)?.revision;
  }

  /** 工程关闭后丢弃队列状态。 */
  forget(projectSessionId: string): void {
    const lane = this.lanes.get(projectSessionId);
    if (!lane) return;
    discardUnsent(lane, '工程已关闭');
    this.lanes.delete(projectSessionId);
  }

  /** 主机重启等情况下清空全部状态。 */
  reset(reason: unknown): void {
    for (const lane of this.lanes.values()) discardUnsent(lane, reason);
    this.lanes.clear();
  }

  pendingCount(projectSessionId: string): number {
    return this.lanes.get(projectSessionId)?.tasks.length ?? 0;
  }

  /**
   * 串行执行一个需要 expectedRevision 的操作。run 返回后，若结果带 nextRevision（例如 changed:true
   * 的命令响应），队列据此前进。
   */
  enqueue<T>(
    projectSessionId: string,
    run: (expectedRevision: Revision) => Promise<T>,
    nextRevision?: (result: T) => Revision | undefined,
  ): Promise<T> {
    const lane = this.lane(projectSessionId);
    return new Promise<T>((resolve, reject) => {
      lane.tasks.push({
        baseline: lane.revision,
        run: async (expected) => {
          const result = await run(expected);
          if (this.lanes.get(projectSessionId) === lane) {
            const next = nextRevision?.(result);
            if (next !== undefined) {
              advanceRevision(lane, next);
              // 本地命令的 SSE 可能早于其回执。仅跟随这次回执确认的修订，
              // 不将 Agent 另行写入的新版本当作队列中旧表单或保存请求的基线。
              for (const pending of lane.tasks) {
                if (pending.baseline === expected) pending.baseline = next;
              }
            }
          }
          return result;
        },
        resolve: resolve as (value: unknown) => void,
        reject,
      });
      if (lane.tasks.length === 1) void this.drain(projectSessionId, lane);
    });
  }

  private async drain(projectSessionId: string, lane: Lane): Promise<void> {
    for (let task = lane.tasks[0]; task; task = lane.tasks[0]) {
      try {
        let expected = lane.revision;
        if (expected === undefined) {
          const revision = await this.readRevision(projectSessionId);
          if (this.lanes.get(projectSessionId) !== lane) return;
          expected = advanceRevision(lane, revision);
          for (const pending of lane.tasks) pending.baseline ??= expected;
        }
        if (task.baseline !== expected) throw new CommandDiscardedError('工程在排队期间被其他操作修改');
        lane.sent = true;
        task.resolve(await task.run(expected));
      } catch (error) {
        task.reject(error);
        if (error instanceof BackendError && error.code === 'revisionConflict') {
          for (const pending of lane.tasks.splice(1)) pending.reject(new CommandDiscardedError(error));
        }
      } finally {
        lane.tasks.shift();
        lane.sent = false;
      }
    }
  }

  private lane(projectSessionId: string): Lane {
    let lane = this.lanes.get(projectSessionId);
    if (!lane) this.lanes.set(projectSessionId, (lane = { revision: undefined, tasks: [], sent: false }));
    return lane;
  }
}
