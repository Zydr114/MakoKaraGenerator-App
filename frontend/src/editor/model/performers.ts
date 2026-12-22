import type { LyricBranchSummary, PerformerDto, PerformerTarget } from '../../protocol';
import type { EditorLine } from './lyrics';
import { formatColor } from './settings';

interface Annotation { performerIds?: readonly string[] }

export function resolveEffectivePerformerIds(branch?: Annotation, line?: Annotation, token?: Annotation): readonly string[] {
  return token?.performerIds ?? line?.performerIds ?? branch?.performerIds ?? [];
}

export function resolvePerformerList(performers: readonly PerformerDto[], ids: readonly string[]): PerformerDto[] {
  const roster = new Map(performers.map(person => [person.id, person]));
  return ids.flatMap(id => roster.get(id) ?? []);
}

export function summarizePerformerAssignment(targets: readonly PerformerTarget[], branch: LyricBranchSummary | undefined, lines: readonly EditorLine[]) {
  const linesById = new Map(lines.map(line => [line.id, line]));
  const tokensByLine = new Map<string, Map<string, Annotation>>();
  const counts = new Map<string, number>();
  let kind: 'inherit' | 'clear' | 'set' | 'mixed' | undefined;
  let first: readonly string[] | undefined;
  let count = 0;
  for (const target of targets) {
    if (target.branchId !== branch?.id) continue;
    const line = target.kind === 'branch' ? undefined : linesById.get(target.lineId);
    if (target.kind !== 'branch' && !line) continue;
    let token: Annotation | undefined;
    if (target.kind === 'token' && line) {
      let tokens = tokensByLine.get(line.id);
      if (!tokens) {
        tokens = new Map(line.tokens.map(item => [item.id, item]));
        tokensByLine.set(line.id, tokens);
      }
      token = tokens.get(target.tokenId);
      if (!token) continue;
    }
    const local = (token ?? line ?? branch).performerIds;
    const current = local === undefined ? 'inherit' : local.length ? 'set' : 'clear';
    if (count === 0) {
      kind = current;
      first = local;
    } else if (current !== kind || (current === 'set' && !sameSequence(first, local))) {
      kind = 'mixed';
    }
    for (const id of resolveEffectivePerformerIds(branch, line, token)) counts.set(id, (counts.get(id) ?? 0) + 1);
    count++;
  }
  const checked = (id: string) => count > 0 && counts.get(id) === count;
  return {
    kind, count, checked,
    checkedIds: Array.from(counts.keys()).filter(checked),
    indeterminate: (id: string) => counts.has(id) && !checked(id),
  };
}

function sameSequence(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
  return a === b || (!!a && !!b && a.length === b.length && a.every((value, i) => value === b[i]));
}

const PALETTE = ['#FF66AA', '#4C8DFF', '#3DDC97', '#FFB84D', '#B388FF', '#FF6B6B', '#26C6DA', '#AED581'];

export function nextDefaultPerformerColor(existing: readonly PerformerDto[]): string {
  const used = new Set(existing.map(p => formatColor(p.color).slice(0, 7).toUpperCase()));
  const preset = PALETTE.find(color => !used.has(color));
  if (preset) return preset;
  // Continue around the hue wheel once every preset is in use.
  for (let i = 0; ; i++) {
    const h = ((i * 137.508) % 360) / 60;
    const channel = (n: number) => {
      const k = (n + h) % 6;
      return Math.round(255 * (0.88 - 0.56 * Math.max(0, Math.min(k, 4 - k, 1)))).toString(16).padStart(2, '0');
    };
    const color = ('#' + channel(5) + channel(3) + channel(1)).toUpperCase();
    if (!used.has(color)) return color;
  }
}

export interface PerformerMarkers {
  lines: ReadonlyMap<string, readonly PerformerDto[]>;
  tokenColors: ReadonlyMap<string, readonly string[]>;
  lineColors: ReadonlyMap<string, readonly string[]>;
  tokenColorsByLine: ReadonlyMap<string, ReadonlyMap<string, readonly string[]>>;
}

export const EMPTY_PERFORMER_MARKERS: PerformerMarkers = {
  lines: new Map(),
  lineColors: new Map(),
  tokenColors: new Map(),
  tokenColorsByLine: new Map(),
};

function samePerformerList(a: readonly PerformerDto[] | undefined, b: readonly PerformerDto[]): boolean {
  if (a === b) return true;
  if (!a || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const pa = a[i]!;
    const pb = b[i]!;
    if (pa === pb) continue;
    if (
      pa.id !== pb.id ||
      pa.name !== pb.name ||
      pa.color.red !== pb.color.red ||
      pa.color.green !== pb.color.green ||
      pa.color.blue !== pb.color.blue ||
      pa.color.alpha !== pb.color.alpha
    ) {
      return false;
    }
  }
  return true;
}

