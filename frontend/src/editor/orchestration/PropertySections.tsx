import { useState, type ReactNode } from 'react';
import type {
  OrchestrationNode,
  OrchestrationPlacement,
  OrchestrationProgram,
  OrchestrationPropertiesCommand,
  SlotAnimation,
} from '../../protocol';
import { animationPolicyText, isStackChild, layoutText, nodeName, type OrchestrationModel } from '../model/orchestration';
import { leadInInputUs, leadInSecondsBlock, leadInSecondsInput } from '../model/orchestration-lead-ins';
import {
  anchorOptions,
  animationPolicyBlock,
  animationPolicyCommand,
  animationPolicyOptions,
  autoLayoutCommand,
  CONFLICT_POLICY_OPTIONS,
  defaultPlacementCommand,
  fromSeconds,
  karaokeOnlyReason,
  geometryCommand,
  layoutSettingsCommand,
  MAX_SLOTS,
  paragraphsCommand,
  RETENTION_POLICY_OPTIONS,
  REVEAL_MODE_OPTIONS,
  reusableSlotChildren,
  roundTo,
  safeAreaBlock,
  slotAnimationCommand,
  slotSequenceCommand,
  toPercent,
  toSeconds,
  withCurrent,
  type PolicyChoice,
} from '../model/orchestration-properties';
import { Button } from '../ui/Button';
import { Segmented, Switch } from '../ui/choices';
import { CommitField, Select, TextField } from '../ui/fields';
import { InspectorNumberField as NumberField } from '../ui/InspectorNumberField';
import { FormDialog } from '../ui/FormDialog';
import { Group, Note } from '../workspace/panel';
import type { OrchestrationResult } from './orchestration-store';
import { PictureTransform } from './PictureTransform';

/** 属性编辑（G21）：不可用时 block 是原因；run 发一条属性命令，成功时提示 done 并可撤销。 */
export interface PropertyActions {
  block: string | undefined;
  busy: boolean;
  supportsParagraphs: boolean;
  supportsStack?: boolean;
  run: (command: OrchestrationPropertiesCommand, done: string) => Promise<OrchestrationResult>;
}

/** 发一条属性命令；没有命令（选项不能选）时什么都不做。下拉框是受控的，没成功时显示自动回到当前值。 */
const commitWith = (actions: PropertyActions) => (command: OrchestrationPropertiesCommand | undefined, done: string) => {
  if (command) void actions.run(command, done);
};

const ratio = (percent: number) => percent / 100;

/** 已经是轮换时不用提示不能改成轮换。 */
const kindBlockOf = (block: string | undefined, node: OrchestrationNode) => (node.layout?.kind === 'SlotSequence' ? undefined : block);

/** 位置（X、Y、旋转、缩放、锚点）：外层位置与内部布局的默认位置共用。 */
function PlacementFields(props: {
  placement: OrchestrationPlacement;
  embedded?: boolean;
  block?: string | undefined;
  stacked?: boolean;
  disabled: boolean;
  className: string;
  onCommit: (patch: Partial<OrchestrationPlacement>) => void;
}) {
  const p = props.placement;
  const xy = !props.stacked && (
    <>
      <NumberField label="X" labelPlacement="inside" suffix="%" value={toPercent(p.x)} disabled={props.disabled} onCommit={(v) => props.onCommit({ x: ratio(v) })} />
      <NumberField label="Y" labelPlacement="inside" suffix="%" value={toPercent(p.y)} disabled={props.disabled} onCommit={(v) => props.onCommit({ y: ratio(v) })} />
    </>
  );
  const transform = (
    <>
      <NumberField
        label="旋转"
        labelPlacement="inside"
        suffix="°"
        value={roundTo(p.rotationDegrees, 2)}
        disabled={props.disabled}
        onCommit={(rotationDegrees) => props.onCommit({ rotationDegrees })}
      />
      <NumberField label="缩放" labelPlacement="inside" step={0.01} suffix="×" value={roundTo(p.scale, 3)} greaterThan={0} disabled={props.disabled} onCommit={(scale) => props.onCommit({ scale })} />
      <Select label="锚点" labelPlacement="inside" value={p.anchor} options={anchorOptions(p.anchor)} disabled={props.disabled} className="span2" onChange={(anchor) => props.onCommit({ anchor })} />
    </>
  );
  if (props.embedded) return (
    <PictureTransform anchor title="位置与变换" rotationDegrees={p.rotationDegrees} scale={p.scale} block={props.block}
      position={props.stacked
        ? <Note>父级自动排列位置。可在画面结构中调整顺序，或在布局中调整参考框。</Note>
        : <div className={`g2 ${props.className}`}>{xy}</div>}
      more={<>
        <div className="g2">{transform}</div>
        {!props.stacked && <Note>X、Y 表示锚点在父级参考框里的位置，可以超出 0～100%。</Note>}
      </>}
    />
  );
  return <div className={`g2 ${props.className}`}>{xy}{transform}</div>;
}

