import { useEffect, useId, useMemo, useState } from 'react';
import type { Composition, TokenSplitRuleName } from '../../protocol';
import { client } from '../connection';
import { useI18n } from '../i18n';
import { planReady, useLyricsPlan, type PlanChoices } from '../lyrics/LyricsPlanPanel';
import { AUTO, LYRICS_FILE_ACCEPT, chosen, encodingChoices, formatChoices, importEstimateOption, needsFormatChoice, recommendedSplitRule } from '../model/lyrics-import';
import { formatBytes } from '../model/media';
import { AUDIO_FILE_ACCEPT, KIND_TEXT, defaultProjectName, newProjectKind } from '../model/new-project';
import { CANVAS_OPTIONS, FPS_OPTIONS } from '../model/settings';
import { importSplitChoices, SPLIT_RULES } from '../model/split-rules';
import { EditorSession, errorText } from '../session/editor-session';
import { createAndSaveProject, currentClientId } from '../session/project-files';
import { Button } from '../ui/Button';
import { Switch } from '../ui/choices';
import { DialogSteps } from '../ui/Dialog';
import { FileBox, Select, TextField } from '../ui/fields';
import { FormDialog } from '../ui/FormDialog';
import { ProgressBar } from '../ui/indicators';
import { FileCheck, useAudioProbe } from './FileCheck';

type CanvasValue = (typeof CANVAS_OPTIONS)[number]['value'];
type FpsValue = (typeof FPS_OPTIONS)[number]['value'];

function composition(canvas: CanvasValue, fps: FpsValue): Composition {
  const [w, h] = canvas.split('x').map(Number) as [number, number];
  const [num, den] = fps.split('/').map(Number) as [number, number];
  return { canvasWidth: w, canvasHeight: h, frameRateNumerator: num, frameRateDenominator: den };
}

/** 值存在时才放进对象（exactOptionalPropertyTypes）。 */
function pick<K extends string>(key: K, value: string | undefined): { [P in K]?: string } {
  return value ? ({ [key]: value } as { [P in K]?: string }) : {};
}

const NO_CHOICES: PlanChoices = { importer: AUTO, encoding: AUTO, source: AUTO };

/**
 * 新建工程（W5 设计 §1、§2.6，稿件 #new）：两步。左边填写，右边幕后区检查文件。
 * 第一步选音频、歌词（都可以不选，也可以拖进来）、名称和保存位置。
 * 第二步是画布、帧率，有歌词时才有拆分规则和逐字估算。保存后进入歌词页。
 */
