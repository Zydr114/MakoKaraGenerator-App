// 作者在用配置与独立候选分别寄存未失焦原文，防止保存、采用或关闭漏掉无效输入。
import { createContext, useContext, useState, type ReactNode } from 'react';

export interface CommitDraft {
  text: string;
  base: string;
  problem?: string;
}
export interface CommitDraftPort {
  entries: Readonly<Record<string, CommitDraft>>;
  set(key: string, draft: CommitDraft | undefined): void;
  clear(prefix: string): void;
  /** 工程字段等候命令结果，仅确认本次送出的原文。独立模板草稿仍同步提交。 */
  accept?(key: string, submitted: CommitDraft): void;
}
interface Scope extends CommitDraftPort { prefix: string }
const DraftContext = createContext<Scope | null>(null);

export function CommitDraftProvider({ children, ...port }: CommitDraftPort & { children: ReactNode }) {
  return <DraftContext.Provider value={{ ...port, prefix: 'configuration' }}>{children}</DraftContext.Provider>;
}

/** 由同一工程和编辑目标持有原文，跨越后台刷新。旧回执不能清除后续输入。 */
export function ProjectCommitDraftProvider({ owner, target, history, children }: {
  owner: object; target: string; history: string | undefined; children: ReactNode;
}) {
  const fresh = () => ({ owner, target, history, entries: {} as Record<string, CommitDraft> });
  const [state, update] = useState(fresh);
  if (state.owner !== owner || state.target !== target || state.history !== history) update(fresh());
  const set = (key: string, draft: CommitDraft | undefined, expected?: CommitDraft) => update(prev => {
    if (prev.owner !== owner || prev.target !== target || prev.history !== history || (expected && prev.entries[key] !== expected)) return prev;
    const entries = { ...prev.entries };
    if (!draft) delete entries[key];
    else entries[key] = draft;
    return { ...prev, entries };
  });
  return <CommitDraftProvider entries={state.entries} set={set} accept={(key, submitted) => set(key, undefined, submitted)}
    clear={prefix => update(prev => ({ ...prev, entries: Object.fromEntries(
      Object.entries(prev.entries).filter(([key]) => !key.startsWith(prefix))) }))}>
    {children}
  </CommitDraftProvider>;
}
export function CommitDraftGroup(props: { name: string; children: ReactNode }) {
  const parent = useContext(DraftContext);
  return parent ? <DraftContext.Provider value={{ ...parent, prefix: `${parent.prefix}/${props.name}` }}>{props.children}</DraftContext.Provider> : props.children;
}
export function useCommitDraftScope(): Scope | null { return useContext(DraftContext); }