function sameRefMap<V>(a: ReadonlyMap<string, V> | undefined, b: ReadonlyMap<string, V>): boolean {
  if (a === b) return true;
  if (!a || a.size !== b.size) return false;
  for (const [k, v] of b) {
    if (a.get(k) !== v) return false;
  }
  return true;
}

/** Resolve once per lyric/roster update, outside the timeline's repaint loop. */
export function buildPerformerMarkers(
  branch: LyricBranchSummary | undefined,
  lines: readonly EditorLine[],
  roster: readonly PerformerDto[],
  previous?: PerformerMarkers,
): PerformerMarkers {
  if (roster.length === 0 && !branch?.performerIds?.length) {
    let anyOverride = false;
    for (let i = 0; i < lines.length && !anyOverride; i++) {
      const line = lines[i]!;
      if (line.performerIds !== undefined) {
        anyOverride = true;
        break;
      }
      for (let j = 0; j < line.tokens.length; j++) {
        if (line.tokens[j]!.performerIds !== undefined) {
          anyOverride = true;
          break;
        }
      }
    }
    if (!anyOverride) return EMPTY_PERFORMER_MARKERS;
  }
  const byId = new Map<string, PerformerDto>();
  const colorById = new Map<string, string>();
  for (const p of roster) {
    byId.set(p.id, p);
    colorById.set(p.id, formatColor(p.color));
  }
  const resolve = (ids: readonly string[]) => {
    const out: PerformerDto[] = [];
    for (const id of ids) {
      const person = byId.get(id);
      if (person) out.push(person);
    }
    return out;
  };
  const colorsOf = (peopleList: readonly PerformerDto[]) => peopleList.map(p => colorById.get(p.id) ?? formatColor(p.color));

  const people = new Map<string, readonly PerformerDto[]>();
  const lineColors = new Map<string, readonly string[]>();
  const tokenColors = new Map<string, readonly string[]>();
  const tokenColorsByLine = new Map<string, ReadonlyMap<string, readonly string[]>>();
  const inherited = resolve(branch?.performerIds ?? []);
  const inheritedColors = colorsOf(inherited);

  for (const line of lines) {
    const rawAssigned = line.performerIds === undefined ? inherited : resolve(line.performerIds);
    const rawColors = line.performerIds === undefined ? inheritedColors : colorsOf(rawAssigned);
    if (rawAssigned.length) {
      const prevAssigned = previous?.lines.get(line.id);
      const assigned = samePerformerList(prevAssigned, rawAssigned) ? prevAssigned! : rawAssigned;
      const prevLineColors = previous?.lineColors.get(line.id);
      const colors = sameSequence(prevLineColors, rawColors) ? prevLineColors! : rawColors;
      people.set(line.id, assigned);
      lineColors.set(line.id, colors);
    }

    const prevLineTokenMap = previous?.tokenColorsByLine.get(line.id);
    let lineTokenMap: Map<string, readonly string[]> | undefined;
    for (const token of line.tokens) {
      if (token.performerIds === undefined) continue;
      const rawPalette = colorsOf(resolve(token.performerIds));
      if (!token.performerIds.length || !sameSequence(rawPalette, rawColors)) {
        const prevPalette = prevLineTokenMap?.get(token.id) ?? previous?.tokenColors.get(token.id);
        const palette = sameSequence(prevPalette, rawPalette) ? prevPalette! : rawPalette;
        tokenColors.set(token.id, palette);
        (lineTokenMap ??= new Map()).set(token.id, palette);
      }
    }
    if (lineTokenMap) {
      tokenColorsByLine.set(line.id, sameRefMap(prevLineTokenMap, lineTokenMap) ? prevLineTokenMap! : lineTokenMap);
    }
  }

  if (people.size === 0 && lineColors.size === 0 && tokenColors.size === 0) return EMPTY_PERFORMER_MARKERS;
  if (
    previous &&
    sameRefMap(previous.lines, people) &&
    sameRefMap(previous.lineColors, lineColors) &&
    sameRefMap(previous.tokenColors, tokenColors) &&
    sameRefMap(previous.tokenColorsByLine, tokenColorsByLine)
  ) {
    return previous;
  }
  return { lines: people, lineColors, tokenColors, tokenColorsByLine };
}

export interface PerformerScope {
  value: 'tokens' | 'lines' | 'line' | 'branch';
  label: string;
  targets: PerformerTarget[];
}

export function linePerformerScope(branchId: string, ids: readonly string[], label = ids.length === 1 ? '当前行' : `已选 ${ids.length} 行`): PerformerScope {
  return { value: ids.length === 1 ? 'line' : 'lines', label, targets: ids.map(lineId => ({ kind: 'line', branchId, lineId })) };
}

export function tokenPerformerScope(line: EditorLine, ids: readonly string[]): PerformerScope {
  return { value: 'tokens', label: `已选 ${ids.length} 词元`, targets: ids.map(tokenId => ({ kind: 'token', branchId: line.branchId, lineId: line.id, tokenId })) };
}
