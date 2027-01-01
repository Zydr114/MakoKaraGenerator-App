import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import type { AudioController } from '../audio/audio-controller';
import { branchName, clipTarget, compressNumbers, lineTarget, targetKey, tokenTarget, type AppearanceTarget } from '../model/appearance-targets';
import { isTimed } from '../model/lyrics';
import { clipName, clipsOf, lineRange, lineRangeText, nodeName, selectedLineFrame, type OrchestrationModel } from '../model/orchestration';
import type { EditorState } from '../session/editor-session';
import { Button } from '../ui/Button';
import { Icon } from '../ui/Icon';
import { useObservable } from '../ui/hooks';
import { InspectorHead } from '../workspace/panel';
import '../theme/picture-scope.css';

interface ScopeProps {
  picture?: boolean;
  model?: OrchestrationModel | undefined;
  onRevealNode?: ((id: string) => void) | undefined;
  head: { crumbs: string[]; title: string; kind?: string };
  state: EditorState;
  targets: readonly AppearanceTarget[];
  audio: AudioController | null;
  onPick: (target: AppearanceTarget) => void;
}

/** 多选时只定位到所选的第一句有效时间，不播放、不改选区。 */
export function LocateSelectedLines({ targets, state, audio, onLocate }: Pick<ScopeProps, 'targets' | 'state'> & {
  audio: AudioController; onLocate: (timeUs: number) => void;
}) {
  const { durationUs, status, playing } = useObservable(audio.state$);
  const frame = useMemo(() => {
    const first = targets[0];
    if (targets.length < 2 || first?.kind !== 'line') return;
    const ids: string[] = [];
    for (const target of targets) {
      if (target.kind !== 'line' || target.branchId !== first.branchId) return;
      ids.push(target.lineId);
    }
    return selectedLineFrame(state.linesByBranch[first.branchId] ?? [], ids, durationUs);
  }, [targets, state.linesByBranch, durationUs]);
  if (!frame || status !== 'ready') return null;
  return <Button variant="tonal" size="sm" icon="my_location" isDisabled={playing || state.syncing}
    aria-description="跳到选区中第一句有时间的歌词，保留全部选中项"
    onPress={() => { if (!audio.playing) onLocate(frame.timeUs); }}>
    {frame.firstNumber === frame.number
      ? `跳到选区首句 · 第 ${frame.number} 句`
      : `跳到第 ${frame.number} 句 · 首句无法预览`}
  </Button>;
}

/** 预显和停留都可能跨出歌唱时间。仅在暂停时提示时间关系，拖动时只跨边界才刷新。 */
function useTimeHint(audio: AudioController | null, sample: { startUs: number; endUs: number } | undefined, word: boolean) {
  const subscribe = useCallback((notify: () => void) => {
    const stopState = audio?.state$?.subscribe(notify);
    const stopSeek = audio?.timelineReset$?.subscribe(notify);
    return () => { stopState?.(); stopSeek?.(); };
  }, [audio]);
  return useSyncExternalStore(subscribe, () => {
    if (!audio || audio.state.status !== 'ready' || audio.state.playing || !sample) return '';
    const time = audio.playheadUs();
    const target = word ? '此字' : '本句';
    if (time < sample.startUs) return `未到${target}`;
    if (time >= sample.endUs) return `已过${target}`;
    return '';
  });
}

/** 画面的选区头部使用实际成员范围。分散选择时不把首尾之间的句子计入。 */
function pictureHead({ head, state, model, targets }: ScopeProps): ScopeProps['head'] {
  const first = targets[0];
  if (first?.kind === 'line' && targets.length > 1) {
    const same = targets.every(t => t.kind === 'line' && t.branchId === first.branchId);
    const kind = `已选 ${targets.length} 句`;
    if (!same) return { ...head, kind };
    const lines = state.linesByBranch[first.branchId] ?? [];
    const ids = new Set(targets.flatMap(t => t.kind === 'line' ? [t.lineId] : []));
    const range = lineRange(lines, ids);
    if (range) return {
      crumbs: [branchName(first.branchId, state.branches)], kind,
      title: range.contiguous ? lineRangeText(range)
        : `第 ${compressNumbers(lines.flatMap((l, i) => ids.has(l.id) ? [i + 1] : []))} 句`,
    };
  }
  if (first?.kind === 'clip' && targets.length === 1) {
    const lines = state.linesByBranch[first.branchId] ?? [];
    const clips = clipsOf(model?.programByBranch.get(first.branchId), lines);
    const index = clips.findIndex(c => c.id === first.clipId);
    const clip = clips[index];
    if (clip) {
      const range = lineRange(lines, clip.lineIds);
      return {
        crumbs: [branchName(first.branchId, state.branches), range ? lineRangeText(range) : '缺少成员'],
        title: clipName(clip, index + 1), kind: '整段',
      };
    }
  }
  if (first?.kind === 'branch' && targets.length === 1) return { ...head, kind: `整轨 · ${state.linesByBranch[first.branchId]?.length ?? 0} 句` };
  if (first?.kind === 'node' && !model?.byId.get(first.nodeId)?.textBlock) return {
    ...head, kind: `${head.kind ?? '布局'} · ${first.includeDescendants ? '模板含下级' : '模板仅此对象'}`,
  };
  return head;
}

