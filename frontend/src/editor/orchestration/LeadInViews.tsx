import { useEffect, useMemo, useState } from 'react';
import type {
  LeadInGenerationCommandResult,
  LeadInGenerationSettings,
  LeadInStyleSpec,
  OrchestrationLeadIn,
  OrchestrationProgram,
  StaticMaterial,
} from '../../protocol';
import type { PictureTab } from '../picture/PictureInspectorTabs';
import { isTimed, type EditorLine } from '../model/lyrics';
import {
  DEFAULT_LEAD_IN_SECONDS,
  candidateReasonText,
  candidateSelectable,
  candidateStatusText,
  candidateSummary,
  defaultLeadInTarget,
  defaultSelection,
  generationSettingsBlock,
  initialGenerationSettings,
  leadInTimingPreview,
  leadInInputUs,
  leadInRetention,
  leadInSecondsBlock,
  leadInSecondsInput,
  leadInSpan,
  leadInStyleOf,
  lineLabel,
  lineNumberText,
  newLeadInBlock,
  originText,
  secondsText,
  toStaticLeadInStyle,
  type LeadInPatch,
  type NewLeadIn,
} from '../model/orchestration-lead-ins';
import { formatEditableTime, formatTime } from '../model/time';
import { Button } from '../ui/Button';
import { Checkbox, Switch } from '../ui/choices';
import { List } from '../ui/collections';
import { CommitField, Select, TextField } from '../ui/fields';
import { FormDialog } from '../ui/FormDialog';
import { Icon } from '../ui/Icon';
import { Menu, MenuItem, MenuSeparator, MenuTrigger } from '../ui/Menu';
import { ProgressBar, Tag } from '../ui/indicators';
import { Group, InspectorHead, Note, Row } from '../workspace/panel';
import { LeadInStyleEditor, type ReadLyricAppearance } from './LeadInStyleEditor';
import type { GenerationPreviewState } from './orchestration-store';

export interface LeadInActions {
  createBlock: string | undefined;
  updateBlock: string | undefined;
  deleteBlock: string | undefined;
  excludeBlock: string | undefined;
  generationBlock: string | undefined;
  styleBlock: string | undefined;
  busy: boolean;
  onAdd: (lineId?: string) => void;
  onGenerate: () => void;
  onShowStyle: () => void;
  onPreview?: (id: string) => void;
  onUpdate: (leadIn: OrchestrationLeadIn, patch: LeadInPatch, done: string) => void;
  onDelete: (leadIn: OrchestrationLeadIn, exclude: boolean) => void;
}

const timeText = (leadIn: OrchestrationLeadIn) => {
  const span = leadInSpan(leadIn);
  return span ? `${formatTime(span.startUs)}–${formatTime(span.endUs)}` : '暂无时间';
};

function targetOptions(lines: readonly EditorLine[], program: OrchestrationProgram | undefined, current?: OrchestrationLeadIn) {
  const taken = new Set((program?.leadIns ?? []).filter((leadIn) => leadIn.id !== current?.id).map((leadIn) => leadIn.targetLineId));
  const options = lines.map((line) => ({
    value: line.id,
    label: `${lineLabel(lines, line.id, 20)}${taken.has(line.id) ? '（已有前奏）' : !isTimed(line) ? '（没有时间）' : ''}`,
    disabled: taken.has(line.id) || !isTimed(line),
  }));
  if (current && !lines.some((line) => line.id === current.targetLineId)) {
    options.unshift({ value: current.targetLineId, label: lineNumberText(lines, current.targetLineId), disabled: true });
  }
  return options;
}

