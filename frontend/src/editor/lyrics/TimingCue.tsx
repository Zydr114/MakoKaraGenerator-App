import { useEffect, useRef, useSyncExternalStore, type ReactNode } from 'react';
import type { LyricBeatTarget } from '../../protocol';
import type { AudioController } from '../audio/audio-controller';
import type { EditorLine, Selection } from '../model/lyrics';
import { applyTagOffsetUs, type TimingPreferences } from '../phonetics/timing-preferences';
import { Button, IconButton } from '../ui/Button';
import type { RecoveringState } from './beat-recorder';
import { lineCoverage } from './timing-guide';
import { resolveBeatStep, sameBeatTarget, timingKeyLabels, type BeatItem } from './timing-keymap';

type Keys = TimingPreferences['keymapOverrides'];
const idle = () => () => {};
const zero = () => 0;

function beatName(beat: BeatItem) {
  return beat.segmentCount > 1
    ? `${beat.baseText} 第 ${beat.segmentIndex! + 1}/${beat.segmentCount} 拍「${beat.text}」`
    : beat.text;
}

/** 仅在撤回回听期间观察时钟。提示与写入共用补偿后的时刻，切换状态才改动 DOM。 */
function RecoveryCue({ audio, playing, recovering, strike, play, offset, name }: {
  audio: AudioController | null; playing: boolean; recovering: RecoveringState;
  strike: string; play: string; offset: number; name: string;
}) {
  const banner = useRef<HTMLSpanElement>(null);
  const start = recovering.replayStartUs;
  // 暂停后手动拖动播放头也能重新定位。不订阅逐帧时钟。
  const resets = !playing && start !== undefined ? audio?.timelineReset$ : undefined;
  useSyncExternalStore(resets?.subscribe ?? idle, resets?.get ?? zero);
  const moved = !playing && audio && start !== undefined && Math.abs(audio.playheadUs() - start) > 1_000;
  useEffect(() => {
    if (!audio || !playing) return;
    let frame = 0;
    const tick = () => {
      const el = banner.current;
      if (!el) return;
      const time = applyTagOffsetUs(audio.keyTimeUs(performance.now()), offset, audio.audibleRate || audio.state.rate);
      const ready = !recovering.hasPrior || time > recovering.readyAtUs;
      const text = ready ? `可按 ${strike} 补打「${name}」` : '回听中，等上一拍开始后再补打';
      if (el.textContent !== text) {
        el.dataset.recState = ready ? 'ready' : 'waiting';
        el.textContent = text;
      }
      frame = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(frame);
  }, [audio, playing, recovering, offset, strike, name]);
  return <span className="sf-live-pill is-recovering" role="status">
    <span className="sf-recover-dot" aria-hidden />
    <span ref={banner} key={String(playing)}>{playing ? '回听中…' : moved || start === undefined
      ? `待补打「${name}」 · 按 ${play} 继续播放` : `已撤回一拍，按 ${play} 回听后补打「${name}」`}</span>
    {moved && <Button size="sm" variant="tonal" icon="play_arrow" onPress={event => {
      if (audio.playing) return;
      event.target.closest<HTMLElement>('.lyrics-stage-shell')?.focus({ preventScroll: true });
      audio.seek(start);
      void audio.play();
    }}>从回听点重播</Button>}
  </span>;
}

/** 工作区内只有一个主提示。连打时只解析当前附近的拍，不展开整首歌。 */
export function TimingCue(props: {
  lines: readonly EditorLine[];
  selection: Selection | undefined;
  open: LyricBeatTarget | null;
  recovering: RecoveringState | null;
  playing: boolean;
  finishedId?: string | null | undefined;
  audition?: boolean | 'range';
  staticLine?: boolean;
  audio: AudioController | null;
  keys: Keys | undefined;
  offset: number;
  hold: boolean;
  onHide: () => void;
  idle?: ReactNode;
}) {
  const { open, playing, keys, recovering, audio } = props;
  const strike = timingKeyLabels('strikeBeat', keys).join(' 或 ');
  const play = timingKeyLabels('togglePlay', keys).join(' 或 ');
  const close = timingKeyLabels('closeBeat', keys).join(' 或 ');
  const { current, next, prev } = resolveBeatStep(props.lines, props.selection);
  const live = open && resolveBeatStep(props.lines, open).current;
  // 收尾后保持下一拍为主提示。只检查刚刚打完的邻句，不在播放时遍历整轨。
  const finished = playing && props.finishedId && !open && !recovering && !props.audition && !props.staticLine
    ? current?.lineId === props.finishedId ? current : prev?.lineId === props.finishedId ? prev : undefined
    : undefined;
  const previewUs = finished && lineCoverage(props.lines[finished.lineIndex]!).previewUs;
  const review = finished && audio && previewUs !== undefined && previewUs >= 0 && previewUs < audio.state.durationUs
    ? <span className="sf-review-hint">按 <kbd>{play}</kbd> 暂停后看第 {finished.lineIndex + 1} 句成片</span> : null;
  let cue: ReactNode;
  if (recovering) {
    cue = <RecoveryCue audio={audio} playing={playing} recovering={recovering} strike={strike} play={play}
      offset={props.offset} name={current?.text ?? '这一拍'} />;
  } else if (live && sameBeatTarget(live.target, open)) {
    // 光标在按下时已前进到下一句，收尾仍然属于上一句的末拍。
    const end = live.isPhraseEnd || !current || current.lineId !== live.lineId || sameBeatTarget(open, current.target);
    cue = <span className="sf-live-pill is-live">
      <span className="sf-live-dot" aria-hidden />
      <span>{playing ? '正在记录' : '待收尾'} <b>{live.segmentCount > 1 ? beatName(live) : `「${beatName(live)}」`}</b></span>
      {end ? <strong>唱完按 <kbd>{close}</kbd> 收尾{props.hold && '，长按可松手收尾'}</strong>
        : <span>→ 下一拍 <b>{beatName(current)}</b>，按 <kbd>{strike}</kbd></span>}
    </span>;
  } else if (props.audition) {
    cue = <span className="sf-live-pill" role="status">
      {props.audition === 'range' ? '正在试听选段' : '正在回放这一句'} · 按 <kbd>{play}</kbd> 暂停
    </span>;
  } else if (!playing && props.idle) {
    cue = props.idle;
  } else if (playing && props.staticLine) {
    cue = <span className="sf-live-pill">静态显示 · 按 <kbd>{play}</kbd> 暂停</span>;
  } else if (finished && finished === current && !next && previewUs !== undefined) {
    cue = <span className="sf-live-pill" role="status">
      <b>第 {finished.lineIndex + 1} 句已收尾</b>
      <span>按 <kbd>{play}</kbd> 暂停{review && '后看成片'}</span>
      <span className="sf-review-hint"><kbd>{strike}</kbd> 会重打末拍「{finished.text}」</span>
    </span>;
  } else if (playing && current && current.startUs !== undefined && current.endUs !== undefined && current.endUs > current.startUs) {
    cue = <span className="sf-live-pill">
      <span>{!next && '末拍'}「{current.text}」已有时间，<kbd>{strike}</kbd> 会重打这一拍</span>
      {review ?? <span>按 <kbd>{play}</kbd> 暂停</span>}
    </span>;
  } else if (current && audio) {
    cue = <span className="sf-live-pill">
      {!playing && <span><kbd>{play}</kbd> 播放，</span>}
      <span>听到「<b>{current.text}</b>」时按 <kbd>{strike}</kbd></span>
      {current.segmentCount > 1 && <span>{current.baseText} 第 {current.segmentIndex! + 1}/{current.segmentCount} 拍</span>}
      {review}
    </span>;
  }
  if (!cue) return null;
  return <div className="stage-cue" aria-label="打轴提示" role="group">
    {cue}
    <IconButton label="收起打轴提示" icon="close" size="sm" onPress={props.onHide} />
  </div>;
}
