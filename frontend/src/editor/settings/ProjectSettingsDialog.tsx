import { ProjectCommitDraftProvider } from '../ui/commit-drafts';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { AnalysisCapabilities, AnalysisProgress, ProjectCommand, ProjectResource, ProjectSessionSummary, ProjectSettings } from '../../protocol';
import { client } from '../connection';
import { formatNumber, t, useI18n } from '../i18n';
import {
  BACKGROUND_FILE_ACCEPT,
  BACKGROUND_KIND_TEXT,
  FIT_OPTIONS,
  PLAYBACK_OPTIONS,
  audioResource,
  audioStatusText,
  backgroundKindOf,
  backgroundResource,
  checkProjectName,
  formatBytes,
  resourceStatusText,
  resourceUsable,
} from '../model/media';
import type { SettingsGroup } from '../model/export-readiness';
import { AUDIO_FILE_ACCEPT } from '../model/new-project';
import {
  CANVAS_OPTIONS,
  CUSTOM,
  FPS_OPTIONS,
  analysisProgressText,
  formatColor,
  formatFrameRate,
  parseDimension,
  parseFrameRate,
  type Rgba,
} from '../model/settings';
import { formatTime, parseTime, toMicros } from '../model/time';
import { errorText, type EditorSession, type EditorState } from '../session/editor-session';
import { replaceAudio, uploadMedia, uploadedName } from '../session/project-media';
import { Button, IconButton } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import { confirmAction } from '../ui/dialogs';
import { toast } from '../ui/feedback';
import { ColorField, CommitField, FileButton, Select } from '../ui/fields';
import { useObservable } from '../ui/hooks';
import { Icon } from '../ui/Icon';
import { ProgressBar } from '../ui/indicators';
import { useProjectResources, useResourceObjectUrl } from './project-resources';
import { ProjectMotionBlur } from './MotionBlurFields';
import '../theme/settings.css';

/**
 * 工程设置弹窗。修改立即生效，每次修改可单独撤销。媒体的大小和状态按工程修订读取。
 */
export function ProjectSettingsDialog(props: { session: EditorSession; open: boolean; focus?: SettingsGroup | undefined; onClose: () => void }) {
  const { t: tr } = useI18n();
  const { session } = props;
  const state = useObservable(session.state$);
  const settings = state.settings;
  const { resources } = useProjectResources(session, props.open);

  return (
    <Dialog
      open={props.open}
      onClose={props.onClose}
      title={tr('settings.dialog.title')}
      description={state.summary.isReadOnly ? tr('settings.dialog.readOnlyDesc') : tr('settings.dialog.editableDesc')}
      className="project-settings"
      headerExtra={
        <div className="btnrow">
          <IconButton icon="undo" label={tr('settings.dialog.undo')} isDisabled={!state.summary.canUndo} onPress={() => void session.undo()} />
          <IconButton icon="redo" label={tr('settings.dialog.redo')} isDisabled={!state.summary.canRedo} onPress={() => void session.redo()} />
          <span className="vsep" />
          <IconButton icon="close" label={tr('settings.dialog.close')} onPress={props.onClose} />
        </div>
      }
    >
      <ProjectCommitDraftProvider owner={session} target="settings" history={session.historyRevision}>
        <SettingsGroups focus={props.focus}>
          <div className="settings-column">
            <ProjectGroup session={session} summary={state.summary} />
            {settings && <CanvasGroup session={session} settings={settings} readOnly={state.summary.isReadOnly} />}
            {settings && <BackgroundGroup session={session} settings={settings} readOnly={state.summary.isReadOnly} resources={resources} />}
          </div>
          {settings ? (
            <div className="settings-column">
              <AudioGroup session={session} state={state} settings={settings} open={props.open} resources={resources} />
              <DurationGroup session={session} settings={settings} readOnly={state.summary.isReadOnly} />
              <Group title={tr('settings.dialog.motionBlurGroup')} id="motionBlur">
                <ProjectMotionBlur session={session} state={state} />
              </Group>
            </div>
          ) : (
            <p className="hint muted">{tr('settings.dialog.unsupported')}</p>
          )}
        </SettingsGroups>
      </ProjectCommitDraftProvider>
    </Dialog>
  );
}

