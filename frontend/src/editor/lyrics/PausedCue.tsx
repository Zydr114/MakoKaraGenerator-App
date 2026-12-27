import { useMemo } from 'react';
import type { AudioController } from '../audio/audio-controller';
import { isTimed, type EditorLine, type Selection } from '../model/lyrics';
import { languageFor, type Language } from '../phonetics/singing';
import type { TimingPreferences } from '../phonetics/timing-preferences';
import type { EditorSession, EditorState } from '../session/editor-session';
import { Button } from '../ui/Button';
import { useObservableSelector } from '../ui/hooks';
import { lineCoverage, timingGuide } from './timing-guide';
import { resolveBeatStep, timingKeyLabels } from './timing-keymap';

/** 仅在没有录制或回听且暂停时挂载。点击建议只定位、试听或进入现有工作区。 */
export function PausedCue(props: {
  state: EditorState;
  session: EditorSession;
  audio: AudioController;
  keys: TimingPreferences['keymapOverrides'];
  languages: Record<string, Language>;
  finishedId: string | null;
  needsWordTimes: boolean;
  onPhonetics: () => void;
  onSelect: (selection: Selection) => void;
  onPreview: (line: EditorLine, timeUs: number) => void;
}) {
  const { state, audio, session, keys, languages } = props;
  const { branchId, lines, selection } = state;
  const branch = state.branches?.find(item => item.id === branchId);
  const status = useObservableSelector(audio.state$, value => value.status);
  const guide = useMemo(() => props.needsWordTimes ? timingGuide(lines) : { kind: 'static' as const }, [lines, props.needsWordTimes]);
  const { current } = resolveBeatStep(lines, selection);
  const finishedAt = props.finishedId ? lines.findIndex(line => line.id === props.finishedId) : -1;
  const finished = lines[finishedAt];
  const play = timingKeyLabels('togglePlay', keys).join(' 或 ');
  const strike = timingKeyLabels('strikeBeat', keys).join(' 或 ');
  const currentLine = current && lines[current.lineIndex];
  const japanese = useMemo(() => {
    if (guide.kind !== 'plain' || !currentLine || currentLine.ruby.length || !/\p{Script=Han}/u.test(currentLine.text)) return false;
    const lang = languages[`line:${branchId}:${currentLine.id}`] ?? languages[`branch:${branchId}`] ?? languages.project ?? 'auto';
    return languageFor(currentLine.text, [lang], branch?.language) === 'ja';
  }, [branch?.language, branchId, currentLine, guide.kind, languages]);
  if (status !== 'ready') return <span className="sf-live-pill">
    {status === 'error' ? '音频无法播放，请在工程设置中更换音频。仍可编辑文字。' : '正在加载音频…'}
  </span>;

  const preview = (line: EditorLine, number: number, timeUs: number, done: boolean) => {
    const inRange = timeUs >= 0 && timeUs < audio.state.durationUs;
    const label = done ? `第 ${number} 句已收尾` : props.needsWordTimes ? '已有逐字时间' : '静态显示 · 按整句时间预览';
    return <span className="sf-live-pill" role="status">
      <span>{label}{!inRange && '，预览位置已超出音频。请检查时间或更换音频。'}</span>
      {isTimed(line) && line.startUs < audio.state.durationUs && line.endUs > 0 && (
        <Button size="sm" variant="tonal" icon="play_arrow" onPress={() => audio.playRange(line.startUs, line.endUs)}>回放这一句</Button>
      )}
      {inRange && <Button variant="filled" size="sm" icon="movie" onPress={() => props.onPreview(line, timeUs)}>
        {done ? '看成片' : `看第 ${number} 句成片`}
      </Button>}
    </span>;
  };

  const finishedUs = finished && lineCoverage(finished).previewUs;
  if (finished && finishedUs !== undefined) return preview(finished, finishedAt + 1, finishedUs, true);
  if (guide.kind === 'ready') {
    const currentUs = currentLine && lineCoverage(currentLine).previewUs;
    return currentLine && current && currentUs !== undefined
      ? preview(currentLine, current.lineIndex + 1, currentUs, false)
      : preview(guide.line, guide.number, guide.previewUs, false);
  }
  if (state.summary.isReadOnly) return <span className="sf-live-pill">只读工程 · 按 {play} 试听，可查看已有时间。</span>;
  if (branch && branch.role !== 'primary' && branch.timingMode !== 'independent') {
    return <span className="sf-live-pill">{branch.name} · {branch.timingMode === 'followPrimary' ? '请在主歌词检查关联句的时间' : '可在编辑模式整理文字'}</span>;
  }
  if (guide.kind === 'static') {
    const index = selection ? lines.findIndex(l => l.id === selection.lineId) : 0;
    const line = lines[index];
    if (!line) return null;
    if (isTimed(line) && line.endUs > line.startUs && line.status !== 'invalid') {
      return preview(line, index + 1, Math.floor((line.startUs + line.endUs) / 2), false);
    }
    return <span className="sf-live-pill">静态显示，只需设置整句时间
      <Button size="sm" variant="tonal" icon="my_location" onPress={() => props.onSelect({ lineId: line.id })}>调整本句起止</Button>
    </span>;
  }
  if (guide.kind === 'empty' || !current) return <span className="sf-live-pill">暂无可打拍的文字，请先编辑歌词。</span>;
  if (guide.kind === 'lineRange') {
    return <span className="sf-live-pill">第 {guide.number} 句的时间范围不完整
      <Button size="sm" variant="tonal" icon="my_location" onPress={() => props.onSelect({ lineId: guide.line.id })}>调整本句起止</Button>
    </span>;
  }
  if (guide.kind === 'gap') {
    const { gap } = guide;
    if (gap.selection.lineId !== current.lineId || gap.selection.tokenId !== current.tokenId || gap.selection.segmentId !== current.segmentId) {
      const targetUs = gap.nearUs !== undefined && gap.nearUs >= 0 && gap.nearUs < audio.state.durationUs
        ? Math.max(0, gap.nearUs - 500_000) : undefined;
      const hint = guide.wholeLine ? `第 ${guide.number} 句待打` : '已有时间会保留，先找第一处缺失';
      return <span className="sf-live-pill">{hint}{targetUs === undefined && '，保留播放位置'}
        <Button size="sm" variant="tonal" icon="my_location" onPress={() => {
          if (audio.playing || session.state.lines !== lines || session.state.branchId !== branchId) return;
          props.onSelect(gap.selection);
          if (targetUs !== undefined) audio.seek(targetUs);
        }}>定位第 {guide.number} 句「{gap.label}」</Button>
      </span>;
    }
  }
  if (japanese) return <span className="sf-live-pill">日语汉字可以按读音分拍
    <Button size="sm" variant="tonal" icon="translate" onPress={props.onPhonetics}>预览切分与注音</Button>
  </span>;
  const lead = guide.kind === 'lineTimes' ? '已有句首时间，逐字扫色还需跟打'
    : guide.kind === 'gap' && !guide.wholeLine ? '补这一拍，唱完及时收尾'
    : `第 ${current.lineIndex + 1} 句待打`;
  return <span className="sf-live-pill">
    <span>{lead}</span>
    <Button size="sm" variant="tonal" icon="play_arrow" onPress={() => void audio.play()}>{play} 播放</Button>
    <span>听到「<b>{current.text}</b>」时按 <kbd>{strike}</kbd></span>
    {current.segmentCount > 1 && <span>{current.baseText} 第 {current.segmentIndex! + 1}/{current.segmentCount} 拍</span>}
  </span>;
}
