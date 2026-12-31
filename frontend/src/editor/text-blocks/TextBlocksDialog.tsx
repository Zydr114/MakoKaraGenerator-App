import { useState } from 'react';
import type { OrchestrationNode, SongField, TextBlockEdit, TextBlockPresetStyles } from '../../protocol';
import { referenceSize } from '../model/orchestration';
import { errorText, type EditorSession } from '../session/editor-session';
import { Button, IconButton } from '../ui/Button';
import { Checkbox } from '../ui/choices';
import { Dialog } from '../ui/Dialog';
import { confirmAction } from '../ui/dialogs';
import { TextField } from '../ui/fields';
import { Icon } from '../ui/Icon';
import { Note } from '../workspace/panel';
import { BlockEditor } from './BlockEditor';
import { BlockPreview } from './BlockPreview';
import {
  BUILTIN_FIELDS, captionOutput, createBlock, createPlainBlock, draftBlocks, draftFields, fieldsForSave, hasCaptionContent,
  PLAIN_NAMES, PLAIN_PRESETS, plainTemplate, PRESET_NAMES, timingHint, validateDraft, type BlockPreset, type TimingDefaults,
} from './draft';
import type { TextEditHistories } from './edit-history';
import '../theme/text-blocks.css';

interface Props {
  session: EditorSession;
  presetStyles: TextBlockPresetStyles;
  nodes: readonly OrchestrationNode[];
  songFields: readonly SongField[];
  timingDefaults?: TimingDefaults;
  initialNodeId?: string | undefined;
  initialPreset?: BlockPreset | undefined;
  initialParentId?: string | undefined;
  onClose: () => void;
  onSave: (fields: SongField[], blocks: TextBlockEdit[], selectedId?: string) => Promise<boolean>;
}

const BATCH = ['intro', 'corner', 'credits'] as const;
type BatchPreset = typeof BATCH[number];
const WHEN = { intro: '首句出现前', corner: '全片', credits: '末句唱完后' };

function inheritedStyle(block: TextBlockEdit, scene: ReadonlyMap<string, OrchestrationNode>, presets: TextBlockPresetStyles) {
  if (!block.initialPreset) return scene.get(block.id)?.textBlockBaseStyle;
  const parent = block.parentId ? scene.get(block.parentId) : undefined;
  return parent?.newTextBlockPresetStyles?.[block.initialPreset] ?? presets[block.initialPreset];
}

