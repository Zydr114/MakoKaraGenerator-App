import { useState, useSyncExternalStore } from 'react';
import { Button as AriaButton } from 'react-aria-components';
import type { LyricBranchSummary, ProjectEditCommand } from '../../protocol';
import { branchScopeName, BRANCH_ROLE_TEXT, roleOptions } from '../model/branches';
import type { OrchestrationModel } from '../model/orchestration';
import { animationPolicyCommand, animationPolicyOptions, effectivePolicy, karaokeOnlyReason, type PolicyChoice } from '../model/orchestration-properties';
import type { OrchestrationStore } from '../orchestration/orchestration-store';
import type { EditorSession, EditorState } from '../session/editor-session';
import { Button, IconButton } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import { confirmAction } from '../ui/dialogs';
import { toast } from '../ui/feedback';
import { Select, TextField } from '../ui/fields';
import { useObservable } from '../ui/hooks';
import { animationText, BranchFields, BranchHint, TimingField, timingText } from './BranchFields';
import { createBranch, defaultBranchDraft } from './branch-presets';

interface BranchDialogProps {
  session: EditorSession;
  orchestration?: OrchestrationStore | null | undefined;
  mode: 'create' | 'manage';
  splitOnCreate?: boolean;
  dirtyIds?: ReadonlySet<string> | undefined;
  onClose: () => void;
  onCreated: (id: string, split: boolean) => void;
  onLink: (branchId: string) => void;
}

const noSubscription = () => () => {};
const unavailable = (state: EditorState) => !!(state.summary.isReadOnly || state.pendingCommands || state.syncing || state.refreshFailed);
const mayDiscard = () => confirmAction({ headline: '放弃未保存的分支设置？', description: '歌词草稿会继续保留。', confirmText: '放弃设置', danger: true });

function useBranchChanges(props: BranchDialogProps, state: EditorState, revision = state.summary.projectRevision, onSaved?: () => void) {
  const { session, dirtyIds } = props;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const stale = revision !== state.summary.projectRevision && !busy;
  const locked = unavailable(state) || busy || stale;
  const commit = async (edits: ProjectEditCommand[], message: string) => {
    setBusy(true);
    setError(undefined);
    try {
      const result = await session.command(edits.length === 1 ? edits[0]! : { type: 'project.applyEdits', edits }, {
        guard: current => current === revision, preserveSelection: true,
      });
      if (!result) {
        setError(session.state.notice?.message ?? '修改未提交。请核对分支设置。');
        return;
      }
      await session.waitForRefresh();
      if (result.changed) toast(message);
      onSaved?.();
    } finally {
      setBusy(false);
    }
  };
  const canRemove = (branch: LyricBranchSummary) => !locked && branch.id !== state.primaryBranchId && branch.role !== 'primary'
    && !dirtyIds?.has(branch.id) && session.supportsCommand('lyrics.removeBranch');
  const remove = async (branch: LyricBranchSummary, changed = false) => {
    if (!canRemove(branch)) return;
    const label = branchScopeName({ branchId: branch.id, branches: state.branches ?? [] });
    if (!await confirmAction({ headline: '删除分支「' + label + '」？', danger: true, confirmText: '删除',
      description: '将删除其中的 ' + branch.lineCount + ' 行歌词' + (changed ? '，放弃未保存的设置' : '') + '。删除操作可撤销。' })) return;
    await commit([{ type: 'lyrics.removeBranch', branchId: branch.id }], '已删除分支「' + label + '」');
  };
  return { busy, error, stale, locked, commit, canRemove, remove };
}