/** 位置与变换、参考框（W4 设计 §13.2）：每次提交一条 setNodeGeometry，带完整的位置和参考框。 */
interface GeometryProps {
  model: OrchestrationModel;
  node: OrchestrationNode;
  actions: PropertyActions;
}

export function GeometrySection(props: GeometryProps) {
  return (
    <>
      <PlacementSection {...props} />
      <ReferenceSection {...props} />
    </>
  );
}

export function PlacementSection(props: GeometryProps & { embedded?: boolean }) {
  const { node, actions } = props;
  const commit = commitWith(actions);
  const disabled = !!actions.block || actions.busy;
  const name = nodeName(props.model, node);
  const stacked = isStackChild(props.model, node.id);
  const fields = (
    <PlacementFields
      placement={node.placement}
      embedded={!!props.embedded}
      block={actions.block}
      stacked={stacked}
      disabled={disabled}
      className="node-placement"
      onCommit={(placement) => commit(geometryCommand(node, { placement }), `已调整“${name}”的位置`)}
    />
  );
  if (props.embedded) return fields;
  return (
    <Group title="位置与变换">
      {fields}
      <Note>{stacked
        ? '父级按顺序自动排列。可在结构树中上移、下移，或调整下方参考框的尺寸。'
        : 'X、Y 是锚点在父级参考框里的位置，可以超出 0～100%（在父级参考框外）。'}</Note>
    </Group>
  );
}

export function ReferenceSection(props: GeometryProps) {
  const { node, actions } = props;
  const commit = commitWith(actions);
  const disabled = !!actions.block || actions.busy;
  const name = nodeName(props.model, node);
  return (
    <Group title="参考框">
      <div className="g2 node-reference">
        <NumberField
          label="宽"
          labelPlacement="inside"
          suffix="%"
          value={toPercent(node.referenceRect.widthRatio)}
          greaterThan={0}
          disabled={disabled}
          onCommit={(v) => commit(geometryCommand(node, { referenceRect: { widthRatio: ratio(v) } }), `已调整“${name}”的参考框`)}
        />
        <NumberField
          label="高"
          labelPlacement="inside"
          suffix="%"
          value={toPercent(node.referenceRect.heightRatio)}
          greaterThan={0}
          disabled={disabled}
          onCommit={(v) => commit(geometryCommand(node, { referenceRect: { heightRatio: ratio(v) } }), `已调整“${name}”的参考框`)}
        />
      </div>
    </Group>
  );
}

type KindChoice = 'Auto' | 'SlotSequence';

/**
 * 内部布局（§13.3）：类型（标题右边的分段按钮）、槽位、默认位置、安全区、最大宽度。改成轮换时先填槽位数。
 * kindBlock 是不能改成轮换的原因（它是动画不是逐字的来源的默认容器）。slots 是槽位列表（结构编辑，由页面给出）。
 */
