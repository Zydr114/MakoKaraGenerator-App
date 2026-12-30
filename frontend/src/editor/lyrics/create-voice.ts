import type { EditorSession } from '../session/editor-session';

/** 现有协议先创建空来源，取得服务端 ID 后才能设为独立声部。两步都不改变当前编辑位置。 */
export async function createVoice(session: EditorSession, name: string): Promise<string | undefined> {
  const { summary, syncing, pendingCommands } = session.state;
  if (!name.trim() || summary.isReadOnly || syncing || pendingCommands || session.isDisposed) return;
  const created = await session.command({ type: 'lyrics.addTranslationBranch', name: name.trim() }, {
    guard: revision => revision === summary.projectRevision, preserveSelection: true,
  });
  const id = created?.branchResult?.selectedBranchId;
  if (!created || !id || session.isDisposed) return;
  const configured = await session.command({
    type: 'lyrics.configureBranch', branchId: id, name: name.trim(), language: null, role: 'custom', timingMode: 'independent',
  }, { guard: revision => revision === created.projectRevision, preserveSelection: true });
  await session.waitForRefresh();
  if (session.isDisposed || session.state.refreshFailed) return;
  const branch = session.state.branches?.find(b => b.id === id);
  if (!configured || branch?.role !== 'custom' || branch.timingMode !== 'independent') {
    if (branch) session.notify({
      level: 'warning',
      message: `已添加「${branch.name}」，请在「管理来源」中核对角色和时间策略。${session.state.notice?.message ?? ''}`,
    });
    return;
  }
  return id;
}
