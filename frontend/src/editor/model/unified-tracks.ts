import type { LyricBranchSummary, OrchestrationNode, OrchestrationProgram } from '../../protocol';
import { buildBranchTracks, validTrackRange, type BranchTrackModel } from './branch-tracks';
import type { EditorLine } from './lyrics';
import { clipName, clipsOf, containersOf, type OrchestrationModel } from './orchestration';
import { leadInsOf, leadInSpan, secondsText } from './orchestration-lead-ins';

export interface StageBand {
  id: string;
  startUs: number;
  endUs: number;
  label: string;
  color: number;
  selected: boolean;
  dim?: boolean;
}

/** 与页面、选区无关的轨道。分支的有效时间在 branch.lines，原始行保留给打轴编辑。 */
export interface ContentTrack {
  id: string;
  name: string;
  kind: 'branch' | 'textBlock' | 'clip' | 'prelude';
  branchId?: string | undefined;
  branch?: BranchTrackModel | undefined;
  lines?: readonly EditorLine[] | undefined;
  bands: readonly StageBand[];
  empty: string;
  status?: string | undefined;
}

/** 堆里只保存行号。占用堆按可复用时间排序，空闲堆按行号排序。 */
class RowHeap {
  private readonly rows: number[] = [];

  constructor(private readonly priority: (row: number) => number) {}

  get top(): number | undefined {
    return this.rows[0];
  }

  push(row: number): void {
    let i = this.rows.length;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (this.priority(this.rows[parent]!) <= this.priority(row)) break;
      this.rows[i] = this.rows[parent]!;
      i = parent;
    }
    this.rows[i] = row;
  }

  pop(): number | undefined {
    const first = this.top;
    const last = this.rows.pop();
    if (last === undefined || !this.rows.length) return first;
    let i = 0;
    while (2 * i + 1 < this.rows.length) {
      let child = 2 * i + 1;
      if (child + 1 < this.rows.length && this.priority(this.rows[child + 1]!) < this.priority(this.rows[child]!)) child++;
      if (this.priority(last) <= this.priority(this.rows[child]!)) break;
      this.rows[i] = this.rows[child]!;
      i = child;
    }
    this.rows[i] = last;
    return first;
  }
}