/** 从导出页打开时，在弹窗内容挂载后滚到相应分组并短暂高亮。 */
function SettingsGroups(props: { focus: SettingsGroup | undefined; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  // 撤销或重做到最后一步会禁用当前按钮，避免焦点落到页面后 Esc 和 Tab 失效。
  useLayoutEffect(() => {
    if (document.activeElement === document.body) {
      ref.current?.closest<HTMLElement>('[role="dialog"]')?.focus({ preventScroll: true });
    }
  });

  useEffect(() => {
    if (!props.focus) return;
    const group = ref.current?.querySelector<HTMLElement>(`[data-group="${props.focus}"]`);
    if (!group) return;
    group.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    group.classList.add('settings-group-focus');
    const timer = window.setTimeout(() => group.classList.remove('settings-group-focus'), 1600);
    return () => {
      window.clearTimeout(timer);
      group.classList.remove('settings-group-focus');
    };
  }, [props.focus]);
  return <div className="settings-groups" ref={ref}>{props.children}</div>;
}

/** 一组设置：主色小标题，aria-label 和 data-group 供导出页的修复入口与冒烟脚本定位。 */
function Group(props: { title: string; id: SettingsGroup; children: ReactNode }) {
  return (
    <section className="sset settings-group" aria-label={props.title} data-group={props.id}>
      <h4>{props.title}</h4>
      {props.children}
    </section>
  );
}

/** 进行中和失败的说明。 */
function Status(props: { busy?: string | null | undefined; error?: string | undefined }) {
  return (
    <>
      {props.busy && (
        <div className="busyline">
          <ProgressBar label={props.busy} />
          <span>{props.busy}</span>
        </div>
      )}
      {props.error && (
        <p className="errline" role="alert">
          {props.error}
        </p>
      )}
    </>
  );
}

interface GroupProps {
  session: EditorSession;
  settings: ProjectSettings;
  readOnly: boolean;
}

/** 发一条设置命令；真实变化时提示 message。返回是否有变化。 */
async function send(session: EditorSession, command: ProjectCommand, message: string): Promise<boolean> {
  const response = await session.command(command);
  if (response?.changed) toast(message);
  return !!response?.changed;
}

function ProjectGroup({ session, summary }: { session: EditorSession; summary: ProjectSessionSummary }) {
  const { t: tr } = useI18n();
  const { displayPath, isReadOnly, name, schemaVersion, storageKind } = summary;
  const can = !isReadOnly && session.supportsCommand('project.rename');
  const desktopFiles = window.makoDesktopFiles;
  const reveal = async () => {
    if (!desktopFiles || !displayPath) return;
    const shown = await desktopFiles.revealInFolder({ displayPath }).catch(() => false);
    if (!shown) session.notify({ level: 'error', message: tr('settings.project.revealFailed') });
  };
  return (
    <Group title={tr('settings.project.group')} id="project">
      <CommitField
        label={tr('settings.project.name')}
        value={name}
        disabled={!can}
        validate={checkProjectName}
        onCommit={(v) => send(session, { type: 'project.rename', name: v }, tr('settings.project.renamedToast', { name: v.trim() }))}
      />
      <p>{tr('settings.project.renameNote')}</p>
      <dl className="dl settings-facts">
        <div>
          <dt>{tr('settings.project.formatVersion')}</dt>
          <dd>Schema {schemaVersion ?? 36}</dd>
        </div>
        <div>
          <dt>{tr('settings.project.storageKind')}</dt>
          <dd>{storageKind === 'directory' ? tr('settings.project.storageDirectoryCompat') : tr('settings.project.storageArchive')}</dd>
        </div>
        <div>
          <dt>{tr('settings.project.saveLocation')}</dt>
          <dd title={displayPath}>{displayPath ?? tr('settings.project.notSavedYet')}</dd>
        </div>
      </dl>
      {displayPath && desktopFiles && (
        <div className="btnrow">
          <Button variant="text" size="sm" onPress={() => void reveal()}>{tr('settings.project.revealInFolder')}</Button>
        </div>
      )}
    </Group>
  );
}

/** 一组里的媒体操作：进行中的文字和失败原因留在这一组（失败时原来的媒体不变）。 */
function useMediaAction() {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string>();
  const run = async (task: (progress: (step: string) => void) => Promise<void>) => {
    setError(undefined);
    setBusy(t('settings.media.wait'));
    try {
      await task(setBusy);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  };
  return { busy, error, setError, run };
}

/** 发命令；被拒绝时把原因（session 的 notice）作为错误抛出，交给这一组显示。 */
async function commandOrThrow(session: EditorSession, command: ProjectCommand) {
  const response = await session.command(command);
  if (!response) throw new Error(session.state.notice?.message ?? t('settings.media.opFailed'));
  return response;
}

function CanvasGroup({ session, settings, readOnly }: GroupProps) {
  const { t: tr } = useI18n();
  const size = `${settings.canvasWidth}x${settings.canvasHeight}`;
  const rate = `${settings.frameRateNumerator}/${settings.frameRateDenominator}`;
  const sizePreset = CANVAS_OPTIONS.some((o) => o.value === size);
  const ratePreset = FPS_OPTIONS.some((o) => o.value === rate);
  // 选了“自定义…”就显示输入框，即使当前值恰好是常用值。
  const [customSize, setCustomSize] = useState(false);
  const [customRate, setCustomRate] = useState(false);
  const canSize = !readOnly && session.supportsCommand('composition.setCanvasSize');
  const canRate = !readOnly && session.supportsCommand('composition.setFrameRate');

  const setSize = (width: number, height: number) =>
    send(session, { type: 'composition.setCanvasSize', width, height }, tr('settings.canvas.sizeChangedToast', { width, height }));
  const setRate = (numerator: number, denominator: number) =>
    send(session, { type: 'composition.setFrameRate', numerator, denominator }, tr('settings.canvas.rateChangedToast', { rate: formatFrameRate({ numerator, denominator }) }));

  return (
    <Group title={tr('settings.canvas.group')} id="canvas">
      <div className="g2">
        <Select
          label={tr('settings.canvas.size')}
          value={customSize || !sizePreset ? CUSTOM : size}
          options={[...CANVAS_OPTIONS, { value: CUSTOM, label: sizePreset ? tr('settings.canvas.customEllipsis') : tr('settings.canvas.customSize', { width: settings.canvasWidth, height: settings.canvasHeight }) }]}
          disabled={!canSize}
          onChange={(value) => {
            setCustomSize(value === CUSTOM);
            if (value === CUSTOM) return;
            const [width, height] = value.split('x').map(Number) as [number, number];
            setSize(width, height);
          }}
        />
        <Select
          label={tr('settings.canvas.fps')}
          value={customRate || !ratePreset ? CUSTOM : rate}
          options={[
            ...FPS_OPTIONS,
            {
              value: CUSTOM,
              label: ratePreset ? tr('settings.canvas.customEllipsis') : tr('settings.canvas.customRate', { rate: formatFrameRate({ numerator: settings.frameRateNumerator, denominator: settings.frameRateDenominator }) }),
            },
          ]}
          disabled={!canRate}
          onChange={(value) => {
            setCustomRate(value === CUSTOM);
            if (value === CUSTOM) return;
            const [numerator, denominator] = value.split('/').map(Number) as [number, number];
            setRate(numerator, denominator);
          }}
        />
      </div>
      {(customSize || !sizePreset) && (
        <div className="g2">
          <CommitField
            label={tr('settings.canvas.width')}
            suffix="px"
            value={String(settings.canvasWidth)}
            disabled={!canSize}
            validate={(v) => (parseDimension(v).ok ? undefined : tr('settings.canvas.positiveInteger'))}
            onCommit={(v) => setSize(Number(v.trim()), settings.canvasHeight)}
          />
          <CommitField
            label={tr('settings.canvas.height')}
            suffix="px"
            value={String(settings.canvasHeight)}
            disabled={!canSize}
            validate={(v) => (parseDimension(v).ok ? undefined : tr('settings.canvas.positiveInteger'))}
            onCommit={(v) => setSize(settings.canvasWidth, Number(v.trim()))}
          />
        </div>
      )}
      {(customRate || !ratePreset) && (
        <CommitField
          label={tr('settings.canvas.customFpsLabel')}
          value={settings.frameRateDenominator === 1 ? String(settings.frameRateNumerator) : rate}
          helper={tr('settings.canvas.customFpsHelper')}
          disabled={!canRate}
          validate={(v) => {
            const parsed = parseFrameRate(v);
            return parsed.ok ? undefined : parsed.error;
          }}
          onCommit={(v) => {
            const parsed = parseFrameRate(v);
            if (parsed.ok) return setRate(parsed.value.numerator, parsed.value.denominator);
          }}
        />
      )}
      <p>{tr('settings.canvas.timingNote')}</p>
    </Group>
  );
}

function BackgroundGroup({ session, settings, readOnly, resources }: GroupProps & { resources: ProjectResource[] | null }) {
  const { t: tr } = useI18n();
  const color: Rgba = { red: settings.backgroundRed, green: settings.backgroundGreen, blue: settings.backgroundBlue, alpha: settings.backgroundAlpha };
  const canSet = !readOnly && session.supportsCommand('composition.setBackgroundColor');
  const setColor = (next: Rgba) => send(session, { type: 'composition.setBackgroundColor', ...next }, tr('settings.bg.colorChangedToast', { color: formatColor(next) }));
  const background = settings.background;
  const media = background && background.kind !== 'color' ? background : undefined;
  const resource = media && resources ? backgroundResource(resources, media.resourceId) : undefined;
  const thumbnail = useResourceObjectUrl(media?.kind === 'image' ? resource : undefined);
  const action = useMediaAction();
  const canMedia = !readOnly && session.supportsCommand('composition.setBackgroundAsset');

  const choose = (file: File) => {
    const kind = backgroundKindOf(file);
    if (!kind) {
      action.setError(tr('settings.bg.notMediaError', { name: file.name }));
      return;
    }
    void action.run(async (progress) => {
      const assetId = await uploadMedia(client, file, progress);
      progress(tr('settings.bg.settingProgress'));
      const response = await commandOrThrow(session, {
        type: 'composition.setBackgroundAsset',
        assetId,
        kind,
        ...(media ? { fit: media.fit } : {}),
        ...(kind === 'video' && media?.kind === 'video' ? { playback: media.playback } : {}),
      });
      if (response.changed) {
        toast(tr(media ? 'settings.bg.replacedToast' : 'settings.bg.setToast', { kind: BACKGROUND_KIND_TEXT[kind], name: file.name }));
      }
    });
  };
  const remove = () =>
    void action.run(async () => {
      if ((await commandOrThrow(session, { type: 'composition.clearBackground' })).changed) toast(tr('settings.bg.removedToast'));
    });

  const name = uploadedName(resource?.assetId);
  const size = formatBytes(resource?.sizeBytes);
  const colorField = <ColorField label={tr('settings.bg.colorLabel')} value={color} onCommit={setColor} disabled={!canSet} />;
  return (
    <Group title={tr('settings.bg.group')} id="background">
      {media ? (
        <>
          <div className="background-media">
            {media.kind === 'image' && thumbnail ? (
              <img className="background-thumb" src={thumbnail} alt={tr('settings.bg.thumbAlt')} />
            ) : (
              <div className="background-thumb placeholder">
                <Icon name={media.kind === 'image' ? 'image' : 'movie'} />
              </div>
            )}
            <div className="background-info">
              <b className="background-name">{name ?? BACKGROUND_KIND_TEXT[media.kind]}</b>
              <span className="background-facts">
                {[name ? BACKGROUND_KIND_TEXT[media.kind] : undefined, size, resource ? resourceStatusText(resource) : resources ? tr('settings.bg.missingInManifest') : undefined]
                  .filter(Boolean)
                  .join(tr('common.listSeparator'))}
              </span>
              <div className="btnrow">
                <FileButton label={tr('settings.bg.replace')} size="sm" variant="outlined" icon="swap_horiz" accept={BACKGROUND_FILE_ACCEPT} disabled={!canMedia || !!action.busy} onPick={choose} />
                <Button variant="ghost" size="sm" icon="delete" isDisabled={readOnly || !session.supportsCommand('composition.clearBackground') || !!action.busy} onPress={remove}>
                  {tr('settings.bg.remove')}
                </Button>
              </div>
            </div>
          </div>
          {resource && !resourceUsable(resource) && <p className="errline">{tr('settings.bg.unusableWarning', { status: resourceStatusText(resource) })}</p>}
          <div className="g2">
            <Select
              label={tr('settings.bg.fitLabel')}
              value={media.fit}
              options={FIT_OPTIONS}
              disabled={readOnly || !session.supportsCommand('composition.setBackgroundFit') || !!action.busy}
              onChange={(fit) => void send(session, { type: 'composition.setBackgroundFit', fit }, tr('settings.bg.fitChangedToast', { label: FIT_OPTIONS.find((o) => o.value === fit)!.label }))}
            />
            {media.kind === 'video' ? (
              <Select
                label={tr('settings.bg.playbackLabel')}
                value={media.playback}
                options={PLAYBACK_OPTIONS}
                disabled={readOnly || !session.supportsCommand('composition.setBackgroundPlayback') || !!action.busy}
                onChange={(playback) => void send(session, { type: 'composition.setBackgroundPlayback', playback }, tr('settings.bg.playbackChangedToast', { label: PLAYBACK_OPTIONS.find((o) => o.value === playback)!.label }))}
              />
            ) : (
              colorField
            )}
          </div>
          {media.kind === 'video' && colorField}
          <p>{tr('settings.bg.colorNote')}</p>
        </>
      ) : (
        <>
          {colorField}
          <div className="btnrow">
            <FileButton label={tr('settings.bg.chooseMedia')} size="sm" icon="image" accept={BACKGROUND_FILE_ACCEPT} disabled={!canMedia || !!action.busy} onPick={choose} />
          </div>
        </>
      )}
      <Status busy={action.busy} error={action.error} />
    </Group>
  );
}

function AudioGroup(props: { session: EditorSession; state: EditorState; settings: ProjectSettings; open: boolean; resources: ProjectResource[] | null }) {
  const { t: tr } = useI18n();
  const { session, state, settings } = props;
  const hasAudio = !!state.summary.audioAssetId;
  const resource = props.resources ? audioResource(props.resources) : undefined;
  const fileName = uploadedName(state.summary.audioAssetId);
  const media = useMediaAction();
  const analysis = state.summary.audioAnalysis;
  const adopted = analysis?.status === 'available';
  const audioDurationUs = Number(settings.audioDurationUs);
  const [capabilities, setCapabilities] = useState<AnalysisCapabilities | null>(null);
  const [running, setRunning] = useState<{ progress?: AnalysisProgress } | null>(null);
  const [error, setError] = useState<string>();
  const abort = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!props.open || capabilities) return;
    let active = true;
    client
      .analysisCapabilities()
      .then((value) => active && setCapabilities(value))
      .catch(() => active && setCapabilities(null));
    return () => {
      active = false;
    };
  }, [props.open, capabilities]);
  useEffect(() => () => abort.current?.abort(), []);

  const readOnly = state.summary.isReadOnly;
  const canAnalyze = !readOnly && !!capabilities?.enabled && session.supportsCommand('audio.analysis.apply');
  const reason = capabilities && !capabilities.enabled ? (capabilities.disabledReason?.message ?? tr('settings.audio.analysisDisabled')) : undefined;

  const analyze = async () => {
    setError(undefined);
    setRunning({});
    abort.current = new AbortController();
    try {
      const response = await session.analyzeAudio((progress) => setRunning(progress ? { progress } : {}), abort.current.signal);
      if (response?.changed) toast(tr('settings.audio.analysisAppliedToast'));
      else if (response) toast(tr('settings.audio.analysisUnchangedToast'));
      else setError(session.state.notice?.message ?? tr('settings.audio.analysisApplyFailed'));
    } catch (e) {
      if (!abort.current?.signal.aborted) setError(tr('settings.audio.analysisFailed', { error: errorText(e) }));
    } finally {
      setRunning(null);
      abort.current = null;
    }
  };
  const clear = () => void send(session, { type: 'audio.analysis.clear' }, tr('settings.audio.analysisClearedToast'));
  const progress = running ? analysisProgressText(running.progress, audioDurationUs) : undefined;
  const canReplace = !readOnly && session.supportsCommand('audio.replaceAsset');

  const replace = (file: File) =>
    void media.run(async (step) => {
      const hadAnalysis = adopted;
      const response = await replaceAudio(client, session, file, step);
      if (!response) throw new Error(session.state.notice?.message ?? tr('settings.audio.replaceFailed'));
      if (response.changed) {
        toast(
          hasAudio
            ? tr(hadAnalysis ? 'settings.audio.replacedWithClearToast' : 'settings.audio.replacedToast', { name: file.name })
            : tr('settings.audio.selectedToast', { name: file.name }),
        );
      }
    });
  const removeAudio = async () => {
    const ok = await confirmAction({
      headline: tr('settings.audio.removeHeadline'),
      description: tr('settings.audio.removeDesc'),
      confirmText: tr('settings.audio.removeConfirm'),
    });
    if (!ok) return;
    await media.run(async () => {
      if ((await commandOrThrow(session, { type: 'audio.clear' })).changed) toast(tr('settings.audio.removedToast'));
    });
  };

  return (
    <Group title={tr('settings.audio.group')} id="audio">
      <dl className="dl settings-facts">
        <div>
          <dt>{tr('settings.audio.fileLabel')}</dt>
          <dd className="audio-file">{hasAudio ? (fileName ?? tr('settings.audio.hiddenFilename')) : tr('settings.audio.noAudio')}</dd>
        </div>
        <div>
          <dt>{tr('settings.audio.durationLabel')}</dt>
          <dd>{audioDurationUs > 0 ? formatTime(audioDurationUs) : hasAudio ? tr('settings.audio.unknown') : '—'}</dd>
        </div>
        {hasAudio && resource && (
          <div>
            <dt>{tr('settings.audio.statusLabel')}</dt>
            <dd className="audio-status">{[audioStatusText(resource), formatBytes(resource.sizeBytes)].filter(Boolean).join(tr('common.listSeparator'))}</dd>
          </div>
        )}
        <div>
          <dt>{tr('settings.audio.analysisLabel')}</dt>
          <dd className="analysis-status">
            {adopted
              ? tr('settings.audio.analysisSummary', {
                count: analysis.pointCount ?? 0,
                coverage: analysis.durationUs ? formatTime(Number(analysis.durationUs)) : tr('settings.audio.fullTrack'),
              })
              : tr('settings.audio.notAnalyzed')}
          </dd>
        </div>
      </dl>
      <div className="btnrow">
        <FileButton
          label={hasAudio ? tr('settings.audio.replaceAudio') : tr('settings.audio.chooseAudio')}
          size="sm"
          variant="outlined"
          icon="music_note"
          accept={AUDIO_FILE_ACCEPT}
          disabled={!canReplace || !!media.busy || !!running}
          onPick={replace}
        />
        {hasAudio && (
          <Button
            variant="ghost"
            size="sm"
            icon="delete"
            isDisabled={readOnly || !session.supportsCommand('audio.clear') || !!media.busy || !!running}
            onPress={() => void removeAudio()}
          >
            {tr('settings.audio.removeAudio')}
          </Button>
        )}
      </div>
      <Status busy={media.busy} error={media.error} />
      <div className="btnrow">
        <Button variant="tonal" size="sm" icon="graphic_eq" isPending={!!running} isDisabled={!canAnalyze || !hasAudio || !!running || !!media.busy} onPress={() => void analyze()}>
          {adopted ? tr('settings.audio.reanalyze') : tr('settings.audio.analyze')}
        </Button>
        <Button variant="ghost" size="sm" isDisabled={readOnly || !adopted || !!running || !session.supportsCommand('audio.analysis.clear')} onPress={clear}>
          {tr('settings.audio.clearAnalysis')}
        </Button>
      </div>
      {progress && (
        <div className="busyline">
          <ProgressBar label={progress.text} value={progress.fraction === undefined ? undefined : progress.fraction * 100} />
          <span>{progress.text}</span>
        </div>
      )}
      {reason && <p>{reason}</p>}
      <Status error={error} />
      <p>{tr('settings.audio.analysisNote')}</p>
    </Group>
  );
}

