import { useLayoutEffect, useRef, useState } from 'react';
import type { LyricTokenResult, ProjectCommand, TokenSplitRuleName } from '../../protocol';
import { branchScopeName, shortBranchName } from '../model/branches';
import { SPLIT_RULES } from '../model/split-rules';
import type { EditorSession, EditorState } from '../session/editor-session';
import { undoAction } from '../session/undo-action';
import { Switch } from '../ui/choices';
import { toast } from '../ui/feedback';
import { Select } from '../ui/fields';
import { FormDialog } from '../ui/FormDialog';
import { useObservable } from '../ui/hooks';

type DialogProps = { session: EditorSession; open: boolean; onClose: () => void };

// 每次打开都重新取目标。取消后不能继承上一次的估算许可。
export function ResplitBranchDialog(props: DialogProps & { branchId: string }) {
  return props.open ? <ResplitForm {...props} /> : null;
}

function ResplitForm(props: DialogProps & { branchId: string }) {
  const { session } = props;
  const state = useObservable(session.state$);
  const [scope] = useState(() => ({
    session, branchId: props.branchId, name: branchScopeName(state), count: state.lines.length,
    revision: state.summary.projectRevision, projectId: state.summary.projectSessionId,
  }));
  const { branchId, name, count, revision } = scope;
  const [rule, setRule] = useState<TokenSplitRuleName>('mixed');
  const [estimate, setEstimate] = useState(false);
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const active = useRef(false);
  useLayoutEffect(() => {
    active.current = scope.session === session && props.branchId === branchId;
    return () => { active.current = false; };
  }, [scope, session, props.branchId, branchId]);

  const matches = (live: EditorState) => scope.session === session && live.summary.projectSessionId === scope.projectId
    && live.summary.projectRevision === revision && !live.refreshFailed && !live.summary.isReadOnly
    && branchId === live.branchId && props.branchId === branchId && live.lines.length === count
    && !!live.branches?.some(b => b.id === branchId) && branchScopeName(live) === name;
  const stale = !matches(state);
  const disabled = stale || state.syncing || !!state.pendingCommands || rule === 'none' || !count;
  const submit = async () => {
    if (!branchId || !active.current || disabled || submitting.current || !matches(session.state)
      || session.state.syncing || session.state.pendingCommands) return;
    const command: ProjectCommand = { type: 'lyrics.resplitBranch', branchId, rule, estimateTimes: estimate };
    submitting.current = true;
    setBusy(true);
    try {
      const response = await session.command(command, {
        guard: current => active.current && current === revision && !session.state.syncing && matches(session.state),
      });
      if (!active.current || !response) return;
      const result = response.tokenResult;
      if (response.changed && result) {
        const changed = ` ${result.changedLineCount} 句`;
        toast(`已重切${changed}，${tokenStats(result)}`, response.canUndo ? undoAction(session, response.projectRevision) : undefined);
      } else if (!response.changed) toast('切分未变化，工程未修改。');
      props.onClose();
    } finally {
      submitting.current = false;
      if (active.current) setBusy(false);
    }
  };
  const title = shortBranchName(name);
  return (
    <FormDialog
      open
      headline={`按规则重切 · ${title}`}
      description={`将重切「${name}」的全部 ${count} 句。切分改变的字可能需要重新打轴或注音。可一次撤销。`}
      submitText={`重切「${title}」的 ${count} 句`}
      submitDisabled={disabled}
      busy={busy}
      onSubmit={() => void submit()}
      onClose={props.onClose}
      className="resplit-dialog"
    >
      <Select
        label="拆分规则"
        value={rule}
        options={SPLIT_RULES.filter((r) => r.name !== 'none').map((r) => ({ value: r.name, label: r.label }))}
        onChange={setRule}
        disabled={busy || stale}
      />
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
