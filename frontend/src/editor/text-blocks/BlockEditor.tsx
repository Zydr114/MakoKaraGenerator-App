import { useEffect, useState, type KeyboardEvent } from 'react';
import type { SceneTextBlock, SongField, TextBlockEdit, TextBlockRow, TextBlockSpan } from '../../protocol';
import type { TemplateLibraryStore } from '../library/template-library-store';
import { Button, IconButton } from '../ui/Button';
import { Segmented, Switch } from '../ui/choices';
import { NumberField, Select, TextField } from '../ui/fields';
import { isImeKey } from '../ui/is-editing';
import { Group, Note } from '../workspace/panel';
import { BlockAppearance, type StyleTarget } from './BlockAppearance';
import { BlockPreview } from './BlockPreview';
import { captionOutput, rowContent, timingHint, type PlainTemplate, type TimingDefaults } from './draft';
import { TextEditHistory, type InlineSelection, type TextEditHistories } from './edit-history';
import { InlineTextEditor } from './InlineTextEditor';
import { gapBounds } from './inline-edit';
import { LayoutTiming } from './LayoutTiming';
import { resolveStyle, SYSTEM_STYLE } from './styles';

interface Props {
  block: TextBlockEdit;
  template: PlainTemplate | undefined;
  fields: SongField[];
  library: TemplateLibraryStore;
  canvasHeight: number;
  parentSize: { width: number; height: number };
  histories: TextEditHistories;
  onChangeFields: (fields: SongField[]) => void;
  timingDefaults: TimingDefaults;
  stacked: boolean;
  previewUsesAudio: boolean;
  onChange: (block: TextBlockEdit) => void;
  onDiscard: (() => void) | undefined;
}

