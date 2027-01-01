import { createContext, useContext, useState, type ReactNode } from 'react';
import { ProjectCommitDraftProvider, useCommitDraftScope } from '../ui/commit-drafts';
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

/** 详细参数和联动面板会重排、卸载字段。草稿跟随当前选区与本地撤销历史，主题和分组不参与身份。 */
export function StyleDrafts({ store, styles, children }: {
  store: AppearanceStore;
  styles: SelectionStyleState;
  children: ReactNode;
}) {
  const target = styles.dataKey ?? styles.key;
  const history = store.historyRevision;
  const fresh = () => ({ store, target, history, mixed: {} as MixedDrafts });
  const [state, update] = useState(fresh);
  if (state.store !== store || state.target !== target || state.history !== history) update(fresh());

  return <ProjectCommitDraftProvider owner={store} target={target} history={history}>
    <MixedContext value={{ drafts: state.mixed, set: (key, draft) =>
      update(previous => ({ ...previous, mixed: replaceDraft(previous.mixed, key, draft) })) }}>
      {children}
    </MixedContext>
  </ProjectCommitDraftProvider>;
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
