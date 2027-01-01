import type { ProjectEditCommand, Revision } from '../../protocol';
import { t } from '../i18n';
import type { EditorSession } from './editor-session';

/** 短期反馈只允许撤销生成它的那次修改。队列发出时还要再检查一次，防止插队。 */
export function undoAction(session: EditorSession, revision: Revision, label = t('session.undo.label')) {
  return {
    label,
    receipt: { session, revision },
    run: () => {
      const { pendingCommands, summary } = session.state;
      if (session.isDisposed) return;
      if (pendingCommands || !summary.canUndo || session.latestRevision !== revision || summary.isReadOnly) {
        session.notify({ level: 'info', message: t('session.undo.expired') });
        return;
      }
      void session.undo({ guard: current => current === revision });
    },
  };
}

/** 用于只返回 applied 的编排和模板操作，捕获本次修改的修订而非点击时的最新修订。 */
export function undoAfter(session: EditorSession, before: Revision) {
  const revision = session.undoRevisionAfter(before);
  return revision === undefined ? undefined : undoAction(session, revision);
}

/** 只有一个实际改变工程的回执时才展示单步恢复，不能把多批修改当成一条历史。 */
export async function applyWithUndo(session: EditorSession, edits: readonly ProjectEditCommand[]) {
  let changedRevision: Revision | undefined;
  const result = await session.applyEdits(edits, {
    onReceipt: receipt => {
      if (receipt.changed && receipt.canUndo) changedRevision = receipt.projectRevision;
    },
  });
  const undo = result.batches === 1 && changedRevision !== undefined ? undoAction(session, changedRevision) : undefined;
  return { ...result, undo };
}
