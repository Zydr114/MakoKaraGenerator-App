import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { ExportFormat, ExportQuality, JobResponse, ExportVideoEncoder, ProjectSettings } from '../../protocol';
import { renderDevice } from '../connection';
import { FORMAT_ORDER, exportFormat, formatLabel, recordedFormat, selectedEncoder } from '../model/export-format';
import { DEFAULT_ENCODING, encodingControls } from '../model/export-encoding';
import { EncodingFields } from './EncodingFields';
import {
  QUALITY_OPTIONS,
  VIDEO_ENCODER_OPTIONS,
  qualityLabel,
  readinessChecks,
  totalFrames,
  type CheckFix,
  type ReadinessCheck,
  type ReadinessInput,
} from '../model/export-readiness';
import { BACKGROUND_KIND_TEXT, audioResource, backgroundResource, formatBytes } from '../model/media';
import { RENDER_BACKEND_LABEL, availabilityOf, recordedBackendText, resolveChoice } from '../model/render-device';
import { motionBlurText } from '../model/motion-blur';
import { formatFrameRate } from '../model/settings';
import { downloadName, exportFooterMode, isTerminal, jobStateText, stageText } from '../model/render-job';
import { formatTime, frameStartUs, type FrameRate } from '../model/time';
import { errorText, type EditorSession, type EditorState } from '../session/editor-session';
import { undoAction } from '../session/undo-action';
import { toast } from '../ui/feedback';
import { MotionBlurFields } from '../settings/MotionBlurFields';
import { useProjectResources } from '../settings/project-resources';
import { Button } from '../ui/Button';
import { Segmented, Switch } from '../ui/choices';
import { CommitDraftProvider, type CommitDraft } from '../ui/commit-drafts';
import { saveBlob } from '../ui/download';
import { Select } from '../ui/fields';
import { useObservable } from '../ui/hooks';
import { Icon, type IconName } from '../ui/Icon';
import { EstimateReviewButton } from './EstimateReviewButton';
import { Group, Note } from '../workspace/panel';
import type { ExportSample, ExportState, ExportStore } from './export-store';
import { ExportJobCard, ValidationCard, jobRunning } from './RenderJobCards';
import { AudioMatrixGroup, audioMatrixError } from './AudioMatrixGroup';
import { LYRICS_EXPORT_FEATURE, LyricsExportDialog } from './LyricsExportDialog';

/**
 * 待机时并排显示导出设置和准备检查。任务开始后优先显示进度和性能。
 * App 持有 ExportStore，离开本页不取消任务，也不自动导出。
 */
export function ExportPage(props: { session: EditorSession; store: ExportStore; onFix: (fix: CheckFix) => void }) {
  const { session, store } = props;
  const state = useObservable(session.state$);
  const exportState = useObservable(store.state$);
  const settings = state.settings;
  if (!settings) {
    return (
      <div className="export-page">
        <aside className="export-form">
          <Note className="export-unavailable">后端没有提供工程设置的读取，不能导出。</Note>
        </aside>
      </div>
    );
  }
  return <ExportWork session={session} store={store} state={state} exportState={exportState} settings={settings} onFix={props.onFix} />;
}

interface WorkProps {
  session: EditorSession;
  store: ExportStore;
  state: EditorState;
  exportState: ExportState;
  settings: ProjectSettings;
  onFix: (fix: CheckFix) => void;
}

