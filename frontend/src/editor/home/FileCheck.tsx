import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { TokenSplitRuleName } from '../../protocol';
import { useI18n } from '../i18n';
import type { LyricsPlanState } from '../lyrics/LyricsPlanPanel';
import { coverageSummary, encodingLabel, planErrorText, planFeedback, planStats, previewRows, splitRecommendation, type PlanPurpose } from '../model/lyrics-import';
import { audioFormatName, audioProbeText, wavFormat, waveBars, type AudioProbe } from '../model/new-project';
import { cls } from '../ui/cls';
import { Icon, type IconName } from '../ui/Icon';
import { Spinner } from '../ui/indicators';

const BARS = 110;
const PREVIEW_LINES = 4;
/** 只用来画波形和读时长、声道，低采样率省内存；时长以重采样前后相同为准。 */
const PROBE_SAMPLE_RATE = 8000;

export type AudioProbeState = { status: 'none' } | { status: 'loading' } | { status: 'ok'; probe: AudioProbe } | { status: 'error'; message: string };

/**
 * 新建工程的音频检查（用户决定 7）：在浏览器里解码，得到时长、声道和波形；WAV 再从文件头读采样率和精确时长。
 * 不发请求；浏览器解不开时只是提示，新建时后端仍会尝试。换文件时丢弃上一次的结果。
 */
export function useAudioProbe(file: File | null): AudioProbeState {
  const [state, setState] = useState<AudioProbeState>({ status: 'none' });
  useEffect(() => {
    if (!file) {
      setState({ status: 'none' });
      return;
    }
    let active = true;
    setState({ status: 'loading' });
    void (async () => {
      try {
        const bytes = await file.arrayBuffer();
        // 先读文件头：decodeAudioData 会把这块内存转走。
        const wav = wavFormat(bytes);
        const buffer = await new OfflineAudioContext(1, 1, PROBE_SAMPLE_RATE).decodeAudioData(bytes);
        const channels = Array.from({ length: buffer.numberOfChannels }, (_, i) => buffer.getChannelData(i));
        if (!active) return;
        setState({
          status: 'ok',
          probe: {
            durationUs: wav?.durationUs ?? Math.round(buffer.duration * 1_000_000),
            channels: wav?.channels ?? buffer.numberOfChannels,
            format: audioFormatName(file),
            bars: waveBars(channels, BARS),
            ...(wav ? { sampleRate: wav.sampleRate } : {}),
          },
        });
      } catch (e) {
        if (active) setState({ status: 'error', message: e instanceof Error ? e.message : String(e) });
      }
    })();
    return () => {
      active = false;
    };
  }, [file]);
  return state;
}

/**
 * 新建工程对话框右边的“文件检查”（稿件 #new）：音频的波形和规格，歌词的识别结果、统计、提示和前几行。
 * 都只是查看；格式、编码不对时在左边改选。
 */
export function FileCheck(props: { audio: File | null; probe: AudioProbeState; lyrics: File | null; plan: LyricsPlanState; split: TokenSplitRuleName }) {
  const { t } = useI18n();
  return (
    <div className="file-check">
      <h3 className="file-check-head">{t('home.check.title')}</h3>
      <AudioCheck audio={props.audio} probe={props.probe} />
      <LyricsCheck lyrics={props.lyrics} plan={props.plan} split={props.split} />
    </div>
  );
}

type CheckLevel = 'none' | 'loading' | 'ok' | 'warn' | 'error';

const LEVEL_ICON: Record<Exclude<CheckLevel, 'loading'>, IconName> = { none: 'radio_button_unchecked', ok: 'check_circle', warn: 'warning', error: 'error' };

function Section(props: { id: string; level: CheckLevel; title: ReactNode; children?: ReactNode }) {
  return (
    <section className={cls('dsec', props.level)} data-check={props.id} data-state={props.level} aria-live="polite">
      <h4>
        {props.level === 'loading' ? <Spinner /> : <Icon name={LEVEL_ICON[props.level]} />}
        {props.title}
      </h4>
      {props.children}
    </section>
  );
}