/** 统一分支入口，表格只显示实际设置，不从分支名反推用途。 */
export function BranchDialog(props: BranchDialogProps) {
  const { session, orchestration, dirtyIds } = props;
  const state = useObservable(session.state$);
  const scene = useSyncExternalStore(orchestration?.state$.subscribe ?? noSubscription, () => orchestration?.state);
  const model = scene?.status === 'ready' && scene.revision === state.summary.projectRevision ? scene.model : undefined;
  const [creating, setCreating] = useState(props.mode === 'create');
  const [editingId, setEditingId] = useState<string>();
  const branches = state.branches ?? [];
  const editing = branches.find(b => b.id === editingId);
  const { busy, locked, error, canRemove, remove } = useBranchChanges(props, state);
  const canCreate = session.supportsCommand('lyrics.addBranch') || session.supportsCommand('lyrics.addTranslationBranch');

  if (creating) return <CreateForm {...props} state={state} onBack={props.mode === 'create' ? props.onClose : () => setCreating(false)} />;
  if (editing) return <EditForm key={editing.id} {...props} state={state} branch={editing} model={model} onBack={() => setEditingId(undefined)} />;
  return <Dialog open title="管理分支" className="branch-dialog manage" dismissable={!busy} onClose={props.onClose}
    headerExtra={<IconButton icon="close" label="关闭管理分支" isDisabled={busy} onPress={props.onClose} />}
    actions={<>
      {state.summary.isReadOnly && <span className="dnote">只读工程</span>}
      <Button icon="add" variant="filled" isDisabled={locked || !canCreate} onPress={() => setCreating(true)}>新建分支</Button>
    </>}>
    <div className="branch-grid">
      <div className="branch-grid-entry">
        <div className="branch-grid-row branch-grid-head">
          {['分支名称', '语言', '角色', '时间策略', '显示效果', '行数', '已关联', '操作'].map(label => <span key={label}>{label}</span>)}
        </div>
      </div>
      {branches.map(branch => {
        const { id, role, timingMode, language, lineCount } = branch;
        const name = branchScopeName({ branchId: id, branches });
        const primary = id === state.primaryBranchId;
        const program = model?.programByBranch.get(id);
        const linked = state.linesByBranch[id]?.filter(l => l.primaryLineId).length ?? 0;
        return <div key={id} className="branch-grid-entry">
          <AriaButton className="branch-grid-row" aria-label={'编辑分支：' + name} data-current={id === state.branchId || undefined}
            isDisabled={busy} onPress={() => setEditingId(id)}>
            <span title={name}>{dirtyIds?.has(id) && '● '}{name}</span>
            <span title={language}>{language || '—'}</span>
            <span>{BRANCH_ROLE_TEXT[role]}</span>
            <span>{timingText[timingMode]}</span>
            <span>{program ? animationText(effectivePolicy(program.animationPolicy, primary)) : '—'}</span>
            <span>{lineCount}</span>
            <span>{primary ? '—' : linked + '/' + lineCount}</span>
            <span className="branch-edit">编辑</span>
          </AriaButton>
          {!primary && <Button size="sm" variant="text" icon="delete" danger aria-label={'删除分支：' + name}
            isDisabled={!canRemove(branch)} onPress={() => void remove(branch)}>删除</Button>}
        </div>;
      })}
    </div>
    {error && <p className="errline" role="alert">{error}</p>}
    {!!dirtyIds?.size && <span className="small faint">● 有未保存的歌词，请先保存或放弃对应草稿再删除分支。行数和关联以已保存的内容为准。</span>}
  </Dialog>;
}

type FormProps = BranchDialogProps & { state: EditorState; onBack: () => void };

function CreateForm(props: FormProps) {
  const { session, state, splitOnCreate = true } = props;
  const branches = state.branches ?? [];
  const legacy = !session.supportsCommand('lyrics.addBranch');
  const [initial, setInitial] = useState(() => defaultBranchDraft(legacy ? 'translation' : 'voice', branches));
  const [draft, setDraft] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const changed = Object.keys(initial).some(key => initial[key as keyof typeof initial] !== draft[key as keyof typeof initial]);
  const cancel = async (exit: () => void) => { if (!busy && (!changed || await mayDiscard())) exit(); };
  const blocked = busy || !draft.name.trim() || unavailable(state);
  const submit = async (another: boolean) => {
    if (blocked) return;
    setBusy(true);
    setError(undefined);
    try {
      const id = await createBranch(session, draft);
      if (!id) {
        setError(session.state.notice?.message ?? '没有读到新分支，请核对工程后再试。');
        return;
      }
      toast('已创建分支「' + draft.name.trim() + '」');
      if (another) {
        const { name } = defaultBranchDraft(draft.preset, session.state.branches ?? []);
        const next = { ...draft, name };
        setInitial(next);
        setDraft(next);
      } else {
        props.onClose();
        props.onCreated(id, splitOnCreate);
      }
    } finally {
      setBusy(false);
    }
  };
  return <Dialog open title="新建歌词分支" className="branch-dialog" dismissable={!busy} onClose={() => void cancel(props.onClose)}
    headerExtra={<IconButton icon="close" label="关闭新建分支" isDisabled={busy} onPress={() => void cancel(props.onClose)} />}
    actions={<>
      <Button variant="text" isDisabled={busy} onPress={() => void cancel(props.onBack)}>取消</Button>
      <Button variant="text" isDisabled={blocked} onPress={() => void submit(true)}>创建并继续</Button>
      <Button variant="filled" isDisabled={blocked} isPending={busy} onPress={() => void submit(false)}>
        {splitOnCreate ? '创建并分屏' : '创建并切换'}
      </Button>
    </>}>
    <BranchFields key={branches.length} draft={draft} branches={branches} onChange={setDraft}
      disabled={busy || state.summary.isReadOnly} legacyTranslation={legacy} onEnter={() => void submit(false)} />
    {error && <p className="errline" role="alert">{error}</p>}
  </Dialog>;
}

