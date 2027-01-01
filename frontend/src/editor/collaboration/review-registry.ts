import type { EditorSession } from '../session/editor-session';
import type { McpGrantStore } from './mcp-grants';
import { ReviewStore } from './review-store';

const stores = new WeakMap<EditorSession, ReviewStore>();

export function forSession(session: EditorSession, grants: McpGrantStore) {
  let store = stores.get(session);
  if (!store) {
    store = new ReviewStore(grants.collaboration, session.projectSessionId);
    stores.set(session, store);
  }
  return store;
}

/** 即使离开画面页或 Agent 已断开，工程会话仍可能持有本地输入。 */
export function hasPendingReview(session: EditorSession) {
  const state = stores.get(session)?.state$.get();
  return !!state && (!!state.writing || state.drafts.size > 0);
}

/** 等待在途回执，再提交期间追加的文字。放弃只授权此次关闭，关闭失败仍保留本地输入。 */
export async function prepareReviewClose(session: EditorSession, confirmDiscard: () => Promise<boolean>): Promise<boolean> {
  const store = stores.get(session);
  if (!store) return true;
  while (!session.isDisposed) {
    const state = store.state$.get();
    if (state.writing) {
      await new Promise<void>(resolve => {
        const stop = store.state$.subscribe(next => {
          if (next.writing) return;
          stop();
          resolve();
        });
      });
      continue;
    }
    if (!state.drafts.size) return true;
    await store.flush();
    const latest = store.state$.get();
    if (latest.writing || latest.drafts !== state.drafts) continue;
    if (session.isDisposed || !(await confirmDiscard())) return false;
    const confirmed = store.state$.get();
    return !confirmed.writing && confirmed.drafts === state.drafts;
  }
  return false;
}
