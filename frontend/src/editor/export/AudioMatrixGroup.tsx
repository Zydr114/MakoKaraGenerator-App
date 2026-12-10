import { useRef, useState } from 'react';
import type { AudioMatrix, AudioRecipe } from '../../protocol';
import { Button } from '../ui/Button';
import { Checkbox, RadioGroup, SliderField, Switch } from '../ui/choices';
import { Select } from '../ui/fields';
import { Group, Note } from '../workspace/panel';
import type { ExportState, ExportStore } from './export-store';

const RECIPES: { value: AudioRecipe; label: string }[] = [
  { value: 'original', label: '原唱' }, { value: 'backing', label: '留和声伴奏' },
  { value: 'instrumental', label: '纯伴奏' }, { value: 'guide', label: '弱导唱' },
];

export function audioMatrixError(state: ExportState): string | undefined {
  if (!state.audioMatrixEnabled || !state.includeAudio) return undefined;
  if (!state.capabilities?.audioMatrixAvailable) return '当前后端未提供多音轨导出。';
  if (!state.audioMatrix?.tracks.length) return '请至少选择一条音轨。';
  if (state.audioPlanError) return state.audioPlanError;
  if (!state.audioPlan) return '正在计算音轨执行计划。';
  if (state.audioPlan.stemShifts.length && !state.capabilities.rubberBandAvailable)
    return state.capabilities.audioMatrixMessage ?? '当前 FFmpeg 缺少 rubberband 升降调能力。';
  for (const stage of state.audioPlan.separationStages) {
    const id = stage === 'stage1' ? state.audioMatrix.stage1ModelId : state.audioMatrix.stage2ModelId;
    if (!state.audioModels?.models.some(item => item.model.id === id && item.available)) return '请准备执行计划所需的分离模型。';
  }
  return undefined;
}

