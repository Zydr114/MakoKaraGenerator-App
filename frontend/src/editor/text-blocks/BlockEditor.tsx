import { useState } from 'react';
import {
  micros, type SceneTextBlock, type SongField, type TextBlockEdit, type TextBlockRow, type TextBlockSpan,
  type TextBlockTiming, type TextBlockTimeMode,
} from '../../protocol';
import type { TemplateLibraryStore } from '../library/template-library-store';
import { StackFields } from '../orchestration/StackSection';
import { Button, IconButton } from '../ui/Button';
import { Segmented, Switch } from '../ui/choices';
import { NumberField, Select, TextField } from '../ui/fields';
import { Icon } from '../ui/Icon';
import { Group, Note } from '../workspace/panel';
import { BlockAppearance, type StyleTarget } from './BlockAppearance';
import { BlockPreview } from './BlockPreview';
import { createRow, fieldSpan, rowContent, textSpan, timingHint, type TimingDefaults } from './draft';
import { resolveStyle, SYSTEM_STYLE } from './styles';
import type { TextEditHistories } from './edit-history';

interface Props {
  block: TextBlockEdit;
  fields: SongField[];
  library: TemplateLibraryStore;
  canvasHeight: number;
  canvasWidth?: number;
  histories?: TextEditHistories;
  onChangeFields?: (fields: SongField[]) => void;
  timingDefaults: TimingDefaults;
  stacked: boolean;
  previewUsesAudio: boolean;
  onChange: (block: TextBlockEdit) => void;
  onDiscard: (() => void) | undefined;
}

const MODES: { value: TextBlockTimeMode; label: string }[] = [
  { value: 'BeforeFirstVisible', label: '首句出现前' }, { value: 'BeforeFirstSung', label: '首句起唱前' },
  { value: 'FullDuration', label: '全片' }, { value: 'AfterLastSung', label: '末句唱完后' },
  { value: 'Custom', label: '自定义区间' },
];

function move<T>(list: T[], from: number, to: number) {
  const next = list.slice();
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
}

