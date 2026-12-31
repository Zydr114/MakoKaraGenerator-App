import { createContext, useContext, useState, type ReactNode } from 'react';
import { CommitDraftProvider, useCommitDraftScope, type CommitDraft } from '../ui/commit-drafts';
import type { AppearanceStore, SelectionStyleState } from './appearance-store';

type MixedDraft = { value: unknown };
type MixedDrafts = Record<string, MixedDraft>;
const MixedContext = createContext<{
  drafts: MixedDrafts;
  set: (key: string, draft: MixedDraft | null) => void;
} | null>(null);

function replaceDraft<T>(drafts: Record<string, T>, key: string, draft: T | null | undefined) {
  const next = { ...drafts };
  if (draft == null) delete next[key];
  else next[key] = draft;
  return next;
}

/** 详细参数和联动面板会重排、卸载字段。草稿跟随当前选区与工程修订，主题和分组不参与身份。 */
export function StyleDrafts({ store, styles, children }: {
  store: AppearanceStore;
  styles: SelectionStyleState;
  children: ReactNode;
}) {
  const target = styles.dataKey ?? styles.key;
  const revision = styles.revision;
  const fresh = () => ({ store, target, revision, inputs: {} as Record<string, CommitDraft>, mixed: {} as MixedDrafts });
  const [state, update] = useState(fresh);
  // 读取新目标时旧表单会暂时保留。修订变化时清空输入，但不重挂整张表单，避免正常提交后丢焦点。
  if (state.store !== store || state.target !== target || state.revision !== revision) update(fresh());

  return <CommitDraftProvider entries={state.inputs}
    set={(key, draft) => update(previous => ({ ...previous, inputs: replaceDraft(previous.inputs, key, draft) }))}
    clear={prefix => update(previous => ({ ...previous,
      inputs: Object.fromEntries(Object.entries(previous.inputs).filter(([key]) => !key.startsWith(prefix))) }))}>
    <MixedContext value={{ drafts: state.mixed, set: (key, draft) =>
      update(previous => ({ ...previous, mixed: replaceDraft(previous.mixed, key, draft) })) }}>
      {children}
    </MixedContext>
  </CommitDraftProvider>;
}

/** 统一多选值之前，已编辑的复合值与仍在输入的原文都属于同一属性。取消时一并丢弃。 */
export function useMixedStyleDraft() {
  const scope = useCommitDraftScope()!;
  const mixed = useContext(MixedContext)!;
  return [mixed.drafts[scope.prefix], (draft: MixedDraft | null) => {
    mixed.set(scope.prefix, draft);
    if (!draft) scope.clear(scope.prefix + '/');
  }] as const;
}
