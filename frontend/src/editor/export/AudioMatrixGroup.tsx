import { useEffect, useRef, useState } from 'react';
import { ToggleButton, ToggleButtonGroup } from 'react-aria-components';
import type { AudioExportPlan, AudioMatrix, AudioMatrixTrack } from '../../protocol';
import { errorText } from '../session/editor-session';
import { Button } from '../ui/Button';
import { Checkbox, Segmented, SliderField } from '../ui/choices';
import { cls } from '../ui/cls';
import { Dialog, Sheet } from '../ui/Dialog';
import { Select } from '../ui/fields';
import { Group, Note } from '../workspace/panel';
import {
  AUDIO_PRESETS,
  ORIGINAL_TRACK,
  RECIPES,
  defaultAudioMatrix,
  expectedSeparationStages,
  gainText,
  isPlainOriginal,
  matchAudioPreset,
  missingModelsForStages,
  mixUsage,
  moveMatrixTrack,
  outputFileName,
  sameTrack,
  toDb,
  toPercent,
  toggleBatchTracks,
  toggleMatrixTrack,
  toneLabel,
  trackLabel,
} from './audio-matrix-model';
import type { ExportState, ExportStore } from './export-store';

export { defaultAudioMatrix };

export function audioMatrixError(state: ExportState, desktop: boolean): string | undefined {
  if (!state.audioMatrix || !state.includeAudio || !state.capabilities) return undefined;
  if (!state.capabilities?.audioMatrixAvailable) return '当前后端未提供多音轨导出。';
  if (state.audioMatrix.outputMode === 'separateFiles' && !desktop) return '独立视频写入目录需要桌面应用。';
  if (state.audioPlan?.stemShifts.length && !state.capabilities.rubberBandAvailable) {
    return state.capabilities.audioMatrixMessage ?? '当前后端缺少变调能力。';
  }
  if (missingModelsForStages(state.audioModels, state.audioMatrix, state.audioPlan).length > 0) {
    return '请在多音轨配置中准备所需的分离模型。';
  }
  return undefined;
}

export function AudioMatrixGroup({
  store,
  state,
  hasAudio,
  projectName,
  desktop,
  open,
  onOpen,
  onClose,
}: {
  store: ExportStore;
  state: ExportState;
  hasAudio: boolean;
  projectName: string;
  desktop: boolean;
  open: boolean;
  onOpen: () => void;
  onClose: () => void;
}) {
  if (!hasAudio) return null;
  if (!state.includeAudio) {
    return (
      <Group title="音轨与调性">
        <Note>只导出画面。重新开启“含音轨”后会沿用原有的音轨设置。</Note>
      </Group>
    );
  }
  const matrix = state.audioMatrix;
  const selected = matrix?.tracks ?? [ORIGINAL_TRACK];
  const effectiveDefault = matrix?.defaultTrack ?? selected[0] ?? ORIGINAL_TRACK;
  const available = !!state.capabilities?.audioMatrixAvailable;
  const modeSummary = !matrix
    ? available ? '普通单音轨导出，可配置伴奏或升降调。' : '普通单音轨导出。'
    : matrix.outputMode === 'multitrack'
      ? `单文件多音轨（共 ${selected.length} 轨 · 默认：${trackLabel(effectiveDefault)}）`
      : `将生成 ${selected.length} 个独立视频（渲染完成后选择目录保存）`;
  const error = audioMatrixError(state, desktop);

  return (
    <Group title="音轨与调性">
      <div className="audio-summary">
        <div className="audio-summary-tags">
          {selected.slice(0, 4).map((track) => (
            <span className="audio-tag" key={trackLabel(track)}>
              {trackLabel(track)}
            </span>
          ))}
          {selected.length > 4 && <span className="audio-tag">另 {selected.length - 4} 条</span>}
        </div>
        <Note>{modeSummary}</Note>
        <Button
          size="sm"
          variant="outlined"
          icon="tune"
          isDisabled={!state.capabilities || (!available && !matrix)}
          onPress={onOpen}
        >
          {available || !matrix ? '配置多音轨与调性' : '改用原唱原调'}
        </Button>
        {error && <Note error>{error}</Note>}
        {!matrix && state.capabilities && !available && <Note>当前后端未提供多音轨导出。</Note>}
      </div>
      {open && !available && matrix && (
        <Dialog
          open
          title="改用原唱原调？"
          onClose={onClose}
          actions={<>
            <Button variant="text" onPress={onClose}>取消</Button>
            <Button variant="filled" onPress={() => { store.clearAudioMatrix(); onClose(); }}>改用单音轨</Button>
          </>}
        >
          <Note>当前后端不支持多音轨。改用原唱原调会清除导出用的音轨与调性设置，工程音频保持不变。</Note>
        </Dialog>
      )}
      {open && available && (
        <AudioMatrixDialog
          state={state}
          store={store}
          initial={matrix ?? defaultAudioMatrix()}
          desktop={desktop}
          projectName={projectName}
          onClose={onClose}
        />
      )}
    </Group>
  );
}