function ExportWork(props: WorkProps) {
  const { session, store, state, exportState, settings } = props;
  const revision = state.summary.projectRevision;
  const { resources } = useProjectResources(session, true);
  const rate: FrameRate = { numerator: settings.frameRateNumerator, denominator: settings.frameRateDenominator };
  const durationUs = settings.outputDurationUs !== undefined ? Number(settings.outputDurationUs) : undefined;
  const frames = durationUs !== undefined && durationUs > 0 ? totalFrames(durationUs, rate) : undefined;
  const hasAudio = !!state.summary.audioAssetId;
  const format = exportFormat(exportState.format, exportState.capabilities);
  const includeAudio = hasAudio && exportState.includeAudio && format.supportsAudio;
  const background = settings.background && settings.background.kind !== 'color' ? settings.background : undefined;

  useEffect(() => void store.loadPolicies(revision), [store, revision]);

  const review = store.timingReview();
  const waiting = review.status === 'checking' || review.status === 'stale';
  const input: ReadinessInput = {
    capabilities: exportState.capabilities,
    ...(exportState.capabilitiesError ? { capabilitiesError: exportState.capabilitiesError } : {}),
    format: exportState.format,
    includeAudio,
    canvasWidth: settings.canvasWidth,
    canvasHeight: settings.canvasHeight,
    frameRate: rate,
    ...(durationUs !== undefined ? { outputDurationUs: durationUs } : {}),
    hasAudio,
    resources,
    ...withValue('audioResource', resources ? audioResource(resources) : undefined),
    ...withValue('backgroundResource', resources && background ? backgroundResource(resources, background.resourceId) : undefined),
    hasBackgroundMedia: !!background,
    timing: review.problems,
    timingStatus: review.status,
    branchName: id => state.branches?.find(b => b.id === id)?.name ?? (id === state.branchId ? '主歌词' : id),
    validation: validationStatus(exportState, revision),
  };
  const checks = readinessChecks(input);
  const encoding = encodingControls(format, exportState.videoEncoder, includeAudio, exportState.encodingDraft);
  if (encoding?.error) checks.push({ id: 'encoding', level: 'block', title: '专业参数', text: encoding.error });
  const [motionDrafts, setMotionDrafts] = useState<Record<string, CommitDraft>>({});
  const override = exportState.motionBlurOverride;
  const motion = override ?? settings.motionBlur;
  if (override?.enabled && Object.values(motionDrafts).some(draft => draft.problem)) {
    checks.push({ id: 'motionBlur', level: 'block', title: '运动模糊', text: '请修正快门角度或采样次数。' });
  }
  const desktop = !!window.makoDesktopFiles?.pickExportDirectory;
  const matrixError = includeAudio ? audioMatrixError(exportState, desktop) : undefined;
  if (matrixError) checks.push({ id: 'matrix', title: '多音轨', text: matrixError, level: 'block' });
  const track = exportState.exportJob;
  const running = jobRunning(track) || !!exportState.submitting?.export;
  const [lyricsOpen, setLyricsOpen] = useState(false);
  const [matrixOpen, setMatrixOpen] = useState(false);
  const openMatrix = () => {
    setMatrixOpen(true);
    if (exportState.capabilities?.audioMatrixAvailable) void store.loadAudioModels();
  };
  const [view, setView] = useState<{ jobId: string; monitor: boolean }>();
  const sourceRevision = track?.job.input?.sourceRevision;
  const stale = !!sourceRevision && sourceRevision !== revision;
  const report = track?.exportReport;
  const submitError = exportState.submitError?.kind === 'export';
  const monitor = !!track && (jobRunning(track) || (view?.jobId === track.job.jobId ? view.monitor : !!report && !stale && !submitError));
  const sections = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (sections.current) sections.current.scrollTop = 0;
  }, [track?.job.jobId, monitor, submitError]);

  const device = useObservable(renderDevice.state$);
  const target = resolveChoice(device.preference, device.backends).target;
  const deviceUnavailable = target !== undefined && availabilityOf(device.backends, target)?.available === false;
  if (deviceUnavailable) checks.push({
    id: 'device', level: 'block', title: '渲染设备不可用',
    text: `${RENDER_BACKEND_LABEL[target]} 不可用。请在顶栏切换渲染设备后重试。`,
  });
  const blockers = checks.filter((check) => check.level === 'block');
  const separate = includeAudio && exportState.audioMatrix?.outputMode === 'separateFiles';
  const audioSummary = !includeAudio ? '无音轨' : !exportState.audioMatrix ? '含音轨'
    : separate ? `${exportState.audioMatrix.tracks.length} 个独立视频` : `${exportState.audioMatrix.tracks.length} 条音轨`;
  const outputSummary = [
    format.label, audioSummary,
    ...(encoding?.options ? ['自定义编码'] : []),
    ...(motion?.enabled || override ? [`运动模糊 ${motionBlurText(motion)}`] : []),
  ].join(' · ');
  const summary = [
    outputSummary,
    `${settings.canvasWidth} × ${settings.canvasHeight}`,
    formatFrameRate(rate),
    frames !== undefined && durationUs !== undefined ? `${formatTime(durationUs)} · ${frames} 帧` : '时长未定',
  ].join(' · ');

  const sourceFormat = report?.format ?? track?.job.exportInput?.format;
  const source = recordedFormat(sourceFormat);
  const artifact = report && [
    formatLabel(report.format),
    ...(source?.supportsQuality === false ? [] : [track?.job.exportInput?.encodingOptions ? '自定义编码' : qualityLabel(report.actualQuality)]),
    report.audioMatrix?.fileSet === 'files-v1' ? `${report.audioMatrix.files.length} 个独立视频` : report.audioIncluded ? '含音轨' : '无音轨',
  ].join(' · ');
  const lyricsButton = session.supports(LYRICS_EXPORT_FEATURE) && (
    <Button icon="description" size="lg" onPress={() => setLyricsOpen(true)}>导出歌词文件</Button>
  );
  const job = <ExportJobCard store={store} exportState={exportState} revision={revision} />;
  // 仅在时长仍未确认时提供一次性取值。和工程设置使用同一条命令，不绑定未来音频，也不启动验证或导出。
  const audioUs = Number(settings.audioDurationUs);
  const canUseAudio = hasAudio && Number.isSafeInteger(audioUs) && audioUs > 0 && !state.summary.isReadOnly &&
    !durationUs && session.supportsCommand('composition.useAudioDuration');
  const useAudioTime = async () => {
    if (session.state.pendingCommands || session.state.syncing || session.state.refreshFailed) return;
    const result = await session.command({ type: 'composition.useAudioDuration' }, {
      guard: current => current === revision && session.state.summary.audioAssetId === state.summary.audioAssetId &&
        session.state.settings?.audioDurationUs === settings.audioDurationUs && !session.state.summary.isReadOnly,
    });
    if (result?.changed) toast(`输出时长已设为 ${formatTime(audioUs)}`,
      result.canUndo ? undoAction(session, result.projectRevision) : undefined);
  };
  const readiness = (
    <Group title={monitor ? '下次导出前检查' : '准备检查'} extra={
      <>{exportState.capabilities === null && (
        <Button variant="text" size="sm" icon="refresh" onPress={() => void store.loadCapabilities()}>
          重新读取导出能力
        </Button>
      )}
      {(review.status === 'stale' || review.status === 'fallback') &&
        <Button variant="text" size="sm" icon="refresh" onPress={() => {
          if (review.status === 'stale') void session.refresh();
          else void store.loadPolicies(revision);
        }}>重新核对歌词</Button>}</>
    }>
      <Readiness
        checks={checks}
        blockers={blockers}
        validationIssue={exportState.submitError?.kind === 'validation'}
        onFix={props.onFix}
        durationAction={canUseAudio && <Button variant="tonal" size="sm"
          aria-description="只设置本次工程的输出时长，更换音频后不会自动更改。"
          isDisabled={running || input.validation === 'running' || state.syncing || !!state.pendingCommands || !!state.refreshFailed}
          onPress={() => void useAudioTime()}>采用音频时长 {formatTime(audioUs)}</Button>}
        matrixAction={exportState.capabilities?.audioMatrixAvailable
          ? <Button variant="tonal" size="sm" onPress={openMatrix}>调整音轨</Button>
          : <Button variant="tonal" size="sm" onPress={() => store.setIncludeAudio(false)}>关闭音轨</Button>}
      />
      {review.status === 'ready' && state.estimates?.revision === revision &&
        <Note>本次按字数估算了 {state.estimates.targets.length} 处，工程中记为「已修改」。
          <EstimateReviewButton store={store} session={session} onFix={props.onFix} />
        </Note>}
    </Group>
  );

  return (
    <div className="export-page" data-mode={monitor ? 'monitor' : 'prepare'}>
      <aside className="export-form" aria-label="导出设置">
        <div className="export-sections" ref={sections}>
          {monitor && job}
          {track && !running && (
            <div className="export-view-toggle">
              <Button variant="text" icon={monitor ? 'tune' : 'movie'} onPress={() => setView({ jobId: track.job.jobId, monitor: !monitor })}>
                {monitor ? '调整导出设置' : '查看本次导出性能'}
              </Button>
            </div>
          )}
          {monitor && readiness}
          <div className="export-choices">
            <FormatGroup store={store} exportState={exportState} hasAudio={hasAudio} monitor={monitor} encoding={encoding} />
            {settings.motionBlur && (
              <Group title={monitor ? '下次导出的运动模糊' : '运动模糊'} hint={motionBlurText(motion)}>
                <Segmented<'inherit' | 'off' | 'custom'>
                  label="导出运动模糊" size="sm" stretch disabled={!!exportState.submitting?.export}
                  options={[{ value: 'inherit', label: '继承工程' }, { value: 'off', label: '关闭' }, { value: 'custom', label: '自定义' }]}
                  value={!override ? 'inherit' : override.enabled ? 'custom' : 'off'}
                  onChange={mode => {
                    setMotionDrafts({});
                    store.setMotionBlurOverride(mode === 'inherit' ? undefined : { ...motion, enabled: mode === 'custom' });
                  }}
                />
                {override?.enabled && (
                  <CommitDraftProvider entries={motionDrafts} clear={() => setMotionDrafts({})}
                    set={(key, draft) => setMotionDrafts(previous => {
                      const next = { ...previous };
                      if (draft) next[key] = draft;
                      else delete next[key];
                      return next;
                    })}>
                    <MotionBlurFields value={override} disabled={!!exportState.submitting?.export}
                      onChange={value => store.setMotionBlurOverride(value)} />
                  </CommitDraftProvider>
                )}
                {override && <Note>仅覆盖一次导出，任务提交成功后恢复继承工程。</Note>}
              </Group>
            )}
            <AudioMatrixGroup
              store={store} state={exportState} hasAudio={hasAudio && format.supportsAudio} projectName={state.summary.name} desktop={desktop}
              open={matrixOpen} onOpen={openMatrix} onClose={() => setMatrixOpen(false)}
            />
            {!monitor && (
              <div className="export-preview-pref">
                <Switch label="实时抽帧" checked={exportState.livePreviewEnabled} onChange={(enabled) => store.setLivePreviewEnabled(enabled)} />
                <span>{target ? RENDER_BACKEND_LABEL[target] : '后端默认设备'}</span>
              </div>
            )}
          </div>
          <div className="export-inspect">
            {!monitor && readiness}
            {!monitor && (!report || submitError) && job}
            <ValidationCard store={store} exportState={exportState} revision={revision} frames={frames} deviceUnavailable={deviceUnavailable} />
            {!monitor && report && !submitError && job}
          </div>
        </div>
        <div className="export-go">
          <div className="export-sum">
            {jobRunning(track) ? (
              <>
                <strong>{sourceFormat ? formatLabel(sourceFormat) : '正在导出'}{sourceRevision && ` · 修订 ${sourceRevision}`}</strong>
                {stale && <span className="export-old">正在导出旧修订，当前修订为 {revision}。</span>}
                <span>可以返回编辑，导出会继续运行。</span>
              </>
            ) : (
              <>
                {artifact && !running && (
                  <strong className={stale ? 'export-old' : undefined}>
                    {stale ? `旧成片 · 修订 ${sourceRevision}（当前修订 ${revision}）` : '已生成'} · {artifact}
                  </strong>
                )}
                {artifact && !running ? <span>重新导出 · {monitor ? outputSummary : summary}</span> : <strong>{summary}</strong>}
                {!monitor && <span>{separate ? '生成后选择目录，批量保存视频。' : '生成后下载成片。'}导出不会保存工程修改。</span>}
              </>
            )}
          </div>
          <div className="export-commands">
            {!monitor && lyricsButton}
            <ExportActions store={store} exportState={exportState} stale={stale} projectName={state.summary.name}
              blocked={waiting || !exportState.capabilities || blockers.length > 0} includeAudio={includeAudio} />
            {monitor && lyricsButton}
          </div>
        </div>
      </aside>
      {monitor && (
        <ExportStage
          exportState={exportState}
          settings={settings}
          rate={rate}
          frames={frames}
          store={store}
          backgroundText={source?.hasAlpha ? '透明' : !stale && source ? BACKGROUND_KIND_TEXT[settings.background?.kind ?? 'color'] : undefined}
          transparent={!!source?.hasAlpha}
        />
      )}
      {lyricsOpen && <LyricsExportDialog session={session} open onClose={() => setLyricsOpen(false)} />}
    </div>
  );
}

