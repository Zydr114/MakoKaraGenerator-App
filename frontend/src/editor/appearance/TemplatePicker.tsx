import { useEffect, useEffectEvent, useImperativeHandle, useMemo, useRef, useState, type Ref } from 'react';
import type { LyricBranchSummary, PreviewSize, TemplateKind, TemplateLibraryId, TemplateSummary } from '../../protocol';
import { templateFacts } from '../connection';
import { filterTemplates, KIND_TEXT, type LibraryList, type LibraryState, type TemplateLibraryStore } from '../library/template-library-store';
import { TemplateThumb } from '../library/TemplateThumb';
import type { TemplateThumbnails } from '../library/template-thumbnails';
import { applicability, type SampleTargetKey } from '../model/appearance-targets';
import { branchInputsField, defaultInputMapping, missingInputs } from '../model/branch-inputs';
import { BRANCH_ROLE_TEXT } from '../model/branches';
import { propertySummary } from '../model/template-groups';
import { formatTime } from '../model/time';
import { PreviewNotice } from '../preview/PreviewNotice';
import { cls } from '../ui/cls';
import { Button } from '../ui/Button';
import { Segmented, Switch } from '../ui/choices';
import { Select, TextField } from '../ui/fields';
import { FormDialog } from '../ui/FormDialog';
import { useObjectUrl, useObservable } from '../ui/hooks';
import { Icon } from '../ui/Icon';
import { ProgressBar, Tag } from '../ui/indicators';
import { Note, ReadError } from '../workspace/panel';
import { templateTrialKey, type ApplyResult, type TrialState } from './appearance-store';
import type { Fact } from './template-facts';
import '../theme/picture-templates.css';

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
interface TemplatePickerProps {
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
}

type PictureTemplatePickerProps = Omit<TemplatePickerProps, 'open'> & {
  /** 仅当前目标直接分配的模板名。 */
  assignedName?: string | undefined;
  ref?: Ref<{ open(): void }>;
  targetSignature: string;
  showingTrial: boolean;
  onShowTrial: (show: boolean) => void;
};

/** 更换对象丢弃候选。仅切换同一个节点的作用范围时，保留选择和来源，重新试看。 */
export function PictureTemplatePicker(props: PictureTemplatePickerProps) {
  const target = props.nodeScope === undefined ? props.targetSignature : props.targetSignature.replace(/:(all|self)$/, '');
  return <PictureTemplatePanel key={target} {...props} />;
}

