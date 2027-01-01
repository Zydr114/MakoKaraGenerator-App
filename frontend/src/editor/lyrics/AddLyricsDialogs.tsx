import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ImportLyricsDestination, LyricsImportReport, TokenSplitRuleName } from '../../protocol';
import { branchScopeName, BRANCH_ROLE_TEXT } from '../model/branches';
import { AUTO, LYRICS_FILE_ACCEPT, NEW_BRANCH_ROLES, chosen, duplicateBranchNames, fileStem, importEstimateOption, pastedLineCount, primaryImportBlock, recommendedSplitRule, type NewBranchRole } from '../model/lyrics-import';
import { importSplitChoices } from '../model/split-rules';
import { LyricsCheck } from '../home/FileCheck';
import { type EditorSession, type EditorState } from '../session/editor-session';
import { Button } from '../ui/Button';
import { Switch } from '../ui/choices';
import { toast } from '../ui/feedback';
import { FileBox, Select, TextField } from '../ui/fields';
import { FormDialog } from '../ui/FormDialog';
import { useObservable } from '../ui/hooks';
import { ProgressBar } from '../ui/indicators';
import { BranchFields } from './BranchFields';
import { branchSettings, defaultBranchDraft, type BranchDraft } from './branch-presets';
import { ImportReportDialog } from './ImportReportDialog';
import { PlanChoiceFields, planReady, useLyricsPlan, type PlanChoices } from './LyricsPlanPanel';

/** 目标选择里“新来源”的取值。 */
const NEW_TARGET = '__new__';
/** 把解析出的全部分支追加进来，不替换已有来源。 */
const ALL_SOURCES = '__all__';

/** 一次文件导入的报告；保留文件本身，报告里可以对照源文件的行。 */
export interface ImportedReport {
  report: LyricsImportReport;
  file: File;
  outcome: string;
}

/** 打开时的改选：都沿用识别结果。 */
const NO_CHOICES: PlanChoices = { importer: AUTO, encoding: AUTO, source: AUTO };

/**
 * 导入文件（整体设计 §5.2，W6 设计 §2.3）：选文件 → 上传并做导入规划 → 右边显示识别结果与前几行，左边改选 → 选目标与选项 → 导入。
 * 文件只上传一次，改选格式、编码或来源时用同一个资源重新规划；导入发 lyrics.importAsset，整次导入一条历史，完成后显示导入报告。
 * 多来源文件默认仍导入所选的一个来源。选择“导入全部来源”时发 destination.kind=allSources，
 * 不带 sourceBranchId，后端把全部分支追加为新来源，并记成一条可以一次撤销的历史。
 */
interface ImportLyricsProps {
  session: EditorSession;
  open: boolean;
  onClose: () => void;
  onImported: (imported: ImportedReport) => void;
  dirtyIds?: ReadonlySet<string> | undefined;
}

export function ImportLyricsDialog(props: ImportLyricsProps) {
  // 关闭或切工程时一并释放旧的文件、解析结果和替换授权。
  return props.open ? <ImportLyricsForm key={props.session.projectSessionId} {...props} /> : null;
}

function importScope({ summary, branchId, branches, selection }: EditorState) {
  const duplicates = duplicateBranchNames(branches ?? []);
  const targets = (branches ?? []).map((branch, index) => {
    const duplicate = duplicates.has(branch.name);
    const title = duplicate ? `第 ${index + 1} 轨「${branch.name}」` : `「${branch.name}」`;
    const detail = duplicate ? `（${BRANCH_ROLE_TEXT[branch.role]}，${branch.lineCount} 行）` : '';
    return { ...branch, index, title, detail };
  });
  return { projectId: summary.projectSessionId, revision: summary.projectRevision, branchId, branches: targets, selection };
}

const existingTarget = (id: string) => `existing:${id}`;

// 空轨可以直接填充。覆盖有内容的轨必须由用户明确选择。
function safeTarget(scope: ReturnType<typeof importScope>) {
  return scope.branches.some((b) => b.id === scope.branchId && b.lineCount === 0) ? existingTarget(scope.branchId) : NEW_TARGET;
}

