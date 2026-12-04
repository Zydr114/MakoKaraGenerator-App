import { useEffect, useRef, useState } from 'react';
import { microsToNumber, PLACEMENT_ANCHORS } from '../../protocol';
import { templateFacts } from '../connection';
import type { TemplateLibraryStore } from '../library/template-library-store';
import { applicability } from '../model/appearance-targets';
import { createBlankBlockPreset, createIntroAndWatermarkPreset, createIntroOnlyPreset, findFullDurationCustomLines,
  METADATA_PLACEMENTS, parseMetadataLines, validateMetadataDraft, type MetadataBlockDraft,
  type MetadataPositionPreset, type MetadataTemplate, type MetadataTimeKind } from '../model/metadata-creator';
import { anchorText } from '../model/orchestration';
import { formatTime, parseTime } from '../model/time';
import { errorText, type EditorSession, type EditorState } from '../session/editor-session';
import { Button, IconButton } from '../ui/Button';
import { Segmented, Switch } from '../ui/choices';
import { Dialog } from '../ui/Dialog';
import { confirmAction } from '../ui/dialogs';
import { Select, TextField } from '../ui/fields';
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
const templateKey = (t: MetadataTemplate) => JSON.stringify([t.libraryId, t.templateId, t.libraryRevision]);

function TemplateField({ choices, value, disabled, onChange }: {
  choices: MetadataTemplate[]; value: MetadataTemplate | null; disabled: boolean;
  onChange: (template: MetadataTemplate | null) => void;
}) {
  const options = [{ value: '', label: '继承外观' }, ...choices.map(t => ({
    value: templateKey(t), label: (t.libraryId === 'builtin' ? '内置 · ' : '个人 · ') + t.name + (t.scope === 'line' ? '（按行）' : ''),
  }))];
  if (value && !options.some(option => option.value === templateKey(value)))
    options.push({ value: templateKey(value), label: value.name + '（原修订）' });
  return <Select size="sm" label="模板" value={value ? templateKey(value) : ''} options={options} disabled={disabled}
    onChange={key => onChange(choices.find(t => templateKey(t) === key) ?? null)} />;
}

