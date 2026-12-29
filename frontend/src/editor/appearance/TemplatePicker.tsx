import { useEffect, useMemo, useState } from 'react';
import type { LyricBranchSummary, PreviewSize, TemplateKind, TemplateLibraryId, TemplateSummary } from '../../protocol';
import { templateFacts } from '../connection';
import { filterTemplates, KIND_TEXT, type LibraryList, type TemplateLibraryStore } from '../library/template-library-store';
import { TemplateThumb } from '../library/TemplateThumb';
import type { TemplateThumbnails } from '../library/template-thumbnails';
import { applicability, type SampleTargetKey } from '../model/appearance-targets';
import { branchInputsField, defaultInputMapping, missingInputs } from '../model/branch-inputs';
import { BRANCH_ROLE_TEXT } from '../model/branches';
import { propertySummary } from '../model/template-groups';
import { formatTime } from '../model/time';
import { cls } from '../ui/cls';
import { Switch } from '../ui/choices';
import { Select, TextField } from '../ui/fields';
import { FormDialog } from '../ui/FormDialog';
import { useObjectUrl, useObservable } from '../ui/hooks';
import { ProgressBar, Tag } from '../ui/indicators';
import { Note, ReadError } from '../workspace/panel';
import type { ApplyResult, TrialState } from './appearance-store';
import type { Fact } from './template-facts';

const KIND_OPTIONS: ReadonlyArray<{ value: TemplateKind | 'all'; label: string }> = [
  { value: 'all', label: '全部用途' },
  { value: 'line', label: KIND_TEXT.line },
  { value: 'token', label: KIND_TEXT.token },
  { value: 'composite', label: KIND_TEXT.composite },
];

export interface TemplateChoice {
  /** 返回外观时固定的是刚保存的副本版本，重新点选卡片后才接受变化。 */
  templateRevision?: string;
  libraryId: TemplateLibraryId;
  templateId: string;
}
type Choice = TemplateChoice;

const NO_INPUTS: Fact<readonly string[]> = { status: 'ready', value: [] };

/** 模板能不能用于这类目标：选择器打开时按后端的试样选项判断（W7 设计 §2.7），还没读到或读失败时按本地规则。 */
function reasonOf(open: boolean, libraryId: TemplateLibraryId, list: LibraryList, summary: TemplateSummary, kind: SampleTargetKey): string | undefined {
  if (!open || kind === 'textBlock') return applicability(summary, kind);
  const fact = templateFacts.targetKeys(libraryId, list.revision, summary);
  return applicability(summary, kind, fact.status === 'ready' ? fact.value : undefined);
}

/**
 * 模板选择器（整体设计 §5.4，稿件 #picker）：左边内置与我的模板按缩略图（G17 固定试样）、名称、用途列成卡片，不适用的灰显并写明原因。
 * 点选适用的模板后在右边的幕后区试看（G16，W4 设计 §9.1）：当前修订、播放头时刻的候选画面，不写工程；确认后才应用。
 * 模板要读取其他来源时（W7 设计 §2.7），先在试看下面为每个输入名选一个来源，选好之前不能试看和应用。
 */
