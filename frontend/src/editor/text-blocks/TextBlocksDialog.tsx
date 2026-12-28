import { useState } from 'react';
import type { OrchestrationNode, SongField, TextBlockEdit } from '../../protocol';
import type { TemplateLibraryStore } from '../library/template-library-store';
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
import { BUILTIN_FIELDS, createBlock, draftBlocks, draftFields, PRESET_NAMES, timingHint, validateDraft, type TimingDefaults } from './draft';
import '../theme/text-blocks.css';

interface Props {
  session: EditorSession;
  library: TemplateLibraryStore;
  nodes: readonly OrchestrationNode[];
  songFields: readonly SongField[];
  timingDefaults?: TimingDefaults;
  initialNodeId?: string | undefined;
  onClose: () => void;
  onSave: (fields: SongField[], blocks: TextBlockEdit[], selectedId?: string) => Promise<boolean>;
}

export function TextBlocksDialog({ session, library, nodes, songFields, timingDefaults, initialNodeId, onSave, onClose }: Props) {
  const [original] = useState(() => ({
    fields: draftFields(songFields), blocks: draftBlocks(nodes), revision: session.latestRevision,
    height: session.state.settings?.canvasHeight ?? 1080,
    previewUsesAudio: session.state.settings?.outputDurationUs == null && Number(session.state.settings?.audioDurationUs) > 0,
  }));
  const [fields, setFields] = useState(original.fields);
  const [blocks, setBlocks] = useState(original.blocks);
  const [selectedId, select] = useState(initialNodeId);
  const [pending, setPending] = useState({ intro: !blocks.length, corner: !blocks.length });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const selected = blocks.find(block => block.id === selectedId);
  const changed = blocks.filter(block => !original.blocks.includes(block));
  const dirty = fields !== original.fields || changed.length > 0;
  const quick = (['intro', 'corner'] as const).filter(preset => pending[preset]);
  const generating = !selected && quick.length > 0;
  const problem = validateDraft(fields, blocks);
  const draftPresets = () => quick.map(preset => createBlock(preset, original.height));
  const add = (created: TextBlockEdit[]) => {
    setBlocks([...blocks, ...created]);
    setPending({ intro: false, corner: false });
    select(created[0]!.id);
  };
  const close = async () => {
    if (busy) return;
    if (!dirty || await confirmAction({ headline: '放弃未保存的更改？', description: '歌曲信息和文本块的修改还没有写入工程。', confirmText: '放弃更改', danger: true })) onClose();
  };
  const submit = async () => {
    if (busy || problem) return;
    if (original.revision !== session.latestRevision) {
      setError('工程已在别处更改。请关闭编辑器并重新打开。');
      return;
    }
    const additions = generating ? draftPresets() : [];
    const edits = [...changed, ...additions];
    setBusy(true);
    setError('');
    try {
      if (await onSave(fields.map(field => ({ ...field, name: field.name.trim() })), edits, selected?.id ?? additions[0]?.id ?? changed[0]?.id)) onClose();
      else setError(session.state.notice?.message ?? '保存失败，请检查内容后重试。');
    } catch (reason) { setError(errorText(reason)); }
    finally { setBusy(false); }
  };
  return (
    <Dialog open title="歌曲信息与字幕" className="text-blocks-dialog" onClose={() => void close()} dismissable={!busy}
      headerExtra={<IconButton label="关闭歌曲信息与字幕" icon="close" isDisabled={busy} onPress={() => void close()} />}
      actions={<>
        <span className="dnote" {...(problem || error ? { role: 'alert' } : {})}>
          {problem || error || (generating ? '将新增' + quick.map(preset => '「' + PRESET_NAMES[preset] + '」').join('和') : '歌曲信息和所有修改将一起保存。')}
        </span>
        <Button variant="text" isDisabled={busy} onPress={() => void close()}>取消</Button>
        <Button variant="filled" isDisabled={!!problem || (!dirty && !generating) || session.state.summary.isReadOnly} isPending={busy}
          onPress={() => void submit()}>{generating ? '生成并保存' : '保存更改'}</Button>
      </>}>
      <div className="tb-workspace" inert={busy}>
        <nav className="tb-nav" aria-label="歌曲信息与文本块">
          <button type="button" aria-current={!selected} onClick={() => select(undefined)}>
            <Icon name="music_note" /><span>歌曲信息</span>
          </button>
          <h3>文本块 <small>{blocks.length}</small></h3>
          {blocks.map(block => {
            const warning = timingHint(block.textBlock.timing, timingDefaults).warning;
            return <button type="button" key={block.id} aria-current={selected?.id === block.id} title={warning ?? block.name}
              onClick={() => select(block.id)}>
              <Icon name={!block.textBlock.enabled ? 'visibility_off' : warning ? 'warning' : 'text_fields'} />
              <span>{block.name || '未命名'}</span>
            </button>;
          })}
          <div className="tb-new">
            {(['intro', 'corner', 'credits', 'blank'] as const).map(preset =>
              <button type="button" key={preset} aria-label={'添加' + PRESET_NAMES[preset]} onClick={() => add([createBlock(preset, original.height)])}>
                <Icon name="add" /><span>{PRESET_NAMES[preset]}</span>
              </button>)}
          </div>
        </nav>
        {selected ? <BlockEditor key={selected.id} block={selected} fields={fields} library={library}
          canvasHeight={original.height} timingDefaults={timingDefaults} previewUsesAudio={original.previewUsesAudio}
          stacked={nodes.some(node => node.id === selected.parentId && !!node.layout?.stack)}
          onChange={next => setBlocks(blocks.map(block => block.id === next.id ? next : block))}
          onDiscard={original.blocks.some(block => block.id === selected.id) ? undefined : () => {
            setBlocks(blocks.filter(block => block.id !== selected.id));
            select(undefined);
          }} />
        : <>
          <SongFields fields={fields} blocks={blocks} onChange={setFields} />
          <aside className="tb-generation">
            <h3>快速生成</h3>
            <p>勾选要新增的文本块。修改歌曲信息后，引用同一字段的文字会一起更新。</p>
            {(['intro', 'corner'] as const).map(preset =>
              <Preset key={preset} preset={preset} fields={fields} checked={pending[preset]} timingDefaults={timingDefaults}
                canvasHeight={original.height} onChange={checked => setPending({ ...pending, [preset]: checked })} />)}
            {original.previewUsesAudio && <Note>尚未设置输出时长，字幕暂按音频时长预览。</Note>}
            <Button size="sm" variant="tonal" icon="tune" isDisabled={!generating} onPress={() => add(draftPresets())}>先调整排版</Button>
          </aside>
        </>}
      </div>
    </Dialog>
  );
}

