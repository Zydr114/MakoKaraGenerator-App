import { useState } from 'react';
import type { OrchestrationProgram } from '../../protocol';
import { LAYOUT_PRESETS, layoutImpactText, layoutIsNoOp, lineRangeText, type LayoutPresetInfo } from '../model/orchestration';
import { Button } from '../ui/Button';
import { Checkbox, RadioGroup } from '../ui/choices';
import { FormDialog } from '../ui/FormDialog';
import type { LayoutPreviewState, LayoutScope, LayoutTarget } from './orchestration-store';

/** 卡片示意图按 160 × 90 绘制。 */
const SKETCH = {
  SingleCentered: [{ x: 45, y: 64 }],
  DoubleCentered: [
    { x: 45, y: 46 },
    { x: 45, y: 66 },
  ],
  TripleCentered: [
    { x: 45, y: 42 },
    { x: 45, y: 54 },
    { x: 45, y: 66 },
  ],
};

function sketch(preset: LayoutPresetInfo): { x: number; y: number; width?: number }[] {
  if (preset.preset !== 'KaraokeDouble') return SKETCH[preset.preset];
  // 用宽度占 30% 的短句展示两个视觉中心与靠边对齐的区别。
  return [
    { x: preset.smartAlignment ? 32 : 8, y: 58.2, width: 48 },
    { x: preset.smartAlignment ? 80 : 104, y: 73.5, width: 48 },
  ];
}

