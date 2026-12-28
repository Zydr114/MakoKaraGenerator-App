import { micros, type TextBlockEdit, type TextBlockTimeMode, type TextBlockTiming } from '../../protocol';
import { AlignmentGrid } from '../orchestration/AlignmentGrid';
import { StackFields } from '../orchestration/StackSection';
import { NumberField, Select } from '../ui/fields';
import { Group, Note } from '../workspace/panel';
import { timingHint, type TimingDefaults } from './draft';
import { FRACTION, textFrame } from './placement';
import '../theme/text-placement.css';

interface Props {
  block: TextBlockEdit;
  canvasWidth: number;
  canvasHeight: number;
  timingDefaults: TimingDefaults;
  stacked: boolean;
  previewUsesAudio: boolean;
  onChange: (block: TextBlockEdit) => void;
}

const MODES: { value: TextBlockTimeMode; label: string }[] = [
  { value: 'BeforeFirstVisible', label: '首句出现前' }, { value: 'BeforeFirstSung', label: '首句起唱前' },
  { value: 'FullDuration', label: '全片' }, { value: 'AfterLastSung', label: '末句唱完后' },
  { value: 'Custom', label: '自定义区间' },
];

function Position({ block, canvasWidth, canvasHeight, onChange }: Props) {
  const frame = textFrame(block, canvasWidth, canvasHeight);
  const { width, height, cx, cy, horizontal, vertical } = frame;
  const { layout, rows } = block.textBlock;
  const title = block.parentId ? '组内位置' : '画面位置';
  const active = !!horizontal && !!vertical;
  // 短线只表示对齐方向。文字内容和样式另由 BlockPreview 展示。
  const lines = Math.max(1, Math.min(3, rows.length));
  const thickness = Math.min(canvasHeight * .045, height / (2 * lines + 1));
  const top = (height - (2 * lines - 1) * thickness) * FRACTION[layout.mainAlign];
  return <Group title={title} hint={active ? undefined : '自定义'}>
    <div className="tb-position">
      <AlignmentGrid label={title} horizontal={horizontal ?? 'Center'} vertical={vertical ?? 'Center'}
        active={active} disabled={false} onChange={(x, y) => {
          if (x !== horizontal || y !== vertical || x !== layout.crossAlign || y !== layout.mainAlign) {
            onChange(frame.snap(x, y));
          }
        }} />
      <svg aria-hidden="true" viewBox={`0 0 ${canvasWidth} ${canvasHeight}`} width={88 * canvasWidth / canvasHeight}>
        <g transform={`translate(${cx} ${cy}) rotate(${block.placement.rotationDegrees}) translate(${-width / 2} ${-height / 2})`}>
          <rect className="tb-position-frame" width={width} height={height} />
          {Array.from({ length: lines }, (_, i) => {
            const length = width * (i ? .3 : .45);
            return <rect key={i} x={(width - length) * FRACTION[layout.crossAlign]} y={top + i * thickness * 2}
              width={length} height={thickness} />;
          })}
        </g>
      </svg>
    </div>
  </Group>;
}

export function LayoutTiming(props: Props) {
  const { block, timingDefaults, previewUsesAudio, stacked, onChange } = props;
  const { textBlock } = block;
  const { timing, layout } = textBlock;
  const hint = timingHint(timing, timingDefaults);
  const patch = (next: Partial<TextBlockTiming>) =>
    onChange({ ...block, textBlock: { ...textBlock, timing: { ...timing, ...next } } });
  const timeField = (key: Exclude<keyof TextBlockTiming, 'mode'>, label: string, min?: number) =>
    <NumberField label={label} labelPlacement="inside" size="sm" suffix="秒" {...(min === undefined ? {} : { min })}
      check={value => Number.isSafeInteger(Math.round(value * 1e6)) ? undefined : '超出可用时间范围。'}
      value={Number(timing[key]) / 1e6} onCommit={seconds => patch({ [key]: micros(Math.round(seconds * 1e6)) })} />;
  return <>
    {!stacked && <Position {...props} />}
    <Group title="框内排版">
      {stacked && <Note>位置由上级堆叠容器控制。</Note>}
      <StackFields rows layout={layout} disabled={false} onChange={next => onChange({ ...block, textBlock: { ...textBlock, layout: next } })} />
    </Group>
    <Group title="显示时间" hint={hint.range}>
      <Select label="显示模式" size="sm" labelPlacement="none" options={MODES} value={timing.mode} onChange={mode => patch({ mode })} />
      {timing.mode === 'Custom' && <div className="g2">
        {timeField('startUs', '开始', 0)}{timeField('endUs', '结束', 0)}
      </div>}
      <div className="g2">{timeField('startOffsetUs', '起点偏移')}{timeField('endOffsetUs', '终点偏移')}</div>
      <Note>负值提前，正值推迟。{previewUsesAudio && '尚未设置输出时长，字幕暂按音频时长预览。'}</Note>
      {hint.warning && <Note error>{hint.warning}</Note>}
    </Group>
  </>;
}