/** 句子、片段和布局是不同目标。只有点击路径按钮才扩大编辑范围。 */
export function AppearanceScope(props: ScopeProps) {
  const { state, head, targets, audio, onPick, picture, model, onRevealNode } = props;
  const first = targets.length === 1 ? targets[0] : undefined;
  const tokens = useRef<HTMLDivElement>(null);
  const key = first && targetKey(first);
  const program = picture && first?.kind === 'line' ? model?.programByBranch.get(first.branchId) : undefined;
  const clips = useMemo(() => program ? clipsOf(program, state.linesByBranch[program.branchId] ?? []) : [], [program, state.linesByBranch]);
  useEffect(() => {
    const rail = tokens.current;
    const selected = rail?.querySelector<HTMLElement>('[aria-pressed=true]');
    if (!rail || !selected) return;
    const left = selected.offsetLeft;
    if (left < rail.scrollLeft || left + selected.offsetWidth > rail.scrollLeft + rail.clientWidth) {
      rail.scrollLeft = Math.max(0, left - (rail.clientWidth - selected.offsetWidth) / 2);
    }
  }, [key]);
  const branchId = first?.kind === 'branch' || first?.kind === 'line' || first?.kind === 'token' ? first.branchId : undefined;
  const lineId = first && 'lineId' in first ? first.lineId : state.branchId === branchId ? state.selection?.lineId : undefined;
  const lines = branchId ? state.linesByBranch[branchId] ?? [] : [];
  const index = lines.findIndex(line => line.id === lineId);
  const line = lines[index];
  const token = first?.kind === 'token' ? line?.tokens.find(t => t.id === first.tokenId) : undefined;
  const sample = token && isTimed(token) ? token : line;
  const canLocate = audio && sample && isTimed(sample) && sample.endUs > sample.startUs && sample.startUs < audio.state.durationUs;
  const timeHint = useTimeHint(picture && canLocate && (first?.kind === 'line' || token === sample) ? audio : null,
    canLocate ? sample : undefined, !!token);
  if (!first || !branchId || !line) return <>
    <InspectorHead {...(picture ? pictureHead(props) : head)} />
    {picture && first?.kind === 'project' && <p className="picture-scope-hint">
      影响沿用此样式的歌词。只改一句请先选句。
    </p>}
  </>;
  const name = branchName(branchId, state.branches);
  const clipIndex = clips.findIndex(c => c.lineIds.includes(line.id));
  const clip = clips[clipIndex];
  const segment = clip && clipName(clip, clipIndex + 1);
  const layoutId = clip?.containerId ?? program?.defaultContainerId;
  const layout = layoutId && model?.byId.get(layoutId);
  const label = first.kind === 'branch' ? `整轨 · ${lines.length} 句` : token ? `只改「${token.text}」` : '只改本句';
  return (
    <header className="ihead appearance-scope" data-path={[...head.crumbs, head.title].join(' / ')}>
      <div role="group" aria-label="外观调整范围" className="as-path" data-segment={clip ? true : undefined}>
        <Button size="sm" variant={first.kind === 'branch' ? 'tonal' : 'text'} aria-pressed={first.kind === 'branch'}
          aria-label={`调整整条${name}，共 ${lines.length} 句`} onPress={() => onPick({ kind: 'branch', branchId })}>
          <span title={name}>{name}</span>
        </Button>
        <Icon name="chevron_right" />
        {clip && <>
          <Button size="sm" variant="text" className="as-segment" aria-label={`选中整段「${segment}」`}
            onPress={() => onPick(clipTarget(branchId, clip.id))}>
            <span title={segment}>{segment}</span>
          </Button>
          <Icon name="chevron_right" />
        </>}
        <Button size="sm" variant={first.kind === 'line' ? 'tonal' : 'text'} aria-pressed={first.kind === 'line'}
          aria-label={picture && token ? '回到本句调整位置' : `调整第 ${index + 1} 句「${line.text}」`} onPress={() => onPick(lineTarget(line))}>
          {picture && token ? '回到本句调整位置' : `第 ${index + 1} 句`}
        </Button>
        {canLocate && <Button aria-label={token ? `在预览中定位「${token.text}」` : `在预览中定位第 ${index + 1} 句`}
          icon="my_location" size="sm" variant={timeHint ? 'filled' : 'text'}
          aria-description={timeHint ? `播放头${timeHint}` : undefined} onPress={() => {
            audio.pause();
            const end = Math.min(sample.endUs, audio.state.durationUs);
            audio.seek(Math.floor(sample.startUs + (end - sample.startUs) * .8));
          }}>{token ? '定位到字' : '定位本句'}</Button>}
      </div>
      <div className="as-title"><h2 className="as-line-name" title={line.text}>{line.text || '（空行）'}</h2>
        {timeHint && <span className="picture-time-hint">播放头{timeHint}</span>}
        <span className="as-scope-name" title={label}>{label}</span>
        {layout && model && onRevealNode && (
          <Button variant="text" size="sm" className="as-layout" aria-label={`查看本句布局「${nodeName(model, layout)}」`}
            onPress={() => onRevealNode(layout.id)}>查看布局</Button>
        )}
      </div>
      {line.tokens.length > 0 && <div ref={tokens} className="as-words" role="group" aria-label={`第 ${index + 1} 句的文本单元`}>
        {line.tokens.map((word, n) => {
          const chosen = token?.id === word.id;
          const text = word.text.trim() || '空格';
          return <Button key={word.id} size="sm" variant={chosen ? 'filled' : 'ghost'}
            aria-pressed={chosen} aria-label={`只改「${text}」，第 ${n + 1} 个文本单元`}
            onPress={() => onPick(tokenTarget(line, word.id))}>{word.text.trim() || '␣'}</Button>;
        })}
      </div>}
    </header>
  );
}