export function TemplatePicker(props: {
  open: boolean;
  /** 目标在试样选项里的键：按它判断模板适不适用。 */
  targetKind: SampleTargetKey;
  nodeScope: boolean | undefined;
  onNodeScope: (include: boolean) => void;
  /** “2 行”“这个容器”。 */
  countText: string;
  targetPath: string;
  /** 工程里的来源：来源输入从这里选。 */
  branches: readonly LyricBranchSummary[];
  library: TemplateLibraryStore;
  thumbnails: TemplateThumbnails;
  busy: boolean;
  /** 试看画面的尺寸（与成片预览相同）。 */
  previewSize: PreviewSize;
  canTrial: boolean;
  applyBlocked?: string | undefined;
  applyError?: () => string | undefined;
  trial: TrialState | undefined;
  onTrial: (libraryId: TemplateLibraryId, libraryRevision: string, template: TemplateSummary, branchInputs: Record<string, string> | undefined) => void;
  onEndTrial: () => void;
  onApply: (libraryId: TemplateLibraryId, libraryRevision: string, template: TemplateSummary, branchInputs: Record<string, string> | undefined) => Promise<ApplyResult>;
  onClose: () => void;
  /** 打开时先选中的模板（从样式库“保存并返回试看”回来时）。 */
  initialChoice?: TemplateChoice | null;
}) {
  const { library } = props;
  const state = useObservable(library.state$);
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState<TemplateKind | 'all'>('all');
  const [choice, setChoice] = useState<Choice | null>(() => (props.open ? (props.initialChoice ?? null) : null));
  const [message, setMessage] = useState<string | null>(null);
  /** 用户为来源输入选的来源；没选的按名称或用途自动对上（defaultInputMapping）。 */
  const [mapping, setMapping] = useState<Record<string, string>>({});
  useObservable(templateFacts.version$);
  const { targetKind, countText } = props;

  // 每次打开时取初始选择、清掉上次的提示。放在渲染里而不是 effect 里：否则打开后的第一帧还是上次选的模板，
  // 会挂上它的来源输入下拉框又立刻卸掉，还会对旧模板发一次试看。
  const [wasOpen, setWasOpen] = useState(props.open);
  if (props.open !== wasOpen) {
    setWasOpen(props.open);
    if (props.open) {
      if (props.initialChoice) {
        setQuery('');
        setKind('all');
        setMapping({});
      }
      setChoice(props.initialChoice ?? null);
      setMessage(null);
    }
  }

  // 每次打开都重读两个库：别处（样式库页）改过的模板要以最新为准。
  useEffect(() => {
    if (props.open) void library.load();
  }, [props.open, library]);

  const chosen = choice ? library.summary(choice.libraryId, choice.templateId) : undefined;
  // 选中的卡片滚到看得见的地方（初始选择可能在列表下面）。
  const chosenId = chosen?.templateId;
  useEffect(() => {
    if (props.open && chosenId) document.querySelector(`.template-picker .template-card[data-template-id="${CSS.escape(chosenId)}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [props.open, chosenId]);
  const chosenList = choice ? state[choice.libraryId] : undefined;
  const returnedChanged = choice?.templateRevision !== undefined && chosen?.templateRevision !== choice.templateRevision;
  const returnedProblem = returnedChanged
    ? chosen ? '副本已变化，请重新点选模板核对。' : '原副本已移除或无法读取，请重新选择模板。'
    : undefined;
  const blocked = returnedProblem ?? (chosen && chosenList ? reasonOf(props.open, choice!.libraryId, chosenList, chosen, targetKind) : undefined);
  const inputsFact = props.open && chosen && chosenList && !blocked ? templateFacts.branchInputs(choice!.libraryId, chosenList.revision, chosen) : NO_INPUTS;
  const inputNames = inputsFact.status === 'ready' ? inputsFact.value : [];
  const effective = defaultInputMapping(inputNames, props.branches, mapping);
  const missing = missingInputs(inputNames, effective, props.branches);
  const inputsReady = inputsFact.status === 'ready' && missing.length === 0;
  const branchInputs = inputsReady ? branchInputsField(inputNames, effective) : undefined;

  // 点选（或模板库重读后模板修订变了、来源输入选好或换了）就试看；不适用、来源没选好或关闭时结束试看。
  const { canTrial, onTrial, onEndTrial } = props;
  const trialKey =
    props.open && canTrial && chosen && chosenList && !blocked && inputsReady
      ? `${choice!.libraryId}|${chosenList.revision}|${chosen.templateId}|${chosen.templateRevision}|${JSON.stringify(branchInputs ?? {})}|${props.nodeScope ?? ''}`
      : undefined;
  useEffect(() => {
    if (!trialKey || !choice || !chosen || !chosenList) {
      onEndTrial();
      return;
    }
    onTrial(choice.libraryId, chosenList.revision, chosen, branchInputs);
    // 只按 trialKey 触发：同一个模板的摘要对象在重读后会换引用。
  }, [trialKey]);

  const submit = async () => {
    if (props.applyBlocked || !choice || !chosen || !chosenList || blocked || !inputsReady || state.refreshing || props.busy) return;
    setMessage(null);
    const result = await props.onApply(choice.libraryId, chosenList.revision, chosen, branchInputs);
    if (result === 'applied' || result === 'unchanged') props.onClose();
    else if (result === 'stale') {
      await library.load();
      setMessage('模板库已更新，已重新读取。请确认后再应用。');
    } else if (targetKind === 'textBlock') {
      setMessage(props.applyError?.() ?? '模板未应用。请检查文本块是否存在，以及模板中是否有可用样式或效果。');
    }
  };

  const choose = (value: Choice) => { setMessage(null); setChoice(value); };
  const counts = { builtin: state.builtin?.templates.length ?? 0, personal: state.personal?.templates.length ?? 0 };
  return (
    <FormDialog
      open={props.open}
      headline="选择模板"
      headerExtra={<span className="dsub">用于 {props.targetPath}</span>}
      submitText={`应用到 ${countText}`}
      submitDisabled={!!props.applyBlocked || !chosen || !!blocked || !inputsReady || state.refreshing}
      busy={props.busy}
      onSubmit={() => void submit()}
      onClose={props.onClose}
      className="template-picker"
      footerNote={
        props.applyBlocked ?? returnedProblem ?? (chosen
          ? blocked
            ? `“${chosen.name}”不能用于${countText}：${blocked}。`
            : `将“${chosen.name}”应用到${countText}，替换原有分配。`
          : '选择模板后可在右侧试看。')
      }
      side={
        <div className="picker-side">
          <TrialView
            trial={props.trial}
            canTrial={canTrial}
            canApply={!props.applyBlocked}
            active={!!trialKey}
            size={props.previewSize}
            name={chosen && !blocked ? chosen.name : undefined}
            idleText={blocked ?? (chosen && !blocked && inputsFact.status !== 'loading' && !inputsReady ? '选好来源后即可试看。' : undefined)}
          />
          {targetKind === 'textBlock' && chosen?.hasEffectRecipes && !blocked && (
            <Note>文本块没有演唱进度。无法绑定到文本块的配方会保留在模板中，应用后可在效果参数中查看。</Note>
          )}
          {choice && chosen && !blocked && (
            <BranchInputs
              fact={inputsFact}
              names={inputNames}
              mapping={effective}
              missing={missing}
              branches={props.branches}
              onChange={(name, branchId) => setMapping((m) => ({ ...m, [name]: branchId }))}
              onRetry={() => templateFacts.retry(choice.libraryId, chosen)}
            />
          )}
          {chosen && (
            <div className="dsec">
              <dl className="dl">
                <div>
                  <dt>用途</dt>
                  <dd>{KIND_TEXT[chosen.kind]}</dd>
                </div>
                <div>
                  <dt>属性</dt>
                  <dd>{propertySummary(chosen.kind, chosen.properties)}</dd>
                </div>
                <div>
                  <dt>来自</dt>
                  <dd>{choice?.libraryId === 'builtin' ? '内置模板' : '我的模板'}</dd>
                </div>
              </dl>
              <span className="small">应用后与样式库互不影响，之后修改模板不会改变这里。</span>
            </div>
          )}
        </div>
      }
    >
      {props.nodeScope !== undefined && <Switch label="包括里面的句子" checked={props.nodeScope}
        disabled={props.busy} onChange={props.onNodeScope} />}
      <div className="ptools">
        <TextField label="搜索模板" labelPlacement="none" icon="search" placeholder="搜索模板" value={query} onChange={setQuery} onEscape={() => setQuery('')} />
        <Select label="用途" labelPlacement="none" value={kind} options={KIND_OPTIONS} onChange={setKind} className="picker-kind" />
      </div>
      {state.status === 'loading' && !state.builtin && <ProgressBar label="正在读取模板库" />}
      {state.builtinError && <ReadError error={state.builtinError} onRetry={() => void library.load()} />}
      {state.personalError && <ReadError error={state.personalError} onRetry={() => void library.load()} />}
      {message && <Note error>{message}</Note>}
      <div className="picker-groups">
        <PickerGroup title="内置" count={counts.builtin} libraryId="builtin" list={state.builtin} open={props.open} thumbnails={props.thumbnails} query={query} kind={kind} targetKind={targetKind} choice={choice} onChoose={choose} />
        <PickerGroup title="我的" count={counts.personal} libraryId="personal" list={state.personal} open={props.open} thumbnails={props.thumbnails} query={query} kind={kind} targetKind={targetKind} choice={choice} onChoose={choose} />
      </div>
    </FormDialog>
  );
}

/** 来源输入（W7 设计 §2.7）：模板声明的每个输入名配一个来源下拉框；没选好时写明需要读取什么。 */
function BranchInputs(props: {
  fact: Fact<readonly string[]>;
  names: readonly string[];
  mapping: Readonly<Record<string, string>>;
  missing: readonly string[];
  branches: readonly LyricBranchSummary[];
  onChange: (name: string, branchId: string) => void;
  onRetry: () => void;
}) {
  const { fact, names } = props;
  if (fact.status === 'loading') {
    return (
      <div className="dsec picker-inputs">
        <span className="small">正在读取模板所需的来源……</span>
      </div>
    );
  }
  if (fact.status === 'failed') {
    return (
      <div className="dsec picker-inputs">
        <ReadError error={`无法读取模板所需的来源：${fact.error}`} onRetry={props.onRetry} />
      </div>
    );
  }
  if (names.length === 0) return null;
  const options = props.branches.map((b) => {
    const role = BRANCH_ROLE_TEXT[b.role];
    return { value: b.id, label: b.name && b.name !== role ? `${b.name} · ${role}` : b.name || role };
  });
  return (
    <section className="dsec picker-inputs" aria-label="来源输入">
      <h4>来源输入</h4>
      {names.map((name) => (
        <div key={name} className="picker-input" data-input={name}>
          <Select label={`“${name}”读取的来源`} labelPlacement="side" value={props.mapping[name] ?? ''} options={options} onChange={(id) => props.onChange(name, id)} />
        </div>
      ))}
      <span className={props.missing.length > 0 ? 'small warn' : 'small'}>
        此模板需要读取：{names.join('、')}。{props.missing.length > 0 ? '选好来源后才能试看和应用。' : '应用后会记住所选来源。'}
      </span>
    </section>
  );
}

/** 试看画面：标明是“试看”、试的是哪个模板、用于哪些目标、哪个时刻，并写明没有写入工程（整体设计 R5）。 */
function TrialView(props: { trial: TrialState | undefined; canTrial: boolean; canApply: boolean; active: boolean; size: PreviewSize; name: string | undefined; idleText?: string | undefined }) {
  const { trial } = props;
  const url = useObjectUrl(props.active ? trial?.frame : undefined);
  const shown = props.active ? trial : undefined;
  return (
    <section className="picker-trial" aria-label="试看">
      <div className="thead">
        <h3>{props.name ? `试看 · ${props.name}` : '试看'}</h3>
        <span className="spacer" />
        {shown && <Tag tone="accent">{shown.status === 'loading' ? '渲染中' : '没有写入工程'}</Tag>}
      </div>
      {!props.canTrial ? (
        <p className="pvnote">{props.canApply ? '暂不支持试看，可直接应用。' : '暂不支持试看。'}</p>
      ) : (
        <>
          <div className="pvf">
            <div className="preview-frame" style={{ aspectRatio: `${props.size.width} / ${props.size.height}` }}>
              {url && shown?.status === 'ready' && <img src={url} alt="试看画面" data-sha={shown.sha256} data-time-us={shown.timeUs} />}
              {!shown && <span className="preview-overlay">{props.idleText ?? '选择模板后在这里试看。'}</span>}
              {shown?.status === 'loading' && !url && <span className="preview-overlay">正在生成试看……</span>}
              {shown?.status === 'error' && <span className="preview-overlay err">{shown.error}</span>}
            </div>
          </div>
          {shown && (
            <p className="pvcap">
              {shown.targetText}，{formatTime(shown.timeUs)}
            </p>
          )}
        </>
      )}
    </section>
  );
}

function PickerGroup(props: {
  title: string;
  count: number;
  libraryId: TemplateLibraryId;
  list: LibraryList | undefined;
  /** 选择器打开时才按后端的试样选项判断适用。 */
  open: boolean;
  thumbnails: TemplateThumbnails;
  query: string;
  kind: TemplateKind | 'all';
  targetKind: SampleTargetKey;
  choice: Choice | null;
  onChoose: (choice: Choice) => void;
}) {
  const { list } = props;
  const templates = useMemo(() => (list ? filterTemplates(list.templates, props.query, props.kind) : []), [list, props.query, props.kind]);
  if (!list) return null;
  return (
    <section className="picker-group" aria-label={props.title}>
      <div className="grouphead">
        {props.title}
        <span>{props.count}</span>
      </div>
      {templates.length === 0 ? (
        <Note className="picker-empty">{list.templates.length === 0 ? '还没有模板。' : '没有匹配的模板。'}</Note>
      ) : (
        <div className="tcards">
          {templates.map((t) => {
            const reason = reasonOf(props.open, props.libraryId, list, t, props.targetKind);
            const selected = props.choice?.libraryId === props.libraryId && props.choice.templateId === t.templateId;
            const effects = t.hasEffectRecipes || t.hasPackageMaterials;
            return (
              <button
                key={t.templateId}
                type="button"
                className={cls('template-card', selected && 'selected', !!reason && 'blocked')}
                aria-pressed={selected}
                aria-disabled={!!reason}
                data-template-id={t.templateId}
                title={reason}
                onClick={() => !reason && props.onChoose({ libraryId: props.libraryId, templateId: t.templateId })}
              >
                <span className="tthumb">
                  <TemplateThumb thumbnails={props.thumbnails} libraryId={props.libraryId} libraryRevision={list.revision} summary={t} />
                </span>
                <span className="nm">
                  <b className="template-card-name">{t.name}</b>
                  {effects && !reason && <Tag>含效果</Tag>}
                </span>
                <span className={cls('small', !!reason && 'template-card-reason')}>{reason ? reason : `${KIND_TEXT[t.kind]} · ${propertySummary(t.kind, t.properties)}`}</span>
              </button>
            );
          })}
        </div>
      )}
    </section>
  );
}
