import type { LyricBranchSummary, NewLyricBranch } from '../../protocol';
import type { EditorSession } from '../session/editor-session';

/** 预设仅初始化创建表单；写入后以分支角色、时间策略和编排程序为准。 */
export const BRANCH_PRESETS = {
  voice: { label: '声部', role: 'custom', timingMode: 'independent', animationPolicy: 'Karaoke' },
  harmony: { label: '和声', role: 'custom', timingMode: 'independent', animationPolicy: 'Karaoke' },
  translation: { label: '翻译', role: 'translation', timingMode: 'followPrimary', animationPolicy: 'Static' },
  annotation: { label: '读音对照', role: 'annotation', timingMode: 'followPrimary', animationPolicy: 'Static' },
  custom: { label: '自定义', role: 'custom', timingMode: 'independent', animationPolicy: 'Static' },
} as const;

export type BranchPreset = keyof typeof BRANCH_PRESETS;

export interface BranchDraft extends Omit<NewLyricBranch, 'role'> {
  preset: BranchPreset;
  language: string;
}

export function defaultBranchDraft(preset: BranchPreset, branches: readonly LyricBranchSummary[]): BranchDraft {
  const { label, timingMode, animationPolicy } = BRANCH_PRESETS[preset];
  const names = new Set(branches.map(b => b.name));
  let name: string = label;
  for (let i = 2; names.has(name); i++) name = label + ' ' + i;
  return { preset, name, language: '', timingMode, animationPolicy };
}

export function branchSettings(draft: BranchDraft): NewLyricBranch {
  const { preset, name, language, timingMode, animationPolicy } = draft;
  return { name: name.trim(), language: language.trim() || null, role: BRANCH_PRESETS[preset].role, timingMode, animationPolicy };
}

/** 单条命令、一次撤销。由调用者决定创建后继续添加、选中分支还是分屏。 */
export async function createBranch(session: EditorSession, draft: BranchDraft): Promise<string | undefined> {
  const { summary, syncing, pendingCommands, refreshFailed } = session.state;
  const settings = branchSettings(draft);
  if (!settings.name || summary.isReadOnly || syncing || pendingCommands || refreshFailed || session.isDisposed) return;
  const configurable = session.supportsCommand('lyrics.addBranch');
  if (!configurable && (!session.supportsCommand('lyrics.addTranslationBranch') ||
    settings.role !== 'translation' || settings.timingMode !== 'followPrimary' || settings.animationPolicy !== 'Static')) return;
  const result = await session.command(configurable
    ? { type: 'lyrics.addBranch', ...settings }
    : { type: 'lyrics.addTranslationBranch', name: settings.name, language: settings.language ?? null }, {
    guard: revision => revision === summary.projectRevision, preserveSelection: true,
  });
  const id = result?.branchResult?.selectedBranchId;
  if (!id) return;
  await session.waitForRefresh();
  if (!session.isDisposed && !session.state.refreshFailed && session.state.branches?.some(b => b.id === id)) return id;
}