export function LayoutSection(props: { model: OrchestrationModel; node: OrchestrationNode; kindBlock: string | undefined; actions: PropertyActions; slots?: ReactNode }) {
  const { model, node, actions } = props;
  const kindBlock = kindBlockOf(props.kindBlock, node);
  const layout = node.layout!;
  const commit = commitWith(actions);
  const [kindOpen, setKindOpen] = useState(false);
  const disabled = !!actions.block || actions.busy;
  const area = layout.safeArea;
  const def = layout.defaultPlacement;
  const sideCheck = (side: 'left' | 'top' | 'right' | 'bottom') => (percent: number) => safeAreaBlock({ ...area, [side]: ratio(percent) });
  const setSide = (side: 'left' | 'top' | 'right' | 'bottom') => (percent: number) => commit(layoutSettingsCommand(node, { safeArea: { [side]: ratio(percent) } }), '已调整安全区');
  const side = (key: 'left' | 'top' | 'right' | 'bottom', label: string) => (
    <NumberField label={label} labelPlacement="inside" suffix="%" value={toPercent(area[key])} min={0} max={100} check={sideCheck(key)} disabled={disabled} onCommit={setSide(key)} />
  );

  const changeKind = (kind: KindChoice) => {
    if (kind === 'SlotSequence') {
      setKindOpen(true);
      return;
    }
    const count = layout.slotIds.length;
    commit(autoLayoutCommand(node.id), count > 0 ? `已改成自动布局：${count} 个槽位留作普通子节点` : '已改成自动布局');
  };

  return (
    <Group
      title="内部布局"
      className="layout-group"
      extra={
        <Segmented<string>
          label="内部布局类型"
          size="sm"
          value={layout.kind}
          options={withCurrent<KindChoice>(
            [
              { value: 'Auto', label: layoutText('Auto') },
              { value: 'SlotSequence', label: layoutText('SlotSequence'), disabled: !!kindBlock },
            ],
            layout.kind,
          )}
          disabled={disabled}
          onChange={(kind) => changeKind(kind as KindChoice)}
        />
      }
    >
      {kindBlock && <Note className="kind-block">{kindBlock}</Note>}
      {props.slots}
      <div className="sub">
        <span>默认位置</span>
        {def ? (
          <Button variant="text" size="sm" isDisabled={disabled} onPress={() => commit(defaultPlacementCommand(node, null), '已清除默认位置')}>
            清除默认位置
          </Button>
        ) : (
          <Button variant="text" size="sm" isDisabled={disabled} onPress={() => commit(defaultPlacementCommand(node, {}), '已设置默认位置')}>
            设置默认位置
          </Button>
        )}
      </div>
      {def ? (
        <PlacementFields placement={def} disabled={disabled} className="default-placement" onCommit={(patch) => commit(defaultPlacementCommand(node, patch), '已调整默认位置')} />
      ) : (
        <Note className="default-placement-unset">未设置：句子按布局自己的规则摆放。“设置”用节点当前的位置作为初值。</Note>
      )}
      <div className="sub">安全区</div>
      <div className="g2 safe-area">
        {side('left', '左')}
        {side('top', '上')}
        {side('right', '右')}
        {side('bottom', '下')}
      </div>
      <NumberField
        label="最大宽度"
        labelPlacement="inside"
        suffix="%"
        value={toPercent(layout.maxWidthRatio)}
        greaterThan={0}
        max={100}
        disabled={disabled}
        onCommit={(v) => commit(layoutSettingsCommand(node, { maxWidthRatio: ratio(v) }), '已调整最大宽度')}
      />
      <SlotSequenceDialog
        open={kindOpen}
        model={model}
        node={node}
        busy={actions.busy}
        onSubmit={async (count) => {
          const result = await actions.run(slotSequenceCommand(model, node.id, count), `已改成轮换（${count} 个槽位）`);
          if (result !== 'failed') setKindOpen(false);
        }}
        onClose={() => setKindOpen(false)}
      />
    </Group>
  );
}

