// 句子的属性（G24，W4 设计 §14.7）：这一句的本句微调与前奏；选了几句时只显示范围。

import { useContext } from 'react';
import { FillPreview } from '../appearance/fill-preview';
import type { EditorSession } from '../session/editor-session';
import { RubyStyleSection } from './RubyStyleSection';
import type { LineLocalTransform, OrchestrationLeadIn, OrchestrationProgram } from '../../protocol';
import { isTimed, type EditorLine } from '../model/lyrics';
import { lineRangeText, type LineRange, type OrchestrationModel } from '../model/orchestration';
import {
  leadInOfLine,
  lineContainerText,
  lineNumberText,
  lineTransformCommand,
  NO_TRANSFORM,
  secondsText,
} from '../model/orchestration-lead-ins';
import { roundTo, toPercent } from '../model/orchestration-properties';
import { formatTime } from '../model/time';
import { Button, IconButton } from '../ui/Button';
import { PictureTransform } from './PictureTransform';
import { InspectorNumberField as NumberField } from '../ui/InspectorNumberField';
import { Group, InspectorHead, Note, Row } from '../workspace/panel';
import type { LineCommand, LinePresentationState, OrchestrationResult } from './orchestration-store';

/** 句子命令（§14.7）：block 是整体不可用的原因（只读、后端没开放）；run 发一条命令，成功时提示 done 并可撤销。 */
export interface LineActions {
  block: string | undefined;
  busy: boolean;
  run: (command: LineCommand, done: string) => Promise<OrchestrationResult>;
}

const ratio = (percent: number) => percent / 100;

interface LinePositionProps {
  embedded?: boolean;
  branchId: string;
  line: EditorLine;
  presentation: LinePresentationState | undefined;
  onRetry: () => void;
  actions: LineActions;
}

/** 这一句（§14.7）：头部、本句微调、前奏。画面页把目标与微调放在详情之外。 */
export function LineInspector(props: LinePositionProps & {
  model: OrchestrationModel;
  program: OrchestrationProgram | undefined;
  branchName: string;
  lines: readonly EditorLine[];
  session: EditorSession;
  /** 来源不支持前奏时是 undefined（不显示前奏一项）。 */
  leadIns: { block: string | undefined; busy: boolean; onAdd: (lineId: string) => void; onSelect: (leadIn: OrchestrationLeadIn) => void } | undefined;
  onSeek: (us: number) => void;
}) {
  const { model, program, line, lines, actions } = props;
  const number = lineNumberText(lines, line.id);
  const leadIn = props.leadIns && program ? leadInOfLine(program, line.id) : undefined;
  const leadInBlock = props.leadIns?.block ?? (isTimed(line) ? undefined : '这一句没有时间。');
  return (
    <div className="insp line-inspector">
      {!props.embedded && <InspectorHead crumbs={[props.branchName]} title={number} kind="句子" id={line.id} />}
      <Group
        title="句子"
        extra={!props.embedded && (
          <Button variant="text" size="sm" icon="play_arrow" isDisabled={!isTimed(line)} onPress={() => isTimed(line) && props.onSeek((line.startUs + line.endUs) / 2)}>
            跳到这一句
          </Button>
        )}
      >
        {!props.embedded && <p className="line-text">{line.text || '（空行）'}</p>}
        <dl className="dl info-list">
          <Row label="时间" value={isTimed(line) ? `${formatTime(line.startUs)}～${formatTime(line.endUs)}` : '没有时间'} />
          {program && <Row label="显示在" value={lineContainerText(model, program, line.id)} />}
        </dl>
        {!props.embedded && actions.block && <Note className="property-block">{actions.block}</Note>}
      </Group>
      {!props.embedded && <LinePosition {...props} />}
      <RubyStyleSection session={props.session} branchId={props.branchId} lineId={line.id} />
      {props.leadIns && (
        <Group title="前奏">
          {leadIn ? (
            <div className="row-actions line-lead-in">
              <span>
                有前奏：{secondsText(leadIn.durationUs)}
                {leadIn.enabled ? '' : '（已停用）'}
                {leadIn.styleOverride ? ' · 独立样式' : ''}
              </span>
              <Button variant="text" size="sm" onPress={() => props.leadIns!.onSelect(leadIn)}>
                查看前奏
              </Button>
            </div>
          ) : (
            <>
              <div className="row-actions">
                <Button variant="text" size="sm" icon="add" isDisabled={!!leadInBlock || props.leadIns.busy} onPress={() => props.leadIns!.onAdd(line.id)}>
                  为这一句添加前奏…
                </Button>
              </div>
              {leadInBlock && <Note>{leadInBlock}</Note>}
            </>
          )}
        </Group>
      )}
    </div>
  );
}

export function LinePosition(props: LinePositionProps) {
  const { line, presentation, actions } = props;
  const response = presentation?.lineId === line.id && presentation.branchId === props.branchId ? presentation.response : undefined;
  return (
    <>
      {props.embedded && !response && actions.block && <Note className="property-block">{actions.block}</Note>}
      {presentation?.status === 'error' ? (
        <Note error className="line-presentation-error">
          {presentation.error} {response && '下方为上次读取的值。'}
          <Button size="sm" variant="text" onPress={props.onRetry}>重新读取</Button>
        </Note>
      ) : !response && <Note className="insp-loading">正在读取……</Note>}
      {response && (
        <TransformSection key={JSON.stringify([props.branchId, line.id])} branchId={props.branchId} lineId={line.id}
          embedded={!!props.embedded} transform={response.localTransform} actions={actions} refreshing={presentation?.status === 'loading'} />
      )}
    </>
  );
}

