import { useEffect, useMemo, useState } from 'react';
import type { ExportFormat, ExportQuality, JobResponse, ExportVideoEncoder, ProjectSettings } from '../../protocol';
import { renderDevice } from '../connection';
import {
  FORMAT_OPTIONS,
  QUALITY_OPTIONS,
  VIDEO_ENCODER_OPTIONS,
  blocked,
  readinessChecks,
  timingProblems,
  totalFrames,
  type CheckFix,
  type ReadinessCheck,
  type ReadinessInput,
} from '../model/export-readiness';
import { BACKGROUND_KIND_TEXT, audioResource, backgroundResource, formatBytes } from '../model/media';
import { RENDER_BACKEND_LABEL, recordedBackendText, resolveChoice } from '../model/render-device';
import { formatFrameRate } from '../model/settings';
import { downloadName, exportFooterMode, isTerminal, jobStateText } from '../model/render-job';
import { formatTime, frameStartUs, type FrameRate } from '../model/time';
import { errorText, type EditorSession, type EditorState } from '../session/editor-session';
import { useProjectResources } from '../settings/project-resources';
import { Button } from '../ui/Button';
import { RadioGroup, Segmented, Switch } from '../ui/choices';
import { saveBlob } from '../ui/download';
import { Select } from '../ui/fields';
import { useObservable } from '../ui/hooks';
import { Icon, type IconName } from '../ui/Icon';
import { Group, Note } from '../workspace/panel';
import type { ExportSample, ExportState, ExportStore } from './export-store';
import { ExportJobCard, ValidationCard, jobRunning } from './RenderJobCards';
import './export.css';
import { AudioMatrixGroup, audioMatrixError } from './AudioMatrixGroup';

const NO_BRANCHES: NonNullable<EditorState['branches']> = [];

const FORMAT_TEXT: Record<ExportFormat, string> = {
  opaqueMp4: '直接播放和上传；不透明，背景按工程设置',
  transparentProRes4444: '保留透明背景，叠到其他视频上；文件大很多',
};

/**
 * 导出页（整体设计 §5.7、W5 设计 §1、界面改版 §4 批 7）：左边一块是准备检查、格式、正式验证、任务和开始导出，
 * 右边查看实时抽帧与导出性能。从顶栏“导出视频”进入，“返回编辑”回到原来的页面。离开时任务不停（ExportStore 由 App 持有）。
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
  const includeAudio = hasAudio && exportState.includeAudio;
  const background = settings.background && settings.background.kind !== 'color' ? settings.background : undefined;

  useEffect(() => void store.loadPolicies(revision), [store, revision]);

  const policies = exportState.policies?.byBranch;
  const branches = state.branches ?? NO_BRANCHES;
  const timing = useMemo(
    () => timingProblems(branches.map((b) => ({ id: b.id, name: b.name, role: b.role, timingMode: b.timingMode, animationPolicy: policies?.[b.id] })), state.linesByBranch),
    [branches, state.linesByBranch, policies],
  );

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
    timing,
    branchName: (id) => branches.find((b) => b.id === id)?.name ?? id,
    validation: validationStatus(exportState, revision),
  };
  const checks = readinessChecks(input);
  const desktop = !!window.makoDesktopFiles?.pickExportDirectory;
  const matrixError = includeAudio ? audioMatrixError(exportState, desktop) : undefined;
  const isBlocked = blocked(checks) || !!matrixError;

  const device = useObservable(renderDevice.state$);
  const target = resolveChoice(device.preference, device.backends).target;
  const summary = [
    `${settings.canvasWidth} × ${settings.canvasHeight}`,
    formatFrameRate(rate),
    frames !== undefined ? `${frames} 帧` : '时长未定',
    includeAudio ? '含音轨' : '不含音轨',
    target ? RENDER_BACKEND_LABEL[target] : '后端默认设备',
  ].join('，');

  return (
    <div className="export-page">
      <aside className="export-form" aria-label="导出设置">
        <div className="export-sections">
          <Group
            title="准备检查"
            extra={
              exportState.capabilities === null && (
                <Button variant="text" size="sm" icon="refresh" onPress={() => void store.loadCapabilities()}>
                  重新读取导出能力
                </Button>
              )
            }
          >
            <ReadinessList checks={checks} onFix={props.onFix} />
          </Group>
          <FormatGroup store={store} exportState={exportState} hasAudio={hasAudio} />
          <AudioMatrixGroup store={store} state={exportState} hasAudio={hasAudio} projectName={state.summary.name} desktop={desktop} />
          <ValidationCard store={store} exportState={exportState} revision={revision} frames={frames} />
          <ExportJobCard store={store} exportState={exportState} revision={revision} />
        </div>
        <div className="export-go">
          <span className="export-sum">{summary}</span>
          {isBlocked && <Note>{matrixError ?? '准备检查里还有阻断项，处理之后才能开始导出。'}</Note>}
          <ExportActions store={store} exportState={exportState} revision={revision} projectName={state.summary.name} blocked={isBlocked} includeAudio={includeAudio} />
        </div>
      </aside>
      <ExportStage
        exportState={exportState}
        settings={settings}
        rate={rate}
        frames={frames}
        store={store}
        backgroundText={BACKGROUND_KIND_TEXT[settings.background?.kind ?? 'color']}
      />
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

/** 一项一行：图标、名称、说明、去修复；注意项与阻断项带底色。 */
function ReadinessList(props: { checks: readonly ReadinessCheck[]; onFix: (fix: CheckFix) => void }) {
  return (
    <ul className="readiness-list">
      {props.checks.map((check) => (
        <li key={check.id} className="ck" data-check={check.id} data-level={check.level}>
          <Icon name={LEVEL_ICON[check.level]} label={LEVEL_TEXT[check.level]} />
          <span className="ck-title">{check.title}</span>
          <span className="ck-text">{check.text}</span>
          {check.fix && check.level !== 'ok' ? (
            <Button variant="text" size="sm" onPress={() => props.onFix(check.fix!)}>
              {check.fix.kind === 'lyrics' ? '去歌词页' : '去设置'}
            </Button>
          ) : (
            <span />
          )}
        </li>
      ))}
    </ul>
  );
}