/** 改成轮换（§13.3）：填槽位数；容器下已有直属普通子节点时预填它们的个数，并写明会用作前几个槽位。 */
function SlotSequenceDialog(props: { open: boolean; model: OrchestrationModel; node: OrchestrationNode; busy: boolean; onSubmit: (count: number) => Promise<void>; onClose: () => void }) {
  const reusable = reusableSlotChildren(props.model, props.node.id).length;
  const [text, setText] = useState('2');
  const [opened, setOpened] = useState(false);
  if (props.open !== opened) {
    setOpened(props.open);
    if (props.open) setText(String(reusable > 0 ? Math.min(reusable, MAX_SLOTS) : 2));
  }
  const count = /^\s*\d+\s*$/.test(text) ? Number(text) : NaN;
  const error = count >= 1 && count <= MAX_SLOTS ? undefined : `槽位数是 1～${MAX_SLOTS} 的整数。`;
  const used = Math.min(reusable, count || 0);
  const helper =
    reusable === 0
      ? '槽位由后端新建。'
      : count > reusable
        ? `现有 ${reusable} 个子节点会用作前 ${reusable} 个槽位，其余 ${count - reusable} 个新建。`
        : `用现有的前 ${used} 个子节点作槽位${reusable > used ? `，其余 ${reusable - used} 个留作普通子节点` : ''}。`;
  const submit = () => {
    if (!error && !props.busy) void props.onSubmit(count);
  };
  return (
    <FormDialog
      open={props.open}
      headline={`把“${nodeName(props.model, props.node)}”改成轮换`}
      submitText="改成轮换"
      submitDisabled={!!error}
      busy={props.busy}
      onSubmit={submit}
      onClose={props.onClose}
      className="orch-dialog slot-sequence-dialog"
    >
      <TextField label="槽位数" value={text} onChange={setText} error={error} {...(error ? {} : { helper })} onEnter={submit} autoFocus />
      <Note>句子按顺序轮流放进槽位；“同时最多显示”等调度参数改完后在“调度”里调。</Note>
    </FormDialog>
  );
}

/** 槽位调度（§13.4）：每改一项提交一条 setSlotAnimation，带完整的七个调度字段。时间用秒。 */
export function SlotAnimationSection(props: { node: OrchestrationNode; animation: SlotAnimation; actions: PropertyActions }) {
  const { node, animation: a, actions } = props;
  const commit = commitWith(actions);
  const disabled = !!actions.block || actions.busy;
  const retention = actions.supportsParagraphs ? RETENTION_POLICY_OPTIONS : RETENTION_POLICY_OPTIONS.filter(item => item.value !== 'UntilSlotReplacement');
  const set = (patch: Parameters<typeof slotAnimationCommand>[2]) => commit(slotAnimationCommand(node.id, a, patch), '已调整槽位调度');
  const pick = <K extends 'revealMode' | 'conflictPolicy' | 'retentionPolicy'>(key: K, label: string, options: readonly { value: string; label: string }[], span?: boolean) => (
    <Select<string>
      label={label}
      labelPlacement="inside"
      value={a[key]}
      options={withCurrent(options, a[key])}
      disabled={disabled}
      {...(span ? { className: 'span2' } : {})}
      onChange={(value) => set({ [key]: value as SlotAnimation[K] })}
    />
  );
  return (
    <Group title="调度">
      <div className="g2 slot-schedule">
        {pick('revealMode', '出现', REVEAL_MODE_OPTIONS, a.revealMode !== 'Progress' && a.revealMode !== 'TimeAfterPreviousStart' && a.revealMode !== 'LeadBeforeNextStart')}
        {a.revealMode === 'Progress' && (
          <NumberField label="进度" labelPlacement="inside" suffix="%" value={toPercent(a.revealProgress)} min={0} max={100} disabled={disabled} onCommit={(v) => set({ revealProgress: ratio(v) })} />
        )}
        {a.revealMode === 'TimeAfterPreviousStart' && (
          <NumberField label="延迟" labelPlacement="inside" step={0.01} suffix="秒" value={toSeconds(a.revealDelayUs)} min={0} disabled={disabled} onCommit={(v) => set({ revealDelayUs: fromSeconds(v) })} />
        )}
        {a.revealMode === 'LeadBeforeNextStart' && (
          <NumberField label="提前" labelPlacement="inside" step={0.01} suffix="秒" value={toSeconds(a.revealLeadUs)} min={0} disabled={disabled} onCommit={(v) => set({ revealLeadUs: fromSeconds(v) })} />
        )}
        <NumberField
          label="同时最多显示"
          labelPlacement="inside"
          suffix="句"
          value={a.maxVisibleLines}
          min={1}
          integer
          disabled={disabled}
          className="span2"
          onCommit={(maxVisibleLines) => set({ maxVisibleLines })}
        />
        {pick('conflictPolicy', '已满时', CONFLICT_POLICY_OPTIONS, true)}
        {pick('retentionPolicy', '保留到', retention, true)}
      </div>
      {a.retentionPolicy === 'UntilSlotReplacement' && (
        <Note>唱完的歌词保留到同槽换句，段尾一起退场。达到同屏上限时，最早唱完的歌词先让位。</Note>
      )}
    </Group>
  );
}

