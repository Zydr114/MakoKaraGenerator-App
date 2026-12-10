import { useEffect, useRef, useState } from 'react';
import { ToggleButton, ToggleButtonGroup } from 'react-aria-components';
import type { AudioExportPlan, AudioMatrix, AudioMatrixTrack, AudioRecipe, ExportFormat } from '../../protocol';
import { errorText } from '../session/editor-session';
import { Button } from '../ui/Button';
import { Checkbox, Segmented, SliderField } from '../ui/choices';
import { Dialog, Sheet } from '../ui/Dialog';
import { Select } from '../ui/fields';
import { Tabs } from '../ui/Tabs';
import { Group, Note } from '../workspace/panel';
import type { ExportState, ExportStore } from './export-store';

const RECIPES: { value: AudioRecipe; label: string }[] = [
  { value: 'original', label: '原唱' }, { value: 'backing', label: '留和声伴奏' },
  { value: 'instrumental', label: '纯伴奏' }, { value: 'guide', label: '弱导唱' },
];
const ORIGINAL: AudioMatrixTrack = { recipe: 'original', semitones: 0 };
const PRESETS = [
  { id: 'ktv', label: '标准 KTV 双轨', tracks: [ORIGINAL, { recipe: 'instrumental', semitones: 0 }] },
  { id: 'practice', label: '练歌三轨', tracks: [ORIGINAL, { recipe: 'instrumental', semitones: 0 }, { recipe: 'guide', semitones: 0 }] },
  { id: 'keys', label: '男女升降调包', tracks: [ORIGINAL, ...([-3, 0, 3].map(semitones => ({ recipe: 'instrumental' as const, semitones })))], pitched: true },
  { id: 'custom', label: '自定义' },
] satisfies { id: string; label: string; tracks?: AudioMatrixTrack[]; pitched?: boolean }[];

const sameTrack = (a: AudioMatrixTrack | undefined, b: AudioMatrixTrack) => a?.recipe === b.recipe && a.semitones === b.semitones;
const toneLabel = (tone: number) => tone === 0 ? '原调' : tone > 0 ? `+${tone}` : String(tone);
const trackLabel = (track: AudioMatrixTrack) => `${RECIPES.find(recipe => recipe.value === track.recipe)?.label} ${toneLabel(track.semitones)}`;
const toDb = (percent: number) => percent === 0 ? -60 : 20 * Math.log10(percent / 100);
const toPercent = (db: number) => db <= -60 ? 0 : Math.round(100 * Math.pow(10, db / 20));
const gainText = (percent: number) => percent === 0 ? '0% (静音)' : `${percent}% (${toDb(percent).toFixed(1)} dB)`;

export function defaultAudioMatrix(): AudioMatrix {
  return { outputMode: 'multitrack', tracks: [ORIGINAL], stage1ModelId: 'uvr-inst-hq3', stage2ModelId: 'uvr-kara2',
    backingGainDb: toDb(85), guideGainDb: -18 };
}

function missingModels(state: ExportState, matrix: AudioMatrix, plan: AudioExportPlan | undefined): boolean {
  return !!plan?.separationStages.some(stage => {
    const id = stage === 'stage1' ? matrix.stage1ModelId : matrix.stage2ModelId;
    return !state.audioModels?.models.some(item => item.model.id === id && item.available);
  });
}

export function audioMatrixError(state: ExportState, desktop: boolean): string | undefined {
  if (!state.audioMatrix || !state.includeAudio) return undefined;
  if (!state.capabilities?.audioMatrixAvailable) return '当前后端未提供多音轨导出。';
  if (state.audioMatrix.outputMode === 'separateFiles' && !desktop) return '独立视频写入目录需要桌面应用。';
  if (state.audioPlan?.stemShifts.length && !state.capabilities.rubberBandAvailable) return state.capabilities.audioMatrixMessage ?? '当前 FFmpeg 缺少变调能力。';
  if (missingModels(state, state.audioMatrix, state.audioPlan)) return '请在多音轨配置的模型管理中准备分离模型。';
  return undefined;
}