function withValue<K extends string, V>(key: K, value: V | undefined): { [P in K]?: V } {
  return value === undefined ? {} : ({ [key]: value } as { [P in K]?: V });
}

/** 正式验证在准备检查里的状态：验证的修订不是当前修订时算“旧的”。 */
function validationStatus(exportState: ExportState, revision: string): ReadinessInput['validation'] {
  if (exportState.submitting?.validation) return 'running';
  const track = exportState.validation;
  if (!track) return 'none';
  const { job } = track;
  if (job.state === 'queued' || job.state === 'running' || job.state === 'committing') return 'running';
  if (job.state === 'cancelled' || job.state === 'unknown') return 'none';
  if (job.input?.sourceRevision !== revision) return 'stale';
  return job.validationResult?.passed ? 'passed' : 'failed';
}

const LEVEL_TEXT: Record<ReadinessCheck['level'], string> = { ok: '通过', info: '提示', warning: '注意', block: '阻断' };
const LEVEL_ICON: Record<ReadinessCheck['level'], IconName> = { ok: 'check_circle', info: 'info', warning: 'warning', block: 'error' };

function Readiness({ checks, blockers, onFix, matrixAction, durationAction, validationIssue }: {
  durationAction: ReactNode;
  matrixAction: ReactNode;
  validationIssue: boolean;
  checks: ReadinessCheck[];
  blockers: ReadinessCheck[];
  onFix: (fix: CheckFix) => void;
}) {
  // 上一次报告可能仍在，但新发起的验证没有被确认，不能显示成已通过或从未检查。
  const items = validationIssue ? checks.map((check): ReadinessCheck => check.id === 'validation'
    ? { ...check, level: 'warning', text: '上次验证请求未能确认，请查看下方的正式验证。' }
    : check) : checks;
  const passed = items.filter((check) => check.level === 'ok');
  const notes = items.filter((check) => check.level === 'warning' || check.level === 'info');
  const checking = notes.some((check) => check.level === 'info' && ['capabilities', 'background', 'timing'].includes(check.id));
  const status = blockers.length ? 'block' : checking ? 'info' : notes.some((check) => check.level === 'warning') ? 'warning' : 'ok';
  return (
    <>
      <div className="export-readiness" data-level={status} role="status">
        <Icon name={LEVEL_ICON[status]} />
        {blockers.length ? `有 ${blockers.length} 项需要处理` : checking ? '正在检查…' : status === 'warning' ? '有注意事项，不影响提交' : '准备检查通过'}
      </div>
      {blockers.length > 0 && <ReadinessList checks={blockers} onFix={onFix} matrixAction={matrixAction} durationAction={durationAction} />}
      {notes.length > 0 && <ReadinessList checks={notes} onFix={onFix} />}
      {passed.length > 0 && (
        <details className="export-passed">
          <summary><Icon name="keyboard_arrow_down" />已通过 {passed.length} 项<span>查看详情</span></summary>
          <ReadinessList checks={passed} onFix={onFix} />
        </details>
      )}
    </>
  );
}

