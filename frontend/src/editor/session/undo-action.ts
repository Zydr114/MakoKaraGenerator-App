import type { Revision } from '../../protocol';
import type { EditorSession } from './editor-session';

/** 短期反馈只允许撤销生成它的那次修改。队列发出时还要再检查一次，防止插队。 */
export function undoAction(session: EditorSession, revision: Revision, label = '撤销') {
  return {
    label,
    run: () => {
      const { pendingCommands, summary } = session.state;
      if (pendingCommands || !summary.canUndo || session.latestRevision !== revision || summary.isReadOnly) {
        session.notify({ level: 'info', message: '已有其他操作，这条撤销已失效。请核对后再用顶栏撤销。' });
        return;
      }
      void session.undo({ guard: current => current === revision });
    },
  };
}
