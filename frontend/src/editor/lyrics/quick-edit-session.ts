import type { EditorView } from './LyricEditor';
import { useEffect, useLayoutEffect, useMemo, useState, type RefObject } from 'react';
import type { EditorLine } from '../model/lyrics';
import type { SingingRules } from '../phonetics/mora-splitter';
import type { EditorSession } from '../session/editor-session';
import { computeFullTextDiff, type FullTextDiffResult } from './full-text-diff';
import type { LyricEditorCache } from './LyricEditor';
import type { PaneSide } from './QuickEditPane';

export interface SplitGroup { left: string; right: string; active: PaneSide }
interface EditSession {
  split?: SplitGroup | undefined;
  ratio: number;
  linked: boolean;
  expanded: boolean;
  timestamps: boolean;
  editors: Map<string, LyricEditorCache>;
}
const sessions = new WeakMap<EditorSession, EditSession>();
export function quickSession(session: EditorSession) {
  let view = sessions.get(session);
  if (!view) {
    view = { editors: new Map(), ratio: .5, linked: false, expanded: true, timestamps: false };
    sessions.set(session, view);
  }
  return view;
}

const empty: EditorLine[] = [];
/** 全文对齐与输入分开。换分支时立即重新对齐，保存时始终重读草稿。 */
export function useDraftDiff(id: string | undefined, lines: readonly EditorLine[] = empty, text: string, singing: SingingRules) {
  const [last, set] = useState({ id, text });
  useEffect(() => {
    if (last.id !== id) { set({ id, text }); return; }
    if (last.text === text) return;
    const timer = setTimeout(() => set({ id, text }), 125);
    return () => clearTimeout(timer);
  }, [last, id, text]);
  const value = last.id === id ? last.text : text;
  return useMemo(() => computeFullTextDiff(lines, value, {
    inlineRuby: true, moraOptions: { singing, isKanjiBase: true },
  }), [lines, value, singing]);
}

export function useSplitSize(body: RefObject<HTMLDivElement | null>, memory: EditSession) {
  const [ratio, setRatio] = useState(memory.ratio);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const el = body.current!;
    const measure = () => setSize({ width: el.clientWidth, height: el.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [body]);
  // 短窗无法容纳两个 150px 高的面板时，只要两栏各有 360px 就优先并排。
  const stacked = size.width > 0 && size.width < 850 && (size.height >= 2 * 150 + 8 || size.width < 2 * 360 + 8);
  const extent = Math.max(1, (stacked ? size.height : size.width) - 8);
  const min = Math.min(Math.floor(extent / 2), stacked ? 150 : 360);
  const max = extent - min;
  const value = Math.min(max, Math.max(min, Math.round(extent * ratio)));
  const update = (fraction: number) => { memory.ratio = fraction; setRatio(fraction); };
  return {
    stacked, ratio: extent <= 1 ? .5 : value / extent,
    splitter: {
      min, max, value, start: () => value,
      onChange: (px: number) => update(Math.max(min, Math.min(max, px)) / extent),
      onReset: () => update(.5), onCommit: () => {},
    },
  };
}

/** 对齐可见区域内第一条有真实关联的行。稀疏和声不能假定两侧行号相同。 */
export function alignLinkedLines(view: EditorView, other: EditorView, primary: string | undefined,
  source: readonly EditorLine[], target: readonly EditorLine[], diff: FullTextDiffResult, otherDiff: FullTextDiffResult) {
  const key = (line: EditorLine) => line.branchId === primary ? line.id : line.primaryLineId;
  const byId = new Map(source.map(line => [line.id, key(line)]));
  const otherById = new Map(target.map(line => [line.id, key(line)]));
  const top = view.scrollDOM.scrollTop;
  const bottom = top + view.scrollDOM.clientHeight;
  for (const block of view.viewportLineBlocks) {
    if (block.bottom < top || block.top > bottom) continue;
    const row = diff.rows[view.state.doc.lineAt(block.from).number - 1];
    const link = row?.sourceLineId && byId.get(row.sourceLineId);
    if (!link) continue;
    const index = otherDiff.rows.findIndex(r => r.sourceLineId && otherById.get(r.sourceLineId) === link);
    if (index < 0 || index >= other.state.doc.lines) continue;
    const targetBlock = other.lineBlockAt(other.state.doc.line(index + 1).from);
    other.scrollDOM.scrollTop = targetBlock.top - block.top + top;
    return;
  }
}