/** 一项一行：图标、名称、说明、去修复；注意项与阻断项带底色。 */
function ReadinessList(props: { durationAction?: ReactNode; matrixAction?: ReactNode; checks: readonly ReadinessCheck[]; onFix: (fix: CheckFix) => void }) {
  return (
    <ul className="readiness-list">
      {props.checks.map((check) => (
        <li key={check.id} className="ck" data-check={check.id} data-level={check.level}>
          <Icon name={LEVEL_ICON[check.level]} label={LEVEL_TEXT[check.level]} />
          <span className="ck-title">{check.title}</span>
          <span className="ck-text">{check.text}</span>
          {check.fix && check.level !== 'ok' ? (
            <div className="ck-actions">
              {check.id === 'duration' && props.durationAction}
              <Button variant={check.level === 'block' && !(check.id === 'duration' && props.durationAction) ? 'tonal' : 'text'}
                size="sm" aria-description={check.title} onPress={() => props.onFix(check.fix!)}>
                {check.fix.kind === 'lyrics' ? '去修复歌词' : '去设置'}
              </Button>
            </div>
          ) : check.id === 'matrix' ? props.matrixAction : null}
        </li>
      ))}
    </ul>
  );
}

function FormatGroup(props: {
  store: ExportStore; exportState: ExportState; hasAudio: boolean; monitor: boolean; encoding: ReturnType<typeof encodingControls>;
}) {
  const { store, exportState, encoding } = props;
  const caps = exportState.capabilities;
  const current = exportFormat(exportState.format, caps);
  const profiles = FORMAT_ORDER.map(value => exportFormat(value, caps));
  const purpose = current.hasAlpha ? 'alpha' : 'opaque';
  const previous = useRef<Partial<Record<'alpha' | 'opaque', ExportFormat>>>({});
  const targetFor = (alpha: boolean) => {
    const choices = profiles.filter(item => item.hasAlpha === alpha && item.enabled);
    return choices.find(item => item.format === previous.current[alpha ? 'alpha' : 'opaque']) ?? choices[0];
  };
  const formats = profiles.filter(item => item.hasAlpha === current.hasAlpha)
    .map(item => ({
      value: item.format, label: item.label, disabled: !item.enabled,
      // SelectValue 复用菜单项内容，当前格式的说明已在下方单独显示。
      ...(item.format !== current.format && { description: item.enabled ? item.detail : '当前后端不可用' }),
    }));
  const qualities = QUALITY_OPTIONS.map((o) => ({ value: o.value, label: o.label, disabled: !!caps?.qualities && !caps.qualities.includes(o.value) }));
  const hardware = current.videoEncoders.some(value => value !== 'auto' && value !== 'software');
  const encoders = VIDEO_ENCODER_OPTIONS.filter(({ value }) => current.videoEncoders.includes(value))
    .map(item => item.value === 'auto' && (encoding?.autoSoftware || !hardware) ? { ...item, label: '自动（软件编码）' } : item);
  const audioAvailable = props.hasAudio && current.supportsAudio;
  return (
    <Group title={props.monitor ? '下次导出的设置' : '视频用途'} hint={current.hasAlpha ? '移除工程背景' : '保留工程背景'}>
      <Segmented<'alpha' | 'opaque'> label="格式" stretch value={purpose} disabled={!caps?.enabled}
        options={[
          { value: 'opaque', label: '播放或上传', disabled: !profiles.some(item => !item.hasAlpha && item.enabled) },
          { value: 'alpha', label: '透明叠加', disabled: !profiles.some(item => item.hasAlpha && item.enabled) },
        ]}
        onChange={next => {
          previous.current[purpose] = exportState.format;
          const target = targetFor(next === 'alpha');
          if (target) store.setFormat(target.format);
        }} />
      <Select<ExportFormat> label="视频格式" labelPlacement="side" value={exportState.format} disabled={!caps?.enabled}
        options={formats} onChange={value => store.setFormat(value)} />
      <Note>{current.detail}</Note>
      <div className="export-opts">
        {current.supportsQuality ? (
          <Select<ExportQuality>
            label="质量"
            labelPlacement="side"
            className="export-quality"
            value={exportState.quality ?? 'standard'}
            options={qualities}
            onChange={(v) => store.setQuality(v)}
          />
        ) : <Note>固定编码质量</Note>}
        <Switch label="含音轨" checked={audioAvailable && exportState.includeAudio} disabled={!audioAvailable} onChange={(v) => store.setIncludeAudio(v)} />
      </div>
      {current.selectableEncoder && (
        <Select<ExportVideoEncoder>
          label="编码器"
          labelPlacement="side"
          value={selectedEncoder(current, exportState.videoEncoder)}
          options={encoders}
          onChange={(v) => store.setVideoEncoder(v)}
        />
      )}
      <div className="export-opts">
        {encoding && (
          <Switch label="专业参数" checked={!!exportState.encodingDraft}
            onChange={enabled => store.setEncodingDraft(enabled ? DEFAULT_ENCODING : undefined)} />
        )}
        <Switch
          label="完整解码验证（较慢）"
          checked={Boolean(exportState.fullDecodeVerification)}
          onChange={(v) => store.setFullDecodeVerification(v)}
        />
      </div>
      {encoding && exportState.encodingDraft && (
        <EncodingFields controls={encoding} draft={exportState.encodingDraft} onChange={draft => store.setEncodingDraft(draft)} />
      )}
    </Group>
  );
}

