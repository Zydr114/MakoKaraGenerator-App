import { useEffect, useState, type CSSProperties } from 'react';
import { Button as AriaButton } from 'react-aria-components';
import { useI18n } from '../i18n';
import { logoWide } from '../theme/logo/logo';
import { Button } from '../ui/Button';
import { KANA, makeShow, recordTap, TAP_TIMEOUT_MS } from './pop-live';

type Show = NonNullable<ReturnType<typeof makeShow>>;

/** 四个打点只在本次关于窗口内有效。安可沿用同一套计时，重新录制。 */
export function usePopLive(enabled: boolean) {
  const { t } = useI18n();
  const [taps, setTaps] = useState<number[]>([]);
  const [encore, setEncore] = useState(0);
  const [phase, setPhase] = useState<'recording' | 'playing' | 'finished'>('recording');
  const show = phase === 'recording' ? null : makeShow(taps);
  const duration = show?.duration;
  const onStage = enabled && (show !== null || encore > 0);

  function reset(round: number) {
    setTaps([]);
    setPhase('recording');
    setEncore(round);
  }

  useEffect(() => {
    if (!enabled) {
      if (taps.length || encore) reset(0);
      return;
    }
    if (!taps.length || phase === 'finished') return;
    let timer: number;
    if (duration !== undefined) {
      timer = window.setTimeout(() => setPhase('finished'), duration);
    } else if (taps.length === KANA.length) {
      // 先让第四张「ラ」贴纸落下，再揭幕。
      timer = window.setTimeout(() => setPhase('playing'), 240);
    } else {
      timer = window.setTimeout(() => setTaps([]), TAP_TIMEOUT_MS);
    }
    return () => window.clearTimeout(timer);
  }, [enabled, taps, encore, phase, duration]);

  function tap() {
    const now = performance.now();
    setTaps(prev => prev.length < KANA.length ? recordTap(prev, now) : prev);
  }

  const logo = <img className="wordmark" src={logoWide} alt="MakoKara Generator マコカラ" draggable={enabled ? false : undefined} />;
  return {
    logo: enabled ? (
      <AriaButton className="pop-live-logo" onPress={tap} data-count={taps.length}>
        {logo}
        <span aria-hidden="true">{KANA.slice(0, taps.length).map(k => <b key={k}>{k}</b>)}</span>
      </AriaButton>
    ) : logo,
    stage: onStage && (
      <div className="pop-live" key={encore}>
        <div className="live-art" key={show ? 'show' : 'record'}>
          <div className="live-confetti" aria-hidden="true" />
          <strong>MAKO POP! <i>LIVE</i></strong>
          <div className="live-kana" lang="ja">
            {KANA.map((k, i) => (
              <b key={k} data-hit={i < taps.length} style={show ? { animationDelay: show.cues[i] + 'ms' } : undefined}>{k}</b>
            ))}
          </div>
          <span>MAKE IT SING!</span>
        </div>
        {show && <Timeline show={show} />}
        <div className="live-bill" role="status">
          {!show ? (
            <><strong>ENCORE! × {encore}</strong>{t('shell.poplive.encorePrompt')}</>
          ) : phase === 'finished' ? (
            <Results show={show} encore={encore} />
          ) : (
            <><strong>Timing by YOU.</strong>{t('shell.poplive.playingPrompt')}</>
          )}
        </div>
      </div>
    ),
    actions: onStage && (
      <>
        <Button variant="tonal" onPress={() => reset(0)}>{t('shell.poplive.curtainCall')}</Button>
        {!show && <Button variant="filled" autoFocus onPress={tap}>{t('shell.poplive.tapCount', { count: taps.length })}</Button>}
        {phase === 'finished' && <Button variant="filled" onPress={() => reset(encore + 1)}>ENCORE!</Button>}
      </>
    ),
  };
}

function Timeline({ show }: { show: Show }) {
  return (
    <div className="live-track" aria-hidden="true" style={{ '--live-duration': show.duration + 'ms' } as CSSProperties}>
      <div>
        {show.cues.map((cue, i) => (
          <i key={i} style={{ left: cue / show.duration * 100 + '%', animationDelay: cue + 'ms' }} />
        ))}
      </div>
    </div>
  );
}

const CREDITS = [['Lyrics', 'MakoKara'], ['Timing', 'You'], ['Style', 'Mako POP'], ['Audience', 'Also You']];
const TEN_CREDITS = [['Producer', 'You'], ['Timing', 'You'], ['Testing', 'You'], ['Audience', 'You'], ['Still', 'You']];

function Results({ show: { rating }, encore }: { show: Show; encore: number }) {
  const { t } = useI18n();
  return (
    <>
      <strong className="live-rating" data-gold={rating.gold}>{rating.title}</strong>
      {rating.text}
      <div className="live-credits">
        <b>SPECIAL THANKS</b>
        <dl>
          {(encore >= 10 ? TEN_CREDITS : CREDITS).map(([role, name]) => (
            <div key={role}><dt>{role}</dt><dd>{name}</dd></div>
          ))}
        </dl>
        <i>Thank you for making words sing.</i>
      </div>
      {encore === 3 && <aside>{t('shell.poplive.encore3')}</aside>}
      {encore === 10 && <aside>{t('shell.poplive.encore10')}</aside>}
    </>
  );
}