function FormatGroup(props: { store: ExportStore; exportState: ExportState; hasAudio: boolean }) {
  const { store, exportState } = props;
  const caps = exportState.capabilities;
  const formats = FORMAT_OPTIONS.map((o) => ({ value: o.value, label: o.label, description: FORMAT_TEXT[o.value], disabled: !!caps && !caps.formats.includes(o.value) }));
  const qualities = QUALITY_OPTIONS.map((o) => ({ value: o.value, label: o.label, disabled: !!caps?.qualities && !caps.qualities.includes(o.value) }));
  const encoders = VIDEO_ENCODER_OPTIONS.filter(({ value }) => !caps?.videoEncoders || value === 'auto' || value === 'software' || caps.videoEncoders.includes(value));
  return (
    <Group title="格式">
      <RadioGroup<ExportFormat> label="格式" hideLabel variant="card" value={exportState.format} options={formats} onChange={(v) => store.setFormat(v)} />
      <div className="export-opts">
        <Select<ExportQuality>
          label="质量"
          labelPlacement="side"
          className="export-quality"
          value={exportState.quality ?? 'standard'}
          options={qualities}
          onChange={(v) => store.setQuality(v)}
        />
        <Switch label="含音轨" checked={props.hasAudio && exportState.includeAudio} disabled={!props.hasAudio} onChange={(v) => store.setIncludeAudio(v)} />
      </div>
      {exportState.format === 'opaqueMp4' && (
        <Select<ExportVideoEncoder>
          label="编码器"
          labelPlacement="side"
          value={exportState.videoEncoder ?? 'auto'}
          options={encoders}
          onChange={(v) => store.setVideoEncoder(v)}
        />
      )}
    </Group>
  );
}

