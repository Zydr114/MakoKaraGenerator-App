import { batchHistoryText } from '../model/edit-batches';
import type { EditorSession } from '../session/editor-session';
import { applyWithUndo } from '../session/undo-action';
import { confirmAction } from '../ui/dialogs';
import { toast } from '../ui/feedback';

/** 歌词页与画面菜单共用批量删除。确认期间不把旧行号套用到新修订。 */
export async function removeLines(session: EditorSession, branchId: string, ids: readonly string[],
  options: { headline?: string; pending?: (busy: boolean) => void } = {}) {
  if (!ids.length) return;
  const revision = session.latestRevision;
  const ok = await confirmAction({
    headline: options.headline ?? `删除 ${ids.length} 行？`,
    description: `${batchHistoryText(ids.length)}。`, confirmText: '删除', danger: true,
  });
  if (!ok || session.isDisposed) return;
  if (session.latestRevision !== revision || session.state.summary.isReadOnly) {
    session.notify({ level: 'warning', message: '工程已变化，请重新选择要删除的歌词。' });
    return;
  }
  options.pending?.(true);
  try {
    const { applied, batches, undo } = await applyWithUndo(session,
      ids.map(lineId => ({ type: 'lyrics.removeLine', target: { branchId, lineId } })));
    if (applied === 0) return;
    if (applied < ids.length) toast(`已删除 ${applied} 行，其余 ${ids.length - applied} 行未删除`);
    else if (batches > 1) toast(`已删除 ${applied} 行（${batches} 条历史）`);
    else toast(`已删除 ${applied} 行`, undo);
  } finally {
    options.pending?.(false);
  }
}
