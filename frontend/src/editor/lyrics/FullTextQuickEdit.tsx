import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { branchScopeName, shortBranchName, TIMING_MODE_TEXT } from '../model/branches';
import type { SingingRules } from '../phonetics/mora-splitter';
import type { EditorSession } from '../session/editor-session';
import { undoAction } from '../session/undo-action';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import { Menu, MenuItem, MenuTrigger } from '../ui/Menu';
import { Tabs } from '../ui/Tabs';
import { Switch } from '../ui/choices';
import { askText, confirmAction } from '../ui/dialogs';
import { toast } from '../ui/feedback';
import { useObservable } from '../ui/hooks';
import { Tag } from '../ui/indicators';
import { isImeKey } from '../ui/is-editing';
import { createVoice } from './create-voice';
import { computeFullTextDiff, serializeBranchText, type FullTextDiffResult } from './full-text-diff';
import { QuickEditPane, type PaneSide } from './QuickEditPane';
import { draftConflict, editDrafts, moveDraftLines, planQuickEdit, type QuickDrafts } from './quick-edit-drafts';

export interface LyricsDraftGuard {
  requestSwitch: (run: () => void) => void;
  saveDraft?: () => Promise<boolean>;
}

export function FullTextQuickEdit({ session, singing, guard, onSaveProject }: {
  session: EditorSession;
  singing: SingingRules;
  guard: RefObject<LyricsDraftGuard | null>;
  onSaveProject: () => void;
}) {
  const state = useObservable(session.state$);
  const { branchId, branches, linesByBranch, lines } = state;
  const [inlineRuby, setInlineRuby] = useState(false);
  const [drafts, setDrafts] = useState<QuickDrafts>(() => new Map());
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const [leave, setLeave] = useState<() => void>();
  const [showDiffPanel, setShowDiffPanel] = useState(true);
  const [split, setSplit] = useState<{ left: string; right: string; active: PaneSide }>();
  const [splitPreview, setSplitPreview] = useState(false);
  const inputs = useRef(new Map<string, HTMLTextAreaElement>());
  const root = useRef<HTMLElement>(null);

  const sources = useMemo(() => branches?.map(b => ({
    ...b, label: branchScopeName({ branchId: b.id, branches }),
  })) ?? [{ id: branchId, label: '主歌词', timingMode: 'independent' as const }], [branchId, branches]);
  const originals = useMemo(() => new Map(sources.map(b => [b.id, serializeBranchText(linesByBranch[b.id] ?? [], inlineRuby)])),
    [sources, linesByBranch, inlineRuby]);
  const textOf = (id: string) => drafts.get(id)?.text ?? originals.get(id) ?? '';
  const draft = textOf(branchId);
  const dirty = drafts.size > 0;
  const readOnly = state.summary.isReadOnly || !session.supportsCommand('lyrics.applyTextDiff');
  const syncing = state.syncing || !!state.pendingCommands;
  // project.applyEdits 是批量提交的外层命令，capabilities 只列出内部编辑命令。
  const canSave = dirty && !readOnly && !busy && !syncing && !state.refreshFailed;
  const diff = useMemo(() => computeFullTextDiff(lines, draft, {
    inlineRuby, moraOptions: { singing, isKanjiBase: true },
  }), [lines, draft, inlineRuby, singing]);

  // 会话是当前来源的唯一真值。来自侧栏、时间轴或错误定位的切换也只替换当前栏。
  const side = branchId === split?.left ? 'left' : branchId === split?.right ? 'right' : split?.active;
  const otherId = side === 'left' ? split?.right : split?.left;
  const otherLines = otherId && linesByBranch[otherId];
  const otherText = otherId ? textOf(otherId) : '';
  const otherDiff = useMemo(() => otherLines ? computeFullTextDiff(otherLines, otherText, {
    inlineRuby, moraOptions: { singing, isKanjiBase: true },
  }) : undefined, [otherLines, otherText, inlineRuby, singing]);
  useLayoutEffect(() => {
    if (!split || !side) return;
    if (!otherLines) setSplit(undefined);
    else if (split.active !== side || split[side] !== branchId) setSplit({ ...split, active: side, [side]: branchId });
  }, [split, side, branchId, otherLines]);
  const choose = (id: string, pane?: PaneSide) => {
    if (pane && split && id !== split.left && id !== split.right) setSplit({ ...split, active: pane, [pane]: id });
    session.selectBranch(id);
  };
  const toggleSplit = (enabled: boolean) => {
    const other = sources.find(b => b.id !== branchId && b.timingMode === 'independent') ?? sources.find(b => b.id !== branchId);
    setSplit(enabled && other ? { left: branchId, right: other.id, active: 'left' } : undefined);
  };
  const preview = split ? splitPreview : showDiffPanel;

  const saveDraft = async (): Promise<boolean> => {
    if (sending.current || !canSave || session.isDisposed) return false;
    const live = session.state;
    const revision = live.summary.projectRevision;
    if (live.pendingCommands || live.syncing || live.refreshFailed || live.summary.isReadOnly ||
        live.linesRevision !== revision || session.latestRevision !== revision) {
      toast('歌词正在同步，请稍后再保存。');
      return false;
    }
    const plan = planQuickEdit(drafts, live, inlineRuby, singing);
    if (!plan) return false;
    if ('problem' in plan) {
      if (live.linesByBranch[plan.branchId]) session.selectBranch(plan.branchId);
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
      setDrafts(new Map());
      const results = res.editResults ?? [res];
      const kept = results.reduce((n, r) => n + (r.feedback?.preservedTokenCount ?? 0), 0);
      const reset = results.reduce((n, r) => n + (r.feedback?.resetTokenCount ?? 0), 0);
      toast(`已保存 ${drafts.size} 条歌词轨到工程，保留 ${kept} 个文本单元，重置 ${reset} 个`,
        res.changed && res.canUndo ? undoAction(session, res.projectRevision) : undefined);
      return true;
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };

  // 来源切换不经过离开守卫。只有退出快编、切页、保存或关闭工程才处理全部草稿。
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

  const addVoice = async () => {
    const name = await askText({ headline: '新建独立计时的声部', label: '声部名称', confirmText: '新建并分屏' });
    if (!name || sending.current || session.isDisposed) return;
    sending.current = true;
    setBusy(true);
    try {
      const id = await createVoice(session, name);
      if (!id) return;
      const current = session.state.branchId;
      if (current !== id) setSplit(side === 'right'
        ? { left: id, right: current, active: 'right' } : { left: current, right: id, active: 'left' });
      toast(`已新建「${name}」。创建来源和设置独立计时可分两步撤销。`);
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };
  const discard = async () => {
    if (await confirmAction({ headline: '放弃全部快编草稿？', description: `将还原 ${drafts.size} 个来源的未保存修改。`,
      confirmText: '放弃全部', danger: true })) setDrafts(new Map());
  };
  const move = (from: string, id: string) => {
    const editor = inputs.current.get(from);
    if (!editor || readOnly || sending.current || id === from || !linesByBranch[id]) return;
    const moved = moveDraftLines(textOf(from), textOf(id), editor.selectionStart, editor.selectionEnd);
    if (!moved) return toast('请把光标放在有歌词的行，或选中多行歌词。');
    setDrafts(editDrafts(drafts, state, inlineRuby, [[from, moved.source], [id, moved.target]]));
    requestAnimationFrame(() => {
      if (!editor.isConnected || editor.closest('[hidden]')) return;
      editor.focus({ preventScroll: true });
      editor.setSelectionRange(moved.cursor, moved.cursor);
    });
    toast(`已将 ${moved.count} 行移到「${sources.find(b => b.id === id)!.label}」末尾，保存后可独立打轴。`);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (isImeKey(event.nativeEvent) || !(event.ctrlKey || event.metaKey) || event.altKey) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      if (!event.repeat) void saveDraft();
    } else if (event.key.toLowerCase() === 's' && !event.shiftKey) {
      event.preventDefault();
      if (!event.repeat) onSaveProject();
    }
  };
  useLayoutEffect(() => {
    root.current?.querySelector('[role=tab][aria-selected=true]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [branchId]);

  const toolbar = (
    <>
      <header className="qe-bar">
        {sources.length > 1 && <Switch label="分屏" checked={!!split} onChange={toggleSplit} />}
        {sources.length > 1 && !split && (
          <MenuTrigger>
            <Button variant="tonal" size="sm" trailingIcon="arrow_drop_down" isDisabled={busy || readOnly || !draft}>
              移动整行到
            </Button>
            <Menu label="移动当前行或选中行到来源末尾" onAction={id => move(branchId, String(id))}>
              {sources.filter(b => b.id !== branchId).map(b => (
                <MenuItem key={b.id} id={b.id} description={`${TIMING_MODE_TEXT[b.timingMode]} · 追加到末尾，不带时间`}>
                  {b.label}
                </MenuItem>
              ))}
            </Menu>
          </MenuTrigger>
        )}
        <Switch label="内联注音" disabled={busy} checked={inlineRuby}
          onChange={next => dirty ? toast('请先保存或放弃所有标签的修改，再切换注音模式。') : setInlineRuby(next)} />
        <Button variant="text" size="sm" onPress={() => (split ? setSplitPreview : setShowDiffPanel)(v => !v)}>
          {preview ? '隐藏变更预览' : '变更预览'}
        </Button>
        <span className="spacer" />
        {dirty && <Button variant="text" size="sm" isDisabled={busy} onPress={() => void discard()}>放弃全部</Button>}
        <Button variant="filled" size="sm" icon="save" isDisabled={!canSave || !!diff.invalidLine}
          aria-description="保存所有已修改的标签到当前工程，可一次撤销" aria-keyshortcuts="Control+Enter Meta+Enter"
          isPending={busy} onPress={() => void saveDraft()}>
          保存全部{dirty && ` (${drafts.size})`}
        </Button>
      </header>
      {inlineRuby && (
        <div className="qe-ruby-help small" id="qe-ruby-help">
          {diff.invalidLine ? (
            <span role="alert">第 {diff.invalidLine} 行的注音格式有误，请补全「{'{正文|读音}'}」或只保留正文。</span>
          ) : (
            <span>用 {'{正文|读音}'} 编辑注音，只留正文即可删除。读音自动分拍，也可用「・」手动分拍。</span>
          )}
        </div>
      )}
      {!busy && [...drafts].map(([id, item]) => {
        const problem = draftConflict(item, linesByBranch[id], inlineRuby);
        return problem && <div key={id} className="qe-ruby-help small">
          <span role="alert">「{item.name}」{problem}。请撤销外部修改，或复制草稿后放弃修改。</span>
          {!linesByBranch[id] && <textarea readOnly aria-label={`${item.name} 的草稿`} value={item.text} />}
        </div>;
      })}
    </>
  );

  return (
    <section className="quick-edit" aria-label="全文快编" ref={root}>
      <div className="qe-sources">
        <Tabs label="快编歌词来源" className="qe-tabs" value={branchId} onChange={id => choose(id)}
          options={sources.map(b => ({
            value: b.id, label: shortBranchName(b.label),
            badge: drafts.has(b.id) ? <span className="qe-unsaved">未保存</span> : undefined,
          }))} />
        {branches && session.supportsCommand('lyrics.addTranslationBranch') && session.supportsCommand('lyrics.configureBranch') &&
          <Button variant="text" icon="add" size="sm" onPress={() => void addVoice()}
            isDisabled={busy || readOnly || syncing || !!state.refreshFailed}>新建声部</Button>}
      </div>
      {toolbar}
      <div className="qe-body" data-split={!!split || undefined}>
        {sources.map(b => {
          const active = b.id === branchId;
          const pane = active ? side : b.id === otherId ? (side === 'left' ? 'right' : 'left') : undefined;
          const destination = active ? otherId : branchId;
          return <QuickEditPane key={b.id} source={b} sources={sources} side={pane} otherId={destination}
            active={active} diff={active ? diff : pane ? otherDiff : undefined}
            text={textOf(b.id)} inlineRuby={inlineRuby} readOnly={busy || readOnly}
            editorRef={el => { if (el) inputs.current.set(b.id, el); else inputs.current.delete(b.id); }}
            onChoose={id => choose(id, pane)}
            onMove={() => { if (destination) move(b.id, destination); }}
            onChange={text => setDrafts(editDrafts(drafts, state, inlineRuby, [[b.id, text]]))}
            onKeyDown={onKeyDown} />;
        })}
        {preview && <DiffPreview key={branchId} diff={diff} />}
      </div>
      <footer className="qe-stats">
        {split && <strong className="small">{side === 'left' ? '左栏' : '右栏'}</strong>}
        <Tag tone="neutral">{diff.stats.totalLines} 行</Tag>
        {diff.stats.modifiedLines > 0 && <Tag tone="warn">修改 {diff.stats.modifiedLines}</Tag>}
        {diff.stats.addedLines > 0 && <Tag tone="ok">新增 {diff.stats.addedLines}</Tag>}
        {diff.stats.removedLines > 0 && <Tag tone="error">删除 {diff.stats.removedLines}</Tag>}
        <span className="faint small">预计保留 {diff.stats.estimatedPreservedTokens} 个文本单元时间</span>
        <span className="spacer" />
        <span className="faint small">{readOnly ? '只读' : 'Ctrl+Enter 保存全部'}</span>
      </footer>
      {leave && <Dialog open alert title="离开全文快编？" description={`${drafts.size} 个来源有未保存的修改。`}
        onClose={() => setLeave(undefined)} actions={<>
          <Button variant="text" onPress={() => setLeave(undefined)}>继续编辑</Button>
          <Button variant="text" danger onPress={() => { setLeave(undefined); leave(); }}>放弃并离开</Button>
          <Button variant="filled" onPress={async () => { setLeave(undefined); if (await saveDraft()) leave(); }}
            isDisabled={!canSave}>保存全部并离开</Button>
        </>} />}
    </section>
  );
}

function DiffPreview({ diff }: { diff: FullTextDiffResult }) {
  const changedRows = diff.rows.filter(row => row.status !== 'unchanged');
  return (
    <aside className="qe-diff-side" aria-label="变更预览">
      <div className="qe-diff-head">
        <strong>变更预览</strong>
        <span className="faint small">本来源未改动的部分保留时间和注音</span>
      </div>
      <div className="qe-diff-list">
        {changedRows.length === 0 && diff.removedLines.length === 0 ? (
          <p className="faint small qe-diff-empty">当前标签没有改动。按 Ctrl+Enter 保存所有标签。</p>
        ) : (
          <>
            {changedRows.map((row) => (
              <div key={`${row.status}-${row.newLineIndex}`} className={`qe-diff-item st-${row.status}`}>
                <span className="qe-diff-badge">
                  第 {row.newLineIndex + 1} 行 · {row.status === 'added' ? '新增' : '修改'}
                </span>
                {row.previousText !== undefined && (
                  <div className="qe-diff-old" lang="ja">
                    − {row.previousText || '（空行）'}
                  </div>
                )}
                <div className="qe-diff-new" lang="ja">
                  + {row.displayText || '（空行）'}
                </div>
              </div>
            ))}
            {diff.removedLines.map((rem) => (
              <div key={rem.lineId} className="qe-diff-item st-removed">
                <span className="qe-diff-badge">原第 {rem.lineIndex + 1} 行 · 删除</span>
                <div className="qe-diff-old" lang="ja">
                  − {rem.text || '（空行）'}
                </div>
              </div>
            ))}
          </>
        )}
      </div>
    </aside>
  );
}