export function NewProjectDialog(props: { open: boolean; onClose: () => void; onCreated: (session: EditorSession) => void }) {
  const { t } = useI18n();
  const steps = useMemo(() => [t('home.new.step.files'), t('home.new.step.canvasSplit')] as const, [t]);
  const [step, setStep] = useState<0 | 1>(0);
  const [audio, setAudio] = useState<File | null>(null);
  const [lyricsFile, setLyricsFile] = useState<File | null>(null);
  const [audioRejection, setAudioRejection] = useState<string>();
  const [lyricsRejection, setLyricsRejection] = useState<string>();
  const [choices, setChoices] = useState(NO_CHOICES);
  const [name, setName] = useState('');
  const [suggestion, setSuggestion] = useState<{ defaultName: string; directory: string; displayPath: string } | null>(null);
  const [pickedLocation, setPickedLocation] = useState<{ handleId: string; displayPath: string } | null>(null);
  const savePathId = useId();
  const [canvas, setCanvas] = useState<CanvasValue>('1920x1080');
  const [fps, setFps] = useState<FpsValue>('30/1');
  const [editedSplit, setEditedSplit] = useState<TokenSplitRuleName>();
  const [estimate, setEstimate] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const lyrics = useLyricsPlan(props.open ? lyricsFile : null, choices);
  const probe = useAudioProbe(audio);

  // 每次打开都从头开始。
  useEffect(() => {
    if (props.open) return;
    setStep(0);
    setAudio(null);
    setLyricsFile(null);
    setAudioRejection(undefined);
    setLyricsRejection(undefined);
    setName('');
    setSuggestion(null);
    setPickedLocation(null);
    setChoices(NO_CHOICES);
    setEditedSplit(undefined);
    setEstimate(false);
    setError(null);
  }, [props.open]);

  const chooseLyrics = (file: File | null) => {
    setLyricsFile(file);
    setChoices(NO_CHOICES);
    setEditedSplit(undefined);
    setEstimate(false);
  };

  const filesReady = !audioRejection && !lyricsRejection && (!lyricsFile || planReady(lyrics));
  const kind = newProjectKind(!!audio, !!lyricsFile);
  const fallbackName = defaultProjectName(audio?.name, lyricsFile?.name);
  const projectName = name.trim() || fallbackName;
  const desktopFiles = window.makoDesktopFiles;
  const location = pickedLocation ?? (suggestion?.defaultName === projectName ? suggestion : null);
  const plan = lyrics.plan;
  const showFormats = !!plan && needsFormatChoice(plan);
  const recommended = useMemo(() => recommendedSplitRule(plan), [plan]);
  const split = editedSplit ?? recommended;
  const estimateOption = importEstimateOption(plan, split, estimate);
  const set = (patch: Partial<PlanChoices>) => {
    setChoices({ ...choices, ...patch });
    setEditedSplit(undefined);
    setEstimate(false);
  };

  useEffect(() => {
    if (!props.open || !desktopFiles || pickedLocation) return;
    let active = true;
    setError(null);
    void desktopFiles.suggestSaveLocation({ defaultName: projectName }).then(({ directory, filePath }) => {
      if (active) setSuggestion({ defaultName: projectName, directory, displayPath: filePath });
    }).catch((e: unknown) => {
      if (active) setError(t('home.new.suggestLocationFailed', { error: errorText(e) }));
    });
    return () => { active = false; };
  }, [props.open, desktopFiles, pickedLocation, projectName, t]);

  const chooseLocation = async () => {
    if (!desktopFiles || busy) return;
    setError(null);
    setBusy(t('home.new.pickingLocation'));
    try {
      const grant = await desktopFiles.pickSaveProject({
        clientId: currentClientId(client),
        defaultName: projectName,
        ...pick('currentPath', location?.displayPath),
        title: t('home.new.pickLocationTitle'),
      });
      if (grant) {
        setPickedLocation({ handleId: grant.handleId, displayPath: grant.displayPath });
        setError(null);
      }
    } catch (e) {
      setError(t('home.new.pickLocationFailed', { error: errorText(e) }));
    } finally {
      setBusy(null);
    }
  };

  const submit = async () => {
    if (!desktopFiles || !location || !filesReady || busy) return;
    if (step === 0) {
      setStep(1);
      return;
    }
    setError(null);
    setBusy(t('home.busy.wait'));
    try {
      let targetHandleId: string;
      if ('handleId' in location) {
        targetHandleId = location.handleId;
      } else {
        const grant = await desktopFiles.grantInAuthorizedDirectory({
          clientId: currentClientId(client),
          directory: location.directory,
          fileName: location.displayPath.split(/[/\\]/).at(-1)!,
        });
        if (grant.peek.exists) {
          setStep(0);
          setError(t('home.new.fileExists'));
          return;
        }
        targetHandleId = grant.handleId;
      }
      const comp = composition(canvas, fps);
      const summary = await createAndSaveProject(
        client,
        {
          name: projectName,
          audio,
          lyrics: lyricsFile && lyrics.assetId ? { file: lyricsFile, assetId: lyrics.assetId, ...pick('importerId', chosen(choices.importer)), ...pick('encodingName', chosen(choices.encoding)) } : null,
          composition: comp,
          splitRule: SPLIT_RULES.find((rule) => rule.name === split)!.code,
          estimateSplitTimes: estimateOption.checked,
        },
        targetHandleId,
        setBusy,
      );
      setBusy(t('home.busy.loadingProject'));
      props.onCreated(await EditorSession.attach(client, summary.projectSessionId, { summary, composition: comp }));
    } catch (e) {
      setError(t('home.new.createFailed', { error: errorText(e) }));
    } finally {
      setBusy(null);
    }
  };

  return (
    <FormDialog
      open={props.open}
      headline={t('home.new.title')}
      headerExtra={<DialogSteps steps={steps} current={step} />}
      submitText={step === 0 ? t('home.new.next') : t('home.new.create')}
      submitDisabled={!desktopFiles || !location || !filesReady}
      busy={busy !== null}
      onSubmit={() => void submit()}
      onClose={props.onClose}
      className="new-project-dialog"
      footerNote={step === 0 ? t('home.new.nextHint') : undefined}
      side={<FileCheck audio={audio} probe={probe} lyrics={lyricsFile} plan={lyrics} split={split} />}
      {...(step === 1 ? { secondaryAction: { text: t('home.new.prev'), onClick: () => setStep(0) } } : {})}
    >
      {step === 0 ? (
        <div className="new-form">
          <FileBox
            label={t('home.new.audio')}
            icon="music_note"
            accept={AUDIO_FILE_ACCEPT}
            file={audio}
            optional
            disabled={busy !== null}
            rejected={audioRejection}
            onRejected={setAudioRejection}
            detail={formatBytes(audio?.size)}
            emptyText={t('home.new.audioEmpty')}
            rejectText={(file) => t('home.new.audioReject', { name: file.name })}
            onChange={setAudio}
          />
          <FileBox
            label={t('home.new.lyrics')}
            icon="description"
            accept={LYRICS_FILE_ACCEPT}
            file={lyricsFile}
            optional
            disabled={busy !== null}
            rejected={lyricsRejection}
            onRejected={setLyricsRejection}
            detail={formatBytes(lyricsFile?.size)}
            emptyText={t('home.new.lyricsEmpty')}
            rejectText={(file) => t('home.new.lyricsReject', { name: file.name })}
            onChange={chooseLyrics}
          />
          <TextField label={t('home.new.projectName')} value={name} placeholder={fallbackName} helper={t('home.new.projectNameHelper', { name: fallbackName })} onChange={setName} />
          {desktopFiles ? (
            <div className="tf">
              <label className="lbl" htmlFor={savePathId}>{t('home.new.saveLocation')}</label>
              <div className="field">
                <input id={savePathId} readOnly value={location?.displayPath ?? ''} title={location?.displayPath} placeholder={t('home.new.saveLocationPlaceholder')} />
                <Button variant="text" size="sm" isDisabled={busy !== null} onPress={() => void chooseLocation()}>{t('home.new.chooseLocation')}</Button>
              </div>
              <span className="help">{t('home.new.saveLocationHelp')}</span>
            </div>
          ) : <p className="help">{t('home.new.desktopOnly')}</p>}
          {showFormats && (
            <div className="g2">
              <Select label={t('home.new.format')} value={choices.importer} options={formatChoices(plan)} onChange={(importer) => set({ importer })} />
              <Select label={t('home.new.encoding')} value={choices.encoding} options={encodingChoices(plan)} onChange={(encoding) => set({ encoding })} />
            </div>
          )}
        </div>
      ) : (
        <div className="new-form">
          <p className="new-kind">{KIND_TEXT[kind]}</p>
          <div className="g2">
            <Select label={t('home.new.canvas')} value={canvas} options={CANVAS_OPTIONS} onChange={setCanvas} />
            <Select label={t('home.new.fps')} value={fps} options={FPS_OPTIONS} onChange={setFps} />
          </div>
          {lyricsFile && (
            <Select
              label={t('home.new.splitRule')}
              value={split}
              options={importSplitChoices(recommended)}
              onChange={(value) => {
                setEditedSplit(value);
                if (value === 'none') setEstimate(false);
              }}
            />
          )}
          {lyricsFile && <Switch {...estimateOption} onChange={setEstimate} />}
        </div>
      )}
      {busy && (
        <div className="busyline">
          <ProgressBar label={busy} />
          <span>{busy}</span>
        </div>
      )}
      {error && <p className="errline" role="alert">{error}</p>}
    </FormDialog>
  );
}