/** 编排画布常驻入口。始终允许打开菜单，便于在只读工程、跟随来源里了解限制。 */
export function LeadInMenu(props: {
  actions: LeadInActions;
  branchName: string;
  count: number;
  target: { id: string; label: string; timed: boolean; existingId?: string | undefined } | undefined;
  branchBlock: string | undefined;
  onManage: () => void;
  onSelect: (id: string) => void;
}) {
  const { actions, target, branchBlock } = props;
  const reason = actions.createBlock ?? (target && !target.timed ? '这一句没有时间。' : undefined);
  const existing = target?.existingId;
  return (
    <MenuTrigger>
      <Button size="sm" variant="tonal" icon="schedule" trailingIcon="arrow_drop_down">前奏提示</Button>
      <Menu label="前奏提示" placement="bottom end">
        <MenuItem id="generate" icon="wand_stars" disabled={actions.busy || !!actions.generationBlock}
          description={actions.generationBlock ?? `${props.branchName} · 开头和长间奏后`} onAction={actions.onGenerate}>
          自动生成前奏倒计时…
        </MenuItem>
        {existing ? (
          <MenuItem id="view" icon="schedule" onAction={() => props.onSelect(existing)}>{`查看${target.label}的前奏倒计时`}</MenuItem>
        ) : (
          <MenuItem id="add" icon="add" disabled={actions.busy || !!reason} description={reason !== actions.generationBlock && reason}
            onAction={() => actions.onAdd(target?.id)}>
            {target ? `为${target.label}添加前奏倒计时…` : '添加前奏倒计时…'}
          </MenuItem>
        )}
        <MenuSeparator />
        <MenuItem id="manage" icon="checklist" description={`${props.branchName} · ${props.count} 条`} onAction={props.onManage}>
          管理前奏倒计时
        </MenuItem>
        <MenuItem id="style" icon="tune" disabled={!!branchBlock} onAction={actions.onShowStyle}>
          默认前奏倒计时样式
        </MenuItem>
      </Menu>
    </MenuTrigger>
  );
}

export function LeadInList(props: {
  picture: boolean;
  leadIns: readonly OrchestrationLeadIn[];
  lines: readonly EditorLine[];
  selectedId: string | undefined;
  styleFocused: boolean;
  actions: LeadInActions;
  onSelect: (id: string) => void;
}) {
  const { actions } = props;
  const unavailable = actions.createBlock ?? actions.generationBlock;
  const add = (
    <Button variant="text" size="sm" icon="add" aria-label="添加前奏倒计时" isDisabled={actions.busy || !!actions.createBlock} onPress={() => actions.onAdd()}>
      {props.picture ? '添加前奏倒计时' : '添加'}
    </Button>
  );
  return (
    <div className="assign-list lead-in-list">
      <div className="assign-tools">
        {props.picture && add}
        <Button variant={props.picture ? 'text' : 'tonal'} size="sm" icon="wand_stars" isDisabled={actions.busy || !!actions.generationBlock} onPress={actions.onGenerate}>
          自动生成…
        </Button>
        {!props.picture && add}
        <Button variant={props.styleFocused ? 'tonal' : 'text'} size="sm" icon="tune" aria-label="默认前奏倒计时样式" onPress={actions.onShowStyle}>
          {props.picture ? '默认前奏倒计时样式' : '默认样式'}
        </Button>
      </div>
      {unavailable && <Note>{unavailable}</Note>}
      <List
        label="前奏倒计时列表"
        {...(actions.onPreview && { onAction: (id) => actions.onPreview?.(String(id)) })}
        items={props.leadIns}
        textValue={(leadIn) => lineLabel(props.lines, leadIn.targetLineId)}
        selectedKeys={props.selectedId ? [props.selectedId] : []}
        onSelectionChange={(keys) => {
          const [key] = keys;
          if (key !== undefined && key !== props.selectedId) props.onSelect(String(key));
        }}
        rowClassName={(leadIn) => (leadIn.enabled ? undefined : 'is-off')}
        emptyText={props.picture ? '暂无前奏倒计时。可以为一句歌词添加前奏倒计时，或按开头和长间奏自动生成。' : (
          <>
            <strong>
              <span className="lead-in-example" aria-hidden><i /><i /><i /><i /></span>
              起唱前的前奏倒计时
            </strong>
            在开头和长间奏后自动提示起唱，也可以为某一句单独添加音量柱、圆点或星标。
          </>
        )}
      >
        {(leadIn) => (
          <span className="clip lead-in" data-lead-in-id={leadIn.id}>
            <Icon name="pending" />
            <span className="clip-text">
              <span className="clip-name">{lineLabel(props.lines, leadIn.targetLineId)}</span>
              <span className="faint tnum">{timeText(leadIn)}</span>
              <span className="faint">{originText(leadIn.origin)} · {leadIn.enabled ? '已启用' : '已停用'}{leadIn.name ? ` · ${leadIn.name}` : ''}</span>
            </span>
            <span className="lead-in-list-meta">
              <span className="faint tnum">{secondsText(leadIn.durationUs)}</span>
              {leadIn.styleOverride && <Tag tone="accent">独立样式</Tag>}
            </span>
          </span>
        )}
      </List>
    </div>
  );
}