/** 对全曲的半开区间一次分行，稳定复用最靠上的空行。最小点击宽度只影响占位，不改原始时间。 */
export function packTrackRows<T extends { startUs: number; endUs: number }>(
  items: readonly T[], key: (item: T) => string, minWidthUs = 0,
): readonly (readonly T[])[] {
  const sorted = items.filter(validTrackRange).sort((a, b) =>
    a.startUs - b.startUs || b.endUs - a.endUs || (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
  const rows: T[][] = [];
  const ends: number[] = [];
  const occupied = new RowHeap(row => ends[row]!);
  const free = new RowHeap(row => row);
  const minimum = Number.isFinite(minWidthUs) ? Math.max(0, minWidthUs) : 0;
  for (const item of sorted) {
    while (occupied.top !== undefined && ends[occupied.top]! <= item.startUs) free.push(occupied.pop()!);
    const row = free.pop() ?? rows.length;
    (rows[row] ??= []).push(item);
    ends[row] = Math.max(item.endUs, item.startUs + minimum);
    occupied.push(row);
  }
  return rows;
}

/** 与结构树使用同一套容器颜色编号。 */
export function clipColors(model: OrchestrationModel, program: OrchestrationProgram): Map<string, number> {
  const colors = new Map(containersOf(model, program).map((node, i) => [node.id, i]));
  for (const clip of program.clips ?? []) if (!colors.has(clip.containerId)) colors.set(clip.containerId, colors.size);
  return colors;
}

/** 只使用后端解析的真实范围，警告或缺失时间不产生可命中区域。 */
export function textBlockBand(node: OrchestrationNode | undefined): StageBand | undefined {
  const range = node?.textBlockRange;
  if (!node?.textBlock || !range || range.warning) return;
  const startUs = Number(range.startUs), endUs = Number(range.endUs);
  if (!validTrackRange({ startUs, endUs })) return;
  return { id: node.id, label: node.name || '文本块', startUs, endUs, color: 2, selected: false, dim: !node.textBlock.enabled };
}

function firstText(node: OrchestrationNode, fields: ReadonlyMap<string, string>): string {
  for (const row of node.textBlock?.rows ?? []) {
    const refs = row.spans.filter(s => s.fieldId != null);
    if (row.hideWhenEmpty && refs.length && !refs.some(s => fields.get(s.fieldId!)?.trim())) continue;
    const text = row.spans.map(s => s.fieldId == null ? s.text : fields.get(s.fieldId)).join('').trim();
    if (text) return Array.from(text).slice(0, 18).join('');
  }
  return '';
}

function dependsOnLyrics(node: OrchestrationNode): boolean {
  const mode = node.textBlock?.timing.mode;
  return mode === 'BeforeFirstSung' || mode === 'BeforeFirstVisible' || mode === 'AfterLastSung';
}

/** 片段外沿由最新歌词在本地计算。仅服务端解析的动态区间需要在连打后读回。 */
export function hasDynamicTrackTimes(model: OrchestrationModel): boolean {
  if (model.programs.some(program => program.leadIns?.length)) return true;
  for (const node of model.byId.values()) if (dependsOnLyrics(node)) return true;
  return false;
}

type StaleRanges = 'timing' | 'all' | undefined;

function structureTrack(id: string, name: string, kind: ContentTrack['kind'], branchId: string | undefined,
  bands: StageBand[], count: number, pending: number): ContentTrack {
  const invalid = count - bands.length - pending;
  const status = [pending ? `${pending} 项时间更新中` : '', invalid ? `${invalid} 项时间待确认` : ''].filter(Boolean).join(' · ');
  return { id, name, kind, branchId, bands, empty: status || '没有时间', status: status || undefined };
}

function textTrack(model: OrchestrationModel, stale: StaleRanges): ContentTrack | undefined {
  const nodes = [...model.byId.values()].filter(node => node.textBlock);
  if (!nodes.length) return;
  const fields = new Map(model.songFields.map(field => [field.id, field.value]));
  const names = new Map<string, number>();
  for (const { name } of nodes) names.set(name || '文本块', (names.get(name || '文本块') ?? 0) + 1);
  const bands: StageBand[] = [];
  let pending = 0;
  for (const node of nodes) {
    if (stale === 'all' || (stale === 'timing' && dependsOnLyrics(node))) {
      pending++;
      continue;
    }
    const band = textBlockBand(node);
    if (!band) continue;
    if (!node.name || names.get(band.label)! > 1) {
      const text = firstText(node, fields);
      if (text) band.label += ' · ' + text;
    }
    bands.push(band);
  }
  return structureTrack('textBlock', '文本块', 'textBlock', undefined, bands, nodes.length, pending);
}

/** 每条片段只访问其成员，避免按片段数反复扫描整首歌词。 */
function timedClips(branch: BranchTrackModel, lines: readonly EditorLine[], model: OrchestrationModel, program: OrchestrationProgram): StageBand[] {
  const colors = clipColors(model, program);
  const times = new Map(branch.lines.map(line => [line.lineId, line]));
  return clipsOf(program, lines).flatMap((clip, index) => {
    let startUs = Infinity, endUs = -Infinity;
    for (const lineId of clip.lineIds) {
      const span = times.get(lineId);
      if (span) {
        startUs = Math.min(startUs, span.startUs);
        endUs = Math.max(endUs, span.endUs);
      }
    }
    return startUs < endUs ? [{ id: clip.id, startUs, endUs, label: clipName(clip, index + 1),
      color: colors.get(clip.containerId) ?? 0, selected: false }] : [];
  });
}

interface TrackSource {
  branches?: readonly LyricBranchSummary[] | undefined;
  primaryBranchId?: string | undefined;
  branchId?: string | undefined;
  linesByBranch: Readonly<Record<string, readonly EditorLine[]>>;
}

/** 同一份来源数据用于当前轨与参考区。刷新期间保留轨道 ID，过期区间暂停命中。 */
export function buildContentTracks(source: TrackSource, model?: OrchestrationModel, stale?: StaleRanges): readonly ContentTrack[] {
  const { linesByBranch, branchId } = source;
  // 最小读模型没有分支清单，只提供主歌词。
  const primaryBranchId = source.primaryBranchId ?? source.branches?.find(b => b.role === 'primary')?.id ?? branchId;
  const branches: readonly LyricBranchSummary[] = source.branches ?? (primaryBranchId ? [{
    id: primaryBranchId, name: '主歌词', role: 'primary', timingMode: 'independent', lineCount: linesByBranch[primaryBranchId]?.length ?? 0,
  }] : []);
  const lyrics = buildBranchTracks({ branches, primaryBranchId, linesByBranch });
  const tracks: ContentTrack[] = lyrics.map(branch => {
    const lines = linesByBranch[branch.branchId] ?? [];
    const missing = lines.length - branch.lines.length;
    const reason = branch.timingMode === 'none' ? '不计时'
      : branch.timingMode === 'followPrimary' && missing && lines.some(line => line.primaryLineId)
        ? '自身或关联主行无有效时间' : '未打轴';
    const status = missing ? `${missing} 行${reason}` : undefined;
    return { id: 'branch:' + branch.branchId, name: branch.name, kind: 'branch', branchId: branch.branchId,
      lines, branch, bands: [], empty: status ?? branch.empty, status };
  });
  if (!model) return tracks;
  const text = textTrack(model, stale);
  if (text) tracks.push(text);
  for (const branch of lyrics) {
    const id = branch.branchId;
    const program = model.programByBranch.get(id);
    if (!program) continue;
    const lines = linesByBranch[id] ?? [];
    const suffix = lyrics.length > 1 ? ' · ' + branch.name : '';
    if (program.clips?.length) {
      const bands = stale === 'all' ? [] : timedClips(branch, lines, model, program);
      tracks.push(structureTrack('clip:' + id, '片段' + suffix, 'clip', id, bands, program.clips.length,
        stale === 'all' ? program.clips.length : 0));
    }
    if (program.leadIns?.length) {
      const bands = stale ? [] : leadInsOf(program, lines).flatMap(lead => {
        const span = leadInSpan(lead);
        return span && validTrackRange(span) ? [{ id: lead.id, ...span, label: lead.name || '▸ ' + secondsText(lead.durationUs),
          color: 1, selected: false, dim: !lead.enabled }] : [];
      });
      tracks.push(structureTrack('prelude:' + id, '前奏' + suffix, 'prelude', id, bands, program.leadIns.length,
        stale ? program.leadIns.length : 0));
    }
  }
  return tracks;
}