export function BlockEditor({ block, fields, library, canvasHeight, timingDefaults, previewUsesAudio, stacked, onChange, onDiscard }: Props) {
  const { textBlock } = block;
  const { rows } = textBlock;
  const [expanded, expand] = useState(rows[0]?.id);
  const [selection, setSelection] = useState<{ rowId?: string; spanId?: string | undefined }>({});
  const [tab, setTab] = useState<'layout' | 'appearance'>('layout');
  const set = (patch: Partial<SceneTextBlock>) => onChange({ ...block, textBlock: { ...textBlock, ...patch } });
  const patchRow = (index: number, patch: Partial<TextBlockRow>) => set({ rows: rows.with(index, { ...rows[index]!, ...patch }) });
  const newRow = () => {
    const created = createRow();
    set({ rows: [...rows, created] });
    expand(created.id);
  };
  const values = new Map(fields.map(field => [field.id, field.value]));
  const selectedIndex = rows.findIndex(row => row.id === selection.rowId);
  const selected = rows[selectedIndex];
  const spanIndex = selected?.spans.findIndex(span => span.id === selection.spanId) ?? -1;
  const span = selected?.spans[spanIndex];
  const base = resolveStyle(SYSTEM_STYLE, textBlock.style);
  const rowLabel = '第 ' + (selectedIndex + 1) + ' 行';
  const target: StyleTarget = selected && span
    ? { label: rowLabel + ' · 片段 ' + (spanIndex + 1), parent: resolveStyle(base, selected.style), style: span.style,
      onChange: style => patchRow(selectedIndex, { spans: selected.spans.with(spanIndex, { ...span, style }) }) }
    : selected
    ? { label: rowLabel, parent: base, style: selected.style, onChange: style => patchRow(selectedIndex, { style }) }
    : { label: '整块', parent: SYSTEM_STYLE, style: textBlock.style, onChange: style => set({ style }) };
  const key = [selected?.id, span?.id].join('/');
  const edit = (row?: TextBlockRow, spanId?: string) => {
    setSelection(row ? { rowId: row.id, spanId } : {});
    if (row) expand(row.id);
    setTab('appearance');
  };
  return <>
    <section className="tb-content">
      <div className="tb-line">
        <TextField label="文本块名称" labelPlacement="inside" value={block.name} onChange={name => onChange({ ...block, name })} />
        <Switch label="显示" checked={textBlock.enabled} onChange={enabled => set({ enabled })} />
        {onDiscard && <IconButton size="sm" icon="delete" label="移除新建文本块" onPress={onDiscard} />}
      </div>
      <div className="tb-line">
        <h3>内容 <small>{rows.length} 行</small></h3>
        <Button variant="text" size="sm" icon="palette" onPress={() => edit()}>整块外观</Button>
      </div>
      <div className="tb-rows">
        {rows.map((row, index) => {
          const open = expanded === row.id;
          const { visible, spans } = rowContent(row, values);
          const label = '第 ' + (index + 1) + ' 行';
          return <section className="tb-row" key={row.id} data-open={open}
            onDragOver={event => { if (event.dataTransfer.types.includes('application/x-mako-text-row')) event.preventDefault(); }}
            onDrop={event => {
              const from = rows.findIndex(item => item.id === event.dataTransfer.getData('application/x-mako-text-row'));
              if (from >= 0 && from !== index) set({ rows: move(rows, from, index) });
              event.preventDefault();
            }}>
            <div className="tb-row-head">
              <span className="tb-drag" draggable title="拖动调整行序" onDragStart={event => {
                event.dataTransfer.setData('application/x-mako-text-row', row.id);
                event.dataTransfer.effectAllowed = 'move';
              }}><Icon name="drag_indicator" />{index + 1}</span>
              <button type="button" aria-label={'编辑' + label} aria-expanded={open} onClick={() => expand(open ? undefined : row.id)}>
                <span>{visible ? spans.map(span => span.text).join('') : row.spans.map(span => span.fieldId
                  ? '〔' + fields.find(field => field.id === span.fieldId)?.name + '〕' : span.text).join('') || '空白行'}</span>
                {!visible && <Icon name="visibility_off" label="空行已隐藏" />}
              </button>
              <IconButton icon="palette" size="sm" label={label + '外观'} selected={tab === 'appearance' && selected === row && !span}
                onSelectedChange={() => edit(row)} />
              <IconButton icon="arrow_upward" size="sm" label={'上移' + label} isDisabled={index === 0} onPress={() => set({ rows: move(rows, index, index - 1) })} />
              <IconButton icon="arrow_downward" size="sm" label={'下移' + label} isDisabled={index === rows.length - 1} onPress={() => set({ rows: move(rows, index, index + 1) })} />
              <IconButton icon="delete" size="sm" label={'删除' + label} onPress={() => set({ rows: rows.filter(item => item !== row) })} />
            </div>
            {open && <RowEditor row={row} fields={fields} onChange={patch => patchRow(index, patch)}
              selectedSpanId={tab === 'appearance' && row === selected ? span?.id : undefined} edit={id => edit(row, id)} />}
          </section>;
        })}
      </div>
      <Button icon="add" variant="tonal" size="sm" isDisabled={rows.length >= 256} onPress={newRow}>添加一行</Button>
      <Note>点行名编辑文字。调色板可分别设置整块、整行或单个片段的外观。</Note>
    </section>
    <aside className="tb-inspector">
      <BlockPreview block={textBlock} fields={fields} canvasHeight={canvasHeight} />
      <Segmented size="sm" stretch label="编辑选项" value={tab} onChange={setTab}
        options={[{ value: 'layout', label: '排版与时间' }, { value: 'appearance', label: '文字外观' }]} />
      <div className="tb-options" key={tab === 'layout' ? tab : key}>
        {tab === 'layout'
          ? <LayoutTiming block={block} onChange={onChange} stacked={stacked} timingDefaults={timingDefaults} previewUsesAudio={previewUsesAudio} />
          : <BlockAppearance target={target} library={library} />}
      </div>
    </aside>
  </>;
}

function RowEditor({ row, fields, selectedSpanId, onChange, edit }: {
  row: TextBlockRow; fields: SongField[]; selectedSpanId: string | undefined;
  onChange: (patch: Partial<TextBlockRow>) => void; edit: (id: string) => void;
}) {
  const { spans } = row;
  const options = fields.map(field => ({ label: field.name || '未命名字段', value: field.id, description: field.value.slice(0, 64) }));
  const update = (index: number, patch: Partial<TextBlockSpan>) => onChange({ spans: spans.with(index, { ...spans[index]!, ...patch }) });
  return <div className="tb-row-edit">
    {spans.map((part, index) => {
      const label = '片段 ' + (index + 1);
      return <div key={part.id} className="tb-span">
        {part.fieldId != null
          ? <Select label={label + '字段'} className="tb-linked" labelPlacement="none" size="sm" icon="link"
            value={part.fieldId} options={options} onChange={fieldId => update(index, { fieldId })} />
          : <TextField label={label + '文字'} labelPlacement="none" size="sm" value={part.text ?? ''}
            placeholder="输入文字" onChange={text => update(index, { text })} />}
        <IconButton size="sm" label={label + '外观'} icon="palette" selected={selectedSpanId === part.id} onSelectedChange={() => edit(part.id)} />
        <IconButton size="sm" label={'前移' + label} icon="chevron_left" isDisabled={!index} onPress={() => onChange({ spans: move(spans, index, index - 1) })} />
        <IconButton size="sm" label={'后移' + label} icon="chevron_right" isDisabled={index === spans.length - 1} onPress={() => onChange({ spans: move(spans, index, index + 1) })} />
        <IconButton size="sm" label={'删除' + label} icon="delete" onPress={() => onChange({ spans: spans.filter(span => span !== part) })} />
      </div>;
    })}
    <div className="tb-line">
      <Select label="插入字段" labelPlacement="none" size="sm" value="" options={[{ label: '插入字段…', value: '' }, ...options]}
        disabled={spans.length >= 128} onChange={fieldId => onChange({ spans: [...spans, fieldSpan(fieldId)] })} />
      <Button variant="text" size="sm" icon="add" isDisabled={spans.length >= 128} onPress={() => onChange({ spans: [...spans, textSpan()] })}>添加文字</Button>
    </div>
    <div className="tb-line">
      <NumberField label="行后加距" suffix="px" min={0} max={65536} size="sm" labelPlacement="inside"
        value={row.spaceAfterPx} onCommit={spaceAfterPx => onChange({ spaceAfterPx })} />
      <Switch label="字段为空时隐藏" checked={row.hideWhenEmpty} disabled={!spans.some(span => span.fieldId)}
        onChange={hideWhenEmpty => onChange({ hideWhenEmpty })} />
    </div>
  </div>;
}