function AudioCheck({ audio, probe }: { audio: File | null; probe: AudioProbeState }) {
  const { t } = useI18n();
  if (!audio || probe.status === 'none')
    return (
      <Section id="audio" level="none" title={t('home.check.noAudio')}>
        <p className="small">{t('home.check.noAudioHint')}</p>
      </Section>
    );
  if (probe.status === 'loading') return <Section id="audio" level="loading" title={t('home.check.loadingAudio')} />;
  if (probe.status === 'error')
    return (
      <Section id="audio" level="warn" title={t('home.check.audioDecodeWarn')}>
        <p className="small">{t('home.check.audioDecodeHint', { message: probe.message })}</p>
      </Section>
    );
  const { bars } = probe.probe;
  const w = 1000 / bars.length;
  const path = bars
    .map((v, i) => {
      const h = Math.max(1.5, v * 46);
      return `M${(i * w + w * 0.18).toFixed(2)} ${(50 - h).toFixed(2)}h${(w * 0.64).toFixed(2)}v${(h * 2).toFixed(2)}h-${(w * 0.64).toFixed(2)}z`;
    })
    .join('');
  return (
    <Section id="audio" level="ok" title={t('home.check.audioOk')}>
      <div className="wavebox" aria-hidden>
        <svg viewBox="0 0 1000 100" preserveAspectRatio="none">
          <path d={path} />
        </svg>
      </div>
      <p className="small audio-facts">{audioProbeText(probe.probe)}</p>
      {/\.mp3$/i.test(audio.name) && <p className="small">{t('home.check.mp3OffsetHint')}</p>}
    </Section>
  );
}

/**
 * 歌词文件的识别结果：格式与编码、统计、提示和前几行。新建工程（create）和歌词页的导入文件（import）共用，
 * 两者只有提示语不同。
 */
export function LyricsCheck({ lyrics, plan: state, purpose = 'create', split }: { lyrics: File | null; plan: LyricsPlanState; purpose?: PlanPurpose; split?: TokenSplitRuleName }) {
  const { t } = useI18n();
  const plan = state.plan;
  const stats = useMemo(() => plan && planStats(plan), [plan]);
  const recommendation = useMemo(() => splitRecommendation(plan), [plan]);
  const feedback = useMemo(() => plan && planFeedback(plan, purpose), [plan, purpose]);
  if (!lyrics)
    return purpose === 'create' ? (
      <Section id="lyrics" level="none" title={t('home.check.noLyrics')}>
        <p className="small">{t('home.check.noLyricsHint')}</p>
      </Section>
    ) : (
      <Section id="lyrics" level="none" title={t('home.check.noFile')}>
        <p className="small">{t('home.check.noFileHint')}</p>
      </Section>
    );
  if (state.error) return <Section id="lyrics" level="error" title={state.error} />;
  if (!plan || !feedback || state.loading) return <Section id="lyrics" level="loading" title={t('home.check.loadingLyrics')} />;
  const error = planErrorText(plan);
  if (error || !plan.report)
    return (
      <Section id="lyrics" level="error" title={t('home.check.unrecognized')}>
        <p className="errline">{error ?? t('home.check.noResult')}</p>
        <p className="small">{t('home.check.retryHint')}</p>
      </Section>
    );
  const branch = plan.sourceBranches.find((b) => b.id === plan.selectedSourceBranchId);
  const rows = previewRows(plan, PREVIEW_LINES);
  const more = plan.previewLines.length - rows.length;
  const override = recommendation.rule === 'none' && split !== undefined && split !== 'none';
  const warn = override || feedback.warn;
  return (
    <Section id="lyrics" level={warn ? 'warn' : 'ok'} title={t('home.check.recognizedAs', { importer: plan.report.importerName, encoding: encodingLabel(plan.report.encodingName) })}>
      {stats && (
        <div className="stats">
          <b>{plan.sourceBranches.length > 1 && branch ? `${branch.name} · ` : ''}{t('home.check.linesCount', { count: stats.lines })}</b>
          <span>{coverageSummary(stats, branch?.role === 'primary')}</span>
        </div>
      )}
      {branch && branch.role !== 'primary' && <p className="small">{t('home.check.staticNoTiming')}</p>}
      <p className="small">
        {recommendation.reason}
        {override && t('home.check.resplitWarning')}
      </p>
      {feedback.notes.map((note) => (
        <p key={note} className="small check-note">
          {note}
        </p>
      ))}
      {rows.length > 0 && (
        <ol className="found">
          {rows.map((row) => (
            <li key={row.id}>
              <span className="found-time">{row.start ?? '—'}</span>
              <span className="found-text">
                <span className="plan-line-text" title={row.text}>{row.text}</span>
                {row.ruby && <span className="plan-line-ruby">{row.ruby}</span>}
              </span>
              <span className="found-timing">{row.timing}</span>
            </li>
          ))}
        </ol>
      )}
      {more > 0 && <p className="small faint">{t('home.check.moreLines', { count: more })}</p>}
    </Section>
  );
}