export function AudioMatrixGroup({ store, state, hasAudio, projectName, desktop }: {
  store: ExportStore; state: ExportState; hasAudio: boolean; projectName: string; desktop: boolean;
}) {
  const [open, setOpen] = useState(false);
  if (!hasAudio || !state.includeAudio) return null;
  const matrix = state.audioMatrix;
  const selected = matrix?.tracks ?? [ORIGINAL];
  return (
    <Group title="音轨与调性">
      <div className="audio-summary">
        <div className="audio-summary-tags">
          {selected.slice(0, 4).map(track => <span className="audio-tag" key={trackLabel(track)}>{trackLabel(track)}</span>)}
          {selected.length > 4 && <span className="audio-tag">另 {selected.length - 4} 条</span>}
        </div>
        <Button size="sm" variant="outlined" icon="tune" isDisabled={!state.capabilities?.audioMatrixAvailable}
          onPress={() => { setOpen(true); void store.loadAudioModels(); }}>配置多音轨与调性</Button>
        {audioMatrixError(state, desktop) && <Note error>{audioMatrixError(state, desktop)}</Note>}
      </div>
      {open && <AudioMatrixDialog state={state} store={store} initial={matrix ?? defaultAudioMatrix()} desktop={desktop}
        projectName={projectName} onClose={() => setOpen(false)} />}
    </Group>
  );
}