// 两种入口共用候选、来源映射和提交守卫。只有外观页弹窗需要等待打开。
function useTemplatePicker(props: TemplatePickerProps | PictureTemplatePickerProps, returnFocus?: () => void) {
  const picture = 'open' in props ? undefined : props;
  const open = 'open' in props ? props.open : true;
  const { library } = props;
  const state = useObservable(library.state$);
  // 仅控制卡片的展示。收起列表不影响候选、来源输入与试看请求。
  const [catalog, setCatalog] = useState<'closed' | 'quick' | 'all'>(picture ? 'closed' : 'all');
  const expanded = catalog === 'all';
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState<TemplateKind | 'all'>('all');
  const [choice, setChoice] = useState<Choice | null>(() => (open ? (props.initialChoice ?? null) : null));
  const [message, setMessage] = useState<string | null>(null);
  /** 用户为来源输入选的来源；没选的按名称或用途自动对上（defaultInputMapping）。 */
  const [mapping, setMapping] = useState<Record<string, string>>({});
  useObservable(templateFacts.version$);
  const { targetKind } = props;

  // 每次打开时取初始选择、清掉上次的提示。放在渲染里而不是 effect 里：否则打开后的第一帧还是上次选的模板，
  // 会挂上它的来源输入下拉框又立刻卸掉，还会对旧模板发一次试看。
  const initial = picture && props.initialChoice
    ? JSON.stringify([props.initialChoice.libraryId, props.initialChoice.templateId, props.initialChoice.templateRevision]) : '';
  const [opening, setOpening] = useState({ open, initial });
  if (open !== opening.open || opening.initial !== initial) {
    setOpening({ open, initial });
    if (open) {
      if (props.initialChoice) {
        setQuery('');
        setKind('all');
        setMapping({});
      }
      setChoice(props.initialChoice ?? null);
      setMessage(null);
    }
  }

  // 弹窗每次打开都重读两个库；画面页由上层统一加载，换目标不重读。
  useEffect(() => {
    if (open && !picture) void library.load();
  }, [open, library]);

  const chosen = choice ? library.summary(choice.libraryId, choice.templateId) : undefined;
  // 选中的卡片滚到看得见的地方（初始选择可能在列表下面）。
  const groupsRef = useRef<HTMLDivElement>(null);
  const chosenId = chosen?.templateId;
  useEffect(() => {
    if (open && chosenId) groupsRef.current?.querySelector('.template-card.selected')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [open, choice?.libraryId, chosenId, expanded]);
  const chosenList = choice ? state[choice.libraryId] : undefined;
  const returnedChanged = choice?.templateRevision !== undefined && chosen?.templateRevision !== choice.templateRevision;
  const returnedProblem = returnedChanged
    ? chosen ? '副本已变化，请重新点选模板核对。' : '原副本已移除或无法读取，请重新选择模板。'
    : undefined;
  const blocked = returnedProblem ?? (chosen && chosenList ? reasonOf(open, choice!.libraryId, chosenList, chosen, targetKind) : undefined);
  const inputsFact = open && chosen && chosenList && !blocked ? templateFacts.branchInputs(choice!.libraryId, chosenList.revision, chosen) : NO_INPUTS;
  const inputNames = inputsFact.status === 'ready' ? inputsFact.value : [];
  const effective = defaultInputMapping(inputNames, props.branches, mapping);
  const missing = missingInputs(inputNames, effective, props.branches);
  const inputsReady = inputsFact.status === 'ready' && missing.length === 0;
  const branchInputs = inputsReady ? branchInputsField(inputNames, effective) : undefined;

  // 点选（或模板库重读后模板修订变了、来源输入选好或换了）就试看；不适用、来源没选好或关闭时结束试看。
  const { canTrial, onTrial, onEndTrial } = props;
  // 与 AppearanceStore.trial 的 key 对齐，用于拒绝旧目标、旧映射或旧版本的帧。
  const trialKey =
    open && canTrial && chosen && chosenList && !blocked && inputsReady
      ? templateTrialKey(choice!.libraryId, chosenList.revision, chosen, picture?.targetSignature ?? String(props.nodeScope ?? ''), branchInputs)
      : undefined;
  const sizeKey = picture ? `${props.previewSize.width}x${props.previewSize.height}` : '';
  const request = useRef<{ key: string; size: string; observed: boolean } | null>(null);
  const applying = useRef(false);
  const end = () => {
    if (!request.current) return;
    request.current = null;
    onEndTrial();
    picture?.onShowTrial(false);
  };
  const close = () => {
    if (picture) {
      end();
      setChoice(null);
      setMessage(null);
      setMapping({});
      setCatalog('closed');
      returnFocus?.();
    }
    props.onClose();
  };
  const preview = () => {
    if (!trialKey || !choice || !chosen || !chosenList) return;
    // Store 对相同内容和时刻去重。换分辨率或重试渲染错误时先放弃旧请求。
    if (picture && request.current && (request.current.size !== sizeKey || props.trial?.status === 'error')) onEndTrial();
    request.current = { key: trialKey, size: sizeKey, observed: false };
    onTrial(choice.libraryId, chosenList.revision, chosen, branchInputs);
    picture?.onShowTrial(true);
  };
  const cleanup = useEffectEvent(() => {
    applying.current = false;
    if (picture) end();
  });
  useEffect(() => () => cleanup(), []);
  useEffect(() => {
    if (trialKey) preview();
    else if (picture) end();
    else onEndTrial();
    // 只按 trialKey 触发：同一个模板的摘要对象在重读后会换引用。
  }, [trialKey, sizeKey]);
  useEffect(() => {
    const current = request.current;
    if (!picture || !current || current.key !== trialKey) return;
    if (props.trial?.key === current.key) current.observed = true;
    else if (!props.trial && current.observed) {
      // 切到布局参考、开始取色等外部操作已结束试看，不再向 store 发第二次结束。
      request.current = null;
      picture.onShowTrial(false);
      close();
    }
  }, [props.trial, trialKey, sizeKey, picture?.showingTrial]);

  const trial = props.trial?.key === trialKey ? props.trial : undefined;
  const disabled = !!props.applyBlocked || !chosen || !!blocked || !inputsReady || state.refreshing
    || (!!picture && canTrial && trial?.status !== 'ready');
  const submit = async () => {
    if (disabled || !choice || !chosen || !chosenList || props.busy || applying.current) return;
    setMessage(null);
    applying.current = true;
    try {
      const result = await props.onApply(choice.libraryId, chosenList.revision, chosen, branchInputs);
      if (!applying.current) return; // 等待期间已切换目标或离开。
      if (result === 'applied' || result === 'unchanged') close();
      else if (result === 'stale') {
        await library.load();
        setMessage('模板库已更新，已重新读取。请确认后再应用。');
      } else if (targetKind === 'textBlock') {
        setMessage(props.applyError?.() ?? '模板未应用。请检查文本块是否存在，以及模板中是否有可用样式或效果。');
      }
    } finally {
      applying.current = false;
    }
  };

  const choose = (value: Choice) => {
    if (picture && (props.busy || applying.current)) return;
    setMessage(null);
    setChoice(value);
    // 完整列表在短窗口中会挤走应用按钮。快捷卡保持原位，便于连续比较。
    if (picture && expanded) {
      setCatalog('closed');
      returnFocus?.();
    }
    if (picture && !picture.showingTrial && choice?.libraryId === value.libraryId && choice.templateId === value.templateId) preview();
  };
  const libraries: TemplateLibraryId[] = picture ? ['builtin', 'personal'] : ['personal', 'builtin'];
  const sourceInputs = (
    <>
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
    </>
  );
  const browser = (
    <>
      {props.nodeScope !== undefined && <Switch label="包括里面的句子" checked={props.nodeScope}
        disabled={props.busy} onChange={props.onNodeScope} />}
      {expanded && <div className="ptools">
        <TextField label="搜索模板" labelPlacement="none" icon="search" placeholder="搜索模板" value={query} onChange={setQuery} onEscape={() => setQuery('')} />
        <Select label="用途" labelPlacement="none" value={kind} options={KIND_OPTIONS} onChange={setKind} className="picker-kind" />
      </div>}
      {state.status === 'loading' && !state.builtin && <ProgressBar label="正在读取模板库" />}
      {state.builtinError && <ReadError error={state.builtinError} onRetry={() => void library.load()} />}
      {state.personalError && <ReadError error={state.personalError} onRetry={() => void library.load()} />}
      {message && <Note error>{message}</Note>}
      {expanded && <div ref={groupsRef} className={picture ? 'picker-groups' : 'template-libraries'}>
        {libraries.map(id => (
          <PickerGroup key={id} title={(id === 'personal' ? '我的' : '内置') + (picture ? '' : '模板')}
            libraryId={id} list={state[id]} open={open} thumbnails={props.thumbnails} query={query}
            kind={kind} targetKind={targetKind} choice={choice} onChoose={choose} />
        ))}
      </div>}
    </>
  );

  return {
    choice, chosen, blocked, returnedProblem, inputsFact, inputsReady, sourceInputs, browser, disabled, submit,
    catalog, setCatalog, state, choose, close, trial, trialKey, preview,
  };
}

function PictureTemplatePanel(props: PictureTemplatePickerProps) {
  const { targetKind, canTrial, countText } = props;
  const toggle = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);
  const candidate = useRef<HTMLDivElement>(null);
  const {
    choice, chosen, blocked, sourceInputs, browser, disabled, submit,
    catalog, setCatalog, state, choose, close, trial, trialKey, preview,
  } = useTemplatePicker(props, () => {
    if (panel.current?.contains(document.activeElement)) toggle.current?.focus();
  });
  useImperativeHandle(props.ref, () => ({
    open() {
      setCatalog(value => value === 'closed' ? 'quick' : value);
      toggle.current?.focus({ preventScroll: true });
      toggle.current?.scrollIntoView?.({ block: 'start' });
    },
  }), []);
  useEffect(() => {
    if (choice) candidate.current?.scrollIntoView?.({ block: 'nearest' });
  }, [choice]);

  const browsing = catalog !== 'closed';
  // 抽屉中片段操作可能已占满首屏。仅在模板行下方空间不足时露出卡片。
  useEffect(() => {
    if (!browsing) return;
    const button = toggle.current;
    const scroll = button?.closest('.picture-scroll');
    if (button && scroll && scroll.getBoundingClientRect().bottom - button.getBoundingClientRect().bottom < 140) {
      button.scrollIntoView?.({ block: 'start' });
    }
  }, [browsing]);
  const label = chosen ? `未应用 · ${chosen.name}` : props.assignedName ?? '选择模板';
  return (
    <section className="picture-template-picker" aria-label="选择模板" ref={panel}>
      <div className="picture-template-head">
        <button type="button" className="picture-template-toggle" ref={toggle} aria-expanded={browsing}
          onClick={() => setCatalog(browsing ? 'closed' : 'quick')}>
          <span>模板</span>
          <strong title={label}>{label}</strong>
          <Icon name="chevron_right" />
        </button>
        {browsing && <Button size="sm" variant="text" aria-expanded={catalog === 'all'}
          onPress={() => setCatalog(catalog === 'all' ? 'quick' : 'all')}>
          {catalog === 'all' ? '常用' : '全部'}
        </Button>}
      </div>
      {(browsing || choice) && browser}
      {catalog === 'quick' && state.status === 'ready' && (
        <QuickTemplates state={state} targetKind={targetKind} thumbnails={props.thumbnails} choice={choice} onChoose={choose} />
      )}
      {choice && (
        <div className="picture-template-candidate" ref={candidate}>
          {sourceInputs}
          {blocked && <Note error>{blocked}</Note>}
          {!chosen && !blocked && !state.refreshing && <Note>模板已移除或无法读取，请重新选择。</Note>}
          {props.applyBlocked && <Note>{props.applyBlocked}</Note>}
          {!canTrial && !blocked && <Note>{props.applyBlocked ? '暂不支持试看。' : '暂不支持试看，可直接应用。'}</Note>}
          {trialKey && (
            <div className="picture-template-compare">
              <Segmented label="画面比较" size="sm" disabled={props.busy} value={props.showingTrial ? 'trial' : 'current'}
                options={[{ value: 'current', label: '当前' }, { value: 'trial', label: '试看' }]}
                onChange={value => value === 'trial' ? preview() : props.onShowTrial(false)} />
              <span className="small" role="status">
                {trial?.status === 'ready' ? formatTime(trial.timeUs) : trial?.status === 'error' ? '试看失败' : '正在生成试看…'}
              </span>
              {trial?.status === 'error' && <Button size="sm" variant="text" onPress={preview}>重试</Button>}
            </div>
          )}
          {trial?.error && <Note error>{trial.error}</Note>}
          <div className="picture-template-actions">
            <Button size="sm" variant="text" isDisabled={props.busy} onPress={close}>{trialKey ? '取消试看' : '取消'}</Button>
            <Button size="sm" variant="filled" isDisabled={disabled || props.busy} onPress={() => void submit()}>
              应用到 {countText}
            </Button>
          </div>
          <span className="small">位置调整会保留，取消只放弃模板。</span>
        </div>
      )}
    </section>
  );
}