export function AudioMatrixGroup({ store, state, hasAudio }: { store: ExportStore; state: ExportState; hasAudio: boolean }) {
  const [range, setRange] = useState(3);
  const modelFile = useRef<HTMLInputElement>(null);
  const metadataFile = useRef<HTMLInputElement>(null);
  const [importId, setImportId] = useState('');
  const matrix = state.audioMatrix;
  const selected = matrix?.tracks ?? [];
  const extent = Math.max(range, ...selected.map(track => Math.abs(track.semitones)));
  const tones = Array.from({ length: extent * 2 + 1 }, (_, index) => index - extent);
  const error = audioMatrixError(state);
  const gain = (value: number) => value <= -60 ? '静音' : `${value > 0 ? '+' : ''}${value} dB`;
  return (
    <Group title="音轨配方与调性">
      <Switch label="批量导出音轨" checked={!!state.audioMatrixEnabled} disabled={!hasAudio || !state.includeAudio || !state.capabilities?.audioMatrixAvailable}
        onChange={enabled => void store.setAudioMatrixEnabled(enabled)} />
      {state.audioMatrixEnabled && matrix && <div className="audio-matrix-settings">
        <RadioGroup<AudioMatrix['outputMode']> label="输出方式" value={matrix.outputMode} options={[
          { value: 'multitrack', label: '单文件多音轨视频' },
          { value: 'separateFiles', label: '多个独立视频', description: '打包为 ZIP 下载' },
        ]} onChange={outputMode => store.setAudioMatrix({ outputMode })} />
        <Select label="调性范围" value={String(range)} options={[3, 6, 12].map(value => ({ value: String(value), label: `±${value} 半音` }))}
          onChange={value => setRange(Number(value))} />
        <div className="audio-matrix-scroll" tabIndex={0} aria-label="音轨配方与调性矩阵，可横向滚动">
          <table className="audio-matrix">
            <thead><tr><th scope="col">配方</th>{tones.map(tone => <th scope="col" key={tone}>{toneLabel(tone)}</th>)}</tr></thead>
            <tbody>{RECIPES.map(recipe => <tr key={recipe.value}>
              <th scope="row">{recipe.label}</th>
              {tones.map(tone => <td key={tone} data-original={tone === 0}>
                <Checkbox label={<span className="sr-only">{recipe.label} {toneLabel(tone)}</span>}
                  checked={selected.some(track => track.recipe === recipe.value && track.semitones === tone)}
                  disabled={tone !== 0 && !state.capabilities?.rubberBandAvailable}
                  onChange={checked => store.toggleAudioTrack({ recipe: recipe.value, semitones: tone }, checked)} />
              </td>)}
            </tr>)}</tbody>
          </table>
        </div>
        {state.capabilities?.audioMatrixAvailable && !state.capabilities.rubberBandAvailable &&
          <Note>{state.capabilities.audioMatrixMessage ?? '当前 FFmpeg 缺少 rubberband 滤镜，暂时只能导出原调。'}</Note>}
        <SliderField label="和声" min={-60} max={6} step={1} value={matrix.backingGainDb} format={gain}
          onCommit={backingGainDb => store.setAudioMatrix({ backingGainDb })} />
        <SliderField label="导唱" min={-60} max={0} step={1} value={matrix.guideGainDb} format={gain}
          onCommit={guideGainDb => store.setAudioMatrix({ guideGainDb })} />
        <Note>和声用于留和声伴奏与弱导唱，导唱用于弱导唱。最左端为静音。</Note>
        {state.audioPlan && <p className="audio-plan" aria-live="polite">
          已选 {selected.length} 条音轨，分离 {state.audioPlan.separationStages.length} 阶段，变调 {state.audioPlan.stemShifts.length} 次，
          画面渲染 {state.audioPlan.videoRenderCount} 次，输出 {state.audioPlan.outputFileCount} 个视频
        </p>}
        <details className="audio-models">
          <summary>分离模型</summary>
          {(['stage1', 'stage2'] as const).map(stage => {
            const id = stage === 'stage1' ? matrix.stage1ModelId : matrix.stage2ModelId;
            const model = state.audioModels?.models.find(item => item.model.id === id);
            return <div className="audio-model" key={stage}>
              <Select label={stage === 'stage1' ? '伴奏 / 人声' : '主唱 / 和声'} value={id}
                options={(state.audioModels?.models ?? []).filter(item => item.model.stage === stage).map(item => ({ value: item.model.id, label: item.model.name }))}
                onChange={value => store.setAudioMatrix(stage === 'stage1' ? { stage1ModelId: value } : { stage2ModelId: value })} />
              <span>{state.audioModelBusy === id ? '正在准备模型…' : model?.available ? '已校验' : '待下载或导入'}</span>
              <div className="audio-model-actions">
                {model?.model.downloadUrl && <Button size="sm" variant="text" isDisabled={!!state.audioModelBusy || model.available}
                  onPress={() => void store.prepareAudioModel(id)}>下载</Button>}
                <Button size="sm" variant="text" isDisabled={!!state.audioModelBusy} onPress={() => { setImportId(id); modelFile.current?.click(); }}>导入 ONNX</Button>
              </div>
            </div>;
          })}
          <Button size="sm" variant="text" isDisabled={!!state.audioModelBusy}
            onPress={() => metadataFile.current?.click()}>添加模型参数 JSON</Button>
          <input ref={modelFile} hidden type="file" accept=".onnx" onChange={event => {
            const file = event.target.files?.[0];
            if (file) void store.prepareAudioModel(importId, file);
            event.target.value = '';
          }} />
          <input ref={metadataFile} hidden type="file" accept=".json,application/json" onChange={event => {
            const file = event.target.files?.[0];
            if (file) void store.registerAudioModel(file);
            event.target.value = '';
          }} />
          {state.audioModelsError && <div role="alert"><Note error>{state.audioModelsError}</Note></div>}
        </details>
        {error && <div role="status"><Note>{error}</Note></div>}
      </div>}
    </Group>
  );
}

function toneLabel(tone: number): string { return tone === 0 ? '原调' : `${tone > 0 ? '+' : ''}${tone}`; }