function AudioMatrixDialog({ state, store, initial, desktop, projectName, onClose }: {
  state: ExportState; store: ExportStore; initial: AudioMatrix; desktop: boolean; projectName: string; onClose: () => void;
}) {
  const [draft, setDraft] = useState(initial);
  const [range, setRange] = useState(() => Math.max(3, ...initial.tracks.map(track => Math.abs(track.semitones))));
  const [preset, setPreset] = useState('custom');
  const [tab, setTab] = useState<'mix' | 'outputs'>('mix');
  const [modelsOpen, setModelsOpen] = useState(false);
  const [planned, setPlanned] = useState<{ input: AudioMatrix; plan?: AudioExportPlan; error?: string }>();
  useEffect(() => {
    if (!draft.tracks.length) return;
    const abort = new AbortController();
    void store.planAudioMatrix(draft, abort.signal).then(plan => {
      if (!abort.signal.aborted) setPlanned({ input: draft, plan });
    }, error => {
      if (!abort.signal.aborted) setPlanned({ input: draft, error: errorText(error) });
    });
    return () => abort.abort();
  }, [draft, store]);

  const result = planned?.input === draft ? planned : undefined;
  const plan = result?.plan;
  const rubberBand = !!state.capabilities?.rubberBandAvailable;
  const unavailablePitch = !rubberBand && draft.tracks.some(track => track.semitones !== 0);
  const modelsMissing = missingModels(state, draft, plan);
  const effectiveDefault = draft.defaultTrack ?? draft.tracks[0];
  const extent = Math.max(range, ...draft.tracks.map(track => Math.abs(track.semitones)));
  const tones = Array.from({ length: extent * 2 + 1 }, (_, index) => index - extent);
  const update = (patch: Partial<AudioMatrix>) => setDraft(previous => ({ ...previous, ...patch }));
  const custom = () => setPreset('custom');
  const setTracks = (tracks: AudioMatrixTrack[]) => {
    const { defaultTrack, ...rest } = draft;
    setDraft({ ...rest, tracks, ...(defaultTrack && tracks.some(track => sameTrack(defaultTrack, track)) ? { defaultTrack } : {}) });
    custom();
  };
  const move = (index: number, change: -1 | 1) => {
    const tracks = [...draft.tracks];
    [tracks[index], tracks[index + change]] = [tracks[index + change]!, tracks[index]!];
    setTracks(tracks);
  };
  const message = !draft.tracks.length ? '请选择至少一条音轨。' : result?.error
    ?? (unavailablePitch ? state.capabilities?.audioMatrixMessage ?? '当前 FFmpeg 缺少变调能力。'
      : plan ? `分离 ${plan.separationStages.length} 阶段 · 变调 ${plan.stemShifts.length} 次 · 渲染 ${plan.videoRenderCount} 次 · ${plan.outputFileCount} 个视频` : '正在计算执行计划…');
  const single = draft.outputMode === 'multitrack';

  return (
    <Dialog open onClose={onClose} title="配置多音轨与调性" className="audio-matrix-dialog"
      actions={<><span className="dnote audio-plan" aria-live="polite">{message}</span>
        <Button variant="text" onPress={onClose}>取消</Button>
        <Button variant="filled" isDisabled={!plan || unavailablePitch || (!single && !desktop)}
          onPress={() => { if (plan) { store.applyAudioMatrix(draft, plan); onClose(); } }}>应用配置</Button></>}>
      <div className="audio-dialog-toolbar">
        <ToggleButtonGroup className="audio-presets" aria-label="场景预设" selectionMode="single" disallowEmptySelection selectedKeys={[preset]}
          onSelectionChange={keys => {
            const scenario = PRESETS.find(item => keys.has(item.id));
            if (!scenario) return;
            if ('tracks' in scenario) {
              const defaults = defaultAudioMatrix();
              const { defaultTrack: _defaultTrack, ...rest } = draft;
              setDraft({ ...rest, tracks: scenario.tracks, backingGainDb: defaults.backingGainDb, guideGainDb: defaults.guideGainDb });
            }
            setPreset(scenario.id);
          }}>
          {PRESETS.map(item => <ToggleButton className="audio-tag audio-preset" key={item.id} id={item.id}
            isDisabled={'pitched' in item && !rubberBand}>{item.label}</ToggleButton>)}
        </ToggleButtonGroup>
        <div className="audio-toolbar-actions">
          <Segmented<AudioMatrix['outputMode']> label="输出方式" size="sm" value={draft.outputMode}
            options={[{ value: 'multitrack', label: '单文件多音轨' }, { value: 'separateFiles', label: '多个视频到目录', disabled: !desktop }]}
            onChange={outputMode => {
              const { defaultTrack: _defaultTrack, ...rest } = draft;
              setDraft({ ...rest, outputMode });
            }} />
          <Button size="sm" variant="text" onPress={() => setModelsOpen(true)}>
            模型管理{modelsMissing && <span className="audio-model-badge">待准备</span>}
          </Button>
        </div>
      </div>
      <div className="audio-dialog-columns">
        <div className="audio-grid-panel">
          <div className="audio-grid-heading">
            <h3>配方 × 调性</h3>
            <Select label="调性范围" value={String(range > 6 ? 12 : range > 3 ? 6 : 3)}
              options={[3, 6, 12].map(value => ({ value: String(value), label: `±${value} 半音` }))}
              onChange={value => setRange(Number(value))} />
          </div>
          <div className="audio-matrix-scroll" tabIndex={0} aria-label="音轨配方与调性矩阵">
            <table className="audio-matrix" data-wide={extent > 3}>
              <thead><tr><th scope="col">配方</th>{tones.map(tone => <th scope="col" key={tone}>{toneLabel(tone)}</th>)}</tr></thead>
              <tbody>{RECIPES.map(recipe => <tr key={recipe.value}>
                <th scope="row">{recipe.label}</th>
                {tones.map(tone => {
                  const track = { recipe: recipe.value, semitones: tone };
                  const selected = draft.tracks.some(item => sameTrack(item, track));
                  return <td key={tone} data-original={tone === 0}><div className="audio-cell">
                    <Checkbox label={trackLabel(track)} checked={selected} disabled={tone !== 0 && !rubberBand && !selected}
                      onChange={checked => setTracks(checked ? [...draft.tracks, track]
                        : draft.tracks.filter(item => !sameTrack(item, track)))} />
                    {single && selected && <DefaultStar track={track} selected={sameTrack(effectiveDefault, track)}
                      onPress={() => update({ defaultTrack: track })} />}
                  </div></td>;
                })}
              </tr>)}</tbody>
            </table>
          </div>
          {!rubberBand && <Note>{state.capabilities?.audioMatrixMessage ?? '当前 FFmpeg 仅支持原调输出。'}</Note>}
          {single && <p className="audio-matrix-hint">星标指定默认播放轨。</p>}
        </div>
        <div className="audio-matrix-side">
          <Tabs label="音轨设置" value={tab} options={[{ value: 'mix', label: '混音微调' }, { value: 'outputs', label: '输出清单' }]}
            onChange={setTab}>
            {value => value === 'mix' ? <div className="audio-mix">
              <SliderField label="和声" min={0} max={199} step={1} value={toPercent(draft.backingGainDb)} format={gainText}
                onCommit={percent => { update({ backingGainDb: toDb(percent) }); custom(); }} />
              <Note>推荐 70%–90%，可减轻残响与串音。影响留和声伴奏和弱导唱。</Note>
              <SliderField label="导唱" min={0} max={100} step={1} value={toPercent(draft.guideGainDb)} format={gainText}
                onCommit={percent => { update({ guideGainDb: toDb(percent) }); custom(); }} />
              <Note>仅影响弱导唱。0% 为静音。</Note>
            </div> : <div className="audio-output-list">
              <p>{single ? '播放顺序' : `输出子文件夹 · ${projectName}`}</p>
              {!draft.tracks.length && <Note>勾选音轨后在此预览。</Note>}
              <ol>{draft.tracks.map((track, index) => <li key={trackLabel(track)}>
                <span title={single ? trackLabel(track) : fileName(track, index, state.format)}>{single ? trackLabel(track) : fileName(track, index, state.format)}</span>
                {single && <div className="audio-track-actions">
                  <DefaultStar track={track} selected={sameTrack(effectiveDefault, track)} onPress={() => update({ defaultTrack: track })} />
                  <Button size="sm" variant="text" aria-label={`上移 ${trackLabel(track)}`} isDisabled={index === 0} onPress={() => move(index, -1)}>↑</Button>
                  <Button size="sm" variant="text" aria-label={`下移 ${trackLabel(track)}`} isDisabled={index === draft.tracks.length - 1} onPress={() => move(index, 1)}>↓</Button>
                </div>}
              </li>)}</ol>
            </div>}
          </Tabs>
        </div>
      </div>
      {modelsOpen && <ModelManager state={state} store={store} draft={draft} update={update} onClose={() => setModelsOpen(false)} />}
    </Dialog>
  );
}