export function ProgramLeadInInspector(props: {
  tab?: PictureTab | undefined;
  program: OrchestrationProgram;
  branchName: string;
  block: string | undefined;
  busy: boolean;
  readLyricAppearance: ReadLyricAppearance | undefined;
  onChange: (style: LeadInStyleSpec<StaticMaterial>) => void;
}) {
  return (
    <div className="insp lead-in-inspector">
      <InspectorHead crumbs={[props.branchName, '前奏倒计时']} title="默认前奏倒计时样式" />
      <Group title="应用范围">
        <Note>同一歌词轨中跟随默认样式的前奏倒计时会一起更新。</Note>
        {props.block && <Note>{props.block}</Note>}
      </Group>
      <LeadInStyleEditor
        tab={props.tab}
        style={leadInStyleOf(props.program)}
        disabled={props.busy || !!props.block}
        onChange={props.onChange}
        readLyricAppearance={props.readLyricAppearance}
      />
    </div>
  );
}

export function LeadInInspector(props: {
  tab?: PictureTab | undefined;
  program: OrchestrationProgram;
  leadIn: OrchestrationLeadIn;
  lines: readonly EditorLine[];
  branchName: string;
  actions: LeadInActions;
  readLyricAppearance: ReadLyricAppearance | undefined;
}) {
  const { program, leadIn, lines, actions } = props;
  const disabled = actions.busy || !!actions.updateBlock;
  const styleBlock = actions.updateBlock ?? actions.styleBlock;
  const styleDisabled = actions.busy || !!styleBlock;
  const update = (patch: LeadInPatch, done: string) => actions.onUpdate(leadIn, patch, done);
  const options = useMemo(() => targetOptions(lines, program, leadIn), [lines, program, leadIn]);
  const retention = leadInRetention(program, leadIn);
  const layout = !props.tab || props.tab === 'layout';

  return (
    <div className="insp lead-in-inspector">
      <InspectorHead crumbs={[props.branchName, '前奏倒计时']} title={lineNumberText(lines, leadIn.targetLineId)} kind="前奏提示" id={leadIn.id} />
      {layout && <Group title="前奏倒计时">
        <CommitField
          label="名称"
          labelPlacement="inside"
          value={leadIn.name ?? ''}
          placeholder="不命名"
          disabled={disabled}
          onCommit={(name) => update({ name }, name.trim() ? `前奏倒计时已改名为“${name.trim()}”` : '已清除前奏倒计时名称')}
        />
        <Select
          label="目标句"
          labelPlacement="inside"
          value={leadIn.targetLineId}
          options={options}
          disabled={disabled}
          onChange={(targetLineId) => update({ targetLineId }, `前奏倒计时已改到${lineNumberText(lines, targetLineId)}`)}
        />
        <div className="g2">
          <CommitField
            label="时长"
            labelPlacement="inside"
            suffix="秒"
            value={leadInSecondsInput(leadIn.durationUs)}
            validate={leadInSecondsBlock}
            disabled={disabled}
            onCommit={(seconds) => {
              const durationUs = leadInInputUs(seconds);
              if (durationUs && durationUs !== leadIn.durationUs) update({ durationUs }, '已调整前奏倒计时时长');
            }}
          />
          <Switch label="启用" checked={leadIn.enabled} disabled={disabled} onChange={(enabled) => update({ enabled }, enabled ? '已启用前奏倒计时' : '已停用前奏倒计时')} />
        </div>
        <dl className="info-list">
          <Row label="前奏倒计时" value={timeText(leadIn)} />
          {retention && <Row label="起唱后" value={retention.label} />}
          <Row label="来源" value={originText(leadIn.origin)} />
        </dl>
        {leadIn.origin === 'Generated' && <Note>修改此条前奏倒计时后，它会转为手工前奏倒计时。</Note>}
        {actions.updateBlock && <Note>{actions.updateBlock}</Note>}
      </Group>}

      {(!props.tab || props.tab === 'basic') && <Group title="样式来源">
        <Select
          label="样式来源"
          labelPlacement="none"
          value={leadIn.styleOverride ? 'override' : 'default'}
          options={[
            { value: 'default', label: '跟随默认样式' },
            { value: 'override', label: '此条单独覆盖' },
          ]}
          disabled={styleDisabled}
          onChange={(source) => update(
            { styleOverride: source === 'override' ? leadInStyleOf(program) : null },
            source === 'override' ? '已为此条前奏倒计时启用独立样式' : '已恢复跟随默认前奏倒计时样式',
          )}
        />
        {!leadIn.styleOverride && (
          <Button variant="text" size="sm" icon="tune" onPress={actions.onShowStyle}>查看默认前奏倒计时样式</Button>
        )}
        {styleBlock && styleBlock !== actions.updateBlock && <Note>{styleBlock}</Note>}
      </Group>}
      {props.tab && props.tab !== 'basic' && !leadIn.styleOverride && (
        <Group title="跟随默认样式">
          <Note>在“外观”中可以单独覆盖此条前奏倒计时的样式。</Note>
          <Button variant="text" size="sm" icon="tune" onPress={actions.onShowStyle}>查看默认前奏倒计时样式</Button>
        </Group>
      )}
      {leadIn.styleOverride && (
        <LeadInStyleEditor
          tab={props.tab}
          style={toStaticLeadInStyle(leadIn.styleOverride)}
          disabled={styleDisabled}
          onChange={(styleOverride) => update({ styleOverride }, '已修改此条前奏倒计时样式')}
          readLyricAppearance={props.readLyricAppearance}
        />
      )}
      {layout && <footer className="insp-foot">
        <div className="insp-actions">
          <Button danger size="sm" icon="delete" isDisabled={actions.busy || !!actions.deleteBlock} onPress={() => actions.onDelete(leadIn, false)}>
            删除前奏倒计时
          </Button>
          <Button danger size="sm" isDisabled={actions.busy || !!actions.excludeBlock} onPress={() => actions.onDelete(leadIn, true)}>
            删除并排除
          </Button>
        </div>
        <Note>{actions.deleteBlock ?? actions.excludeBlock ?? '排除后，自动生成会跳过这句。删除可撤销。'}</Note>
      </footer>}
    </div>
  );
}