/** 分段属于整个来源，设置秒数时保留另一项的微秒精度。 */
export function ParagraphFields({ program, actions }: { program: OrchestrationProgram; actions: PropertyActions }) {
  const settings = program.paragraphs;
  const disabled = !!actions.block || actions.busy || !actions.supportsParagraphs;
  const commit = commitWith(actions);
  const secondsField = (key: 'gapThresholdUs' | 'leadUs', label: string) => settings && (
    <CommitField
      label={label}
      className="num"
      suffix="秒"
      value={leadInSecondsInput(settings[key])}
      validate={(seconds) => leadInSecondsBlock(seconds, key === 'leadUs')}
      disabled={disabled}
      onCommit={(seconds) => {
        const value = leadInInputUs(seconds);
        if (value !== undefined && value !== settings[key]) commit(paragraphsCommand(program, { [key]: value }), '已调整自动分段');
      }}
    />
  );
  return (
    <>
      <Switch
        label="自动分段"
        checked={!!settings}
        disabled={disabled}
        onChange={(enabled) => commit(paragraphsCommand(program, enabled ? {} : null), enabled ? '已开启自动分段' : '已关闭自动分段')}
      />
      {settings && (
        <div className="g2">
          {secondsField('gapThresholdUs', '停唱阈值')}
          {secondsField('leadUs', '段首提前')}
        </div>
      )}
      <Note>{actions.supportsParagraphs
        ? '停唱达到阈值后，新段从首槽开始，可提前显示首句。仅影响轮换布局，手动片段保持不变。'
        : '后端没有开放自动分段。'}</Note>
    </>
  );
}

/** 来源的动画策略（§13.5）：只能用逐字时（有片段、前奏提示，或默认容器是轮换），实际不是逐字的选项不能选，写明原因。 */
export function AnimationPolicyField(props: { model: OrchestrationModel; program: OrchestrationProgram; primary: boolean; actions: PropertyActions }) {
  const { model, program, primary, actions } = props;
  const commit = commitWith(actions);
  const options = animationPolicyOptions(model, program, primary);
  const value: PolicyChoice = (program.animationPolicy as PolicyChoice | null | undefined) ?? 'role';
  const restricted = options.some((o) => o.disabled && o.value !== value) ? karaokeOnlyReason(model, program) : undefined;
  return (
    <>
      <Select<string>
        label="动画"
        labelPlacement="inside"
        value={value}
        options={options}
        disabled={!!actions.block || actions.busy}
        onChange={(choice) => {
          const reason = animationPolicyBlock(model, program, primary, choice as PolicyChoice);
          const label = choice === 'role' ? '按来源角色' : animationPolicyText(choice);
          commit(reason ? undefined : animationPolicyCommand(program.branchId, choice as PolicyChoice), `动画已改为“${label}”`);
        }}
      />
      {restricted && <Note className="policy-block">{restricted}</Note>}
    </>
  );
}