const POSITIONS = [
  { label: '正中', value: 'Center', x: .5, y: .5, mainAlign: 'Center', crossAlign: 'Center' },
  { label: '左上角', value: 'TopLeft', x: .04, y: .04, mainAlign: 'Start', crossAlign: 'Start' },
  { label: '顶部居中', value: 'TopCenter', x: .5, y: .04, mainAlign: 'Start', crossAlign: 'Center' },
  { label: '右下角', value: 'BottomRight', x: .96, y: .96, mainAlign: 'End', crossAlign: 'End' },
] as const;

function LayoutTiming({ block, timingDefaults, previewUsesAudio, stacked, onChange }: Pick<Props, 'block' | 'timingDefaults' | 'previewUsesAudio' | 'stacked' | 'onChange'>) {
  const { textBlock, placement } = block;
  const { timing, layout } = textBlock;
  const hint = timingHint(timing, timingDefaults);
  const patch = (next: Partial<TextBlockTiming>) => onChange({ ...block, textBlock: { ...textBlock, timing: { ...timing, ...next } } });
  const position = POSITIONS.find(item => item.value === placement.anchor && placement.x === item.x && placement.y === item.y);
  const timeField = (key: Exclude<keyof TextBlockTiming, 'mode'>, label: string, min?: number) =>
    <NumberField label={label} labelPlacement="inside" size="sm" suffix="秒" {...(min === undefined ? {} : { min })}
      check={value => Number.isSafeInteger(Math.round(value * 1e6)) ? undefined : '超出可用时间范围。'}
      value={Number(timing[key]) / 1e6} onCommit={seconds => patch({ [key]: micros(Math.round(seconds * 1e6)) })} />;
  return <>
    <Group title="显示时间" hint={hint.range}>
      <Select label="显示模式" size="sm" labelPlacement="none" options={MODES} value={timing.mode} onChange={mode => patch({ mode })} />
      {timing.mode === 'Custom' && <div className="g2">
        {timeField('startUs', '开始', 0)}{timeField('endUs', '结束', 0)}
      </div>}
      <div className="g2">{timeField('startOffsetUs', '起点偏移')}{timeField('endOffsetUs', '终点偏移')}</div>
      <Note>负值提前，正值推迟。{previewUsesAudio && '尚未设置输出时长，字幕暂按音频时长预览。'}</Note>
      {hint.warning && <Note error>{hint.warning}</Note>}
    </Group>
    <Group title="块内排版">
      <StackFields rows layout={layout} disabled={false} onChange={next => onChange({ ...block, textBlock: { ...textBlock, layout: next } })} />
      {stacked ? <Note>位置由上级堆叠容器控制。</Note> :
        <Select label="整块位置" labelPlacement="inside" options={[{ label: '画布自定', value: '', disabled: true }, ...POSITIONS]}
          value={position?.value ?? ''} onChange={anchor => {
            const { x, y } = POSITIONS.find(item => item.value === anchor)!;
            onChange({ ...block, placement: { ...placement, x, y, anchor } });
          }} />}
      {!stacked && position && (position.mainAlign !== layout.mainAlign || position.crossAlign !== layout.crossAlign) &&
        <Button size="sm" variant="tonal" onPress={() => onChange({ ...block, textBlock: { ...textBlock, layout: {
          ...layout, mainAlign: position.mainAlign, crossAlign: position.crossAlign,
        } } })}>将文字也对齐到{position.label}</Button>}
      <Note>水平和垂直对齐控制框内文字。整块位置移动参考框，也可在画布上调整。</Note>
    </Group>
  </>;
}