export function AddLeadInDialog(props: {
  open: boolean;
  program: OrchestrationProgram | undefined;
  lines: readonly EditorLine[];
  selected: readonly string[] | undefined;
  busy: boolean;
  block: string | undefined;
  onCreate: (leadIn: NewLeadIn) => Promise<string | undefined>;
  onClose: () => void;
}) {
  const { program, lines } = props;
  const [target, setTarget] = useState<string | undefined>();
  const [seconds, setSeconds] = useState(String(DEFAULT_LEAD_IN_SECONDS));
  const [name, setName] = useState('');
  const [error, setError] = useState<string | undefined>();
  const [opened, setOpened] = useState(false);
  if (props.open !== opened) {
    setOpened(props.open);
    if (props.open) {
      setTarget(program ? defaultLeadInTarget(program, lines, props.selected) : undefined);
      setSeconds(String(DEFAULT_LEAD_IN_SECONDS));
      setName('');
      setError(undefined);
    }
  }

  const options = useMemo(() => props.open ? targetOptions(lines, program) : [], [props.open, lines, program]);
  if (!props.open) return null;

  const secondsError = leadInSecondsBlock(seconds);
  const block = props.block ?? (program ? newLeadInBlock(program, target, seconds) : '这个来源还没有编排程序。')
    ?? (options.some((option) => option.value === target && !option.disabled) ? undefined : '请选择有时间的目标句。');
  const line = !block && lines.find(item => item.id === target);
  const preview = program && line ? leadInTimingPreview(program, line, seconds) : undefined;
  const advice = preview && 'message' in preview ? preview : undefined;
  const suggestion = advice?.suggestedSeconds;
  const edit = <T,>(set: (value: T) => void) => (next: T) => {
    set(next);
    setError(undefined);
  };

  const submit = async () => {
    const durationUs = leadInInputUs(seconds);
    if (block || advice || props.busy || !target || !durationUs) return;
    setError(undefined);
    const failure = await props.onCreate({ targetLineId: target, durationUs, name });
    if (failure) setError(failure);
  };

  return (
    <FormDialog
      open={props.open}
      headline="添加前奏倒计时"
      submitText="添加前奏倒计时"
      submitDisabled={!!block || !!advice}
      {...(suggestion ? { secondaryAction: { text: `填入 ${suggestion} 秒`, onClick: () => edit(setSeconds)(suggestion) } } : {})}
      busy={props.busy}
      onSubmit={() => void submit()}
      onClose={props.onClose}
      className="orch-dialog lead-in-dialog"
    >
      <Select label="目标句" value={target ?? ''} options={options} disabled={props.busy} onChange={edit(setTarget)} />
      <div className="g2">
        <TextField label="时长" suffix="秒" value={seconds} disabled={props.busy} onChange={edit(setSeconds)} error={secondsError} onEnter={() => void submit()} />
        <TextField label="名称" value={name} disabled={props.busy} onChange={edit(setName)} placeholder="可以不填" onEnter={() => void submit()} />
      </div>
      {block && block !== secondsError && <Note>{block}</Note>}
      {advice && <Note error>{advice.message}</Note>}
      {preview && 'startUs' in preview && (
        <Note>前奏倒计时 {formatEditableTime(preview.startUs)}～{formatEditableTime(preview.endUs)}。采用默认前奏倒计时样式。{program && leadInRetention(program)?.description}</Note>
      )}
      {error && <Note error>{error}</Note>}
    </FormDialog>
  );
}

