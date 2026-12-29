import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { AudioController } from '../audio/audio-controller';
import type { Selection } from '../model/lyrics';
import type { ContentTrack } from '../model/unified-tracks';
import type { OrchestrationStore } from '../orchestration/orchestration-store';
import type { EditPage } from '../shell/AppBar';
import type { EditorSession } from '../session/editor-session';
import { useObservableSelector } from '../ui/hooks';
import { markBands, packContent, referenceCapacity, type BandSelection } from './track-layout';
import { registerBandFocus } from './track-navigation';
import { useContentTracks } from './use-content-tracks';

export interface TrackTarget {
  trackId: string;
  id: string;
  selection?: Selection | undefined;
}

interface TrackView {
  current: string;
  lastLyrics: string;
  expanded: ReadonlySet<string>;
  hidden: ReadonlySet<string>;
  picked?: TrackTarget | undefined;
  // 显式翻组后以组号为准。点选的对象随密度、画布高度变化自动定位。
  page: number;
  anchor?: TrackTarget | undefined;
  scroll: { top: number };
}

const savedViews = new WeakMap<AudioController, TrackView>();

function initialView(branchId: string): TrackView {
  const current = 'branch:' + branchId;
  return { current, lastLyrics: current, expanded: new Set(), hidden: new Set(), page: 0, scroll: { top: 0 } };
}

function showTrack(view: TrackView, current: string, anchor?: TrackTarget): TrackView {
  const hidden = new Set(view.hidden);
  hidden.delete(current);
  return {
    ...view, hidden, current, page: 0, anchor,
    lastLyrics: current.startsWith('branch:') ? current : view.lastLyrics,
  };
}

/** 参考宽度取同一窗口内侧栏展开时可用的绘图区。切页不改密度，缩放结束才重新分行。 */
function useMinimumSpan(spanUs: number) {
  const [width, setWidth] = useState(() => window.innerWidth);
  useEffect(() => {
    const resize = () => setWidth(window.innerWidth);
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, []);
  const minimum = Math.round(12 * spanUs / Math.max(320, width - 588));
  const [stable, setStable] = useState(minimum);
  useEffect(() => {
    if (stable === minimum) return;
    const timer = window.setTimeout(() => setStable(minimum), 90);
    return () => window.clearTimeout(timer);
  }, [minimum, stable]);
  return stable;
}

export function useTrackView(
  audio: AudioController, session: EditorSession, orchestration: OrchestrationStore | null,
  spanUs: number, page: EditPage, selection: Selection | undefined, selectedBands: BandSelection | undefined,
) {
  const lyricsPage = page === 'lyrics';
  const { tracks, status } = useContentTracks(session, orchestration);
  const branchId = useObservableSelector(session.state$, s => s.branchId);
  const [view, set] = useState(() => savedViews.get(audio) ?? initialView(branchId));
  const previousBranch = useRef(branchId);
  const previousSelection = useRef(selection);
  useLayoutEffect(() => { savedViews.set(audio, view); }, [audio, view]);

  // 歌词侧栏主动换来源时跟随。外观、画面和编排的检查器也会更新歌词光标，不能因此换轨。
  useLayoutEffect(() => {
    if (lyricsPage && previousBranch.current !== branchId) {
      set(old => old.current === 'branch:' + branchId ? old : showTrack({ ...old, picked: undefined }, 'branch:' + branchId));
    } else if (previousSelection.current !== selection && selection && !selectedBands) {
      set(old => !old.picked || old.picked.selection?.lineId === selection.lineId ? old : { ...old, picked: undefined });
    }
    previousBranch.current = branchId;
    previousSelection.current = selection;
  }, [branchId, lyricsPage, selection, selectedBands]);

  const byId = useMemo(() => new Map(tracks.map(track => [track.id, track])), [tracks]);
  const current = byId.get(view.current) ?? byId.get(view.lastLyrics) ?? byId.get('branch:' + branchId) ?? tracks[0];
  useLayoutEffect(() => {
    if (!status && current && current.id !== view.current) set(old => showTrack(old, current.id));
  }, [status, current, view.current]);

  const minimum = useMinimumSpan(spanUs);
  const packed = useMemo(() => packContent(tracks, minimum), [tracks, minimum]);
  const picked = view.picked;
  const pickedBand = picked && !picked.selection ? byId.get(picked.trackId) : undefined;
  // 有检查器的页面以检查器为准。外观没有前奏目标，歌词页没有结构检查器。
  const localBand = lyricsPage || (page === 'appearance' && pickedBand?.kind === 'prelude' && !selectedBands);
  const matchesInspector = selectedBands?.trackId === picked?.trackId && selectedBands?.ids.length === 1 && selectedBands.ids[0] === picked?.id;
  const lastInspector = useRef(selectedBands);
  useLayoutEffect(() => {
    const changed = lastInspector.current !== selectedBands;
    lastInspector.current = selectedBands;
    if (!picked || picked.selection) return;
    // 画面页在父组件挂载时接收目标。首次渲染仍是旧面板，不能提前丢弃波形选区。
    if (!pickedBand || (!localBand && !matchesInspector)) {
      if (changed || (!pickedBand && !status)) set(old => old.picked === picked ? { ...old, picked: undefined } : old);
      return;
    }
    return registerBandFocus(audio, pickedBand, picked.id, branchId);
  }, [audio, branchId, picked, pickedBand, localBand, matchesInspector, selectedBands, status]);
  const content = useMemo(() => {
    const marked = selectedBands ?? (localBand && picked && !picked.selection ? { trackId: picked.trackId, ids: [picked.id] } : undefined);
    return markBands(packed, marked).filter(item => item.track === current || !view.hidden.has(item.track.id));
  }, [packed, picked, selectedBands, current, view.hidden, localBand]);
  const references = useMemo(() => content.filter(item => item.track !== current), [content, current]);
  const active = content.find(item => item.track === current);
  const capacity = useMemo(() => referenceCapacity(content, view.expanded), [content, view.expanded]);
  const scrollRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    scroller.scrollTop = view.scroll.top;
    const remember = () => { view.scroll.top = scroller.scrollTop; };
    scroller.addEventListener('scroll', remember);
    return () => scroller.removeEventListener('scroll', remember);
  }, [view.scroll, !!references.length]);

  const expand = useCallback((id: string) => set(old => {
    const expanded = new Set(old.expanded);
    if (expanded.has(id)) expanded.delete(id);
    else expanded.add(id);
    return { ...old, expanded };
  }), []);
  const setPage = useCallback((page: number) => set(old => ({ ...old, page, anchor: undefined })), []);
  const setHidden = useCallback((hidden: ReadonlySet<string>) => set(old => ({ ...old, hidden })), []);
  const activate = useCallback((track: ContentTrack, target?: TrackTarget) => {
    set(old => showTrack(old, track.id, target ?? (old.picked?.trackId === track.id ? old.picked : undefined)));
  }, []);
  const pick = useCallback((picked?: TrackTarget) => set(old => ({
    ...old, picked, anchor: picked?.trackId === old.current ? picked : old.anchor,
  })), []);
  return {
    tracks, byId, current, active, references, capacity, status, scrollRef, view, branchId,
    expand, setPage, setHidden, activate, pick,
  };
}