function ImportLyricsForm(props: ImportLyricsProps) {
  const { session } = props;
  // 列表的行摘要会省略选区与命令状态。只有弹窗打开期间才订阅完整会话。
  const state = useObservable(session.state$);
  const [scope, setScope] = useState(() => importScope(state));
  const [file, setFile] = useState<File | null>(null);
  const [rejected, setRejected] = useState<string>();
  const [choices, setChoices] = useState(NO_CHOICES);
  const [target, setTarget] = useState(() => safeTarget(scope));
  const configurable = session.supportsCommand('lyrics.addBranch');
  const [editedDraft, setEditedDraft] = useState<BranchDraft>();
  const [editedRole, setEditedRole] = useState<NewBranchRole>();
  const [editedSplit, setEditedSplit] = useState<TokenSplitRuleName>();
  const [estimate, setEstimate] = useState(false);
  const [progress, setProgress] = useState<string | null>(null);
  const [error, setError] = useState<string>();
  const submitting = useRef(false);
  const active = useRef<EditorSession | null>(null);
  useLayoutEffect(() => {
    active.current = session;
    return () => { active.current = null; };
  }, [session]);

  const lyrics = useLyricsPlan(file, choices);
  const plan = lyrics.plan;
  const multiple = !!plan && plan.sourceBranches.length > 1;
  const source = multiple ? plan.sourceBranches.find((b) => b.id === plan.selectedSourceBranchId) : undefined;
  const recommended = useMemo(() => recommendedSplitRule(plan), [plan]);
  const split = editedSplit ?? recommended;
  const estimateOption = importEstimateOption(plan, split, estimate);
  const editingDisabled = !!progress || !plan || lyrics.loading;
  const preset = NEW_BRANCH_ROLES.find(r => r === source?.role) ?? 'voice';
  const draft = editedDraft ?? {
    ...defaultBranchDraft(preset, scope.branches), name: source?.name ?? fileStem(file?.name ?? ''),
  };
  const name = draft.name;
  const role = editedRole ?? NEW_BRANCH_ROLES.find((r) => r === source?.role) ?? 'translation';

  // 换文件（包括拖入失败）或重新识别后必须重新选择覆盖目标。
  const clearReplacement = () => {
    if (target !== ALL_SOURCES && target !== NEW_TARGET) setTarget(safeTarget(scope));
  };
  const replan = (next: PlanChoices) => {
    if (next.source !== choices.source) {
      setEditedDraft(undefined);
      setEditedRole(undefined);
    }
    setChoices(next);
    setEditedSplit(undefined);
    setEstimate(false);
    setError(undefined);
    clearReplacement();
  };
  const chooseFile = (next: File | null) => {
    if (submitting.current) return;
    setFile(next);
    setEditedDraft(undefined);
    setEditedRole(undefined);
    replan(NO_CHOICES);
  };

  // 只有最终确认是单来源后才将“全部”收窄为新增一轨。未完成的识别不能改动意图。
  useEffect(() => {
    if (target === ALL_SOURCES && planReady(lyrics) && !multiple) setTarget(NEW_TARGET);
  }, [target, lyrics.loading, plan, multiple]);

  const targetOptions = [
    ...scope.branches.map((b) => ({ value: existingTarget(b.id), label: `${b.lineCount ? '替换' : '填入'}${b.title}${b.detail}` })),
    { value: NEW_TARGET, label: '新建分支' },
    ...(multiple ? [{ value: ALL_SOURCES, label: '导入全部来源（不覆盖已有来源）' }] : []),
  ];
  const effectiveTarget = target === ALL_SOURCES && !multiple ? NEW_TARGET : target;
  const isNew = effectiveTarget === NEW_TARGET;
  const allSources = effectiveTarget === ALL_SOURCES;
  const replaced = scope.branches.find((b) => existingTarget(b.id) === effectiveTarget);
  const newName = name.trim();
  // 后端导入全部来源时只添加非空轨。
  const incomingCount = plan?.sourceBranches.filter((b) => b.lineCount > 0).length ?? 0;
  const conflict = !!replaced && props.dirtyIds?.has(replaced.id);
  const blocked = !allSources && plan && (
    conflict ? '该分支有未保存的快编草稿。请先处理草稿，或改为新建分支。'
      : multiple && !source ? '请重新选择要导入的来源。'
      : source?.lineCount === 0 ? '这个来源没有歌词，请选择有内容的来源。'
        : primaryImportBlock(plan, !!replaced && replaced.id === state.primaryBranchId)
  );

  // 在按钮和 FIFO 实际发出命令时都检查，防止等待中的操作覆盖另一修订。
  const matchesScope = (live: EditorState) => {
    const branches = live.branches ?? [];
    return !live.summary.isReadOnly && !live.refreshFailed && live.branchId === scope.branchId && branches.some((b) => b.id === scope.branchId)
      && live.summary.projectSessionId === scope.projectId && live.summary.projectRevision === scope.revision
      && live.selection?.lineId === scope.selection?.lineId
      && live.selection?.tokenId === scope.selection?.tokenId
      && live.selection?.segmentId === scope.selection?.segmentId
      && (!replaced || branches.some((b, index) => index === replaced.index && b.id === replaced.id
        && b.name === replaced.name && b.role === replaced.role && b.lineCount === replaced.lineCount));
  };
  const stale = !matchesScope(state);
  const destination: ImportLyricsDestination | undefined = allSources && incomingCount > 0
    ? { kind: 'allSources' }
    : isNew && newName
      ? configurable ? { kind: 'configuredBranch', ...branchSettings(draft) } : { kind: 'newBranch', name: newName, role }
      : replaced ? { kind: 'existing', branchId: replaced.id } : undefined;
  const ready = !rejected && !!destination && planReady(lyrics) && !stale && !state.syncing && !state.pendingCommands && !blocked;
  const submitText = rejected ? '请确认文件'
    : lyrics.loading ? '正在识别…'
    : !file || !plan ? '导入'
    : allSources ? `新增 ${incomingCount} 条歌词轨`
    : isNew ? '新增 1 条歌词轨'
    : !replaced ? '请重新选择目标'
    : replaced.lineCount ? `替换${replaced.title}的 ${replaced.lineCount} 行`
    : `填入${replaced.title}`;

  const submit = async () => {
    if (!file || !lyrics.assetId || !destination || !ready || submitting.current || active.current !== session
      || session.state.syncing || session.state.pendingCommands || !matchesScope(session.state)) return;
    submitting.current = true;
    setError(undefined);
    setProgress('正在导入');
    try {
      const response = await session.command({
        type: 'lyrics.importAsset',
        assetId: lyrics.assetId,
        destination,
        options: {
          importerId: chosen(choices.importer) ?? null,
          encodingName: chosen(choices.encoding) ?? null,
          splitRule: split,
          estimateSplitTimes: estimateOption.checked,
          ...(!allSources && source ? { sourceBranchId: source.id } : {}),
        },
      }, { guard: (revision) => active.current === session && revision === scope.revision && matchesScope(session.state) });
      if (active.current !== session) return;
      const result = response?.importResult;
      if (!result) {
        setError(session.state.notice?.message ?? '导入没有成功。');
        return;
      }
      const outcome = allSources ? `已新增 ${incomingCount} 条歌词轨，原轨不变`
        : isNew ? `已新增歌词轨「${newName}」`
        : replaced?.lineCount ? `已替换${replaced.title}原有的 ${replaced.lineCount} 行`
        : `已填入${replaced?.title}`;
      toast(`${outcome}，共导入 ${result.lineCount} 行`);
      props.onClose();
      if (result.report) props.onImported({ report: result.report, file, outcome });
    } finally {
      submitting.current = false;
      if (active.current === session) setProgress(null);
    }
  };

  return (
    <FormDialog
      open={props.open}
      headline="导入歌词文件"
      description="选择文件后先检查歌词和时间。导入后可撤销。"
      submitText={submitText}
      submitDisabled={!ready}
      busy={!!progress}
      onSubmit={() => void submit()}
      onClose={props.onClose}
      className="import-dialog"
      side={
        <div className="file-check">
          <h3 className="file-check-head">{rejected && file ? '原文件的识别结果' : '识别结果'}</h3>
          <LyricsCheck lyrics={file} plan={lyrics} purpose={allSources ? 'allSources' : 'import'} split={split} />
        </div>
      }
    >
      <FileBox
        label="歌词文件"
        icon="description"
        accept={LYRICS_FILE_ACCEPT}
        file={file}
        emptyText="点“选择…”，或把文件拖到这里"
        rejectText={(f) => `“${f.name}”不是支持的歌词文件。`}
        rejected={rejected}
        onRejected={(message) => {
          setRejected(message);
          if (message) clearReplacement();
        }}
        disabled={!!progress}
        onChange={chooseFile}
      />
      {file && !rejected && (
        <>
          <PlanChoiceFields plan={plan} choices={choices} onChange={replan} disabled={!!progress} hideSource={allSources} />
          <div className={isNew && !configurable ? "g2" : undefined}>
            <Select
              label="导入到"
              value={effectiveTarget}
              options={targetOptions}
              disabled={editingDisabled || stale}
              onChange={(value) => {
                if (value === ALL_SOURCES && choices.source !== AUTO) replan({ ...choices, source: AUTO });
                setTarget(value);
              }}
            />
            {isNew && !configurable && (
              <Select
                label="新来源的角色"
                value={role}
                options={NEW_BRANCH_ROLES.map((r) => ({ value: r, label: BRANCH_ROLE_TEXT[r] }))}
                disabled={editingDisabled}
                onChange={setEditedRole}
              />
            )}
          </div>
          {allSources ? (
            <p className="hint import-replace">
              添加 {incomingCount} 个非空来源，已有来源（含主歌词）不变。
            </p>
          ) : isNew && configurable ? (
            <BranchFields compact draft={draft} branches={scope.branches} disabled={editingDisabled} onChange={setEditedDraft} />
          ) : isNew ? (
            <TextField
              label="新来源名称"
              value={name}
              error={file && !newName ? '名称不能为空' : undefined}
              helper={scope.branches.some((b) => b.name === newName) ? '已有同名歌词轨，将另外新增一条。' : source ? '默认用所选来源的名称' : '默认用文件名'}
              disabled={editingDisabled}
              onChange={name => setEditedDraft({ ...draft, name })}
            />
          ) : (
            replaced && (
              <p className="hint import-replace">
                {replaced.lineCount > 0
                  ? `${replaced.title}现有的 ${replaced.lineCount} 行会被替换，名称、角色和时间策略不变。`
                  : `导入到${replaced.title}，名称、角色和时间策略不变。`}
                {replaced.id !== state.primaryBranchId && replaced.lineCount > 0 && ' 旧行的主歌词关联会一并删除。'}
              </p>
            )
          )}
          {stale && !progress && (
            <div className="errline" role="alert">
              {state.summary.isReadOnly ? '只读工程不能导入歌词。' : (
                <>
                  工程或选区已变化，请重新核对导入目标。
                  <Button variant="text" size="sm" isDisabled={state.syncing || !!state.pendingCommands} onPress={() => {
                    const next = importScope(state);
                    setScope(next);
                    setTarget(safeTarget(next));
                    setError(undefined);
                  }}>重新核对</Button>
                </>
              )}
            </div>
          )}
          {blocked && !lyrics.loading && !plan?.preparationError && (
            <p className="errline" role="alert">
              {blocked}
            </p>
          )}
          <Select
            label="拆分文本单元"
            value={split}
            options={importSplitChoices(recommended)}
            disabled={editingDisabled}
            onChange={(value) => {
              setEditedSplit(value);
              if (value === 'none') setEstimate(false);
            }}
          />
          <Switch {...estimateOption} disabled={editingDisabled || estimateOption.disabled} onChange={setEstimate} />
        </>
      )}
      {progress && (
        <div className="busyline">
          <ProgressBar label={progress} />
          <span>{progress}……</span>
        </div>
      )}
      {error && (
        <p className="errline" role="alert">
          {error}
        </p>
      )}
    </FormDialog>
  );
}