function EditForm(props: FormProps & { branch: LyricBranchSummary; model: OrchestrationModel | undefined }) {
  const { branch, session, state, model, dirtyIds } = props;
  const id = branch.id;
  const primary = id === state.primaryBranchId;
  const program = model?.programByBranch.get(id);
  const [revision] = useState(state.summary.projectRevision);
  const [name, setName] = useState(branch.name);
  const [language, setLanguage] = useState(branch.language ?? '');
  const [role, setRole] = useState(branch.role);
  const [timing, setTiming] = useState(branch.timingMode);
  const [nextPolicy, setPolicy] = useState<PolicyChoice>();
  const policy = nextPolicy ?? (program?.animationPolicy as PolicyChoice | null) ?? 'role';
  const { busy, locked, stale, error, commit, canRemove, remove } = useBranchChanges(props, state, revision, props.onBack);
  const configuring = !locked && session.supportsCommand('lyrics.configureBranch');
  const canAnimate = !locked && !!program && session.supportsCommand('orchestration.setProgramAnimationPolicy');
  const settingsChanged = name.trim() !== branch.name || language.trim() !== (branch.language ?? '') || role !== branch.role || timing !== branch.timingMode;
  const animationChanged = nextPolicy !== undefined && nextPolicy !== (program?.animationPolicy ?? 'role');
  const changed = settingsChanged || animationChanged;
  const cancel = async (exit: () => void) => { if (!busy && (!changed || await mayDiscard())) exit(); };
  const blocked = locked || !changed || !name.trim() || (settingsChanged && !configuring) || (animationChanged && !canAnimate);
  const dirty = !!dirtyIds?.has(id);
  const dirtyPrimary = !!state.primaryBranchId && !!dirtyIds?.has(state.primaryBranchId);
  const canLink = !locked && !primary && !dirty && !dirtyPrimary && branch.lineCount > 0 && session.supportsCommand('lyrics.linkPrimaryLine');
  const constraint = program && model && karaokeOnlyReason(model, program);
  const save = () => {
    if (blocked) return;
    const edits: ProjectEditCommand[] = [];
    if (settingsChanged) edits.push({ type: 'lyrics.configureBranch', branchId: id, name: name.trim(), language: language.trim() || null, role, timingMode: timing });
    if (animationChanged) edits.push(animationPolicyCommand(id, policy));
    void commit(edits, '已保存「' + name.trim() + '」的设置');
  };
  return <Dialog open title="编辑分支" className="branch-dialog" dismissable={!busy} onClose={() => void cancel(props.onClose)}
    headerExtra={<IconButton icon="close" label="关闭编辑分支" isDisabled={busy} onPress={() => void cancel(props.onClose)} />}
    actions={<>
      {!primary && <>
        <Button variant="text" icon="delete" danger isDisabled={!canRemove(branch)} onPress={() => void remove(branch, changed)}>删除分支</Button>
        <Button variant="text" icon="link" isDisabled={!canLink} onPress={() => void cancel(() => { props.onClose(); props.onLink(id); })}>关联主歌词…</Button>
      </>}
      <span className="spacer" />
      <Button variant="text" isDisabled={busy} onPress={() => void cancel(props.onBack)}>返回列表</Button>
      <Button variant="filled" isDisabled={blocked} isPending={busy} onPress={save}>保存设置</Button>
    </>}>
    <div className="g2">
      <TextField label="分支名称" value={name} onChange={setName} onEnter={save} disabled={!configuring} error={name.trim() ? undefined : '名称不能为空'} />
      <TextField label="语言（选填）" value={language} onChange={setLanguage} onEnter={save} disabled={!configuring} placeholder="ja、zh-Hans、en" />
    </div>
    <Select label="角色" disabled={primary || !configuring} value={role} onChange={setRole}
      options={roleOptions(primary).map(value => ({ value, label: BRANCH_ROLE_TEXT[value] }))} />
    <div className="g2">
      <TimingField primary={primary} mode={timing} disabled={!configuring} onChange={setTiming} />
      {program && model ? <Select<PolicyChoice> label="显示效果" disabled={!canAnimate} value={policy} onChange={setPolicy}
        options={animationPolicyOptions(model, program, primary).map(option => ({
          ...option, label: option.value === 'role' ? '默认 · ' + animationText(effectivePolicy(null, primary)) : animationText(option.value),
        }))} /> : <TextField label="显示效果" value="暂无编排信息" onChange={() => {}} disabled />}
    </div>
    <BranchHint timing={timing} annotation={role === 'annotation'} effect={program && effectivePolicy(policy === 'role' ? null : policy, primary)} />
    {constraint && <span className="small faint">{constraint}</span>}
    {primary ? <span className="small faint">主歌词不能删除、修改角色或跟随自身。</span>
      : (dirty || dirtyPrimary) && <span className="small faint">{dirty ? '请先处理这个分支的歌词草稿，再删除或关联。' : '请先处理主歌词草稿，再关联。'}</span>}
    {stale && <span className="errline" role="alert">工程已变化，请返回列表后重新核对设置。</span>}
    {error && <p className="errline" role="alert">{error}</p>}
  </Dialog>;
}
