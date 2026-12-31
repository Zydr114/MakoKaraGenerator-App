import { useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react';
import type { EditorView } from './LyricEditor';
import { branchScopeName } from '../model/branches';
import { effectivePolicy } from '../model/orchestration-properties';
import type { OrchestrationState, OrchestrationStore } from '../orchestration/orchestration-store';
import type { SingingRules } from '../phonetics/mora-splitter';
import type { Language } from '../phonetics/singing';
import type { EditorSession } from '../session/editor-session';
import { undoAction } from '../session/undo-action';
import { Button, IconButton } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import { Menu, MenuItem, MenuTrigger } from '../ui/Menu';
import { Switch } from '../ui/choices';
import { confirmAction } from '../ui/dialogs';
import { toast } from '../ui/feedback';
import { useObservable, useObservableSelector } from '../ui/hooks';
import { isImeKey } from '../ui/is-editing';
import { Splitter } from '../workspace/Splitter';
import { animationText } from './BranchFields';
import { ReadingGaps } from './ReadingGaps';
import { DraftRubyDialog } from './DraftRubyDialog';
import { computeFullTextDiff, serializeBranchText, transferLineText } from './full-text-diff';
import { editInlineRuby, focusLyricLine, pastePlainText, type LyricEditorCache, type LyricIssue } from './LyricEditor';
import { QuickEditPane, type PaneSide, type QuickSource } from './QuickEditPane';
import { DiffPreview, ErrorList, SplitTools, useEditorFont } from './QuickEditTools';
import { draftConflict, editDrafts, moveDraftLines, planQuickEdit, type QuickDrafts } from './quick-edit-drafts';
import { alignLinkedLines, quickSession, useDraftDiff, useSplitSize } from './quick-edit-session';
import { lineHasAnyTiming } from './timing-keymap';

export interface LyricsDraftGuard {
  requestSwitch: (run: () => void) => void;
  saveDraft?: () => Promise<boolean>;
}

export interface QuickEditActions {
  dirtyIds: ReadonlySet<string>;
  created: (id: string, split: boolean) => void;
}

interface QuickProps {
  session: EditorSession;
  singing: SingingRules;
  guard: RefObject<LyricsDraftGuard | null>;
  onSaveProject: () => void;
  header?: ReactNode;
  actions?: RefObject<QuickEditActions | null>;
  orchestration?: OrchestrationStore | null;
  languages?: Record<string, Language>;
  onAdd?: (mode: 'paste' | 'import') => void;
  onTiming?: (branchId: string, line?: number) => void;
  onLink?: (branchId: string) => void;
  onDictionary?: () => void;
  onPrepare?: () => void;
  onTimeline?: (() => void) | undefined;
  expanded?: boolean;
}

type Transfer = { id: string; before: string; after: string; snapshot: LyricEditorCache }[];
const none = { get: () => undefined, subscribe: () => () => {} };

export function FullTextQuickEdit(props: QuickProps) {
  const { session, singing, guard } = props;
  const state = useObservable(session.state$);
  const { branchId, branches, linesByBranch, lines } = state;
  const memory = quickSession(session);
  const [drafts, setDrafts] = useState<QuickDrafts>(() => new Map());
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const [leave, setLeave] = useState<() => void>();
  const [preview, setPreview] = useState(false);
  const [plain, setPlain] = useState(false);
  const [split, setSplit] = useState(memory.split);
  const [linked, setLinked] = useState(memory.linked);
  const [insert, setInsert] = useState(memory.insert);
  const [timing, setTiming] = useState(false);
  const [ruby, setRuby] = useState<{ id: string; from: number; to: number }>();
  const [issues, setIssues] = useState<Record<string, readonly LyricIssue[]>>({});
  const [cursors, setCursors] = useState<Record<string, { line: number; column: number }>>({});
  const [transfers, setTransfers] = useState<Transfer[]>([]);
  const inputs = useRef(new Map<string, EditorView>());
  const body = useRef<HTMLDivElement>(null);
  const reflectedScroll = useRef(new WeakMap<EditorView, number>());
  const { font, controls } = useEditorFont();
  const { stacked, ratio, splitter } = useSplitSize(body, memory);
  const programs = useObservableSelector(props.orchestration?.state$ ?? none,
    (s: OrchestrationState | undefined) => s?.model?.programByBranch);
  const sources = useMemo<QuickSource[]>(() => branches?.map(b => {
    const policy = effectivePolicy(programs?.get(b.id)?.animationPolicy, b.id === state.primaryBranchId || b.role === 'primary');
    return {
      ...b, label: branchScopeName({ branchId: b.id, branches }),
      policy: animationText(policy),
    };
  }) ?? [{ id: branchId, label: '主歌词', timingMode: 'independent', policy: '逐字扫色' }],
  [branchId, branches, programs, state.primaryBranchId]);
  const current = sources.find(b => b.id === branchId);
  const originals = useMemo(() => new Map(sources.map(b => [b.id, serializeBranchText(linesByBranch[b.id] ?? [], true)])),
    [sources, linesByBranch]);
  const textOf = (id: string) => drafts.get(id)?.text ?? originals.get(id) ?? '';
  const draft = textOf(branchId);
  const dirtyIds = useMemo(() => new Set(drafts.keys()), [drafts]);
  const dirty = drafts.size > 0;
  const readOnly = state.summary.isReadOnly || !session.supportsCommand('lyrics.applyTextDiff');
  const syncing = state.syncing || !!state.pendingCommands || !!state.refreshFailed;
  const canSave = dirty && !readOnly && !busy && !syncing;
  const editable = !readOnly && !busy && !plain;

  // 会话选择是活动栏的唯一真值。侧栏或时间轴切换只替换活动栏。
  const side = branchId === split?.left ? 'left' : branchId === split?.right ? 'right' : split?.active;
  const otherId = side === 'left' ? split?.right : split?.left;
  const otherLines = otherId ? linesByBranch[otherId] : undefined;
  const diff = useDraftDiff(branchId, lines, draft, singing);
  const otherDiff = useDraftDiff(otherId, otherLines, otherId ? textOf(otherId) : '', singing);
  useLayoutEffect(() => {
    if (!split || !side) return;
    if (!otherLines) setSplit(undefined);
    else if (split.active !== side || split[side] !== branchId) setSplit({ ...split, active: side, [side]: branchId });
  }, [split, side, branchId, otherLines]);
  useLayoutEffect(() => { Object.assign(memory, { split, linked, insert }); }, [memory, split, linked, insert]);
  const cache = (id: string) => {
    let saved = memory.editors.get(id);
    if (!saved) { saved = {}; memory.editors.set(id, saved); }
    return saved;
  };
  function focus(id: string, line?: number | LyricIssue) {
    requestAnimationFrame(() => {
      const view = inputs.current.get(id);
      if (!view || session.state.branchId !== id) return;
      if (line) focusLyricLine(view, line);
      else view.focus();
    });
  }
  useEffect(() => {
    if (!session.state.lines.length && document.activeElement === document.body) focus(session.state.branchId);
  }, [session]);
  const choose = (id: string, pane?: PaneSide) => {
    if (pane && split && id !== split.left && id !== split.right) setSplit({ ...split, active: pane, [pane]: id });
    session.selectBranch(id);
  };
  const toggleSplit = (enabled: boolean) => {
    const other = sources.find(b => b.id !== branchId && b.timingMode === 'independent') ?? sources.find(b => b.id !== branchId);
    setSplit(enabled && other ? { left: branchId, right: other.id, active: 'left' } : undefined);
  };
  useImperativeHandle(props.actions, () => ({
    dirtyIds,
    created(id, showBoth) {
      if (showBoth && id !== branchId) setSplit(side === 'right'
        ? { left: id, right: branchId, active: 'left' } : { left: branchId, right: id, active: 'right' });
      setPlain(false);
      session.selectBranch(id);
      focus(id);
    },
  }));

  const clear = () => { setTransfers([]); setDrafts(new Map()); };
  const saveDraft = async (): Promise<boolean> => {
    if (sending.current || !canSave || session.isDisposed) return false;
    const live = session.state;
    const revision = live.summary.projectRevision;
    if (live.pendingCommands || live.syncing || live.refreshFailed || live.summary.isReadOnly ||
        live.linesRevision !== revision || session.latestRevision !== revision) {
      toast('歌词正在同步，请稍后再保存。');
      return false;
    }
    const plan = planQuickEdit(drafts, live, true, singing);
    if (!plan) { clear(); return true; }
    if ('problem' in plan) {
      setPlain(false);
      if (live.linesByBranch[plan.branchId]) {
        session.selectBranch(plan.branchId);
        focus(plan.branchId, plan.line);
      }
      toast(`「${drafts.get(plan.branchId)!.name}」${plan.problem}，所有草稿均已保留。`);
      return false;
    }
    sending.current = true;
    setBusy(true);
    try {
      const res = await session.command(plan.command, { guard: rev => rev === revision, preserveSelection: true });
      if (!res) return false;
      await session.waitForRefresh();
      if (session.isDisposed || session.state.refreshFailed) return false;
      clear();
      const results = res.editResults ?? [res];
      const kept = results.reduce((n, r) => n + (r.feedback?.preservedTokenCount ?? 0), 0);
      const reset = results.reduce((n, r) => n + (r.feedback?.resetTokenCount ?? 0), 0);
      toast(`已保存 ${drafts.size} 个分支到工程，保留 ${kept} 个词元，重置 ${reset} 个`,
        res.changed && res.canUndo ? undoAction(session, res.projectRevision) : undefined);
      return true;
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };

  useLayoutEffect(() => {
    if (!dirty && !busy) return;
    guard.current = { requestSwitch: run => { if (!sending.current) setLeave(() => run); }, saveDraft };
    return () => { guard.current = null; };
  });
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const discard = async () => {
    if (await confirmAction({ headline: '放弃全部快编草稿？', description: `将还原 ${drafts.size} 个分支的未保存修改。`,
      confirmText: '放弃全部', danger: true })) clear();
  };

  const transfer = async (from: string, to: string, copy: boolean) => {
    const view = inputs.current.get(from);
    if (!view || !editable || sending.current || from === to || !linesByBranch[to]) return;
    const startState = view.state;
    const endState = inputs.current.get(to)?.state;
    const range = startState.selection.main;
    const start = startState.doc.lineAt(range.from).number - 1;
    const sourceLines = linesByBranch[from]!;
    const byId = new Map(sourceLines.map(line => [line.id, line]));
    const moraOptions = { singing, isKanjiBase: true };
    // 不能使用延迟的预览来定位刚编辑过的行。
    const { rows } = computeFullTextDiff(sourceLines, textOf(from), { inlineRuby: true, moraOptions });
    const moved = moveDraftLines(textOf(from), textOf(to), range.from, range.to, {
      mapLine: (raw, index) => {
        const sourceId = rows[start + index]?.sourceLineId;
        return transferLineText(raw, sourceId ? byId.get(sourceId) : undefined, moraOptions);
      },
      copy, ...(insert && endState && { afterCursor: endState.selection.main.head }),
    });
    if (!moved) return toast('请把光标放在有歌词的行，或选中多行歌词。');
    if (!copy) {
      const ids = new Set(rows.slice(start, start + moved.count).map(r => r.sourceLineId));
      const timed = sourceLines.filter(line => ids.has(line.id) && lineHasAnyTiming(line)).length;
      if (timed && !await confirmAction({
        headline: `移动的歌词中有 ${timed} 行已打轴`,
        description: '目标只接收正文和注音。保存后，原行的时间、关联、样式和演唱者覆盖不会转移。',
        confirmText: '仅移动正文和注音', danger: true,
      })) return;
    }
    if (session.isDisposed || session.state.summary.projectRevision !== state.summary.projectRevision ||
        view.state.doc !== startState.doc || inputs.current.get(to)?.state.doc !== endState?.doc) return;
    const changes: [string, string][] = copy ? [[to, moved.target]] : [[from, moved.source], [to, moved.target]];
    const snapshots = changes.map(([id, after]) => ({ id, before: textOf(id), after, snapshot: { ...cache(id) } }));
    setTransfers(history => [...history.slice(-29), snapshots]);
    setDrafts(editDrafts(drafts, state, true, changes));
    requestAnimationFrame(() => {
      if (inputs.current.get(from) !== view) return;
      if (!copy) view.dispatch({ selection: { anchor: Math.min(moved.cursor, view.state.doc.length) } });
      view.focus();
    });
    toast(`已${copy ? '复制' : '移动'} ${moved.count} 行到「${sources.find(b => b.id === to)!.label}」，只带正文和注音。`);
  };
  const last = transfers.at(-1);
  const canUndo = editable && last?.every(item => linesByBranch[item.id] && textOf(item.id) === item.after);
  const undoTransfer = () => {
    if (!canUndo || !last) return;
    for (const item of last) Object.assign(cache(item.id), item.snapshot);
    setDrafts(editDrafts(drafts, state, true, last.map(item => [item.id, item.before])));
    setTransfers(history => history.slice(0, -1));
  };
  const activeView = () => inputs.current.get(branchId);
  const afterSave = async (run: () => void) => {
    if ((!dirty || await saveDraft()) && !session.isDisposed && session.state.branchId === branchId) run();
  };
  const startTiming = () => {
    const view = activeView();
    const range = view?.state.selection.main;
    const selected = view && range && !range.empty ? view.state.doc.lineAt(range.from).number : undefined;
    void afterSave(() => {
      if (current?.timingMode === 'independent') props.onTiming?.(branchId, selected);
      else setTiming(true);
    });
  };
  const openRuby = () => {
    const selection = activeView()?.state.selection.main;
    if (selection) setRuby({ id: branchId, from: selection.from, to: selection.to });
  };
  const onApplyRuby = (newText: string) => {
    const view = activeView();
    if (!view || !editable || view.state.doc.toString() !== draft || branchId !== ruby?.id) return;
    const selection = view.state.selection.main;
    const line = view.state.doc.lineAt(selection.head);
    const pieces = newText.split('\n');
    const anchor = pieces.slice(0, line.number - 1).reduce((n, s) => n + s.length + 1, 0)
      + Math.min(selection.head - line.from, pieces[line.number - 1]?.length ?? 0);
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: newText }, selection: { anchor }, userEvent: 'input.complete' });
    setRuby(undefined);
    focus(branchId);
  };

  const pane = (b: QuickSource) => {
    const active = b.id === branchId;
    const position = active ? side : side === 'left' ? 'right' : 'left';
    const destination = active ? otherId : branchId;
    return <QuickEditPane key={b.id} source={b} sources={sources} side={position} active={active}
      dirty={dirtyIds} family={font.family} stacked={stacked} onChoose={id => choose(id, position)}
      onTransfer={copy => { if (destination) void transfer(b.id, destination, copy); }}
      editor={{
        cache: cache(b.id), diff: active ? diff : otherDiff, text: textOf(b.id), readOnly: busy || readOnly, plain,
        editorRef: view => { if (view) inputs.current.set(b.id, view); else inputs.current.delete(b.id); },
        onFocus: () => { if (!active) choose(b.id, position); },
        onScroll: view => {
          if (!linked || !destination || !otherLines) return;
          const reflected = reflectedScroll.current.get(view);
          reflectedScroll.current.delete(view);
          if (view.scrollDOM.scrollTop === reflected) return;
          const other = inputs.current.get(destination);
          if (!other) return;
          alignLinkedLines(view, other, state.primaryBranchId, active ? lines : otherLines, active ? otherLines : lines,
            active ? diff : otherDiff, active ? otherDiff : diff);
          reflectedScroll.current.set(other, other.scrollDOM.scrollTop);
        },
        onCursor: (line, column) => setCursors(prev => prev[b.id]?.line === line && prev[b.id]?.column === column
          ? prev : { ...prev, [b.id]: { line, column } }),
        onDiagnostics: next => setIssues(prev => prev[b.id] === next ? prev : { ...prev, [b.id]: next }),
        onChange: text => setDrafts(prev => editDrafts(prev, state, true, [[b.id, text]])),
        onSave: () => void saveDraft(), onSaveProject: props.onSaveProject,
      }} />;
  };
  const cursor = cursors[branchId];
  const errors = issues[branchId] ?? [];
  const unlinked = current?.timingMode === 'followPrimary' ? lines.filter(line => !line.primaryLineId).length : 0;
  const jump = (line: number | LyricIssue) => { setPlain(false); focus(branchId, line); };
  return (
    <section className="quick-edit" aria-label="全文快编" style={{ '--qe-size': font.size + 'px' } as CSSProperties}
      onKeyDownCapture={e => {
        if (canUndo && last?.some(item => item.id === branchId) && (e.ctrlKey || e.metaKey) && !e.shiftKey &&
          !e.altKey && e.key.toLowerCase() === 'z' && !isImeKey(e.nativeEvent) && activeView()?.hasFocus) {
          e.preventDefault();
          e.stopPropagation();
          undoTransfer();
        }
      }}>
      <div className="lyrics-toolbar qe-main" role="group" aria-label="歌词工作区工具栏">
        {props.header}
        <span className="spacer" />
        {dirty && <Button variant="text" size="sm" isDisabled={busy} onPress={() => void discard()}>放弃全部</Button>}
        <Button variant="tonal" size="sm" icon="save" isDisabled={!canSave}
          aria-description="保存所有已修改的分支到当前工程，可一次撤销" aria-keyshortcuts="Control+Enter Meta+Enter"
          isPending={busy} onPress={() => void saveDraft()}>保存全部{dirty && ` (${drafts.size})`}</Button>
        {props.onTiming && <Button variant="filled" size="sm" icon="ads_click" isDisabled={busy || syncing || !current}
          onPress={startTiming}>{dirty ? '保存全部并开始打轴' : '开始打轴'}</Button>}
      </div>
      <header className="qe-bar">
        {props.onAdd && <>
          <Button variant="ghost" size="sm" icon="upload_file" isDisabled={!branches || readOnly || busy || syncing || !session.supportsCommand('lyrics.importAsset')}
            onPress={() => props.onAdd?.('import')}>导入歌词</Button>
          <Button variant="ghost" size="sm" icon="content_paste" isDisabled={!branches || readOnly || busy || syncing || !session.supportsCommand('lyrics.appendText')}
            onPress={() => props.onAdd?.('paste')}>粘贴歌词</Button>
        </>}
        <Button variant="ghost" icon="translate" size="sm" isDisabled={!editable || !draft} aria-keyshortcuts="F2"
          onPress={() => { const view = activeView(); if (view) editInlineRuby(view); }}>注音</Button>
        <Button variant="ghost" size="sm" icon="wand_stars" isDisabled={!editable || !draft} onPress={openRuby}>自动注音</Button>
        <Switch label="只看正文" checked={plain} disabled={busy} onChange={setPlain} />
        <span className="lt-divider" aria-hidden />
        {sources.length > 1 && <SplitTools split={!!split} onSplit={toggleSplit} linked={linked} onLinked={setLinked}
          insert={insert} onInsert={setInsert} onSwap={() => split && setSplit({ left: split.right, right: split.left, active: split.active === 'left' ? 'right' : 'left' })} />}
        <span className="spacer" />
        {controls}
        <Button variant={preview ? 'tonal' : 'ghost'} size="sm" onPress={() => setPreview(v => !v)}>变更预览</Button>
        <MenuTrigger>
          <IconButton size="sm" icon="more_horiz" label="更多快编工具" />
          <Menu label="更多快编工具" placement="bottom end" className="qe-tools-menu" onAction={key => {
            const view = activeView();
            if (key === 'paste' && view) void pastePlainText(view);
            if (key === 'dict') props.onDictionary?.();
            if (key === 'prepare') void afterSave(() => props.onPrepare?.());
            if (key === 'link') void afterSave(() => props.onLink?.(branchId));
            if (key === 'timeline') props.onTimeline?.();
            if (typeof key === 'string' && key.startsWith('move:')) void transfer(branchId, key.slice(5), false);
          }}>
            <MenuItem id="paste" disabled={!editable} shortcut="Ctrl+Shift+V">按纯文本粘贴并转义</MenuItem>
            <MenuItem id="dict" disabled={!props.onDictionary}>词典管理</MenuItem>
            <MenuItem id="prepare" disabled={!props.onPrepare || !editable || !draft || syncing || !session.supportsCommand('lyrics.resplitLine')}
              description="将草稿保存到工程，进入逐行编辑预览切分结果">保存并切分</MenuItem>
            <MenuItem id="link" disabled={busy || syncing || !props.onLink || branchId === state.primaryBranchId || !draft || readOnly}>保存并关联主歌词</MenuItem>
            {props.onTimeline && <MenuItem id="timeline">{props.expanded ? '收起时间轴' : '展开时间轴'}</MenuItem>}
            {!split && sources.filter(s => s.id !== branchId).map(s => <MenuItem key={s.id} id={'move:' + s.id}
              disabled={!editable || !draft}>移动整行到「{s.label}」末尾</MenuItem>)}
          </Menu>
        </MenuTrigger>
      </header>
      {!plain && <ErrorList issues={errors} onJump={jump} />}
      {!busy && [...drafts].map(([id, item]) => {
        const problem = draftConflict(item, linesByBranch[id], true);
        return problem && <div key={id} className="qe-ruby-help small">
          <span role="alert">「{item.name}」{problem}。请撤销外部修改，或复制草稿后放弃修改。</span>
          {!linesByBranch[id] && <textarea readOnly aria-label={`${item.name} 的草稿`} value={item.text} />}
        </div>;
      })}
      <div className="qe-body" data-split={!!split || undefined}>
        <div className="qe-panes" ref={body} data-stacked={stacked || undefined}
          style={{ '--qe-ratio': ratio } as CSSProperties}>
          {sources.filter(b => b.id === branchId || b.id === otherId).map(pane)}
          {split && <Splitter className="qe-divider" label="调整分屏比例" sign={1}
            orientation={stacked ? 'horizontal' : 'vertical'} {...splitter} />}
        </div>
        {preview && <DiffPreview key={branchId} diff={diff} onJump={jump} />}
      </div>
      <footer className="qe-stats small">
        <b>{current?.label}</b>
        <span>行 {cursor?.line ?? 1}，列 {cursor?.column ?? 1}</span>
        <span>{diff.stats.totalLines} 行</span>
        {dirty && <span>{drafts.size} 个分支待保存</span>}
        {current && !plain && !errors.length && !readOnly && <ReadingGaps branchId={branchId} language={current.language}
          languages={props.languages} rows={diff.rows} cursor={cursor?.line ?? 1} onJump={jump} />}
        {canUndo && <Button variant="text" size="sm" icon="undo" onPress={undoTransfer}>撤销跨栏操作</Button>}
        {!!unlinked && <Button variant="text" size="sm" isDisabled={busy || syncing || readOnly || !props.onLink}
          onPress={() => void afterSave(() => props.onLink?.(branchId))}>已保存歌词中 {unlinked} 行未关联</Button>}
        <span className="spacer" />
        <span className="faint">{readOnly ? '只读' : plain ? '只看正文 · 只读' : 'F2 注音  ·  {正文|读音}  ·  Ctrl+Enter 保存全部  ·  Ctrl+S 保存工程'}</span>
      </footer>
      {ruby?.id === branchId && current && <DraftRubyDialog branchId={branchId} branchName={current.label}
        language={current.language} languages={props.languages} lines={lines} text={draft} from={ruby.from} to={ruby.to}
        singing={singing} onApply={onApplyRuby} onClose={() => setRuby(undefined)}
        onDictionary={() => { setRuby(undefined); props.onDictionary?.(); }} />}
      {timing && <Dialog open title="选择要打轴的分支" onClose={() => setTiming(false)}
        description={current?.timingMode === 'followPrimary' ? `当前分支跟随主歌词，${unlinked} 行未关联。请选择独立计时的分支。`
          : '当前分支不计时。请选择独立计时的分支，或在管理分支中修改时间策略。'}
        actions={<>
          {current?.timingMode === 'followPrimary' && props.onLink && <Button isDisabled={!lines.length || readOnly}
            onPress={() => { setTiming(false); props.onLink?.(branchId); }}>关联主歌词</Button>}
          <Button onPress={() => setTiming(false)}>返回快编</Button>
        </>}>
        {sources.filter(b => b.timingMode === 'independent').map(b => <Button key={b.id} variant="tonal"
          onPress={() => { setTiming(false); props.onTiming?.(b.id); }}>{b.label} · {linesByBranch[b.id]?.length ?? 0} 行 · {b.policy}</Button>)}
      </Dialog>}
      {leave && <Dialog open alert title="离开全文快编？" description={`${drafts.size} 个分支有未保存的修改。`}
        onClose={() => setLeave(undefined)} actions={<>
          <Button variant="text" onPress={() => setLeave(undefined)}>继续编辑</Button>
          <Button variant="text" danger onPress={() => { setLeave(undefined); clear(); leave(); }}>放弃并离开</Button>
          <Button variant="filled" onPress={async () => { setLeave(undefined); if (await saveDraft()) leave(); }}
            isDisabled={!canSave}>保存全部并离开</Button>
        </>} />}
    </section>
  );
}
