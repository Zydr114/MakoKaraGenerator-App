import { useEffect, useRef, useState } from 'react';
import { microsToNumber, PLACEMENT_ANCHORS, type StyleColor } from '../../protocol';
import { templateFacts } from '../connection';
import type { TemplateLibraryStore } from '../library/template-library-store';
import { applicability } from '../model/appearance-targets';
import { createBlankBlockPreset, createIntroAndWatermarkPreset, createIntroOnlyPreset, findFullDurationCustomLines,
  METADATA_PLACEMENTS, resolveLineText, validateMetadataDraft, type MetadataBlockDraft, type MetadataLineDraft,
  type MetadataPositionPreset, type MetadataSegmentDraft, type MetadataStyleChoice, type MetadataTimeKind } from '../model/metadata-creator';
import { anchorText } from '../model/orchestration';
import { formatColor } from '../model/settings';
import { formatTime, parseTime } from '../model/time';
import { errorText, type EditorSession, type EditorState } from '../session/editor-session';
import { Button, IconButton } from '../ui/Button';
import { Segmented, Switch } from '../ui/choices';
import { Dialog } from '../ui/Dialog';
import { confirmAction } from '../ui/dialogs';
import { ColorField, Select, TextField } from '../ui/fields';
import { toast } from '../ui/feedback';
import { FormDialog } from '../ui/FormDialog';
import { useObservable } from '../ui/hooks';
import { submitMetadataDraft, syncFullDurationCustomLines, type MetadataSubmitResult } from './metadata-creator-submit';
import './metadata-creator.css';

const starters = { both: createIntroAndWatermarkPreset, intro: createIntroOnlyPreset, blank: createBlankBlockPreset };
const starterOptions = [
  { value: 'both', label: '片头 + 常驻角标' }, { value: 'intro', label: '仅片头信息' }, { value: 'blank', label: '空白区块' },
] as const;
const positions: Record<MetadataPositionPreset, string> = {
  introCenterTop: '片头居中', center: '居中', topLeft: '左上角', topCenter: '顶部居中', bottomRight: '右下角', custom: '自定义',
};
const timeOptions = [
  { value: 'intro', label: '片头至首句主歌词' }, { value: 'fullDuration', label: '全片时长' }, { value: 'custom', label: '自定义区间' },
] as const;
type Template = Extract<MetadataStyleChoice, { kind: 'template' }>;
const templateKey = (t: Template) => JSON.stringify([t.libraryId, t.templateId, t.templateRevision]);
const palette: StyleColor[] = [
  { red: 255, green: 170, blue: 110, alpha: 255 }, { red: 118, green: 205, blue: 255, alpha: 255 },
  { red: 255, green: 255, blue: 255, alpha: 255 },
];

function TemplateField(props: {
  label: string; choices: Template[]; value: MetadataStyleChoice; disabled: boolean;
  onChange: (choice: MetadataLineDraft['lineTemplate']) => void;
}) {
  const value = props.value.kind === 'template' ? templateKey(props.value) : '';
  const options = [{ value: '', label: props.value.kind === 'solidColor' ? '直接分色' : '继承外观' },
    ...props.choices.map(t => ({ value: templateKey(t), label: (t.libraryId === 'builtin' ? '内置 · ' : '个人 · ') + t.name }))];
  if (props.value.kind === 'template' && !options.some(o => o.value === value))
    options.push({ value, label: props.value.name + '（原修订）' });
  return <Select size="sm" label={props.label} value={value} options={options} disabled={props.disabled}
    onChange={key => props.onChange(props.choices.find(t => templateKey(t) === key) ?? { kind: 'inherit' })} />;
}

/** 保留输入中的冒号、小数点和空串，同时将无效输入交给草稿校验。 */
function TimeInput(props: { label: string; value: number; error?: string | undefined; onChange: (value: number) => void }) {
  const [text, setText] = useState(() => Number.isFinite(props.value) ? formatTime(props.value) : '');
  return <TextField size="sm" label={props.label} value={text} error={props.error}
    onChange={next => { setText(next); props.onChange(parseTime(next) ?? NaN); }} />;
}