function DefaultStar({ track, selected, onPress }: { track: AudioMatrixTrack; selected: boolean; onPress: () => void }) {
  return <ToggleButton className="audio-star" aria-label={`默认播放轨 ${trackLabel(track)}`} isSelected={selected} onPress={onPress}>
    {selected ? '★' : '☆'}
  </ToggleButton>;
}

function fileName(track: AudioMatrixTrack, index: number, format: ExportFormat) {
  const tone = track.semitones > 0 ? `+${track.semitones}` : track.semitones;
  return `${String(index + 1).padStart(2, '0')}-${track.recipe}-${tone}.${format === 'opaqueMp4' ? 'mp4' : 'mov'}`;
}

function ModelManager({ state, store, draft, update, onClose }: {
  state: ExportState; store: ExportStore; draft: AudioMatrix; update: (patch: Partial<AudioMatrix>) => void; onClose: () => void;
}) {
  const importId = useRef('');
  const modelFile = useRef<HTMLInputElement>(null);
  const metadataFile = useRef<HTMLInputElement>(null);
  return <Sheet open title="模型管理" onClose={onClose} className="audio-model-sheet">
    <div className="audio-models">
      {(['stage1', 'stage2'] as const).map(stage => {
        const field = stage === 'stage1' ? 'stage1ModelId' : 'stage2ModelId';
        const id = draft[field];
        const model = state.audioModels?.models.find(item => item.model.id === id);
        return <div className="audio-model" key={stage}>
          <Select label={stage === 'stage1' ? '伴奏 / 人声' : '主唱 / 和声'} value={id}
            options={(state.audioModels?.models ?? []).filter(item => item.model.stage === stage).map(item => ({ value: item.model.id, label: item.model.name }))}
            onChange={value => update({ [field]: value })} />
          <span>{state.audioModelBusy === id ? '正在准备模型…' : model?.available ? '已校验' : '待下载或导入'}</span>
          <div className="audio-model-actions">
            {model?.model.downloadUrl && <Button size="sm" variant="text" isDisabled={!!state.audioModelBusy || model.available}
              onPress={() => void store.prepareAudioModel(id)}>下载</Button>}
            <Button size="sm" variant="text" isDisabled={!!state.audioModelBusy || !model}
              onPress={() => { importId.current = id; modelFile.current?.click(); }}>导入 ONNX</Button>
          </div>
        </div>;
      })}
      <Button size="sm" variant="outlined" isDisabled={!!state.audioModelBusy} onPress={() => metadataFile.current?.click()}>添加模型参数 JSON</Button>
      <input ref={modelFile} hidden type="file" accept=".onnx" onChange={event => {
        const file = event.target.files?.[0];
        if (file) void store.prepareAudioModel(importId.current, file);
        event.target.value = '';
      }} />
      <input ref={metadataFile} hidden type="file" accept=".json,application/json" onChange={event => {
        const file = event.target.files?.[0];
        if (file) void store.registerAudioModel(file).then(model => {
          if (model) update(model.stage === 'stage1' ? { stage1ModelId: model.id } : { stage2ModelId: model.id });
        });
        event.target.value = '';
      }} />
      {state.audioModelsError && <div role="alert"><Note error>{state.audioModelsError}</Note></div>}
    </div>
  </Sheet>;
}