export function TextBlocksDialog({ session, presetStyles, nodes, songFields, timingDefaults, initialNodeId, initialPreset, initialParentId, onSave, onClose }: Props) {
  const [original] = useState(() => {
    const blocks = draftBlocks(nodes);
    const { settings } = session.state;
    return {
      songFields, fields: draftFields(songFields), blocks, revision: session.latestRevision,
      byId: new Map(blocks.map(block => [block.id, block])),
      scene: { byId: new Map(nodes.map(node => [node.id, node])) },
      width: settings?.canvasWidth ?? 1920, height: settings?.canvasHeight ?? 1080,
      previewUsesAudio: settings?.outputDurationUs == null && Number(settings?.audioDurationUs) > 0,
    };
  });
  const [first] = useState(() => !initialNodeId && initialPreset ? createPlainBlock(initialPreset, original.height, initialParentId) : undefined);
  const [templates, setTemplates] = useState(() => new Map(first && initialPreset
    ? [[first.id, plainTemplate(initialPreset, first)]] : []));
  const [histories] = useState<TextEditHistories>(() => new Map());
  const [fields, setFields] = useState(original.fields);
  const [blocks, setBlocks] = useState(() => first ? [...original.blocks, first] : original.blocks);
  const [selectedId, select] = useState(initialNodeId ?? first?.id);
  const [pending, setPending] = useState<Partial<Record<BatchPreset, TextBlockEdit>>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const selected = blocks.find(block => block.id === selectedId);
  const inherited = selected && inheritedStyle(selected, original.scene.byId, presetStyles);
  const changed = blocks.filter(block => original.byId.get(block.id) !== block);
  const empty = changed.find(block => !original.byId.has(block.id) && !hasCaptionContent(block, templates.get(block.id)));
  const emptyHint = empty && (empty === selected ? '请先输入文字，或移除空白字幕。' : '请为「' + empty.name + '」输入文字，或移除空白字幕。');
  const additions = BATCH.flatMap(preset => pending[preset] ?? []);
  const generating = additions.length > 0;
  const dirty = fields !== original.fields || changed.length > 0 || generating;
  const drafts = generating ? [...blocks, ...additions] : blocks;
  const savedFields = fieldsForSave(original.songFields, fields, drafts);
  const { error: problem, warning } = validateDraft(savedFields, drafts);
  const blockingHint = problem || error || emptyHint;
  const canSave = dirty && !problem && !empty && !session.state.summary.isReadOnly;
  const add = (created: TextBlockEdit[]) => {
    setBlocks([...blocks, ...created]);
    select(created[0]!.id);
  };
  const addPlain = (preset: BlockPreset) => {
    const block = createPlainBlock(preset, original.height, initialParentId);
    setTemplates(new Map(templates).set(block.id, plainTemplate(preset, block)));
    add([block]);
  };
  const togglePreset = (preset: BatchPreset, checked: boolean) => {
    const next = { ...pending };
    if (checked) next[preset] = createBlock(preset, original.height);
    else delete next[preset];
    setPending(next);
  };
  const close = async () => {
    if (busy) return;
    const untouched = fields === original.fields && !generating && changed.every(block => block === first);
    if (untouched || await confirmAction({ headline: '放弃未保存的更改？', description: '歌曲信息和字幕的修改还没有写入工程。', confirmText: '放弃更改', danger: true })) onClose();
  };
  const submit = async () => {
    if (busy || !canSave) return;
    if (original.revision !== session.latestRevision) {
      setError('工程已在别处更改。请关闭编辑器并重新打开。');
      return;
    }
    const edits = [...changed.map(block => captionOutput(block, templates.get(block.id))), ...additions];
    setBusy(true);
    setError('');
    try {
      if (await onSave(savedFields, edits, selected?.id ?? additions[0]?.id ?? changed[0]?.id)) onClose();
      else setError(session.state.notice?.message ?? '保存失败，请检查内容后重试。');
    } catch (reason) { setError(errorText(reason)); }
    finally { setBusy(false); }
  };
  return (
    <Dialog open title="歌曲信息与字幕" className="text-blocks-dialog" onClose={() => void close()} dismissable={!busy}
      headerExtra={<IconButton label="关闭歌曲信息与字幕" icon="close" isDisabled={busy} onPress={() => void close()} />}
      actions={<>
        <span className="dnote" role={problem || error ? 'alert' : !emptyHint && warning ? 'status' : undefined}>
          {blockingHint || warning || (generating ? '将生成' + additions.map(block => '「' + block.name + '」').join('、') : '所有修改将一起保存。')}
        </span>
        <Button variant="text" isDisabled={busy} onPress={() => void close()}>取消</Button>
        <Button variant="filled" isDisabled={!canSave} isPending={busy}
          onPress={() => void submit()}>{generating ? '生成并保存' : '保存更改'}</Button>
      </>}>
      <div className="tb-workspace" inert={busy}>
        <nav className="tb-nav" aria-label="歌曲信息与字幕">
          <button type="button" aria-current={!selected} onClick={() => select(undefined)}>
            <Icon name="music_note" /><span>歌曲信息</span>
          </button>
          <h3>字幕 <small>{blocks.length}</small></h3>
          {blocks.map(block => {
            const warning = timingHint(block.textBlock.timing, timingDefaults).warning;
            return <button type="button" key={block.id} aria-current={selected?.id === block.id} title={warning ?? block.name}
              onClick={() => select(block.id)}>
              <Icon name={!block.textBlock.enabled ? 'visibility_off' : warning ? 'warning' : 'text_fields'} />
              <span>{block.name || '未命名'}</span>
            </button>;
          })}
          <div className="tb-new">
            {PLAIN_PRESETS.map(preset =>
              <button type="button" key={preset} aria-label={'添加' + PLAIN_NAMES[preset]}
                onClick={() => addPlain(preset)}>
                <Icon name="add" /><span>{PLAIN_NAMES[preset]}</span>
              </button>)}
          </div>
        </nav>
        {selected && !inherited ? <Note error>未能读取字幕的继承样式，请重新载入工程。</Note>
        : selected && inherited ? <BlockEditor key={selected.id} block={selected} fields={fields} inherited={inherited}
          template={templates.get(selected.id)}
          histories={histories} onChangeFields={setFields} parentSize={referenceSize(original.scene, selected.parentId, original)}
          canvasHeight={original.height} timingDefaults={timingDefaults} previewUsesAudio={original.previewUsesAudio}
          stacked={!!selected.parentId && !!original.scene.byId.get(selected.parentId)?.layout?.stack}
          onChange={next => setBlocks(blocks.map(block => block.id === next.id ? next : block))}
          onDiscard={original.byId.has(selected.id) ? undefined : () => {
            histories.delete(selected.id);
            const next = new Map(templates);
            next.delete(selected.id);
            setTemplates(next);
            setBlocks(blocks.filter(block => block.id !== selected.id));
            select(undefined);
          }} />
        : <>
          <SongFields fields={fields} blocks={drafts} full={savedFields.length >= 256} onChange={setFields} />
          <aside className="tb-generation">
            <h3>批量生成</h3>
            <p>勾选要生成的字幕。修改歌曲信息后，引用它的文字会一起更新。</p>
            {BATCH.map(preset =>
              <Preset style={presetStyles[preset]} key={preset} preset={preset} fields={fields} preview={pending[preset]} timingDefaults={timingDefaults}
                canvasHeight={original.height} onChange={checked => togglePreset(preset, checked)} />)}
            {original.previewUsesAudio && <Note>尚未设置输出时长，字幕暂按音频时长预览。</Note>}
            <Button size="sm" variant="tonal" icon="tune" isDisabled={!generating}
              onPress={() => { add(additions); setPending({}); }}>先调整排版</Button>
          </aside>
        </>}
      </div>
    </Dialog>
  );
}

