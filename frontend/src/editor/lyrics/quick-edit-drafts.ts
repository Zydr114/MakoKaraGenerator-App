import type { ProjectCommand, ProjectEditCommand } from '../../protocol';
import { branchScopeName } from '../model/branches';
import type { EditorLine } from '../model/lyrics';
import type { SingingRules } from '../phonetics/mora-splitter';
import type { EditorState } from '../session/editor-session';
import { computeFullTextDiff, serializeBranchText } from './full-text-diff';

interface BranchDraft {
  name: string;
  base: readonly EditorLine[];
  original: string;
  text: string;
}

export type QuickDrafts = ReadonlyMap<string, BranchDraft>;
type Sources = Pick<EditorState, 'branches' | 'linesByBranch'>;

/** 只缓存已修改的分支。其余标签直接显示工程内容，自动跟随撤销、重做和导入。 */
export function editDrafts(drafts: QuickDrafts, state: Sources, inlineRuby: boolean, changes: [string, string][]): QuickDrafts {
  const next = new Map(drafts);
  for (const [branchId, text] of changes) {
    const base = state.linesByBranch[branchId];
    if (!base) continue;
    const draft = drafts.get(branchId) ?? {
      name: branchScopeName({ branchId, ...(state.branches && { branches: state.branches }) }),
      base, original: serializeBranchText(base, inlineRuby),
    };
    if (text === draft.original) next.delete(branchId);
    else next.set(branchId, { ...draft, text });
  }
  return next;
}

/** 选区扩展到整行。选到下一行行首时不包含下一行。没有选区则使用光标所在行。 */
export function moveDraftLines(source: string, target: string, start: number, end: number) {
  const first = start === 0 ? 0 : source.lastIndexOf('\n', start - 1) + 1;
  const after = source.indexOf('\n', Math.max(start, end - 1));
  const block = source.slice(first, after < 0 ? source.length : after);
  if (!block.trim()) return undefined;
  const remaining = after < 0 ? source.slice(0, Math.max(0, first - 1)) : source.slice(0, first) + source.slice(after + 1);
  return {
    source: remaining,
    target: target ? target + '\n' + block : block,
    cursor: Math.min(first, remaining.length),
    count: block.split('\n').length,
  };
}

export function draftConflict(draft: BranchDraft, lines: readonly EditorLine[] | undefined, inlineRuby: boolean) {
  if (!lines) return '来源已删除';
  // 改时间、改来源名或新建声部都会刷新缓存，只有行身份、顺序或编辑中的内容变化才冲突。
  if (lines !== draft.base && (lines.length !== draft.base.length || lines.some((l, i) => l.id !== draft.base[i]!.id) ||
      serializeBranchText(lines, inlineRuby) !== draft.original)) return '歌词已在快编外修改';
  return undefined;
}

type QuickEditPlan = { command: ProjectCommand } | { branchId: string; problem: string };

/** 在发送前检查所有草稿。多分支必须同批提交，避免只删除了源行却未写入目标分支。 */
export function planQuickEdit(drafts: QuickDrafts, state: Sources, inlineRuby: boolean, singing: SingingRules): QuickEditPlan | undefined {
  const edits: ProjectEditCommand[] = [];
  for (const [branchId, draft] of drafts) {
    const lines = state.linesByBranch[branchId];
    const problem = draftConflict(draft, lines, inlineRuby);
    if (problem) return { branchId, problem };
    const diff = computeFullTextDiff(lines!, draft.text, { inlineRuby, moraOptions: { singing, isKanjiBase: true } });
    if (diff.invalidLine) return { branchId, problem: `第 ${diff.invalidLine} 行的注音格式有误` };
    if (diff.stats.hasTextChanges) edits.push({ type: 'lyrics.applyTextDiff', branchId, lines: diff.diffLines });
  }
  if (!edits.length) return undefined;
  return { command: edits.length === 1 ? edits[0]! : { type: 'project.applyEdits', edits } };
}