/** 底部的主操作区：导出成功后突出“下载成片”并提供次级“重新导出”；工程已修改时突出“重新导出”并保留“下载旧成片”。 */
function ExportActions(props: {
  store: ExportStore;
  exportState: ExportState;
  revision: string;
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
    stale: !!track?.job.input?.sourceRevision && track.job.input.sourceRevision !== props.revision,
  });
  const canExport = !props.blocked && !running && !downloading && !!exportState.capabilities?.enabled;

  const download = async () => {
    setDownloading(true);
    setDownloadError(undefined);
    try {
      if (fileSet && jobId) {
        const directory = await window.makoDesktopFiles?.pickExportDirectory();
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
    if (!props.includeAudio || exportState.audioMatrix?.outputMode !== 'separateFiles') {
      await store.startExport(props.includeAudio);
      return;
    }
    setDownloading(true);
    setDownloadError(undefined);
    try {
      const directory = await window.makoDesktopFiles?.pickExportDirectory();
      if (!directory) return;
      await store.startExport(props.includeAudio);
      const completed = store.state.exportJob;
      if (completed?.job.state === 'succeeded' && completed.job.jobId !== jobId && completed.exportReport?.audioMatrix?.fileSet === 'files-v1')
        setOutput({ jobId: completed.job.jobId, ...await store.writeExportFiles(directory.id, props.projectName) });
    } catch (error) {
      setDownloadError(errorText(error));
    } finally {
      setDownloading(false);
    }
  };

  if (mode === 'download' || mode === 'staleDownload') {
    const downloadPrimary = mode === 'download';
    const downloadButton = (
      <Button
        variant={downloadPrimary ? 'filled' : 'outlined'}
        size="lg"
        icon={fileSet ? 'folder_open' : 'download'}
        className={downloadPrimary ? 'export-primary' : 'export-secondary'}
        isPending={downloading}
        isDisabled={downloading}
        onPress={() => saved ? void window.makoDesktopFiles?.revealInFolder(saved) : void download()}
      >
        {fileSet ? (saved ? '在文件夹中显示' : '选择目录并保存') : downloadPrimary ? '下载成片' : '下载旧成片'}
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
  if (!job || job.state === 'queued') return '待命';
  if (job.state === 'failed') return '导出失败';
  if (isTerminal(job.state)) return jobStateText(job.state);
  if (job.state === 'committing') return '校验产物';
  switch (job.progress?.stage) {
    case 'probing': return '探测媒体';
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
  if (encoder === 'libx264') return encoder + ' · 软件';
  if (['h264_nvenc', 'h264_vaapi', 'h264_qsv', 'h264_amf'].includes(encoder)) return encoder + ' · 硬件';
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
  backgroundText: string;
}) {
  const { exportJob, livePreviewEnabled, livePreview, exportTelemetry } = props.exportState;
  const [view, setView] = useState<DashboardView>('overview');
  const job = exportJob?.job;
  const input = job?.input;
  const rate = input ? { numerator: input.frameRateNumerator, denominator: input.frameRateDenominator } : props.rate;
  const sample = exportTelemetry?.samples.at(-1);
  const completed = exportJob?.exportReport?.framesWritten ?? Math.max(job?.progress?.completedFrames ?? 0, sample?.completedFrames ?? 0);
  const total = input?.framesPerOutput ?? (job?.progress?.totalFrames || sample?.totalFrames || props.frames);
  const time = job?.progress?.timeUs !== undefined ? Number(job.progress.timeUs) : frameStartUs(Math.max(0, completed - 1), rate);
  const frameText = livePreview?.frameIndex === undefined ? '抽帧' : `第 ${livePreview.frameIndex + 1} 帧`;
  const terminal = job && isTerminal(job.state);
  return (
    <section className="export-stage stage-zone" aria-label="实时导出预览与性能">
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
          {livePreviewEnabled && livePreview?.url ? (
            <>
              <img src={livePreview.url} alt="当前导出抽帧" />
              <figcaption className="tnum">{frameText}{livePreview.timeUs !== undefined && ` · ${formatTime(livePreview.timeUs)}`}</figcaption>
            </>
          ) : (
            <div className="export-frame-placeholder">
              <Icon name="movie" />
              <strong>{!livePreviewEnabled ? '实时抽帧已关闭' : !job ? '导出帧预览' : terminal ? '暂无抽帧画面' : '等待导出帧'}</strong>
              <span className="tnum">{input?.canvasWidth ?? props.settings.canvasWidth} × {input?.canvasHeight ?? props.settings.canvasHeight} · {formatFrameRate(rate)}</span>
              <span>{total !== undefined ? `共 ${total} 帧` : '时长未定'} · 背景：{props.backgroundText}</span>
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
  const eta = finished ? EMPTY : duration(metrics?.etaSeconds);
  const cpu = metrics?.cpuUtilizationPercent;
  const gpu = metrics?.gpuUtilizationPercent;
  const previewIndex = metrics?.previewFrameIndex ?? state.livePreview?.frameIndex;
  const previewCount = previewIndex === undefined ? undefined : previewIndex + 1;

  return (
    <section className="export-performance" aria-label="导出性能">
      <div className="export-hardware">
        <span>渲染设备 <b>{device}</b></span>
        <span>编码器 <b>{encoder}</b></span>
        <span>{lanes === EMPTY ? '并行通道 —' : lanes}</span>
      </div>
      <div className="export-kpis tnum">
        <Kpi label="实时速度" value={reading(liveFps, 1, ' FPS')} detail={`${multiplier} 实时`} />
        <Kpi label="峰值 / 最低 FPS" value={extrema} detail={`平均 ${average} FPS`} />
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
              ['实时 / 平均 FPS', `${reading(metrics?.instantFps)} / ${average}`], ['峰值 / 最低 FPS', extrema],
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
      <figcaption><h3>FPS 趋势</h3><span className="tnum">峰值 {reading(peak)} · 最低 {reading(low)}</span></figcaption>
      {first && last ? (
        <>
          <svg viewBox="0 0 400 88" preserveAspectRatio="none" role="img" aria-label={`FPS 趋势，峰值 ${reading(peak)}，最低 ${reading(low)}，平均 ${reading(average)}`}>
            <polygon points={`${x(first.time)},84 ${line} ${x(last.time)},84`} fill="currentColor" opacity=".1" />
            {average !== undefined && <line x1="0" x2="400" y1={y(average)} y2={y(average)} stroke="currentColor" strokeDasharray="4 4" opacity=".55" vectorEffect="non-scaling-stroke" />}
            <polyline points={line} fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
            <circle cx={x(last.time)} cy={y(last.fps)} r="2.5" fill="currentColor" />
          </svg>
          <div className="export-chart-axis tnum"><span>{duration(first.time)}</span><span>平均 {reading(average)} FPS</span><span>{duration(last.time)}</span></div>
        </>
      ) : <p>等待 FPS 采样</p>}
    </figure>
  );
}