/** 任何范围扩大都要显式选择。预设与范围两者齐全才预演，套用时传回同一个回执。 */
export function QuickLayoutDialog(props: {
  target: LayoutTarget;
  program: OrchestrationProgram | undefined;
  preview: LayoutPreviewState | undefined;
  hasTimeline: boolean;
  stale: boolean;
  busy: boolean;
  onPreview: (preset: LayoutPresetInfo, scope: LayoutScope) => void;
  onApply: (preview: LayoutPreviewState) => void;
  onClose: () => void;
  onReselect: () => void;
}) {
  const { target, busy, stale } = props;
  const { branchName, lineCount, selectedIds, range } = target;
  const needsExtension = !!range && range.count > selectedIds.length;
  const [chosen, setChosen] = useState<LayoutPresetInfo>();
  const [scope, setScope] = useState<LayoutScope | null>(target.rangeWarning ? null : !selectedIds.length ? 'source' : needsExtension || !range ? null : 'range');
  const selected = scope === 'range' ? range : undefined;
  const preview = props.preview?.target === target && props.preview.preset === chosen && props.preview.scope === scope ? props.preview : undefined;
  const already = preview?.status === 'ready' && layoutIsNoOp(props.program, preview.preset, selected?.lineIds, preview.result);
  const canApply = !busy && !stale && !already && preview?.status === 'ready';
  const request = (preset: LayoutPresetInfo | undefined, next: LayoutScope | null) => {
    if (preset && next && !busy && !stale) props.onPreview(preset, next);
  };
  const choose = (preset: LayoutPresetInfo | undefined) => {
    setChosen(preset);
    request(preset, scope);
  };
  const sourceOption = { value: 'source' as const, label: `整个${branchName}（共 ${lineCount} 句）` };
  const rangeOption = range && {
    value: 'range' as const,
    label: needsExtension
      ? `扩展到第 ${range.first}–${range.last} 句，含中间 ${range.count - selectedIds.length} 句`
      : `选中的${lineRangeText(range)}${range.count > 1 ? `（${range.count} 句）` : ''}`,
  };

  const scopeNote = () => {
    if (stale) return '工程或选区已变化，原预演已失效。';
    if (target.rangeWarning && !scope) return target.rangeWarning;
    if (scope === 'source' && selectedIds.length && selectedIds.length < lineCount) {
      return `已选择整个${branchName}，包含未选中的 ${lineCount - selectedIds.length} 句。`;
    }
    if (needsExtension) {
      return selected ? `布局已扩展为连续的 ${selected.count} 句。歌词和外观仍保留原选的 ${selectedIds.length} 句。` : `已选 ${selectedIds.length} 句，布局需要连续段。`;
    }
    return undefined;
  };
  const note = scopeNote();
  const impact = () => {
    if (busy) return '正在套用布局…';
    if (stale) return '请重新打开快速布局，核对最新范围。';
    if (!scope) return '请选择要套用布局的范围，再查看影响。';
    if (!chosen) {
      if (range) return '选择一个预设，先看它会改动什么。';
      return props.hasTimeline
        ? '选择一个预设查看影响。只想改几句，可先在时间轴上选连续几句。'
        : '选择一个预设查看影响。添加音频后，可在时间轴上选连续几句。';
    }
    if (!preview || preview.status === 'loading') return '正在预演…';
    if (preview.status === 'error') return (
      <>
        {preview.error} <Button size="sm" variant="text" onPress={() => request(chosen, scope)}>重新预演</Button>
      </>
    );
    return layoutImpactText(preview.result, chosen, already, selected);
  };

  return (
    <FormDialog
      open
      headline={`快速布局 · ${branchName}`}
      submitText={selected ? `套用到${lineRangeText(selected)}` : scope === 'source' ? `套用到${branchName}（${lineCount} 句）` : '请先选择范围'}
      submitDisabled={!canApply}
      busy={busy}
      onSubmit={() => canApply && props.onApply(preview)}
      onClose={props.onClose}
      className="orch-dialog quick-layout"
      footerNote="套用后可撤销。"
    >
      {note && !busy && (
        <div className="layout-alert">
          <span role={stale ? 'alert' : 'status'}>{note}</span>
          <Button variant="text" size="sm" onPress={props.onReselect}>重新选择</Button>
        </div>
      )}
      <RadioGroup<LayoutScope>
        label="生效范围"
        orientation="horizontal"
        className="layout-scope"
        value={scope}
        disabled={busy || stale}
        options={!rangeOption ? [sourceOption] : needsExtension ? [rangeOption, sourceOption] : [sourceOption, rangeOption]}
        onChange={(next) => {
          setScope(next);
          request(chosen, next);
        }}
      />
      <RadioGroup<LayoutPresetInfo['preset']>
        label="布局预设"
        variant="card"
        orientation="horizontal"
        className="layout-presets"
        value={chosen?.preset ?? null}
        disabled={busy || stale}
        options={LAYOUT_PRESETS.map((preset) => ({
          value: preset.preset,
          label: preset.label,
          description: (
            <>
              <svg className="layout-sketch" viewBox="0 0 160 90" aria-hidden="true">
                <rect x="1" y="1" width="158" height="88" rx="6" className="layout-sketch-canvas" />
                {sketch(chosen?.preset === preset.preset ? chosen : preset).map((bar, i) => (
                  <rect key={i} x={bar.x} y={bar.y} width={bar.width ?? 70} height="6" rx="3" className="layout-sketch-bar" />
                ))}
              </svg>
              <span>{preset.slots} 个槽位{props.program?.recognizedLayoutPreset === preset.preset ? ' · 当前默认' : ''}</span>
            </>
          ),
        }))}
        onChange={(value) => choose(LAYOUT_PRESETS.find((p) => p.preset === value))}
      />
      {chosen?.preset === 'KaraokeDouble' && (
        <div className="layout-alignment">
          <Checkbox
            label="智能布局"
            checked={chosen.smartAlignment}
            disabled={busy || stale}
            onChange={(smartAlignment) => choose({ ...chosen, smartAlignment })}
          />
          <span className="faint">
            {chosen.smartAlignment ? '按行宽重算水平偏移，短句向中间收拢。' : '水平偏移归零，上句靠左，下句靠右。'}
            保留垂直偏移、旋转和缩放。
            {props.program?.paragraphs !== undefined && '新建双行时，唱完的歌词默认保留到同槽换句或段尾。'}
          </span>
        </div>
      )}
      <div className={`layout-impact${preview?.status === 'error' ? ' err' : ''}`} aria-live="polite">
        {impact()}
      </div>
    </FormDialog>
  );
}