function DurationGroup({ session, settings, readOnly }: GroupProps) {
  const { locale, t: tr } = useI18n();
  const durationUs = settings.outputDurationUs !== undefined ? Number(settings.outputDurationUs) : undefined;
  const can = (type: ProjectCommand['type']) => !readOnly && session.supportsCommand(type);
  const frames = durationUs === undefined ? undefined : Math.round((durationUs * settings.frameRateNumerator) / settings.frameRateDenominator / 1_000_000);

  const applyLyricsEnd = async () => {
    const response = await session.command({ type: 'composition.useLyricsEnd' });
    if (response?.changed) toast(tr('settings.duration.lyricsEndToast'));
    else if (response) toast(tr('settings.duration.noLyricsEndToast'));
  };

  return (
    <Group title={tr('settings.duration.group')} id="duration">
      <div className="duration-line">
        <b className={durationUs === undefined ? 'duration-value undetermined' : 'duration-value'}>{durationUs === undefined ? tr('settings.duration.undetermined') : formatTime(durationUs)}</b>
        {frames !== undefined && <span className="duration-frames">{tr('settings.duration.frames', { frames: formatNumber(frames, undefined, locale) })}</span>}
      </div>
      {durationUs === undefined && <p className="duration-warn">{tr('settings.duration.mustDetermineWarn')}</p>}
      <div className="btnrow">
        <Button
          variant="tonal"
          size="sm"
          isDisabled={!can('composition.useAudioDuration')}
          onPress={() => void send(session, { type: 'composition.useAudioDuration' }, tr('settings.duration.useAudioToast'))}
        >
          {tr('settings.duration.useAudio')}
        </Button>
        <Button variant="tonal" size="sm" isDisabled={!can('composition.useLyricsEnd')} onPress={() => void applyLyricsEnd()}>
          {tr('settings.duration.useLyricsEnd')}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          isDisabled={durationUs === undefined || !can('composition.setOutputDuration')}
          onPress={() => void send(session, { type: 'composition.setOutputDuration', durationUs: null }, tr('settings.duration.setUndeterminedToast'))}
        >
          {tr('settings.duration.setUndetermined')}
        </Button>
      </div>
      <CommitField
        label={tr('settings.duration.customLabel')}
        value={durationUs === undefined ? '' : formatTime(durationUs)}
        placeholder={tr('settings.duration.customPlaceholder')}
        helper={tr('settings.duration.customHelper')}
        disabled={!can('composition.setOutputDuration')}
        validate={(v) => {
          const us = parseTime(v);
          return us !== null && us > 0 ? undefined : tr('settings.duration.customError');
        }}
        onCommit={(v) => {
          const us = parseTime(v);
          if (us !== null && us > 0) return send(session, { type: 'composition.setOutputDuration', durationUs: toMicros(us) }, tr('settings.duration.customChangedToast', { time: formatTime(us) }));
        }}
      />
      <p>{tr('settings.duration.snapshotNote')}</p>
    </Group>
  );
}