/** 自动生成：预演候选与诊断，再应用勾选的改动。 */
export function GenerateLeadInsDialog(props: {
  open: boolean;
  program: OrchestrationProgram | undefined;
  lines: readonly EditorLine[];
  preview: GenerationPreviewState | undefined;
  busy: boolean;
  block: string | undefined;
  onPreview: (settings: LeadInGenerationSettings) => void;
  /** 返回失败原因；成功时返回 undefined，由调用方关闭对话框。 */
  onApply: (settings: LeadInGenerationSettings, selected: readonly string[], result: LeadInGenerationCommandResult) => Promise<string | undefined>;
  onClose: () => void;
}) {
  const { program, lines } = props;
  const [settings, setSettings] = useState<LeadInGenerationSettings | undefined>();
  const [gap, setGap] = useState('');
  const [duration, setDuration] = useState('');
  const [selection, setSelection] = useState<{ result: LeadInGenerationCommandResult; ids: readonly string[] } | undefined>();
  const [error, setError] = useState<string | undefined>();
  const [opened, setOpened] = useState(false);
  if (props.open !== opened) {
    setOpened(props.open);
    if (props.open && program) {
      const initial = initialGenerationSettings(program);
      setSettings(initial);
      setGap(leadInSecondsInput(initial.gapThresholdUs));
      setDuration(leadInSecondsInput(initial.durationUs));
      setSelection(undefined);
      setError(undefined);
    }
  }

  // 打开时和每次改设置后预演一次（store 只留最新一次）。
  const { onPreview, block } = props;
  useEffect(() => {
    if (props.open && !block && settings && !generationSettingsBlock(settings)) onPreview(settings);
  }, [props.open, block, settings, onPreview]);

  if (!props.open || !settings || !program) return null;
  const change = (patch: Partial<LeadInGenerationSettings>) => {
    setSettings({ ...settings, ...patch });
    setError(undefined);
  };
  const gapValue = leadInInputUs(gap);
  const durationValue = leadInInputUs(duration);
  const gapError = leadInSecondsBlock(gap, true);
  const durationError = leadInSecondsBlock(duration);
  // 提交输入后再按新设置预演。
  const commitGap = () => {
    if (gapValue !== undefined && gapValue !== settings.gapThresholdUs) change({ gapThresholdUs: gapValue });
  };
  const commitDuration = () => {
    if (durationValue !== undefined && durationValue !== '0' && durationValue !== settings.durationUs) change({ durationUs: durationValue });
  };

  const preview = props.preview?.settings === settings ? props.preview : undefined;
  const result = preview?.result;
  const candidates = result?.candidates ?? [];
  const chosen = result ? (selection?.result === result ? selection.ids : defaultSelection(candidates)) : [];
  const toggle = (lineId: string) => {
    if (!result) return;
    setSelection({ result, ids: chosen.includes(lineId) ? chosen.filter((id) => id !== lineId) : [...chosen, lineId] });
  };
  const settingsBlock = block ?? generationSettingsBlock(settings);
  const inputsMatchPreview = gapValue === settings.gapThresholdUs && durationValue === settings.durationUs;
  const canApply = preview?.status === 'ready' && !!result && !settingsBlock && !gapError && !durationError && inputsMatchPreview && chosen.length > 0;

  const submit = async () => {
    if (!canApply || props.busy) return;
    setError(undefined);
    const failure = await props.onApply(settings, chosen, result);
    if (failure) setError(failure);
  };

  return (
    <FormDialog
      open={props.open}
      headline="自动生成前奏倒计时"
      submitText={`应用（${chosen.length} 句）`}
      submitDisabled={!canApply}
      busy={props.busy}
      onSubmit={() => void submit()}
      onClose={props.onClose}
      className="orch-dialog generate-dialog"
      footerNote="“移除”是不再符合规则的自动前奏倒计时，默认不勾，确认后再勾上。应用时设置一并保存。"
    >
      <div className="generate-kinds">
        <Switch label="开头第一句" checked={settings.includeOpening} disabled={props.busy} onChange={(includeOpening) => change({ includeOpening })} />
        <Switch label="长间奏之后" checked={settings.includeLongGaps} disabled={props.busy} onChange={(includeLongGaps) => change({ includeLongGaps })} />
      </div>
      <div className="g2">
        <TextField label="间奏阈值" suffix="秒" value={gap} disabled={props.busy} error={gapError} onChange={setGap} onBlur={commitGap} onEnter={commitGap} />
        <TextField label="提示时长" suffix="秒" value={duration} disabled={props.busy} error={durationError} onChange={setDuration} onBlur={commitDuration} onEnter={commitDuration} />
      </div>
      <div className="generate-excluded">
        <span>{settings.excludedLineIds.length > 0 ? `已排除 ${settings.excludedLineIds.length} 句` : '没有排除的句子'}</span>
        <Button variant="text" size="sm" isDisabled={props.busy || settings.excludedLineIds.length === 0} onPress={() => change({ excludedLineIds: [] })}>
          清除排除
        </Button>
      </div>

      {settingsBlock ? (
        <Note>{settingsBlock}</Note>
      ) : !preview || (preview.status === 'loading' && !result) ? (
        <ProgressBar label="正在预演" />
      ) : preview.status === 'error' ? (
        <Note error>{preview.error}</Note>
      ) : (
        result && (
          <div className="generate-result">
            <p className="generate-summary">
              {candidateSummary(candidates)}
              {preview.status === 'loading' && <span className="faint"> · 正在重新预演…</span>}
            </p>
            {result.diagnostics.map((d, i) => (
              <Note key={i} error={d.severity === 'Error'} className="generate-diagnostic">
                {d.message}
              </Note>
            ))}
            <div className="generate-candidates" role="list" aria-label="候选">
              {candidates.map((c) => {
                const selectable = candidateSelectable(c);
                const from = c.existing?.durationUs;
                const to = c.proposed?.durationUs;
                const facts = [
                  c.reason !== 'None' ? candidateReasonText(c.reason) : '',
                  c.startUs !== undefined && c.endUs !== undefined ? `${formatTime(Number(c.startUs))}～${formatTime(Number(c.endUs))}` : '',
                  c.status === 'Update' && from && to && from !== to ? `时长 ${secondsText(from)} → ${secondsText(to)}` : '',
                ].filter(Boolean);
                return (
                  <div key={c.targetLineId} role="listitem" className={`generate-row status-${c.status}`} data-line-id={c.targetLineId}>
                    <Checkbox label={lineLabel(lines, c.targetLineId)} checked={selectable && chosen.includes(c.targetLineId)} disabled={props.busy || !selectable || preview.status !== 'ready'} onChange={() => toggle(c.targetLineId)} />
                    <Tag tone={c.status === 'Remove' ? 'warn' : c.status === 'New' ? 'accent' : 'neutral'} className="generate-status">
                      {c.status === 'Remove' ? '移除（不再符合规则的自动前奏倒计时）' : candidateStatusText(c.status)}
                    </Tag>
                    {facts.length > 0 && <span className="faint generate-facts">{facts.join(' · ')}</span>}
                    {c.reason === 'Excluded' && (
                      <Button variant="text" size="sm" isDisabled={props.busy} onPress={() => change({ excludedLineIds: settings.excludedLineIds.filter((id) => id !== c.targetLineId) })}>
                        取消排除
                      </Button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )
      )}
      {error && <Note error>{error}</Note>}
    </FormDialog>
  );
}
