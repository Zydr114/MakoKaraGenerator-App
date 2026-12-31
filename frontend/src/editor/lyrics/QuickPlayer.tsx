import { useCallback, useEffect, useState, type ReactNode } from 'react';
import type { AudioController } from '../audio/audio-controller';
import { observeTimelinePalette, readTimelinePalette } from '../theme/timeline';
import { TimelineMinimap } from '../timeline/TimelineMinimap';
import { useObservable } from '../ui/hooks';

const full = { startUs: 0, widthPx: 1, usPerPx: 1 };

/** 不挂载编辑轨、滚轮或拖轴快捷键。时间轴展开后仍沿用用户的缩放和高度。 */
export function QuickPlayer({ audio, children }: { audio: AudioController; children: ReactNode }) {
  const { durationUs, playing, peaks, analysis } = useObservable(audio.state$);
  useObservable(audio.timelineReset$);
  const [version, setVersion] = useState(0);
  const [palette, setPalette] = useState(() => readTimelinePalette(false));
  useEffect(() => observeTimelinePalette(false, setPalette), []);
  useEffect(() => {
    setVersion(analysis?.version$.get() ?? 0);
    return analysis?.version$.subscribe(setVersion);
  }, [analysis]);
  const playhead = useCallback(() => audio.playheadUs(), [audio]);
  return <div className="timeline">
    <div className="timeline-toolbar">{children}</div>
    <div className="qe-waveform">
      <TimelineMinimap passive height={32} viewport={full} durationUs={durationUs} playheadUs={playhead()}
        playing={playing} readPlayheadUs={playhead} peaks={peaks} analysis={analysis}
        analysisVersion={version} palette={palette} onViewportChange={() => {}} />
      <input type="range" aria-label="在全曲波形上定位（秒）" value={playhead() / 1e6} min={0}
        max={durationUs / 1e6} step={0.01} disabled={!durationUs} onChange={e => audio.seek(Math.round(e.target.valueAsNumber * 1e6))} />
    </div>
  </div>;
}