/** 底部的主操作区：导出成功后突出“下载成片”并提供次级“重新导出”；工程已修改时突出“重新导出”并保留“下载旧成片”。 */
function ExportActions(props: {
  store: ExportStore;
  exportState: ExportState;
  stale: boolean;
  projectName: string;
  blocked: boolean;
  includeAudio: boolean;
}) {
  const { store, exportState } = props;
  const track = exportState.exportJob;
  const submitting = exportState.submitting?.export;
  const running = jobRunning(track) || !!submitting;
  const [downloading, setDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState<string>();
  const [output, setOutput] = useState<{ jobId: string; displayPath: string; fileCount: number }>();
  const jobId = track?.job.jobId;
  useEffect(() => setDownloadError(undefined), [jobId]);
  const fileSet = track?.exportReport?.audioMatrix?.fileSet === 'files-v1';
  const saved = output?.jobId === jobId ? output : undefined;

  const mode = exportFooterMode({
    hasTrack: !!track,
    running,
    hasArtifact: !!track?.exportReport,
    stale: props.stale,
  });
  const canExport = !props.blocked && !running && !downloading && !!exportState.capabilities?.enabled;

  const download = async () => {
    setDownloading(true);
    setDownloadError(undefined);
    try {
      if (saved) {
        const shown = await window.makoDesktopFiles?.revealInFolder(saved);
        if (!shown) setDownloadError('无法打开文件夹，请按下方保存路径查找。');
        return;
      }
      if (fileSet && jobId) {
        if (!window.makoDesktopFiles?.pickExportDirectory) throw new Error('请在桌面应用中选择目录并保存独立视频。');
        const directory = await window.makoDesktopFiles.pickExportDirectory();
        if (directory) setOutput({ jobId, ...await store.writeExportFiles(directory.id, props.projectName) });
        return;
      }
      const content = await store.download();
      saveBlob(content.blob, downloadName(content.fileName, props.projectName, content.contentType));
    } catch (error) {
      setDownloadError(errorText(error));
    } finally {
      setDownloading(false);
    }
  };

  const start = async () => {
    await store.startExport(props.includeAudio);
  };

  if (running && !submitting) return null;

  if (mode === 'download' || mode === 'staleDownload') {
    const downloadPrimary = mode === 'download';
    const downloadLabel = fileSet
      ? saved ? (props.stale ? '显示旧成片' : '在文件夹中显示') : (props.stale ? '另存旧成片' : '选择目录并保存')
      : props.stale ? '下载旧成片' : '下载成片';
    const downloadButton = (
      <Button
        variant={downloadPrimary ? 'filled' : 'outlined'}
        size="lg"
        icon={fileSet ? 'folder_open' : 'download'}
        className={downloadPrimary ? 'export-primary' : 'export-secondary'}
        isPending={downloading}
        isDisabled={downloading}
        onPress={() => void download()}
      >
        {downloadLabel}
      </Button>
    );
    const reexportButton = (
      <Button
        variant={downloadPrimary ? 'outlined' : 'filled'}
        size="lg"
        icon="refresh"
        className={downloadPrimary ? 'export-secondary' : 'export-primary'}
        isDisabled={!canExport}
        onPress={() => void start()}
      >
        重新导出
      </Button>
    );
    return (
      <>
        <div className="export-actions">
          {downloadPrimary ? (
            <>
              {downloadButton}
              {reexportButton}
            </>
          ) : (
            <>
              {reexportButton}
              {downloadButton}
            </>
          )}
        </div>
        {downloadError && <Note error>{downloadError}</Note>}
        {saved && <Note>已将 {saved.fileCount} 个视频写入 {saved.displayPath}</Note>}
      </>
    );
  }

  return (<>
    {downloadError && <Note error>{downloadError}</Note>}
    <Button
      variant="filled"
      size="lg"
      icon="movie"
      className="export-start"
      isPending={!!submitting}
      isDisabled={!canExport}
      onPress={() => void start()}
    >
      {submitting === 'reconciling'
        ? '正在核对导出状态……'
        : submitting === 'submitting'
          ? '正在提交导出……'
          : mode === 'retry'
            ? '重新导出'
            : '开始导出'}
    </Button>
  </>);
}

type DashboardView = 'overview' | 'table';
const EMPTY = '—';

function stageLabel(job: JobResponse | undefined): string {
  if (!job) return '待命';
  if (job.state === 'queued') return jobStateText(job.state);
  if (job.state === 'failed') return '导出失败';
  if (isTerminal(job.state)) return jobStateText(job.state);
  if (job.state === 'committing') return '校验产物';
  const stage = job.progress?.stage;
  switch (stage) {
    case 'probing': return '探测媒体';
    case 'preparing-audio':
    case 'separating-vocals':
    case 'separating-lead':
    case 'pitching-audio':
    case 'mixing-audio':
    case 'remuxing': return stageText(stage);
    case 'rendering': return '渲染编码';
    case 'muxing': return '封装中';
    case 'verifying':
    case 'preparing-result':
    case 'prepared':
    case 'disposing':
    case 'committing':
    case 'completed': return '校验产物';
    default: return '校验中';
  }
}

function encoderLabel(encoder: string | undefined): string {
  if (!encoder) return EMPTY;
  if (['libx264', 'libx265', 'libvpx-vp9', 'qtrle', 'prores_ks'].includes(encoder)) return encoder + ' · 软件';
  if (/^(h264|hevc)_(nvenc|vaapi|qsv|amf)$/.test(encoder)) return encoder + ' · 硬件';
  return encoder;
}

function reading(value: number | undefined, decimals = 1, unit = ''): string {
  return value === undefined ? EMPTY : value.toFixed(decimals) + unit;
}

function duration(seconds: number | undefined): string {
  return seconds === undefined ? EMPTY : formatTime(seconds * 1_000_000, { millis: false });
}

function ExportStage(props: {
  store: ExportStore;
  exportState: ExportState;
  settings: ProjectSettings;
  rate: FrameRate;
  frames: number | undefined;
  backgroundText: string | undefined;
  transparent: boolean;
}) {
  const { exportJob, livePreviewEnabled, livePreview, lyricPreview, exportTelemetry } = props.exportState;
  const [view, setView] = useState<DashboardView>('overview');
  const [showLastFor, setShowLastFor] = useState<string>();
  const job = exportJob?.job;
  const input = job?.input;
  const rate = input ? { numerator: input.frameRateNumerator, denominator: input.frameRateDenominator } : props.rate;
  const sample = exportTelemetry?.samples.at(-1);
  const completed = exportJob?.exportReport?.framesWritten ?? Math.max(job?.progress?.completedFrames ?? 0, sample?.completedFrames ?? 0);
  const total = input?.framesPerOutput ?? (job?.progress?.totalFrames || sample?.totalFrames || props.frames);
  const timeUs = exportJob?.exportReport?.actualVideoDurationUs ?? exportJob?.exportReport?.derivedVideoDurationUs ?? job?.progress?.timeUs;
  const time = timeUs !== undefined ? Number(timeUs) : frameStartUs(Math.max(0, completed - 1), rate);
  const terminal = job && isTerminal(job.state);
  const captured = job?.state === 'succeeded' && lyricPreview?.jobId === job.jobId && lyricPreview.url ? lyricPreview : undefined;
  const showLyrics = captured && showLastFor !== captured.jobId;
  const frame = showLyrics ? captured : livePreview;
  const frameText = frame?.frameIndex === undefined ? '抽帧' : `第 ${frame.frameIndex + 1} 帧`;
  return (
    <section className="export-stage stage-zone" data-view={view} aria-label="实时导出预览与性能">
      <div className="canvasbar export-toolbar">
        <div className="export-toolbar-group">
          <span className="export-status" data-state={job?.state} role="status">{stageLabel(job)}</span>
          <span className="export-position tnum">{completed} / {total ?? EMPTY} 帧 · {formatTime(time)}</span>
        </div>
        <div className="export-toolbar-group">
          <Switch label="实时抽帧" checked={livePreviewEnabled} onChange={(enabled) => props.store.setLivePreviewEnabled(enabled)} />
          <Segmented<DashboardView>
            label="导出性能视图" size="sm" value={view}
            options={[{ value: 'overview', label: '实时视图' }, { value: 'table', label: '性能明细表' }]}
            onChange={setView}
          />
        </div>
      </div>
      <div className="export-viewport">
        <figure className="export-live-frame">
          {livePreviewEnabled && frame?.url ? (
            <>
              <img src={frame.url} alt={showLyrics ? '歌词时段抽帧' : '当前导出抽帧'} />
              <figcaption>
                <span className="tnum">{showLyrics ? '歌词时段 · ' : terminal ? '末次抽帧 · ' : ''}{frameText}{frame.timeUs !== undefined && ` · ${formatTime(frame.timeUs)}`}</span>
                {props.transparent && <span>JPEG 抽帧不显示透明度</span>}
                {captured && livePreview?.url && captured.sequence !== livePreview.sequence && (
                  <Button size="sm" variant="tonal" onPress={() => setShowLastFor(showLyrics ? captured.jobId : undefined)}>
                    {showLyrics ? '查看末次抽帧' : '回看歌词时段'}
                  </Button>
                )}
              </figcaption>
            </>
          ) : (
            <div className="export-frame-placeholder">
              <Icon name="movie" />
              <strong>{!livePreviewEnabled ? '实时抽帧已关闭' : !job ? '导出帧预览' : terminal ? '暂无抽帧画面' : '等待导出帧'}</strong>
              <span className="tnum">{input?.canvasWidth ?? props.settings.canvasWidth} × {input?.canvasHeight ?? props.settings.canvasHeight} · {formatFrameRate(rate)}</span>
              <span>{total !== undefined ? `共 ${total} 帧` : '时长未定'}{props.backgroundText && ` · 背景 ${props.backgroundText}`}</span>
            </div>
          )}
        </figure>
      </div>
      <PerformanceDashboard state={props.exportState} view={view} rate={rate} total={total} />
    </section>
  );
}

function PerformanceDashboard({ state, view, rate, total }: {
  state: ExportState;
  view: DashboardView;
  rate: FrameRate;
  total: number | undefined;
}) {
  const metrics = state.exportTelemetry?.latest;
  const samples = state.exportTelemetry?.samples ?? [];
  const job = state.exportJob?.job;
  const report = state.exportJob?.exportReport;
  const device = metrics?.renderDeviceName ?? recordedBackendText(report?.renderBackend ?? job?.exportInput?.renderBackend ?? job?.input?.renderBackend);
  const separationDevice = report?.audioMatrix?.separationDevice ?? job?.progress?.phaseDevice ?? state.exportJob?.separationDevice;
  const encoder = encoderLabel(metrics?.actualVideoEncoder);
  const lanes = metrics?.renderLanes === undefined ? EMPTY : `${metrics.renderLanes} 通道并行`;
  const liveFps = metrics?.instantFps ?? metrics?.averageFps;
  const average = reading(metrics?.averageFps);
  const extrema = `${reading(metrics?.peakFps)} / ${reading(metrics?.minFps)}`;
  const multiplier = reading(liveFps === undefined ? undefined : liveFps * rate.denominator / rate.numerator, 2, '×');
  const bytes = report?.mediaSize ?? metrics?.currentOutputBytes;
  const size = formatBytes(bytes) ?? EMPTY;
  const estimate = formatBytes(metrics?.estimatedOutputBytes);
  const completed = samples.at(-1)?.completedFrames ?? 0;
  const mediaSeconds = report ? Number(report.actualVideoDurationUs ?? report.derivedVideoDurationUs) / 1_000_000 : completed * rate.denominator / rate.numerator;
  const bitrate = reading(bytes !== undefined && mediaSeconds > 0 ? bytes * 8 / mediaSeconds / 1_000_000 : undefined, 2, ' Mbps');
  const elapsed = duration(metrics?.elapsedSeconds);
  const finished = job && isTerminal(job.state);
  const eta = finished ? EMPTY : duration(metrics?.etaSeconds ?? job?.progress?.phaseEtaSeconds);
  const cpu = metrics?.cpuUtilizationPercent;
  const gpu = metrics?.gpuUtilizationPercent;
  const previewIndex = metrics?.previewFrameIndex ?? state.livePreview?.frameIndex;
  const previewCount = previewIndex === undefined ? undefined : previewIndex + 1;

  return (
    <section className="export-performance" aria-label="导出性能">
      <div className="export-hardware">
        <span>渲染设备 <b>{device}</b></span>
        {separationDevice && <span>分离设备 <b>{separationDevice}</b></span>}
        <span>编码器 <b>{encoder}</b></span>
        <span>{lanes === EMPTY ? '并行通道 —' : lanes}</span>
      </div>
      <div className="export-kpis tnum">
        <Kpi label="实时速度" value={reading(liveFps, 1, ' FPS')} detail={`${multiplier} 实时`} />
        <Kpi label="预热后峰值 / 最低 FPS" value={extrema} detail={`渲染平均 ${average} FPS`} />
        <Kpi label="文件体积" value={size} detail={`预估 ${estimate ? '~' + estimate : EMPTY}`} />
        <Kpi label="硬件占用" value={`CPU ${reading(cpu, 0, '%')} · GPU ${reading(gpu, 0, '%')}`} detail={finished ? `总用时 ${elapsed}` : `预计剩余 ${eta}`} />
      </div>
      {view === 'overview' ? (
        <div className="export-overview">
          <FpsChart samples={samples} average={metrics?.averageFps} />
          <div className="export-utilization">
            <h3>硬件占用率</h3>
            {([['CPU', cpu], ['GPU', gpu]] as const).map(([label, percent]) => (
              <div className="export-util-row" key={label}>
                <span>{label}</span><b className="tnum">{reading(percent, 0, '%')}</b>
                <Meter percent={percent} />
              </div>
            ))}
          </div>
        </div>
      ) : (
        <table className="export-data-table tnum" aria-label="性能明细表">
          <thead><tr><th scope="col">性能指标</th><th scope="col">当前读数</th></tr></thead>
          <tbody>
            {([
              ['渲染硬件', device], ['并行通道', lanes], ['实际编码器', encoder],
              ['实时 / 平均 FPS', `${reading(metrics?.instantFps)} / ${average}`], ['预热后峰值 / 最低 FPS', extrema],
              ['实时倍率', multiplier], ['已用时间 / 预计剩余', `${elapsed} / ${eta}`],
              ['实时体积 / 预估体积', `${size} / ${estimate ?? EMPTY}`], ['等效码率', bitrate],
              ['CPU 占用率', reading(cpu, 1, '%'), cpu], ['GPU 占用率', reading(gpu, 1, '%'), gpu],
              ['抽帧预览进度', `${previewCount ?? EMPTY} / ${total ?? EMPTY} 帧`, total && previewCount !== undefined ? previewCount / total * 100 : undefined],
            ] satisfies [string, string, (number | undefined)?][]).map(([label, value, percent]) => (
              <tr key={label}>
                <th scope="row">{label}</th>
                <td>{percent !== undefined && <Meter percent={percent} />}{value}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

function Kpi({ label, value, detail }: { label: string; value: string; detail: string }) {
  return <div className="export-kpi"><span>{label}</span><strong>{value}</strong><small>{detail}</small></div>;
}

function Meter({ percent }: { percent: number | undefined }) {
  return <span className="export-meter" aria-hidden="true"><i style={{ width: `${Math.max(0, Math.min(100, percent ?? 0))}%` }} /></span>;
}

function FpsChart({ samples, average }: { samples: ExportSample[]; average: number | undefined }) {
  // 曲线保留最近采样，不像任务的 peakFps 和 minFps 那样排除预热阶段。
  const points = samples.flatMap((sample) => {
    const fps = sample.instantFps ?? sample.averageFps;
    return fps === undefined ? [] : [{ fps, time: sample.elapsedSeconds }];
  });
  const first = points.at(0);
  const last = points.at(-1);
  const rates = points.map((point) => point.fps);
  const peak = first ? Math.max(...rates) : undefined;
  const low = first ? Math.min(...rates) : undefined;
  const ceiling = Math.max(peak ?? 0, average ?? 0, 1);
  const y = (fps: number) => 84 - fps / ceiling * 78;
  const span = first && last ? last.time - first.time : 0;
  const x = (time: number) => first && span > 0 ? 2 + (time - first.time) / span * 396 : 2;
  const line = points.map(({ time, fps }) => `${x(time)},${y(fps)}`).join(' ');
  return (
    <figure className="export-chart">
      <figcaption>
        <h3>FPS 趋势{first && ` · 最近 ${points.length} 次采样`}</h3>
        {first && <span className="tnum">图内最高 {reading(peak)} · 最低 {reading(low)}</span>}
      </figcaption>
      {first && last ? (
        <>
          <svg viewBox="0 0 400 88" preserveAspectRatio="none" role="img" aria-label={`最近 ${points.length} 次采样的 FPS 趋势，图内最高 ${reading(peak)}，最低 ${reading(low)}，渲染平均 ${reading(average)}`}>
            <polygon points={`${x(first.time)},84 ${line} ${x(last.time)},84`} />
            {average !== undefined && <line x1="0" x2="400" y1={y(average)} y2={y(average)} />}
            <polyline points={line} />
            <circle cx={x(last.time)} cy={y(last.fps)} r="2.5" />
          </svg>
          <div className="export-chart-axis tnum"><span>{duration(first.time)}</span><span>渲染平均 {reading(average)} FPS</span><span>{duration(last.time)}</span></div>
        </>
      ) : <p>等待 FPS 采样</p>}
    </figure>
  );
}