/** 选了几句（§14.7 第 4 种情况）：提供范围布局与片段操作。 */
export function LinesSummary(props: {
  embedded?: boolean;
  branchName: string;
  range: LineRange;
  actions: LineActions;
  layout: { block: string | undefined; busy: boolean; onOpen: () => void };
  clip: { block: string | undefined; busy: boolean; onNew: () => void };
}) {
  const { range } = props;
  const preview = useContext(FillPreview);
  if (props.embedded) {
    const reason = props.layout.block ?? (preview?.active ? '请先完成颜色试调。' : undefined);
    return <section className="picture-batch" aria-label="选中歌词的布局">
      <Button size="sm" variant="tonal" icon="wand_stars" isDisabled={!!reason || props.layout.busy}
        aria-description={reason ?? `为选中的 ${range.count} 句选择布局`} onPress={props.layout.onOpen}>
        应用布局…
      </Button>
      {reason ? <Note>{reason}</Note> : !range.contiguous && <Note>所选句子不连续。应用前需要确认连续范围。</Note>}
    </section>;
  }
  const clipBlock = props.clip.block;
  return (
    <div className="insp line-inspector">
      <InspectorHead crumbs={[props.branchName]} title="已选句子" kind="句子" />
      <Group title="句子">
        <p className="line-text lines-summary">
          已选{lineRangeText(range)}{range.contiguous && `，共 ${range.count} 句`}
        </p>
        <div className="row-actions">
          <Button variant="tonal" size="sm" icon="wand_stars" isDisabled={!!props.layout.block || props.layout.busy} onPress={props.layout.onOpen}>
            安排这几句…
          </Button>
          <Button variant="text" size="sm" icon="add" isDisabled={!!clipBlock || props.clip.busy} onPress={props.clip.onNew}>
            将选中歌词创建为片段
          </Button>
        </div>
        {!range.contiguous && <Note>选中的句子不连续。打开后可选择连续段。</Note>}
        {props.layout.block && <Note>{props.layout.block}</Note>}
        {clipBlock && <Note>{clipBlock}</Note>}
        <Note>想单独微调一句，可点时间轴上的歌词，或暂停后双击画面中的歌词。</Note>
        {props.actions.block && <Note className="property-block">{props.actions.block}</Note>}
      </Group>
    </div>
  );
}

/** 本句微调：X、Y 偏移（所在容器参考框的百分比）、旋转、缩放；每改一项提交一条完整的四项；清除发 null。 */
function TransformSection(props: { embedded: boolean; branchId: string; lineId: string; transform: LineLocalTransform | null; actions: LineActions; refreshing: boolean }) {
  const { branchId, lineId, transform, actions } = props;
  const t = transform ?? NO_TRANSFORM;
  const disabled = !!actions.block || actions.busy;
  const set = (patch: Partial<LineLocalTransform>) => void actions.run(lineTransformCommand(branchId, lineId, transform, patch),
    props.embedded ? '已更新本句位置与变换' : '已调整本句微调');
  const reset = () => void actions.run({ type: 'orchestration.setLineLocalTransform', branchId, lineId, transform: null }, '已清除本句微调');
  const offsets = (
    <>
      <NumberField label="X 偏移" labelPlacement="inside" suffix="%" value={toPercent(t.offsetXRatio)} disabled={disabled} onCommit={(v) => set({ offsetXRatio: ratio(v) })} />
      <NumberField label="Y 偏移" labelPlacement="inside" suffix="%" value={toPercent(t.offsetYRatio)} disabled={disabled} onCommit={(v) => set({ offsetYRatio: ratio(v) })} />
    </>
  );
  const transformFields = (
    <>
      <NumberField label="旋转" labelPlacement="inside" suffix="°" value={roundTo(t.rotationDegrees, 2)} disabled={disabled} onCommit={(rotationDegrees) => set({ rotationDegrees })} />
      <NumberField label="缩放" labelPlacement="inside" step={0.01} suffix="×" value={roundTo(t.scale, 3)} greaterThan={0} disabled={disabled} onCommit={(scale) => set({ scale })} />
    </>
  );
  const title = props.refreshing ? '本句微调 · 更新中' : '本句微调';
  const help = <Note>偏移按所在容器参考框的宽高算，可以为负。也可以在画布上拖动这一句。</Note>;
  if (props.embedded) return (
    <PictureTransform title={title} rotationDegrees={t.rotationDegrees} scale={t.scale} block={actions.block}
      position={<div className="g2 line-transform">
        {offsets}
        <IconButton icon="settings_backup_restore" size="sm" label="清除本句微调"
          tooltip="恢复本句的位置、旋转和缩放" isDisabled={disabled || !transform} onPress={reset} />
      </div>}
      more={<><div className="g2">{transformFields}</div>{help}</>}
    />
  );
  return (
    <Group title={title} extra={
      <Button variant="text" size="sm" isDisabled={disabled || !transform} onPress={reset}>清除本句微调</Button>
    }>
      <div className="g2 line-transform">{offsets}{transformFields}</div>
      {help}
    </Group>
  );
}