function RowEditor({ line, index, count, path, errors, patch, move, remove, nextId, choices, canStyle, canTemplate, canSplit }: {
  line: MetadataLineDraft; index: number; count: number; path: string; errors: Record<string, string>;
  patch: (changes: Partial<MetadataLineDraft>) => void; move: (direction: number) => void; remove: () => void;
  nextId: () => string; choices: { line: Template[]; token: Template[] }; canStyle: boolean; canTemplate: boolean; canSplit: boolean;
}) {
  const segment = (text: string): MetadataSegmentDraft => ({ id: nextId(), text, style: { kind: 'inherit' } });
  const updateSegment = (index: number, changes: Partial<MetadataSegmentDraft>) =>
    patch({ segments: line.segments.map((s, i) => i === index ? { ...s, ...changes } : s) });
  const changeMode = (mode: MetadataLineDraft['mode']) => {
    if (mode === 'plain') patch({ mode, text: resolveLineText(line) });
    else patch({ mode, segments: line.segments.length && line.segments.map(s => s.text).join('') === line.text
      ? line.segments : [segment(line.text)] });
  };
  return <section className="metadata-row" aria-label={`第 ${index + 1} 行`}>
    <div className="metadata-bar">
      <strong>第 {index + 1} 行</strong>
      <Segmented size="sm" label="行模式" value={line.mode} onChange={changeMode}
        options={[{ value: 'plain', label: '普通文本' }, { value: 'segmented', label: '分色片段', disabled: !canSplit }]} />
      <span className="spacer" />
      <IconButton size="sm" icon="arrow_upward" label="上移行" isDisabled={!index} onPress={() => move(-1)} />
      <IconButton size="sm" icon="arrow_downward" label="下移行" isDisabled={index === count - 1} onPress={() => move(1)} />
      <IconButton size="sm" icon="delete" label="删除行" onPress={remove} />
    </div>
    {line.mode === 'plain'
      ? <TextField label="正文" value={line.text} onChange={text => patch({ text })} error={errors[path + '.text']} />
      : <>
        {line.segments.map((s, i) => <div className="metadata-segment" key={s.id}>
          <TextField size="sm" label={`片段 ${i + 1}`} value={s.text} onChange={text => updateSegment(i, { text })}
            error={errors[path + '.segments.' + i + '.text']} />
          <TemplateField label="词元模板" choices={choices.token} value={s.style} disabled={!canTemplate} onChange={style => updateSegment(i, { style })} />
          {canStyle && <div className="metadata-bar">
            {palette.map(color => <button type="button" className="metadata-swatch" key={formatColor(color)} style={{ backgroundColor: formatColor(color) }}
              aria-label={`片段 ${i + 1} 使用 ${formatColor(color)}`} onClick={() => updateSegment(i, { style: { kind: 'solidColor', color } })} />)}
            <ColorField label="未唱色" size="sm" value={s.style.kind === 'solidColor' ? s.style.color : palette[2]!}
              onCommit={color => updateSegment(i, { style: { kind: 'solidColor', color } })} />
          </div>}
          {s.style.kind === 'solidColor' && <Button size="sm" variant="text" onPress={() => updateSegment(i, { style: { kind: 'inherit' } })}>清除分色</Button>}
          <IconButton size="sm" icon="close" label={`删除片段 ${i + 1}`} onPress={() => patch({ segments: line.segments.filter(item => item.id !== s.id) })} />
        </div>)}
        {errors[path + '.segments'] && <span className="help err">{errors[path + '.segments']}</span>}
        <div className="metadata-bar">
          <Button size="sm" onPress={() => patch({ segments: [...line.segments, segment('歌手')] })}>添加歌手</Button>
          <Button size="sm" onPress={() => patch({ segments: [...line.segments, segment(' ／ ')] })}>添加分隔符</Button>
        </div>
      </>}
    <div className="metadata-grid">
      <TemplateField label="行模板" choices={choices.line} value={line.lineTemplate} disabled={!canTemplate} onChange={lineTemplate => patch({ lineTemplate })} />
      <label className="metadata-number">快速字号（px）<input type="number" step="any" placeholder="继承字号"
        disabled={!canStyle || line.lineTemplate.kind === 'template'} value={line.fontSizePx ?? ''}
        onChange={e => patch({ fontSizePx: e.target.value === '' ? null : e.target.valueAsNumber })} />
        {errors[path + '.fontSizePx'] && <span className="help err">{errors[path + '.fontSizePx']}</span>}</label>
    </div>
  </section>;
}

