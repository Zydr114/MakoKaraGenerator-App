import type { EditorLine, Selection } from '../model/lyrics';
import type { PerformerScope } from '../model/performers';
import type { ResolvedKeyIntent } from './timing-keymap';

export interface EditTokenSelection {
  lineId: string;
  focusId: string;
  ids: ReadonlySet<string>;
  baseIds: ReadonlySet<string>;
}

/** 只有 Shift 或明确拖选才补中间行。跨页接收时必须逐个核对原 ID。 */
export function extendLineMarks(lines: readonly EditorLine[], start: number, end: number, extra?: ReadonlySet<string>) {
  const ids = new Set(extra);
  if (start < 0 || end < 0 || start >= lines.length || end >= lines.length) return ids;
  for (let i = Math.min(start, end); i <= Math.max(start, end); i++) ids.add(lines[i]!.id);
  return ids;
}

export function restoredLineMarks(lines: readonly EditorLine[], ids: readonly string[]): Set<string> | undefined {
  const wanted = new Set(ids);
  const alive = lines.filter(line => wanted.has(line.id)).map(line => line.id);
  return wanted.size > 1 && alive.length === wanted.size ? new Set(alive) : undefined;
}

// 行勾选即使只剩一行也会遮住原光标。词元只剩一个时，焦点就是该词元。
export function isBulkSelection(marked: ReadonlySet<string>, tokens: EditTokenSelection | null) {
  return marked.size > 0 || (tokens?.ids.size ?? 0) > 1;
}

/** 退出选区时保留仍在选区内的锚点。Ctrl 取消锚点后，从剩余行开始导航。 */
export function editRangeAnchor(marked: ReadonlySet<string>, tokens: EditTokenSelection | null, cursor: Selection | undefined): Selection | undefined {
  if (marked.size) {
    const lineId = cursor && marked.has(cursor.lineId) ? cursor.lineId : marked.values().next().value!;
    return { lineId };
  }
  return tokens ? { lineId: tokens.lineId, tokenId: tokens.focusId } : undefined;
}

/** 按解析后的动作判断，用户改键后仍须遵守选区语义。 */
export function allowsBulkKey(intent: ResolvedKeyIntent) {
  switch (intent.kind) {
    case 'prevLine':
    case 'nextLine':
    case 'prevToken':
    case 'nextToken':
    case 'assignPerformer':
    case 'openStageMenu':
    case 'speedDown':
    case 'speedUp':
    case 'seekBack':
    case 'seekForward':
      return true;
    default:
      return false;
  }
}

export const tokenKey = (lineId: string, tokenId: string) => JSON.stringify([lineId, tokenId]);

export function indexLyrics(lines: readonly EditorLine[]) {
  const rows = new Map(lines.map((line, i) => [line.id, i]));
  const tokens = new Map<string, { lineId: string; tokenId: string }>();
  for (const line of lines) {
    for (const token of line.tokens) tokens.set(tokenKey(line.id, token.id), { lineId: line.id, tokenId: token.id });
  }
  const keys = [...tokens.keys()];
  const indices = new Map(keys.map((key, i) => [key, i]));
  return {
    tokens,
    lineRange(a: string, b: string) {
      const i = rows.get(a), j = rows.get(b);
      if (i === undefined || j === undefined) return new Set<string>();
      return new Set(lines.slice(Math.min(i, j), Math.max(i, j) + 1).map(line => line.id));
    },
    tokenRange(a: string, b: string, base: ReadonlySet<string>) {
      const i = indices.get(a), j = indices.get(b);
      if (i === undefined || j === undefined) return new Set(base);
      return new Set([...base, ...keys.slice(Math.min(i, j), Math.max(i, j) + 1)]);
    },
    scope(ids: ReadonlySet<string>, branchId: string): PerformerScope {
      const targets = [...ids].flatMap(key => {
        const token = tokens.get(key);
        return token ? [{ kind: 'token' as const, branchId, ...token }] : [];
      });
      const count = new Set(targets.map(t => t.lineId)).size;
      return { value: 'tokens', targets, label: (count > 1 ? count + ' 行 · ' : '') + targets.length + ' 词元' };
    },
  };
}