function Preset({ preset, style, fields, preview, timingDefaults, canvasHeight, onChange }: {
  preset: BatchPreset; style: TextBlockPresetStyles[BatchPreset]; fields: SongField[]; preview: TextBlockEdit | undefined; timingDefaults: TimingDefaults;
  canvasHeight: number; onChange: (checked: boolean) => void;
}) {
  const { warning, range } = preview ? timingHint(preview.textBlock.timing, timingDefaults) : {};
  return <section className="tb-preset">
    <div className="tb-line">
      <Checkbox label={PRESET_NAMES[preset]} checked={!!preview} onChange={onChange} />
      <small>{WHEN[preset]} {range}</small>
    </div>
    {preview && <BlockPreview style={style} block={preview.textBlock} fields={fields} canvasHeight={canvasHeight} />}
    {warning && <Note error>{warning}</Note>}
  </section>;
}

function SongFields({ fields, blocks, full, onChange }: {
  fields: SongField[]; blocks: TextBlockEdit[]; full: boolean; onChange: (fields: SongField[]) => void;
}) {
  const patch = (index: number, value: Partial<SongField>) => onChange(fields.with(index, { ...fields[index]!, ...value }));
  const used = new Set(blocks.flatMap(block => block.textBlock.rows.flatMap(row => row.spans.map(span => span.fieldId))));
  return <section className="tb-content">
    <h3>歌曲信息</h3>
    <div className="tb-field-list">
      {fields.slice(0, BUILTIN_FIELDS.length).map((field, index) => (
        <TextField key={field.id} label={field.name} labelPlacement="side" value={field.value}
          onChange={value => patch(index, { value })} placeholder={index === 0 ? '填写歌曲名称' : '选填'} />
      ))}
    </div>
    <div className="tb-line">
      <h3>自定义字段</h3>
      <Button variant="text" size="sm" icon="add" isDisabled={full}
        onPress={() => onChange([...fields, { id: crypto.randomUUID(), name: '', value: '' }])}>添加字段</Button>
    </div>
    {fields.length === BUILTIN_FIELDS.length && <Note>可以添加译配、混音或封面作者，再在字幕里插入这些字段。</Note>}
    {fields.map((field, index) => index < BUILTIN_FIELDS.length ? null : (
      <div className="tb-custom" key={field.id}>
        <TextField size="sm" label="字段名称" labelPlacement="none" placeholder="字段名称" value={field.name}
          autoFocus={!field.name} onChange={name => patch(index, { name })} />
        <TextField size="sm" label={(field.name || '字段') + '的值'} labelPlacement="none" placeholder="填写内容"
          value={field.value} onChange={value => patch(index, { value })} />
        <IconButton size="sm" label={'删除字段 ' + field.name} icon="delete" isDisabled={used.has(field.id)}
          tooltip={used.has(field.id) ? '请先移除字幕中的引用' : '删除字段'}
          onPress={() => onChange(fields.filter(item => item.id !== field.id))} />
      </div>
    ))}
  </section>;
}