/** 保留输入中的冒号、小数点和空串，同时将无效输入交给草稿校验。 */
function TimeInput(props: { label: string; value: number; error?: string | undefined; onChange: (value: number) => void }) {
  const [text, setText] = useState(() => Number.isFinite(props.value) ? formatTime(props.value) : '');
  return <TextField size="sm" label={props.label} value={text} error={props.error}
    onChange={next => { setText(next); props.onChange(parseTime(next) ?? NaN); }} />;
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
  const canSplit = session.supportsCommand('lyrics.resplitLine');
  const choices: MetadataTemplate[] = [];
  for (const libraryId of ['builtin', 'personal'] as const) {
    const list = lib[libraryId];
    if (!canTemplate || !list) continue;
    for (const summary of list.templates) {
      const inputs = templateFacts.branchInputs(libraryId, list.revision, summary);
      if (inputs.status !== 'ready' || inputs.value.length) continue;
      const targets = templateFacts.targetKeys(libraryId, list.revision, summary);
      if (targets.status !== 'ready') continue;
      const scope = !applicability(summary, 'branch', targets.value) ? 'branch'
        : summary.kind !== 'token' && !applicability(summary, 'line', targets.value) ? 'line' : null;
      if (scope) choices.push({ scope, libraryId, templateId: summary.templateId, libraryRevision: list.revision, name: summary.name });
    }
  }

  const parsed = blocks.map(b => parseMetadataLines(b.text));
  const errors = validateMetadataDraft(blocks);
  const usedBranches = new Set<string>();
  blocks.forEach((b, i) => {
    if (!b.enabled) return;
    if (b.targetBranchId !== null) {
      if (usedBranches.has(b.targetBranchId)) errors['blocks.' + i + '.targetBranchId'] = '该分支已用于另一区块。';
      usedBranches.add(b.targetBranchId);
    }
    if (!canSplit && parsed[i]!.some(line => line.segments.length > 1))
      errors['blocks.' + i + '.text'] = '当前后端不支持切词，请移除切分符。';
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
    <Button variant="filled" onPress={() => onOpenPage('appearance', result.branchId)}>前往外观页应用模板</Button>
    <Button onPress={() => onOpenPage('orchestration', result.branchId)}>前往编排页调整位置</Button>
  </>}>已选中「{enabled[0]?.name}」。</Dialog>;

  function patchBlock(id: string, changes: Partial<MetadataBlockDraft>) {
    setBlocks(current => current.map(b => b.id === id ? { ...b, ...changes } : b));
  }
  return <FormDialog open headline="创建静态元数据" className="metadata-dialog" onClose={onClose} busy={busy}
    submitText="写入工程" submitDisabled={Object.keys(errors).length > 0 || state.summary.isReadOnly} onSubmit={() => void submit()}
    footerNote={<>{enabled.length} 个区块 · {blocks.reduce((n, b, i) => b.enabled ? n + parsed[i]!.length : n, 0)} 行
      {defaults.fullDurationSource === 'fallback' && <small className="metadata-duration-note">成片时长未确定，全片区块暂用 90 秒。</small>}</>}>
    <fieldset className="metadata-body" disabled={busy}>
      <div className="metadata-bar">
        <Segmented size="sm" label="起步模板" value={starter} options={starterOptions} onChange={next => {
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
        const lines = parsed[i]!;
        const splits = lines.filter(line => line.segments.length > 1);
        const patch = (changes: Partial<MetadataBlockDraft>) => patchBlock(b.id, changes);
        const setTimeKind = (timeKind: MetadataTimeKind) => patch(timeKind === 'custom' ? { timeKind } :
          { timeKind, startUs: 0, endUs: defaults.blocks[timeKind === 'intro' ? 0 : 1]!.endUs });
        return <section className="metadata-block" key={b.id}>
          <div className="metadata-heading">
            <Switch hideLabel label={'启用区块 ' + b.name} checked={b.enabled} onChange={enabled => patch({ enabled })} />
            <TextField size="sm" label="区块名称" labelPlacement="none" placeholder="区块名称" value={b.name} error={errors[path + '.name']} onChange={name => patch({ name })} />
            <IconButton size="sm" icon="delete" label="删除区块" onPress={() => setBlocks(blocks.filter(item => item.id !== b.id))} />
          </div>
          <div className="metadata-grid">
            <Select size="sm" label="写入目标" value={b.targetBranchId ?? ''} options={[{ value: '', label: '新建分支' },
              ...(state.branches ?? []).filter(branch => branch.role === 'custom').map(branch => ({ value: branch.id, label: '追加到 ' + branch.name }))]}
              onChange={target => patch({ targetBranchId: target || null, ...(target ? { name: state.branches!.find(branch => branch.id === target)!.name } : {}) })} />
            <Select size="sm" label="位置" value={b.positionPreset} options={Object.entries(positions).map(([value, label]) => ({ value: value as MetadataPositionPreset, label }))}
              onChange={positionPreset => patch({ positionPreset, placement: positionPreset === 'custom' ? b.placement : { ...METADATA_PLACEMENTS[positionPreset] } })} />
            <div className="metadata-time">
              <Select size="sm" label="显示时段" value={b.timeKind} options={timeOptions} onChange={setTimeKind} />
              {b.timeKind !== 'custom' && <small>{formatTime(b.startUs)} – {formatTime(b.endUs)}</small>}
            </div>
            <TemplateField choices={choices} value={b.template} disabled={!canTemplate} onChange={template => patch({ template })} />
          </div>
          {errors[path + '.targetBranchId'] && <p className="help err">{errors[path + '.targetBranchId']}</p>}
          {b.positionPreset === 'custom' && <div className="metadata-custom">
            {(['x', 'y'] as const).map(axis => <label key={axis} className="metadata-number">{axis.toUpperCase()} 比例
              <input type="number" step="any" value={Number.isFinite(b.placement[axis]) ? b.placement[axis] : ''}
                onChange={e => patch({ placement: { ...b.placement, [axis]: e.target.valueAsNumber } })} />
              {errors[path + '.placement.' + axis] && <span className="help err">{errors[path + '.placement.' + axis]}</span>}</label>)}
            <Select size="sm" label="锚点" value={b.placement.anchor} options={PLACEMENT_ANCHORS.map(value => ({ value, label: anchorText(value) }))}
              onChange={anchor => patch({ placement: { ...b.placement, anchor } })} />
          </div>}
          {b.timeKind === 'custom' && <div className="metadata-custom">
            <TimeInput label="起点" value={b.startUs} error={errors[path + '.startUs']} onChange={startUs => patch({ startUs })} />
            <TimeInput label="终点" value={b.endUs} error={errors[path + '.endUs']} onChange={endUs => patch({ endUs })} />
          </div>}
          <TextField label={b.name + '正文'} labelPlacement="none" rows={Math.min(4, Math.max(2, b.text.split('\n').length))}
            className="metadata-text" value={b.text} onChange={text => patch({ text })} error={errors[path + '.text']} />
          <div className="metadata-help">
            <span>每行一条文字；需按词元套模板时用 | 切分（如 演唱：|歌手甲| ／ |歌手乙）</span>
            <span>{lines.length} 行</span>
          </div>
          {splits.length > 0 && <div className="metadata-preview" aria-label="切词预览">
            {splits.map((line, j) => <div className="metadata-tokens" key={j}>
              {line.segments.map((segment, k) => <span key={k}>{segment}</span>)}
            </div>)}
          </div>}
        </section>;
      })}
      {errors.blocks && <p className="help err">{errors.blocks}</p>}
      {result && <p className="help err" role="alert">{result.completed.length ? '已完成：' + result.completed.join('、') + '。' : ''}
        {result.failed}失败：{result.message}</p>}
    </fieldset>
  </FormDialog>;
}