function Preset({ preset, fields, checked, timingDefaults, canvasHeight, onChange }: {
  preset: 'intro' | 'corner'; fields: SongField[]; checked: boolean; timingDefaults: TimingDefaults;
  canvasHeight: number; onChange: (checked: boolean) => void;
}) {
  const [preview] = useState(() => createBlock(preset, canvasHeight));
  const { warning, range } = timingHint(preview.textBlock.timing, timingDefaults);
  return <section className="tb-preset">
    <div className="tb-line">
      <Checkbox label={PRESET_NAMES[preset]} checked={checked} onChange={onChange} />
      <small>{preset === 'intro' ? '首句出现前' : '全片'} {range}</small>
    </div>
    {checked && <BlockPreview block={preview.textBlock} fields={fields} canvasHeight={canvasHeight} />}
    {checked && warning && <Note error>{warning}</Note>}
  </section>;
}

function SongFields({ fields, blocks, onChange }: { fields: SongField[]; blocks: TextBlockEdit[]; onChange: (fields: SongField[]) => void }) {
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
      <Button variant="text" size="sm" icon="add" isDisabled={fields.length >= 256}
        onPress={() => onChange([...fields, { id: crypto.randomUUID(), name: '', value: '' }])}>添加字段</Button>
    </div>
    {fields.length === BUILTIN_FIELDS.length && <Note>可以添加译配、混音或封面作者，再在文本块里插入这些字段。</Note>}
    {fields.map((field, index) => index < BUILTIN_FIELDS.length ? null : (
      <div className="tb-custom" key={field.id}>
        <TextField size="sm" label="字段名称" labelPlacement="none" placeholder="字段名称" value={field.name}
          autoFocus={!field.name} onChange={name => patch(index, { name })} />
        <TextField size="sm" label={(field.name || '字段') + '的值'} labelPlacement="none" placeholder="填写内容"
          value={field.value} onChange={value => patch(index, { value })} />
        <IconButton size="sm" label={'删除字段 ' + field.name} icon="delete" isDisabled={used.has(field.id)}
          tooltip={used.has(field.id) ? '请先移除文本块中的引用' : '删除字段'}
          onPress={() => onChange(fields.filter(item => item.id !== field.id))} />
      </div>
    ))}
  </section>;
}