export function MetadataCreatorDialog({ session, state, library, onClose, onOpenPage }: {
  session: EditorSession; state: EditorState; library: TemplateLibraryStore; onClose: () => void;
  onOpenPage: (page: 'orchestration' | 'appearance', branchId: string) => void;
}) {
  const context = { settings: state.settings, primaryLines: state.linesByBranch[state.primaryBranchId ?? ''] ?? [] };
  const defaults = createIntroAndWatermarkPreset(context);
  const [starter, setStarter] = useState<keyof typeof starters>('both');
  const [blocks, setBlocks] = useState(defaults.blocks);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<MetadataSubmitResult>();
  const [syncError, setSyncError] = useState('');
  const serial = useRef(0);
  const nextId = () => 'draft-' + ++serial.current;
  const lib = useObservable(library.state$);
  useObservable(templateFacts.version$);
  useEffect(() => { void library.load(); }, [library]);
  const canTemplate = session.supportsCommand('presetApplications.apply');
  const canStyle = session.supportsCommand('styles.patch');
  const canSplit = session.supportsCommand('lyrics.resplitLine');
  const choices: { line: Template[]; token: Template[] } = { line: [], token: [] };
  for (const libraryId of ['builtin', 'personal'] as const) {
    const list = lib[libraryId];
    if (!canTemplate || !list) continue;
    for (const summary of list.templates) {
      const advanced = summary.hasEffectRecipes;
      const inputs = templateFacts.branchInputs(libraryId, list.revision, summary);
      if (inputs.status !== 'ready' || inputs.value.length) continue;
      const targets = advanced ? templateFacts.targetKeys(libraryId, list.revision, summary) : undefined;
      if (targets && targets.status !== 'ready') continue;
      for (const kind of ['line', 'token'] as const) {
        if ((kind === 'line' && summary.kind === 'token') || applicability(summary, kind, targets?.value)) continue;
        // 与外观页一致，presetApplications.apply 用库修订固定本次分配的模板快照。
        choices[kind].push({ kind: 'template', libraryId, templateId: summary.templateId, templateRevision: list.revision, name: summary.name });
      }
    }
  }

  const errors = validateMetadataDraft(blocks);
  const usedBranches = new Set<string>();
  blocks.forEach((b, i) => {
    if (!b.enabled) return;
    if (b.targetBranchId !== null) {
      if (usedBranches.has(b.targetBranchId)) errors['blocks.' + i + '.targetBranchId'] = '该分支已用于另一区块。';
      usedBranches.add(b.targetBranchId);
    }
    b.lines.forEach((line, j) => {
      const path = `blocks.${i}.lines.${j}.segments`;
      if (line.mode === 'segmented' && !canSplit) errors[path] = '当前后端不支持分词，请使用普通文本。';
      if (line.mode === 'segmented' && !canStyle && line.segments.some(s => s.style.kind === 'solidColor'))
        errors[path] = '当前后端不支持直接分色，请清除分色或改用模板。';
    });
  });
  const enabled = blocks.filter(b => b.enabled);
  const duration = state.settings?.outputDurationUs === undefined ? undefined : microsToNumber(state.settings.outputDurationUs);
  const candidates = findFullDurationCustomLines(state.branches ?? [], state.linesByBranch, duration);
  const sync = async () => {
    if (duration === undefined) return;
    setBusy(true); setSyncError('');
    try {
      await syncFullDurationCustomLines(session, candidates, duration);
      await session.refresh();
      toast(`已同步 ${candidates.length} 行角标的终点`);
    } catch (error) { setSyncError(errorText(error)); }
    finally { setBusy(false); }
  };
  const submit = async () => {
    if (result && !result.ok && result.completed.length && !(await confirmAction({
      headline: '重新提交草稿？', description: '此前写入的区块可能仍在工程中。请先核对或撤销，重新提交会再次追加。', confirmText: '重新提交',
    }))) return;
    setBusy(true);
    try {
      const outcome = await submitMetadataDraft(session, blocks);
      setResult(outcome);
      if (outcome.ok) toast('静态元数据已写入');
    } finally { setBusy(false); }
  };
  if (result?.ok) return <Dialog open onClose={onClose} title="静态元数据已写入" actions={<>
    <Button variant="text" onPress={onClose}>留在歌词页</Button>
    <Button onPress={() => onOpenPage('appearance', result.branchId)}>前往外观页精调</Button>
    <Button variant="filled" onPress={() => onOpenPage('orchestration', result.branchId)}>前往编排页微调</Button>
  </>}>已选中「{enabled[0]?.name}」。</Dialog>;

  function patchBlock(id: string, changes: Partial<MetadataBlockDraft>) {
    setBlocks(current => current.map(b => b.id === id ? { ...b, ...changes } : b));
  }
  return <FormDialog open headline="创建静态元数据" className="metadata-dialog" onClose={onClose} busy={busy}
    submitText="写入工程" submitDisabled={Object.keys(errors).length > 0 || state.summary.isReadOnly} onSubmit={() => void submit()}
    footerNote={<>{enabled.length} 个区块 · {enabled.reduce((n, b) => n + b.lines.length, 0)} 行
      {defaults.fullDurationSource === 'fallback' && <small className="metadata-duration-note">成片时长未确定，全片区块暂用 90 秒。</small>}</>}>
    <fieldset className="metadata-body" disabled={busy}>
      <div className="metadata-bar">
        <Segmented label="起步模板" value={starter} options={starterOptions} onChange={next => {
          setStarter(next); setBlocks(starters[next](context).blocks);
        }} />
        <Button size="sm" icon="add" onPress={() => setBlocks([...blocks, { ...createBlankBlockPreset(context).blocks[0]!, id: nextId() }])}>新增空白区块</Button>
      </div>
      {candidates.length > 0 && <div className="metadata-bar">
        <span>{candidates.length} 行常驻候选的终点与成片时长 {formatTime(duration!)} 不同</span>
        <Button size="sm" onPress={() => void sync()}>同步角标终点</Button>
      </div>}
      {syncError && <p role="alert" className="help err">{syncError}</p>}
      {lib.builtinError && <p className="help err">{lib.builtinError}</p>}
      {lib.personalError && <p className="help err">{lib.personalError}</p>}
      {blocks.map((b, i) => {
        const path = 'blocks.' + i;
        const patch = (changes: Partial<MetadataBlockDraft>) => patchBlock(b.id, changes);
        const setTimeKind = (timeKind: MetadataTimeKind) => patch(timeKind === 'custom' ? { timeKind } :
          { timeKind, startUs: 0, endUs: defaults.blocks[timeKind === 'intro' ? 0 : 1]!.endUs });
        return <section className="metadata-block" key={b.id}>
          <div className="metadata-bar">
            <Switch label="启用区块" checked={b.enabled} onChange={enabled => patch({ enabled })} />
            <TextField size="sm" label="区块名称" labelPlacement="inside" value={b.name} error={errors[path + '.name']} onChange={name => patch({ name })} />
            <span className="spacer" /><IconButton icon="delete" label="删除区块" onPress={() => setBlocks(blocks.filter(item => item.id !== b.id))} />
          </div>
          <div className="metadata-grid">
            <Select label="写入来源" value={b.targetBranchId ?? ''} options={[{ value: '', label: '新建分支' },
              ...(state.branches ?? []).filter(branch => branch.role === 'custom').map(branch => ({ value: branch.id, label: '追加到 ' + branch.name }))]}
              onChange={target => patch({ targetBranchId: target || null, ...(target ? { name: state.branches!.find(branch => branch.id === target)!.name } : {}) })} />
            <Select label="位置" value={b.positionPreset} options={Object.entries(positions).map(([value, label]) => ({ value: value as MetadataPositionPreset, label }))}
              onChange={positionPreset => patch({ positionPreset, placement: positionPreset === 'custom' ? b.placement : { ...METADATA_PLACEMENTS[positionPreset] } })} />
            <Select label="显示时段" value={b.timeKind} options={timeOptions} onChange={setTimeKind} />
          </div>
          {errors[path + '.targetBranchId'] && <p className="help err">{errors[path + '.targetBranchId']}</p>}
          {b.positionPreset === 'custom' && <div className="metadata-grid">
            {(['x', 'y'] as const).map(axis => <label key={axis} className="metadata-number">{axis.toUpperCase()} 比例
              <input type="number" step="any" value={Number.isFinite(b.placement[axis]) ? b.placement[axis] : ''}
                onChange={e => patch({ placement: { ...b.placement, [axis]: e.target.valueAsNumber } })} />
              {errors[path + '.placement.' + axis] && <span className="help err">{errors[path + '.placement.' + axis]}</span>}</label>)}
            <Select label="锚点" value={b.placement.anchor} options={PLACEMENT_ANCHORS.map(value => ({ value, label: anchorText(value) }))}
              onChange={anchor => patch({ placement: { ...b.placement, anchor } })} />
          </div>}
          {b.timeKind === 'custom' ? <div className="metadata-grid">
            <TimeInput label="起点" value={b.startUs} error={errors[path + '.startUs']} onChange={startUs => patch({ startUs })} />
            <TimeInput label="终点" value={b.endUs} error={errors[path + '.endUs']} onChange={endUs => patch({ endUs })} />
          </div> : <p className="help">{formatTime(b.startUs)} – {formatTime(b.endUs)}</p>}
          {b.lines.map((line, j) => <RowEditor key={line.id} line={line} index={j} count={b.lines.length} nextId={nextId}
            path={path + '.lines.' + j} errors={errors} choices={choices} canTemplate={canTemplate} canStyle={canStyle} canSplit={canSplit}
            patch={changes => patch({ lines: b.lines.map(l => l.id === line.id ? { ...l, ...changes } : l) })}
            remove={() => patch({ lines: b.lines.filter(l => l.id !== line.id) })}
            move={direction => { const lines = [...b.lines]; lines.splice(j + direction, 0, ...lines.splice(j, 1)); patch({ lines }); }} />)}
          {errors[path + '.lines'] && <p className="help err">{errors[path + '.lines']}</p>}
          <Button size="sm" icon="add" onPress={() => patch({ lines: [...b.lines, { ...createBlankBlockPreset(context).blocks[0]!.lines[0]!, id: nextId() }] })}>添加行</Button>
        </section>;
      })}
      {errors.blocks && <p className="help err">{errors.blocks}</p>}
      {result && <p className="help err" role="alert">{result.completed.length ? '已完成：' + result.completed.join('、') + '。' : ''}
        {result.failed}失败：{result.message}</p>}
    </fieldset>
  </FormDialog>;
}