export function BlockEditor(props: Props) {
  const { block, fields, library, canvasHeight, parentSize, histories, timingDefaults, previewUsesAudio, stacked, onChange, onDiscard } = props;
  const { textBlock } = block;
  const { rows } = textBlock;
  const [history] = useState(() => histories.get(block.id) ?? new TextEditHistory());
  useEffect(() => { histories.set(block.id, history); }, [histories, block.id, history]);
  const [selection, setSelection] = useState(history.selection);
  const [tab, setTab] = useState<'layout' | 'appearance'>('appearance');
  const select = (next: InlineSelection) => {
    history.select(next);
    setSelection(next);
    setTab('appearance');
  };
  const change = (next: TextBlockEdit, nextSelection = selection, group?: string) => {
    history.record(block, nextSelection, group);
    setSelection(nextSelection);
    onChange(next);
  };
  const restore = (direction: 'undo' | 'redo') => {
    const previous = history.restore(direction, block, fields);
    if (!previous) return;
    setSelection(history.selection);
    onChange(previous);
  };
  const keyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.defaultPrevented || isImeKey(event.nativeEvent) || !(event.ctrlKey || event.metaKey) || event.altKey) return;
    // 数值、色值及歌曲信息等单独输入控件仍使用原生撤销。
    if (event.target instanceof HTMLInputElement || !event.currentTarget.contains(event.target as Node)) return;
    const key = event.key.toLowerCase();
    if (key !== 'z' && key !== 'y') return;
    event.preventDefault();
    event.stopPropagation();
    restore(key === 'y' || event.shiftKey ? 'redo' : 'undo');
  };
  const set = (patch: Partial<SceneTextBlock>) => change({ ...block, textBlock: { ...textBlock, ...patch } });
  const index = rows.findIndex(row => row.id === selection.rowId);
  const row = rows[index];
  const bounds = selection.gap && gapBounds(selection.gap);
  const marked = bounds ? bounds.to - bounds.from : 0;
  const part = bounds && marked === 1 ? bounds.from : row?.spans.findIndex(span => span.id === selection.spanId) ?? -1;
  const span = row?.spans[part];
  const patchRow = (patch: Partial<TextBlockRow>) => set({ rows: rows.with(index, { ...row!, ...patch }) });
  const replace = (next: TextBlockSpan) => patchRow({ spans: row!.spans.with(part, next) });
  const base = resolveStyle(SYSTEM_STYLE, textBlock.style);
  const field = fields.find(item => item.id === span?.fieldId);
  const unlink = () => {
    if (!row || !span || !field) return;
    const spans = row.spans.with(part, { id: span.id, text: field.value, style: span.style });
    // 角标可能只填了歌名。解除唯一有值的引用时，不能让剩余的空引用隐藏这行。
    const values = new Map(fields.map(item => [item.id, item.value]));
    const hidden = field.value.trim() && !rowContent({ ...row, spans }, values).visible;
    patchRow({ spans, hideWhenEmpty: hidden ? false : row.hideWhenEmpty });
  };
  const rowLabel = '第 ' + (index + 1) + ' 行';
  const target: StyleTarget = row && span
    ? { label: '当前文字', hint: (field?.name || span.text?.trim() || '空白').slice(0, 20),
      parent: resolveStyle(base, row.style), style: span.style, onChange: style => replace({ ...span, style }) }
    : row ? { label: rowLabel, parent: base, style: row.style, onChange: style => patchRow({ style }) }
    : { label: '整份字幕', parent: SYSTEM_STYLE, style: textBlock.style, onChange: style => set({ style }) };
  const { range, warning } = timingHint(textBlock.timing, timingDefaults);

  return <>
    <section className="tb-content tb-edit" onKeyDown={keyDown}>
      <div className="tb-line">
        <TextField label="字幕名称" labelPlacement="inside" value={block.name}
          onChange={name => change({ ...block, name }, selection, 'name')} />
        <Switch label="显示" checked={textBlock.enabled} onChange={enabled => set({ enabled })} />
        {onDiscard && <IconButton size="sm" icon="delete" label="移除新建字幕" onPress={onDiscard} />}
      </div>
      <div className="tb-line">
        <h3>文字内容</h3>
        <div className="tb-actions">
          <Button variant="text" size="sm" onPress={() => select({})}>整份字幕外观</Button>
          <IconButton icon="undo" size="sm" label="撤销字幕编辑" isDisabled={!history.can('undo', fields)} onPress={() => restore('undo')} />
          <IconButton icon="redo" size="sm" label="重做字幕编辑" isDisabled={!history.can('redo', fields)} onPress={() => restore('redo')} />
        </div>
      </div>
      <InlineTextEditor block={textBlock} fields={fields} selection={selection} onSelect={select} titleId={props.template?.titleId}
        onChange={(rows, next, group) => change({ ...block, textBlock: { ...textBlock, rows } }, next, group)} />
      <div aria-live="polite">
        <Note>{marked ? '已选中 ' + marked + ' 块。输入可替换，退格或 Delete 删除，Esc 取消选择。'
          : bounds ? '在此输入会新建一块，沿用本行外观。退格或 Delete 先选中相邻块。'
          : '点文字改外观，点行号改整行。在块间输入可新建一块，选字后可独立成块。'}</Note>
      </div>
      <div className="tb-line">
        <h3>排版预览</h3>
        <Button variant="text" size="sm" icon="tune" onPress={() => setTab('layout')}>{range || '位置与时间'}</Button>
      </div>
      <BlockPreview block={captionOutput(block, props.template).textBlock} fields={fields} canvasHeight={canvasHeight} />
      {warning && tab !== 'layout' && <Note error>{warning}</Note>}
    </section>
    <aside className="tb-inspector" onKeyDown={keyDown}>
      <Segmented size="sm" stretch label="编辑选项" value={tab} onChange={setTab}
        options={[{ value: 'appearance', label: '文字外观' }, { value: 'layout', label: '排版与时间' }]} />
      <div className="tb-options" key={tab === 'layout' ? tab : JSON.stringify([row?.id, span?.id])}>
        {tab === 'layout' ? <LayoutTiming block={block} onChange={change} stacked={stacked} canvasWidth={parentSize.width}
          canvasHeight={parentSize.height} timingDefaults={timingDefaults} previewUsesAudio={previewUsesAudio} />
          : marked > 1 ? <Group title={'已选中 ' + marked + ' 块'}>
            <Note>可以复制、剪切或输入文字替换选区。要调整外观，请点选一块文字或行号。</Note>
          </Group> : <>
            {row && !span && <Group title="行设置">
              <div className="tb-line">
                <NumberField label="行后加距" suffix="px" min={0} max={65536} size="sm" labelPlacement="inside"
                  value={row.spaceAfterPx} onCommit={spaceAfterPx => patchRow({ spaceAfterPx })} />
                {row.spans.some(p => p.fieldId != null) && <Switch label="信息为空时隐藏" checked={row.hideWhenEmpty}
                  onChange={hideWhenEmpty => patchRow({ hideWhenEmpty })} />}
              </div>
            </Group>}
            {span && field && <Group title="歌曲信息" extra={
              <Button variant="text" size="sm" onPress={unlink}>
                转为普通文字
              </Button>}>
              <div className="tb-line">
                <Select label="引用" labelPlacement="inside" size="sm" icon="link" value={field.id}
                  options={fields.map(item => ({ label: item.name || '未命名字段', value: item.id }))}
                  onChange={fieldId => replace({ ...span, fieldId })} />
                <TextField label={field.name || '共享内容'} labelPlacement="inside" size="sm" value={field.value}
                  onChange={value => props.onChangeFields(fields.map(item => item === field ? { ...item, value } : item))} />
              </div>
              <Note>修改会同步到所有引用此信息的字幕。只改这里时，请先转为普通文字。</Note>
            </Group>}
            <BlockAppearance target={target} library={library} />
          </>}
      </div>
    </aside>
  </>;
}
