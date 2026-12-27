import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Revision } from '../../protocol';
import { planSplit, toggleCut, type SplitSource, type SplitPlan } from '../model/line-split';
import type { EditorSession } from '../session/editor-session';
import { undoAction } from '../session/undo-action';
import { toast } from '../ui/feedback';
import { useObservableSelector } from '../ui/hooks';

interface Draft {
  session: EditorSession;
  project: string;
  revision: Revision;
  index: number;
  source: SplitSource;
  cuts: ReadonlySet<number>;
  history: number[];
  estimate: boolean;
  plan: SplitPlan | string;
  error?: string;
  switchTo?: () => void;
}

function sameTarget(session: EditorSession, draft: Draft) {
  const { summary, branchId, lines, selection } = session.state;
  const { line } = draft.source;
  const current = lines[draft.index];
  return session === draft.session && !session.isDisposed && summary.projectSessionId === draft.project &&
    branchId === line.branchId && selection?.lineId === line.id && current?.id === line.id &&
    current.branchId === line.branchId && current.text === line.text;
}

function stale(session: EditorSession, draft: Draft) {
  const { summary, linesRevision, lines, refreshFailed } = session.state;
  return !sameTarget(session, draft) || refreshFailed || summary.projectRevision !== draft.revision ||
    session.latestRevision !== draft.revision || (linesRevision !== undefined && linesRevision !== draft.revision) ||
    (lines[draft.index] !== draft.source.line && JSON.stringify(lines[draft.index]) !== JSON.stringify(draft.source.line));
}

export function splitUnavailable(session: EditorSession) {
  if (session.state.summary.isReadOnly) return '只读工程无法切分';
  if (!session.supportsCommand('lyrics.resplitLine')) return '当前后端不支持切分本行';
  return undefined;
}

function blocked(session: EditorSession, draft: Draft) {
  if (stale(session, draft)) return '工程或目标已变化，请核对原草稿后取消并重新选择。';
  if (typeof draft.plan === 'string') return draft.plan;
  if (draft.plan.command.type === 'project.applyEdits' && !session.supportsCommand('project.applyEdits')) {
    return '当前后端不支持一次提交增加和取消切点，请只做一种改动。';
  }
  if (session.state.syncing || session.state.pendingCommands) return '正在同步歌词，请稍候。';
  return splitUnavailable(session);
}

export type LineSplit = ReturnType<typeof useLineSplit>;

export function useLineSplit(session: EditorSession) {
  const [draft, setDraft] = useState<Draft>();
  const [busy, setBusy] = useState(false);
  const current = useRef<Draft | undefined>(undefined);
  const sending = useRef(false);
  const mounted = useRef<EditorSession | null>(null);
  useLayoutEffect(() => {
    mounted.current = session;
    return () => { mounted.current = null; };
  }, [session]);
  // 工作区常规歌词快照不会因同步标志或版本变化重绘。仅草稿打开时跟随实时状态。
  useObservableSelector(session.state$, state => draft ? state : undefined);
  const update = useCallback((next?: Draft) => {
    current.current = next;
    setDraft(next);
  }, []);
  const requestSwitch = useCallback((run: () => void) => {
    if (sending.current) return;
    if (!current.current) return run();
    update({ ...current.current, switchTo: run });
  }, [update]);
  const dirty = !!draft;
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const locked = busy || !!(draft && (stale(session, draft) || splitUnavailable(session)));
  const change = (source: SplitSource, cuts: ReadonlySet<number>, history: number[], estimate: boolean) => {
    if (locked || sending.current || current.current?.switchTo) return;
    const plan = planSplit(source, cuts, estimate);
    if (!plan) return update();
    const { summary, lines } = session.state;
    const next = current.current ?? {
      session, source, index: lines.findIndex(line => line.id === source.line.id),
      project: summary.projectSessionId, revision: summary.projectRevision,
    };
    const value: Draft = { ...next, cuts, history, estimate, plan };
    if (stale(session, value) || splitUnavailable(session)) return toast('歌词已变化，请重新选择切点。');
    delete value.error;
    update(value);
  };
  const toggle = (source: SplitSource, at: number) => {
    const d = current.current;
    change(source, toggleCut(d?.cuts ?? source.original, at), [...(d?.history ?? []), at], d?.estimate ?? false);
  };
  const undo = () => {
    const d = current.current;
    if (d) change(d.source, toggleCut(d.cuts, d.history.at(-1)!), d.history.slice(0, -1), d.estimate);
  };
  const estimate = (checked: boolean) => {
    if (draft) change(draft.source, draft.cuts, draft.history, checked);
  };
  const cancel = () => {
    if (sending.current) return;
    const run = current.current?.switchTo;
    update();
    run?.();
  };
  const resume = () => {
    if (!draft || sending.current) return;
    const { switchTo, ...rest } = draft;
    update(rest);
  };
  const apply = async () => {
    const d = current.current;
    if (!d || sending.current || typeof d.plan === 'string' || blocked(session, d)) return;
    sending.current = true;
    setBusy(true);
    const active = () => mounted.current === session && current.current === d && !session.isDisposed;
    try {
      const response = await session.command(d.plan.command, {
        guard: rev => active() && rev === d.revision && !session.state.syncing &&
          !stale(session, d) && !splitUnavailable(session),
      });
      if (!active()) return;
      await session.waitForRefresh();
      if (!active()) return;
      const { lines, summary, refreshFailed, linesRevision } = session.state;
      const row = lines[d.index];
      const parts = d.plan.segments;
      const revision = response?.projectRevision ?? summary.projectRevision;
      // 命令被拒或回执丢失时同样先核对读模型，禁止盲目重发。
      if (!sameTarget(session, d) || refreshFailed || !row || session.latestRevision !== revision ||
          summary.projectRevision !== revision || linesRevision !== revision ||
          row.tokens.length !== parts.length || row.tokens.some((t, i) => t.text !== parts[i])) {
        update({ ...d, error: '未能确认切分结果，已保留草稿。' + (d.estimate ? '如时间重叠，请关闭估算再试。' : '') });
        return;
      }
      update();
      session.select({ lineId: row.id });
      toast('第 ' + (d.index + 1) + ' 行已切分为 ' + row.tokens.length + ' 段',
        response?.changed && response.canUndo ? undoAction(session, revision) : undefined);
      sending.current = false;
      d.switchTo?.();
    } finally {
      sending.current = false;
      if (mounted.current) setBusy(false);
    }
  };

  return { draft, busy, locked, problem: draft && blocked(session, draft), requestSwitch, toggle, undo, estimate, cancel, resume, apply };
}
