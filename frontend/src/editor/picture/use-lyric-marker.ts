import { useEffect, type RefObject } from 'react';
import type { AudioController } from '../audio/audio-controller';
import { lineTarget, targetKey } from '../model/appearance-targets';
import { lineAt, type EditorLine } from '../model/lyrics';
import type { filterLyricGroups } from './lyric-groups';

/** 播放只更新当前来源的行标记。收起时标段头，不展开、不滚动，也不重绘整棵树。 */
export function useLyricMarker(root: RefObject<HTMLDivElement | null>, audio: AudioController | null,
  list: (ReturnType<typeof filterLyricGroups> & { lines: readonly EditorLine[]; open: boolean }) | undefined) {
  useEffect(() => {
    if (!audio?.timelineReset$ || !list?.open || !list.lines.length) return;
    let marked: HTMLElement | null = null;
    let active: EditorLine | undefined;
    const refresh = () => {
      const line = lineAt(list.lines, audio.playheadUs());
      if (line === active) return;
      marked?.removeAttribute('aria-current');
      active = line;
      if (!line) return;
      const group = list.groups.find(row => 'clip' in row && !row.open && row.clip.lineIds.includes(line.id));
      const key = group && 'clip' in group ? group.key : targetKey(lineTarget(line));
      marked = root.current?.querySelector<HTMLElement>(`[data-target-key="${CSS.escape(key)}"]`) ?? null;
      marked?.setAttribute('aria-current', 'time');
    };
    let timer: ReturnType<typeof setInterval> | undefined;
    const sync = () => {
      clearInterval(timer);
      refresh();
      if (audio.playing) timer = setInterval(refresh, 80);
    };
    sync();
    const stop = audio.state$.subscribe(sync);
    const reset = audio.timelineReset$.subscribe(refresh);
    return () => { stop(); reset(); clearInterval(timer); marked?.removeAttribute('aria-current'); };
  }, [root, audio, list]);
}