export function TemplatePicker(props: TemplatePickerProps) {
  const { canTrial, countText } = props;
  const {
    choice, chosen, blocked, returnedProblem, inputsFact, inputsReady, sourceInputs, browser, disabled, submit, trialKey,
  } = useTemplatePicker(props);
  return (
    <FormDialog
      open={props.open}
      headline="选择模板"
      headerExtra={<span className="dsub">用于 {props.targetPath}</span>}
      submitText={`应用到 ${countText}`}
      submitDisabled={disabled}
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
          {sourceInputs}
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
      {browser}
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
            </div>
            <PreviewNotice error={shown?.status === 'error' ? shown.error : undefined} />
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
    <section className="picker-group" data-library={props.libraryId} aria-label={props.title}>
      <div className="grouphead">
        {props.title}
        <span>{templates.length}</span>
      </div>
      {templates.length === 0 ? (
        <Note className="picker-empty">{list.templates.length === 0 ? '还没有模板。' : '没有匹配的模板。'}</Note>
      ) : (
        <div className="tcards">
          {templates.map(t => (
            <TemplateCard key={t.templateId} summary={t} list={list} libraryId={props.libraryId}
              reason={reasonOf(props.open, props.libraryId, list, t, props.targetKind)}
              thumbnails={props.thumbnails} choice={props.choice} onChoose={props.onChoose} />
          ))}
        </div>
      )}
    </section>
  );
}

