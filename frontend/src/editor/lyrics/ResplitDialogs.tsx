import { useLayoutEffect, useRef, useState } from 'react';
import type { LyricTokenResult, ProjectCommand, TokenSplitRuleName } from '../../protocol';
import { branchScopeName, shortBranchName } from '../model/branches';
import type { EditorLine } from '../model/lyrics';
import { SPLIT_RULES } from '../model/split-rules';
import { SEPARATOR, currentSegments, parseSegments } from '../model/token-segments';
import type { EditorSession, EditorState } from '../session/editor-session';
import { undoAction } from '../session/undo-action';
import { Switch } from '../ui/choices';
import { toast } from '../ui/feedback';
import { Select, TextField } from '../ui/fields';
import { FormDialog } from '../ui/FormDialog';
import { useObservable } from '../ui/hooks';

type DialogProps = { session: EditorSession; open: boolean; onClose: () => void };

// 每次打开都重新取目标。取消后不能继承上一次的估算许可。
export function ResplitLineDialog(props: DialogProps & { line: EditorLine | undefined }) {
  return props.open ? <ResplitForm {...props} branchId={props.line?.branchId} single /> : null;
}

export function ResplitBranchDialog(props: DialogProps & { branchId: string }) {
  return props.open ? <ResplitForm {...props} /> : null;
}

function ResplitForm(props: DialogProps & { branchId: string | undefined; line?: EditorLine | undefined; single?: boolean }) {
  const { session, single } = props;
  const state = useObservable(session.state$);
  const [scope] = useState(() => ({
    session, branchId: props.branchId, name: branchScopeName(state), count: state.lines.length,
    line: props.line, index: props.line ? state.lines.findIndex(l => l.id === props.line!.id) : -1,
    revision: state.summary.projectRevision, projectId: state.summary.projectSessionId,
  }));
  const { line, branchId, name, count, index, revision } = scope;
  const [text, setText] = useState(() => line ? currentSegments(line).join(SEPARATOR) : '');
  const [rule, setRule] = useState<TokenSplitRuleName>('mixed');
  const [estimate, setEstimate] = useState(false);
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const active = useRef(false);
  useLayoutEffect(() => {
    active.current = scope.session === session && props.branchId === branchId && props.line?.id === line?.id;
    return () => { active.current = false; };
  }, [scope, session, props.branchId, branchId, props.line?.id, line?.id]);

  const matches = (live: EditorState) => scope.session === session && live.summary.projectSessionId === scope.projectId
    && live.summary.projectRevision === revision && !live.refreshFailed && !live.summary.isReadOnly
    && branchId === live.branchId && props.branchId === branchId && live.lines.length === count
    && !!live.branches?.some(b => b.id === branchId) && branchScopeName(live) === name
    && (!single || (!!line && props.line?.id === line.id && live.lines[index]?.id === line.id && live.lines[index]?.text === line.text));
  const stale = !matches(state);
  const parsed = line ? parseSegments(text, line.text) : undefined;
  const disabled = stale || state.syncing || !!state.pendingCommands || (single ? !parsed?.ok : rule === 'none' || !count);
  const submit = async () => {
    if (!branchId || !active.current || disabled || submitting.current || !matches(session.state)
      || session.state.syncing || session.state.pendingCommands) return;
    let command: ProjectCommand;
    if (single) {
      if (!line || !parsed?.ok) return;
      command = { type: 'lyrics.resplitLine', target: { branchId, lineId: line.id }, segments: parsed.segments, estimateTimes: estimate };
    } else {
      command = { type: 'lyrics.resplitBranch', branchId, rule, estimateTimes: estimate };
    }
    submitting.current = true;
    setBusy(true);
    try {
      const response = await session.command(command, {
        guard: current => active.current && current === revision && !session.state.syncing && matches(session.state),
      });
      if (!active.current || !response) return;
      const result = response.tokenResult;
      if (response.changed && result) {
        const changed = single ? row : ` ${result.changedLineCount} 句`;
        toast(`已重切${changed}，${tokenStats(result)}`, response.canUndo ? undoAction(session, response.projectRevision) : undefined);
      } else if (!response.changed) toast('切分未变化，工程未修改。');
      props.onClose();
    } finally {
      submitting.current = false;
      if (active.current) setBusy(false);
    }
  };
  const row = index < 0 ? '本句' : `第 ${index + 1} 句`;
  const title = shortBranchName(name);
  return (
    <FormDialog
      open
      headline={`按规则重切 · ${title}${single ? ' · ' + row : ''}`}
      description={single ? `只改「${name}」${row}。用“|”标出切分位置，其余文字须与正文一致。`
        : `将重切「${name}」的全部 ${count} 句。切分改变的字可能需要重新打轴或注音。可一次撤销。`}
      submitText={single ? `重切${row}` : `重切「${title}」的 ${count} 句`}
      submitDisabled={disabled}
      busy={busy}
      onSubmit={() => void submit()}
      onClose={props.onClose}
      className="resplit-dialog"
    >
      {single ? <>
        <TextField
          label="切分"
          value={text}
          error={parsed && !parsed.ok ? parsed.error : undefined}
          onChange={setText}
          onEnter={() => void submit()}
          disabled={busy || stale}
          autoFocus
          className="resplit-field"
        />
        <div className="resplit-preview" role="group" aria-label="切分预览">
          <span className="lbl">预览{parsed?.ok && parsed.segments.length > 0 ? ` · ${parsed.segments.length} 个文本单元` : ''}</span>
          <div className="resplit-chips">
            {parsed?.ok && parsed.segments.map((s, i) => <span key={i} className="resplit-chip">{s}</span>)}
            {parsed?.ok && parsed.segments.length === 0 && <span className="muted">空行，没有文本单元。</span>}
            {parsed && !parsed.ok && <span className="faint">修正上面的切分后显示。</span>}
          </div>
        </div>
      </> : (
        <Select
          label="拆分规则"
          value={rule}
          options={SPLIT_RULES.filter((r) => r.name !== 'none').map((r) => ({ value: r.name, label: r.label }))}
          onChange={setRule}
          disabled={busy || stale}
        />
      )}
      <Switch label="按字数估算新单元的时间" checked={estimate} onChange={setEstimate} disabled={busy || stale} />
      {stale && !busy && <div className="errline" role="alert">
        {state.summary.isReadOnly ? '只读工程不能重切。' : '工程或目标已变化，请取消后重新选择要重切的歌词。'}
      </div>}
    </FormDialog>
  );
}

function tokenStats(result: LyricTokenResult): string {
  const parts = [`保留 ${result.preservedTokenCount ?? 0} 个文本单元`, `新建 ${result.createdTokenCount ?? 0} 个`];
  if (result.estimatedTokenCount) parts.push(`估算 ${result.estimatedTokenCount} 个`);
  return parts.join('，');
}