function AudioMatrixDialog({
  state,
  store,
  initial,
  desktop,
  projectName,
  onClose,
}: {
  state: ExportState;
  store: ExportStore;
  initial: AudioMatrix;
  desktop: boolean;
  projectName: string;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState(initial);
  const [range, setRange] = useState(() => Math.max(3, ...initial.tracks.map((track) => Math.abs(track.semitones))));
  const [modelsOpen, setModelsOpen] = useState(false);
  const [planned, setPlanned] = useState<{ input: AudioMatrix; plan?: AudioExportPlan; error?: string }>();
  const importId = useRef('');
  const modelFile = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!draft.tracks.length) return;
    const abort = new AbortController();
    void store.planAudioMatrix(draft, abort.signal).then(
      (plan) => {
        if (!abort.signal.aborted) setPlanned({ input: draft, plan });
      },
      (error) => {
        if (!abort.signal.aborted) setPlanned({ input: draft, error: errorText(error) });
      },
    );
    return () => abort.abort();
  }, [draft, store]);

  const result = planned?.input === draft ? planned : undefined;
  const plan = result?.plan;
  const activeStages = (plan?.separationStages ?? expectedSeparationStages(draft)).filter(
    (stage): stage is 'stage1' | 'stage2' => stage === 'stage1' || stage === 'stage2',
  );
  const effectivePlan: AudioExportPlan = plan ?? {
    tracks: draft.tracks,
    separationStages: activeStages,
    stemShifts: [],
    videoRenderCount: 1,
    audioEncodeCount: draft.tracks.length,
    outputFileCount: draft.outputMode === 'multitrack' ? 1 : draft.tracks.length,
  };
  const rubberBand = !!state.capabilities?.rubberBandAvailable;
  const unavailablePitch = !rubberBand && draft.tracks.some((track) => track.semitones !== 0);
  const plainOriginal = isPlainOriginal(draft.tracks);
  const activePreset = matchAudioPreset(draft.tracks);
  const modelsLoaded = state.audioModels !== undefined;
  const checkingModels = !plainOriginal && activeStages.length > 0 && !modelsLoaded;
  const missingStages = !plainOriginal && modelsLoaded ? missingModelsForStages(state.audioModels, draft, effectivePlan) : [];
  const effectiveDefault = draft.defaultTrack ?? draft.tracks[0];
  const maxSelectedTone = Math.max(0, ...draft.tracks.map((track) => Math.abs(track.semitones)));
  const extent = Math.max(range, maxSelectedTone);
  const tones = Array.from({ length: extent * 2 + 1 }, (_, index) => index - extent);
  const single = draft.outputMode === 'multitrack';
  const defaults = defaultAudioMatrix();
  const { usesBacking, usesGuide } = mixUsage(draft.tracks);
  const gainsModified =
    Math.abs(draft.backingGainDb - defaults.backingGainDb) > 0.05 ||
    Math.abs(draft.guideGainDb - defaults.guideGainDb) > 0.05;

  const update = (patch: Partial<AudioMatrix>) => setDraft((previous) => ({ ...previous, ...patch }));
  const setTracks = (tracks: AudioMatrixTrack[]) => {
    const { defaultTrack, ...rest } = draft;
    setDraft({
      ...rest,
      tracks,
      ...(defaultTrack && tracks.some((track) => sameTrack(defaultTrack, track)) ? { defaultTrack } : {}),
    });
  };

  const applyPreset = (tracks: readonly AudioMatrixTrack[]) => {
    setTracks([...tracks]);
    const maxPresetTone = Math.max(3, ...tracks.map((track) => Math.abs(track.semitones)));
    setRange((current) => Math.max(current, maxPresetTone));
  };

  const footerNote = () => {
    if (!draft.tracks.length) return '请至少选择 1 条音轨。';
    if (plainOriginal) return '仅原调原唱 · 将按普通单音轨视频导出';
    if (!single && !desktop) return '请改选“单文件多音轨”。多个视频到目录需要桌面应用。';
    if (result?.error) return result.error;
    if (unavailablePitch) return state.capabilities?.audioMatrixMessage ?? '当前后端缺少变调能力。';
    if (checkingModels) return state.audioModelsError ? '未能读取分离模型，请重新检查。' : '正在检查所需的分离模型…';
    if (missingStages.length > 0) return '请先在右侧下载或导入所需分离模型。';
    if (!plan) return `正在检查配置…预计分离 ${activeStages.length} 阶段，生成 ${effectivePlan.outputFileCount} 个视频。`;
    return `分离 ${plan.separationStages.length} 阶段 · 变调 ${plan.stemShifts.length} 次 · 渲染 ${plan.videoRenderCount} 次 · ${plan.outputFileCount} 个视频`;
  };

  const canApply =
    plainOriginal || (!!plan && !unavailablePitch && (single || desktop) && !checkingModels && missingStages.length === 0);

  const handleApply = () => {
    if (plainOriginal) {
      store.clearAudioMatrix();
      onClose();
      return;
    }
    if (plan) {
      store.applyAudioMatrix(draft, plan);
      onClose();
    }
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title="配置多音轨与调性"
      className="audio-matrix-dialog"
      actions={
        <>
          <span className="dnote audio-plan" aria-live="polite">
            {footerNote()}
          </span>
          <Button variant="text" onPress={onClose}>
            取消
          </Button>
          <Button variant="filled" isDisabled={!canApply} onPress={handleApply}>
            应用配置
          </Button>
        </>
      }
    >
      <div className="audio-dialog-toolbar">
        <div className="audio-preset-bar">
          <ToggleButtonGroup
            className="audio-presets"
            aria-label="常用预设"
            selectionMode="single"
            selectedKeys={activePreset ? [activePreset] : []}
            onSelectionChange={(keys) => {
              const scenario = AUDIO_PRESETS.find((item) => keys.has(item.id));
              if (scenario) applyPreset(scenario.tracks);
            }}
          >
            {AUDIO_PRESETS.map((item) => (
              <ToggleButton
                className="audio-tag audio-preset"
                key={item.id}
                id={item.id}
                isDisabled={!!item.pitched && !rubberBand}
                aria-description={item.hint}
              >
                <span className="audio-preset-title">{item.label}</span>
                <span className="audio-preset-hint">{item.hint}</span>
              </ToggleButton>
            ))}
          </ToggleButtonGroup>
          <Button size="sm" variant="text" isDisabled={plainOriginal} onPress={() => setTracks([ORIGINAL_TRACK])}>
            恢复仅原唱
          </Button>
        </div>
        <div className="audio-toolbar-actions">
          <Segmented<AudioMatrix['outputMode']>
            label="输出方式"
            size="sm"
            value={draft.outputMode}
            options={[
              { value: 'multitrack', label: '单文件多音轨' },
              { value: 'separateFiles', label: '多个视频到目录', disabled: !desktop },
            ]}
            onChange={(outputMode) => {
              const { defaultTrack: _defaultTrack, ...rest } = draft;
              setDraft({ ...rest, outputMode });
            }}
          />
          <Button size="sm" variant="text" onPress={() => setModelsOpen(true)}>
            模型管理
            <span className="audio-model-dot" data-missing={missingStages.length > 0} aria-hidden />
          </Button>
        </div>
      </div>

      <div className="audio-dialog-columns">
        <div className="audio-grid-panel">
          <div className="audio-grid-heading">
            <div>
              <h3>配方 × 调性</h3>
              <p className="audio-matrix-sub">点击格子选择音轨，点击配方或半音可批量切换</p>
            </div>
            <Select
              label="调性范围"
              value={String(range > 6 ? 12 : range > 3 ? 6 : 3)}
              options={[3, 6, 12].map((value) => ({ value: String(value), label: `±${value} 半音` }))}
              onChange={(value) => setRange(Number(value))}
            />
          </div>
          <div className="audio-matrix-scroll" tabIndex={0} aria-label="音轨配方与调性矩阵">
            <table className="audio-matrix" data-wide={extent > 3}>
              <thead>
                <tr>
                  <th scope="col">配方</th>
                  {tones.map((tone) => {
                    const colDisabled = tone !== 0 && !rubberBand;
                    const colBatch = RECIPES.map((recipe) => ({ recipe: recipe.value, semitones: tone }));
                    return (
                      <th scope="col" key={tone} data-original={tone === 0}>
                        <button
                          type="button"
                          className="audio-axis-btn"
                          disabled={colDisabled}
                          title={`批量切换 ${toneLabel(tone)} 整列`}
                          aria-label={`批量切换 ${toneLabel(tone)} 整列`}
                          onClick={() => setTracks(toggleBatchTracks(draft.tracks, colBatch))}
                        >
                          {toneLabel(tone)}
                        </button>
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody>
                {RECIPES.map((recipe) => {
                  const rowBatch = tones
                    .filter((tone) => tone === 0 || rubberBand)
                    .map((semitones) => ({ recipe: recipe.value, semitones }));
                  return (
                    <tr key={recipe.value}>
                      <th scope="row">
                        <button
                          type="button"
                          className="audio-axis-btn audio-recipe-btn"
                          title={`批量切换「${recipe.label}」整行`}
                          aria-label={`批量切换「${recipe.label}」整行`}
                          onClick={() => setTracks(toggleBatchTracks(draft.tracks, rowBatch))}
                        >
                          <span>{recipe.label}</span>
                          <small>{recipe.description}</small>
                        </button>
                      </th>
                      {tones.map((tone) => {
                        const track = { recipe: recipe.value, semitones: tone };
                        const selected = draft.tracks.some((item) => sameTrack(item, track));
                        const isDefault =
                          single && !plainOriginal && draft.tracks.length > 1 && sameTrack(effectiveDefault, track);
                        return (
                          <td key={tone} data-original={tone === 0} data-default={isDefault}>
                            <div className="audio-cell">
                              <Checkbox
                                label={trackLabel(track)}
                                checked={selected}
                                disabled={tone !== 0 && !rubberBand && !selected}
                                onChange={(checked) => setTracks(toggleMatrixTrack(draft.tracks, track, checked))}
                              />
                            </div>
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <Note className="audio-grid-foot-note">
            {!rubberBand
              ? (state.capabilities?.audioMatrixMessage ?? '当前后端仅支持原调输出。')
              : range < extent
                ? `已选音轨含 ±${extent} 半音，已保留对应列。取消勾选后收起。`
                : !desktop
                  ? '「多个视频到目录」仅在桌面应用中可用。'
                  : '边框高亮格为单文件默认播放轨。'}
          </Note>
        </div>

        <div className="audio-matrix-side">
          <section className="audio-side-section" aria-label="输出清单">
            <div className="audio-side-heading">
              <h4>
                {plainOriginal
                  ? '输出清单（普通单视频）'
                  : single
                    ? `音轨清单（共 ${draft.tracks.length} 条）`
                    : `独立视频清单（共 ${draft.tracks.length} 个）`}
              </h4>
              <p className="audio-side-desc">
                {plainOriginal
                  ? '仅原调原唱，将按普通单音轨视频导出。'
                  : single
                    ? '★ 设为默认播放轨，↑ ↓ 调整音轨顺序。'
                    : `先渲染，结束后选目录写入子文件夹（${projectName}）。`}
              </p>
            </div>
            <div className="audio-output-frame">
              {!draft.tracks.length ? (
                <Note>请在左侧勾选至少一条音轨。</Note>
              ) : (
                <ol className="audio-output-list">
                  {draft.tracks.map((track, index) => (
                    <li key={trackLabel(track)}>
                      <div className="audio-track-info">
                        <span className="audio-track-title">{trackLabel(track)}</span>
                        {!single && !plainOriginal && (
                          <small className="audio-track-file">{outputFileName(track, index, state.format)}</small>
                        )}
                      </div>
                      <div className="audio-track-actions">
                        {single && !plainOriginal && draft.tracks.length > 1 && (
                          <DefaultStar
                            track={track}
                            selected={sameTrack(effectiveDefault, track)}
                            onPress={() => update({ defaultTrack: track })}
                          />
                        )}
                        {draft.tracks.length > 1 && (
                          <>
                            <Button
                              size="sm"
                              variant="text"
                              aria-label={`上移 ${trackLabel(track)}`}
                              isDisabled={index === 0}
                              onPress={() => setTracks(moveMatrixTrack(draft.tracks, index, -1))}
                            >
                              ↑
                            </Button>
                            <Button
                              size="sm"
                              variant="text"
                              aria-label={`下移 ${trackLabel(track)}`}
                              isDisabled={index === draft.tracks.length - 1}
                              onPress={() => setTracks(moveMatrixTrack(draft.tracks, index, 1))}
                            >
                              ↓
                            </Button>
                          </>
                        )}
                        <Button
                          size="sm"
                          variant="text"
                          aria-label={`移除 ${trackLabel(track)}`}
                          isDisabled={draft.tracks.length <= 1}
                          onPress={() => setTracks(toggleMatrixTrack(draft.tracks, track, false))}
                        >
                          ×
                        </Button>
                      </div>
                    </li>
                  ))}
                </ol>
              )}
            </div>
          </section>

          <section className="audio-side-section audio-mix-section" aria-label="混音参数">
            <div className="audio-side-heading">
              <div className="audio-side-title-row">
                <h4>混音参数</h4>
                <Button
                  size="sm"
                  variant="text"
                  isDisabled={!gainsModified}
                  onPress={() => update({ backingGainDb: defaults.backingGainDb, guideGainDb: defaults.guideGainDb })}
                >
                  恢复默认
                </Button>
              </div>
            </div>
            <div className="audio-mix" data-inactive={!usesBacking}>
              <SliderField
                label="和声"
                min={0}
                max={200}
                step={1}
                disabled={!usesBacking}
                value={toPercent(draft.backingGainDb)}
                format={gainText}
                onCommit={(percent) => update({ backingGainDb: toDb(percent) })}
              />
              <Note>
                {usesBacking
                  ? '推荐 70%–90%，可减轻残响与串音。'
                  : '选用留和声伴奏或弱导唱后生效。'}
              </Note>
              <div className="audio-mix-sub" data-inactive={!usesGuide}>
                <SliderField
                  label="导唱"
                  min={0}
                  max={100}
                  step={1}
                  disabled={!usesGuide}
                  value={toPercent(draft.guideGainDb)}
                  format={gainText}
                  onCommit={(percent) => update({ guideGainDb: toDb(percent) })}
                />
                <Note>
                  {usesGuide
                    ? '仅影响弱导唱。0% 时等同留和声伴奏。'
                    : '选用弱导唱后生效。'}
                </Note>
              </div>
            </div>
          </section>

          <section className="audio-side-section audio-models-inline" aria-label="分离模型准备">
            <div className="audio-side-heading">
              <div className="audio-side-title-row">
                <h4>分离模型</h4>
                <Button size="sm" variant="text" onPress={() => setModelsOpen(true)}>
                  切换 / 自定义
                </Button>
              </div>
            </div>
            <div className="audio-inline-model-list">
              {(['stage1', 'stage2'] as const).map((stage) => {
                const needed = !plainOriginal && activeStages.includes(stage);
                const id = stage === 'stage1' ? draft.stage1ModelId : draft.stage2ModelId;
                const model = state.audioModels?.models.find((item) => item.model.id === id);
                const busy = state.audioModelBusy === id;
                const stageTitle = stage === 'stage1' ? '阶段 1 · 伴奏 / 人声' : '阶段 2 · 主唱 / 和声';
                return (
                  <div
                    className="audio-inline-model"
                    key={stage}
                    data-needed={needed}
                    data-ready={needed && !!model?.available}
                  >
                    <div className="audio-inline-model-meta">
                      <strong>{stageTitle}</strong>
                      <span>{model?.model.name ?? id}</span>
                    </div>
                    {!needed ? (
                      <span className="audio-model-idle">本次无需</span>
                    ) : !modelsLoaded ? (
                      <span className="audio-model-idle">{state.audioModelsError ? '检查失败' : '检查中…'}</span>
                    ) : !model ? (
                      <Button size="sm" variant="text" onPress={() => setModelsOpen(true)}>未找到，切换模型</Button>
                    ) : model.available ? (
                      <span className="audio-model-ready">已就绪</span>
                    ) : (
                      <div className="audio-model-actions">
                        {model?.model.downloadUrl && (
                          <Button
                            size="sm"
                            variant="tonal"
                            icon="download"
                            isPending={busy}
                            isDisabled={!!state.audioModelBusy}
                            onPress={() => void store.prepareAudioModel(id)}
                          >
                            {busy ? '下载中…' : '下载'}
                          </Button>
                        )}
                        <Button
                          size="sm"
                          variant="outlined"
                          isDisabled={!!state.audioModelBusy || !model}
                          onPress={() => {
                            importId.current = id;
                            modelFile.current?.click();
                          }}
                        >
                          导入 ONNX
                        </Button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
            {state.audioModelsError && (
              <div role="alert">
                <Note error>{state.audioModelsError}</Note>
                <Button size="sm" variant="text" isDisabled={!!state.audioModelBusy} onPress={() => void store.loadAudioModels()}>重新检查模型</Button>
              </div>
            )}
            <input
              ref={modelFile}
              hidden
              type="file"
              accept=".onnx"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) void store.prepareAudioModel(importId.current, file);
                event.target.value = '';
              }}
            />
          </section>
        </div>
      </div>

      {modelsOpen && (
        <ModelManager state={state} store={store} draft={draft} update={update} onClose={() => setModelsOpen(false)} />
      )}
    </Dialog>
  );
}

function DefaultStar({ track, selected, onPress }: { track: AudioMatrixTrack; selected: boolean; onPress: () => void }) {
  return (
    <Button
      variant="ghost"
      size="sm"
      className={cls('audio-star', selected && 'is-selected')}
      aria-label={`默认播放轨 ${trackLabel(track)}`}
      aria-pressed={selected}
      onPress={onPress}
    >
      {selected ? '★' : '☆'}
    </Button>
  );
}

function ModelManager({
  state,
  store,
  draft,
  update,
  onClose,
}: {
  state: ExportState;
  store: ExportStore;
  draft: AudioMatrix;
  update: (patch: Partial<AudioMatrix>) => void;
  onClose: () => void;
}) {
  const importId = useRef('');
  const modelFile = useRef<HTMLInputElement>(null);
  const metadataFile = useRef<HTMLInputElement>(null);
  return (
    <Sheet open title="模型管理" onClose={onClose} className="audio-model-sheet">
      <div className="audio-models">
        <Note>原唱直接对整曲升降调，无需模型。阶段 1 分离伴奏与人声，阶段 2 进一步拆出和声与主唱。</Note>
        {(['stage1', 'stage2'] as const).map((stage) => {
          const field = stage === 'stage1' ? 'stage1ModelId' : 'stage2ModelId';
          const id = draft[field];
          const model = state.audioModels?.models.find((item) => item.model.id === id);
          return (
            <div className="audio-model" key={stage}>
              <Select
                label={stage === 'stage1' ? '阶段 1 · 伴奏 / 人声' : '阶段 2 · 主唱 / 和声'}
                value={id}
                options={(state.audioModels?.models ?? [])
                  .filter((item) => item.model.stage === stage)
                  .map((item) => ({ value: item.model.id, label: item.model.name }))}
                onChange={(value) => update({ [field]: value })}
              />
              <span>{state.audioModelBusy === id ? '正在准备模型…' : model?.available ? '已校验' : '待下载或导入'}</span>
              <div className="audio-model-actions">
                {model?.model.downloadUrl && (
                  <Button
                    size="sm"
                    variant="text"
                    isPending={state.audioModelBusy === id}
                    isDisabled={!!state.audioModelBusy || model.available}
                    onPress={() => void store.prepareAudioModel(id)}
                  >
                    下载
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="text"
                  isDisabled={!!state.audioModelBusy || !model}
                  onPress={() => {
                    importId.current = id;
                    modelFile.current?.click();
                  }}
                >
                  导入 ONNX
                </Button>
              </div>
            </div>
          );
        })}
        <Button size="sm" variant="outlined" isDisabled={!!state.audioModelBusy} onPress={() => metadataFile.current?.click()}>
          添加自定义模型参数 JSON
        </Button>
        <input
          ref={modelFile}
          hidden
          type="file"
          accept=".onnx"
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) void store.prepareAudioModel(importId.current, file);
            event.target.value = '';
          }}
        />
        <input
          ref={metadataFile}
          hidden
          type="file"
          accept=".json,application/json"
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) {
              void store.registerAudioModel(file).then((model) => {
                if (model) update(model.stage === 'stage1' ? { stage1ModelId: model.id } : { stage2ModelId: model.id });
              });
            }
            event.target.value = '';
          }}
        />
        {state.audioModelsError && (
          <div role="alert">
            <Note error>{state.audioModelsError}</Note>
          </div>
        )}
      </div>
    </Sheet>
  );
}