interface CardProps {
  summary: TemplateSummary;
  list: LibraryList;
  libraryId: TemplateLibraryId;
  thumbnails: TemplateThumbnails;
  choice: Choice | null;
  onChoose: (choice: Choice) => void;
  reason?: string | undefined;
  compact?: boolean;
}

function TemplateCard(props: CardProps) {
  const { summary: t, list, reason, compact } = props;
  const selected = props.choice?.libraryId === props.libraryId && props.choice.templateId === t.templateId;
  const effects = t.hasEffectRecipes || t.hasPackageMaterials;
  return (
    <button
      type="button"
      className={cls('template-card', selected && 'selected', !!reason && 'blocked')}
      aria-pressed={selected}
      aria-disabled={!!reason}
      data-template-id={t.templateId}
      title={compact ? t.name : reason}
      onClick={() => !reason && props.onChoose({ libraryId: props.libraryId, templateId: t.templateId })}
    >
      <span className="tthumb">
        <TemplateThumb thumbnails={props.thumbnails} libraryId={props.libraryId} libraryRevision={list.revision} summary={t} />
      </span>
      <span className="nm">
        <b className="template-card-name">{t.name}</b>
        {!compact && effects && !reason && <Tag>含效果</Tag>}
      </span>
      {!compact && <span className={cls('small', !!reason && 'template-card-reason')}>{reason ? reason : `${KIND_TEXT[t.kind]} · ${propertySummary(t.kind, t.properties)}`}</span>}
    </button>
  );
}

/** 只为找到前三张适用的卡片读取试样选项，其余模板展开后再读。 */
function QuickTemplates(props: Pick<CardProps, 'thumbnails' | 'choice' | 'onChoose'> & {
  state: LibraryState;
  targetKind: SampleTargetKey;
}) {
  const cards = [];
  for (const libraryId of ['builtin', 'personal'] as const) {
    const list = props.state[libraryId];
    if (!list) continue;
    for (const summary of list.templates) {
      if (cards.length === 3) break;
      if (reasonOf(true, libraryId, list, summary, props.targetKind)) continue;
      cards.push(
        <TemplateCard key={libraryId + summary.templateId} compact summary={summary} libraryId={libraryId} list={list}
          choice={props.choice} thumbnails={props.thumbnails} onChoose={props.onChoose} />,
      );
    }
  }
  return cards.length
    ? <div className="tcards picture-template-quick">{cards}</div>
    : <Note>没有适用的模板。展开「全部」可查看原因。</Note>;
}