/** 粘贴只追加非空行，切换到提交后由后端返回的第一行。 */
function PasteLyricsDialog(props: {
  session: EditorSession;
  dirtyIds?: ReadonlySet<string> | undefined;
  onClose: () => void;
  onLink: (branchId: string) => void;
}) {
  const { session, dirtyIds } = props;
  const state = useObservable(session.state$);
  const branches = state.branches ?? [];
  const configurable = session.supportsCommand('lyrics.addBranch');
  const [text, setText] = useState('');
  const [target, setTarget] = useState(state.branchId);
  const [draft, setDraft] = useState(() => defaultBranchDraft(configurable ? 'voice' : 'translation', branches));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const isNew = target === NEW_TARGET;
  const appendTo = branches.find((b) => b.id === target);
  const count = pastedLineCount(text);
  const conflict = !isNew && dirtyIds?.has(target);
  const settings = branchSettings(draft);
  const revision = state.summary.projectRevision;
  const ready = count > 0 && (isNew ? !!settings.name : !!appendTo && !conflict) &&
    !state.pendingCommands && !state.syncing && !state.refreshFailed && !state.summary.isReadOnly;

  const submit = async () => {
    if (!ready || busy || session.isDisposed || session.state.summary.projectRevision !== revision) return;
    setBusy(true);
    setError(undefined);
    try {
      const response = await session.command({
        type: 'lyrics.appendText',
        text,
        destination: !isNew ? { kind: 'existing', branchId: target }
          : configurable ? { kind: 'configuredBranch', ...settings } : { kind: 'newTranslation', name: settings.name },
      }, { guard: current => current === revision });
      const result = response?.importResult;
      if (!result) {
        setError(session.state.notice?.message ?? '追加没有成功。');
        return;
      }
      await session.waitForRefresh();
      if (session.isDisposed) return;
      props.onClose();
      if (isNew) {
        const canLink = settings.timingMode === 'followPrimary' && session.supportsCommand('lyrics.linkPrimaryLine') &&
          !(state.primaryBranchId && dirtyIds?.has(state.primaryBranchId));
        toast('已新建分支「' + settings.name + '」，' + result.lineCount + ' 行',
          canLink ? { label: '关联主歌词', run: () => props.onLink(result.selectedBranchId) } : undefined);
      } else {
        toast('已追加 ' + result.lineCount + ' 行到「' + branchScopeName({ branchId: target, branches }) + '」末尾');
      }
    } finally {
      setBusy(false);
    }
  };

  const targetOptions = [
    ...branches.map((b) => ({ value: b.id, label: '追加到「' + branchScopeName({ branchId: b.id, branches }) + '」末尾' })),
    { value: NEW_TARGET, label: configurable ? '新建分支' : '新建翻译分支' },
  ];
  return (
    <FormDialog
      open
      headline="粘贴歌词"
      description="每个非空行成为一行歌词，不带时间。"
      submitText={count > 0 ? '追加 ' + count + ' 行' : '追加'}
      submitDisabled={!ready}
      busy={busy}
      onSubmit={() => void submit()}
      onClose={props.onClose}
      className="paste-dialog"
    >
      <TextField label="歌词" value={text} rows={isNew ? 5 : 10} helper={'将追加 ' + count + ' 行，空行跳过'} disabled={busy} onChange={setText} autoFocus className="paste-text" />
      <Select label="追加到" value={target} options={targetOptions} disabled={busy} onChange={setTarget} />
      {isNew && (configurable ? <BranchFields compact draft={draft} onChange={setDraft} branches={branches} disabled={busy} />
        : <TextField label="分支名称" value={draft.name} error={settings.name ? undefined : '名称不能为空'} disabled={busy} onChange={name => setDraft({ ...draft, name })} />)}
      {conflict ? <p className="errline" role="alert">该分支有未保存的快编草稿。请先处理草稿，或改为新建分支。</p>
        : !isNew && appendTo?.timingMode === 'followPrimary' && <p className="hint">追加的行可在“关联主歌词…”里与主歌词配对。</p>}
      {error && <p className="errline" role="alert">{error}</p>}
    </FormDialog>
  );
}

export type AddLyricsMode = 'import' | 'paste' | 'report' | null;

// 只保留本会话最近一次报告，快编收起行列表、切页后亦可查看。
const reports = new WeakMap<EditorSession, ImportedReport>();
export const hasImportReport = (session: EditorSession) => reports.has(session);

export function AddLyricsDialogs(props: {
  session: EditorSession;
  adding: AddLyricsMode;
  setAdding: (mode: AddLyricsMode) => void;
  dirtyIds?: ReadonlySet<string> | undefined;
  onLink: (branchId: string) => void;
}) {
  const { session, adding, setAdding, dirtyIds } = props;
  const onClose = () => setAdding(null);
  if (adding === 'import') return <ImportLyricsDialog open session={session} onClose={onClose} dirtyIds={dirtyIds}
    onImported={imported => { reports.set(session, imported); setAdding('report'); }} />;
  if (adding === 'paste') return <PasteLyricsDialog key={session.projectSessionId} session={session} dirtyIds={dirtyIds} onLink={props.onLink} onClose={onClose} />;
  if (adding === 'report') return <ImportReportDialog open imported={reports.get(session) ?? null} onClose={onClose} />;
  return null;
}
