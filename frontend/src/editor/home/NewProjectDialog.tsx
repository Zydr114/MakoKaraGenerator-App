import { useEffect, useId, useMemo, useState } from 'react';
import type { Composition, TokenSplitRuleName } from '../../protocol';
import { client } from '../connection';
import { planReady, useLyricsPlan, type PlanChoices } from '../lyrics/LyricsPlanPanel';
import { AUTO, LYRICS_FILE_ACCEPT, chosen, encodingChoices, formatChoices, needsFormatChoice, recommendedSplitRule } from '../model/lyrics-import';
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
import './home.css';

const STEPS = ['文件', '画面与拆分'] as const;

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
      if (active) setError(`无法获取保存位置：${errorText(e)}`);
    });
    return () => { active = false; };
  }, [props.open, desktopFiles, pickedLocation, projectName]);

  const chooseLocation = async () => {
    if (!desktopFiles || busy) return;
    setError(null);
    setBusy('正在选择保存位置');
    try {
      const grant = await desktopFiles.pickSaveProject({
        clientId: currentClientId(client),
        defaultName: projectName,
        ...pick('currentPath', location?.displayPath),
        title: '选择工程保存位置',
      });
      if (grant) {
        setPickedLocation({ handleId: grant.handleId, displayPath: grant.displayPath });
        setError(null);
      }
    } catch (e) {
      setError(`无法选择保存位置：${errorText(e)}`);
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
    setBusy('请稍候');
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
          setError('这个位置已有同名文件，请选择保存位置。');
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
          estimateSplitTimes: split === 'none' ? false : estimate,
        },
        targetHandleId,
        setBusy,
      );
      setBusy('正在读取工程');
      props.onCreated(await EditorSession.attach(client, summary.projectSessionId, { composition: comp }));
    } catch (e) {
      setError(`新建失败：${errorText(e)}`);
    } finally {
      setBusy(null);
    }
  };

  return (
    <FormDialog
      open={props.open}
      headline="新建工程"
      headerExtra={<DialogSteps steps={STEPS} current={step} />}
      submitText={step === 0 ? '下一步' : '新建'}
      submitDisabled={!desktopFiles || !location || !filesReady}
      busy={busy !== null}
      onSubmit={() => void submit()}
      onClose={props.onClose}
      className="new-project-dialog"
      footerNote={step === 0 ? '下一步设置画布、帧率和文本单元拆分' : undefined}
      side={<FileCheck audio={audio} probe={probe} lyrics={lyricsFile} plan={lyrics} split={split} />}
      {...(step === 1 ? { secondaryAction: { text: '上一步', onClick: () => setStep(0) } } : {})}
    >
      {step === 0 ? (
        <div className="new-form">
          <FileBox
            label="音频"
            icon="music_note"
            accept={AUDIO_FILE_ACCEPT}
            file={audio}
            optional
            disabled={busy !== null}
            rejected={audioRejection}
            onRejected={setAudioRejection}
            detail={formatBytes(audio?.size)}
            emptyText="拖入音频文件，也可稍后在工程设置中添加"
            rejectText={(file) => `“${file.name}”不是音频文件。`}
            onChange={setAudio}
          />
          <FileBox
            label="歌词"
            icon="description"
            accept={LYRICS_FILE_ACCEPT}
            file={lyricsFile}
            optional
            disabled={busy !== null}
            rejected={lyricsRejection}
            onRejected={setLyricsRejection}
            detail={formatBytes(lyricsFile?.size)}
            emptyText="拖入歌词文件，也可稍后粘贴或导入"
            rejectText={(file) => `“${file.name}”不是可识别的歌词文本文件。`}
            onChange={chooseLyrics}
          />
          <TextField label="工程名" value={name} placeholder={fallbackName} helper={`留空则使用“${fallbackName}”`} onChange={setName} />
          {desktopFiles ? (
            <div className="tf">
              <label className="lbl" htmlFor={savePathId}>保存位置</label>
              <div className="field">
                <input id={savePathId} readOnly value={location?.displayPath ?? ''} title={location?.displayPath} placeholder="请选择保存位置" />
                <Button variant="text" size="sm" isDisabled={busy !== null} onPress={() => void chooseLocation()}>选择位置…</Button>
              </div>
              <span className="help">将保存为单文件 .mkgproj</span>
            </div>
          ) : <p className="help">请在桌面应用中新建工程。</p>}
          {showFormats && (
            <div className="g2">
              <Select label="格式" value={choices.importer} options={formatChoices(plan)} onChange={(importer) => set({ importer })} />
              <Select label="编码" value={choices.encoding} options={encodingChoices(plan)} onChange={(encoding) => set({ encoding })} />
            </div>
          )}
        </div>
      ) : (
        <div className="new-form">
          <p className="new-kind">{KIND_TEXT[kind]}</p>
          <div className="g2">
            <Select label="画布" value={canvas} options={CANVAS_OPTIONS} onChange={setCanvas} />
            <Select label="帧率" value={fps} options={FPS_OPTIONS} onChange={setFps} />
          </div>
          {lyricsFile && (
            <Select
              label="拆分歌词元素"
              value={split}
              options={importSplitChoices(recommended)}
              onChange={(value) => {
                setEditedSplit(value);
                if (value === 'none') setEstimate(false);
              }}
            />
          )}
          {lyricsFile && (
            <Switch
              label="按字数估算逐字时间（结果标记为“估算”）"
              checked={estimate}
              disabled={split === 'none'}
              onChange={setEstimate}
            />
          )}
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
