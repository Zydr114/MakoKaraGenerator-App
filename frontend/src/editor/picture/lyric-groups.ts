import type { OrchestrationClip } from '../../protocol';
import { clipTarget, targetKey } from '../model/appearance-targets';
import type { EditorLine } from '../model/lyrics';
import { clipByLine, clipName, clipsOf, lineRangeText, type OrchestrationModel } from '../model/orchestration';
import { clipColors } from '../model/unified-tracks';

export interface NumberedLine {
  line: EditorLine;
  number: number;
}

export interface ClipGroup {
  clip: OrchestrationClip;
  name: string;
  key: string;
  color: number;
  range: string;
  members: NumberedLine[];
}

/** 原来源顺序和行号不随搜索、折叠改变。分段和编号只在来源或编排改变时重建。 */
export function lyricGroups(lines: readonly EditorLine[], branchId: string, model?: OrchestrationModel) {
  const program = model?.programByBranch.get(branchId);
  const clips = clipsOf(program, lines);
  const byLine = clipByLine(program);
  const colors = model && program ? clipColors(model, program) : undefined;
  const groups = new Map<string, ClipGroup>();
  clips.forEach((clip, i) => {
    groups.set(clip.id, {
      clip, name: clipName(clip, i + 1), key: targetKey(clipTarget(branchId, clip.id)),
      color: (colors?.get(clip.containerId) ?? 0) % 4, members: [], range: '',
    });
  });
  const rows: (NumberedLine | ClipGroup)[] = [];
  lines.forEach((line, i) => {
    const entry = { line, number: i + 1 };
    const clip = byLine.get(line.id);
    const group = clip && groups.get(clip.id);
    if (!group) rows.push(entry);
    else {
      if (!group.members.length) rows.push(group);
      group.members.push(entry);
    }
  });
  for (const group of groups.values()) {
    const { members } = group;
    if (!members.length) continue;
    const first = members[0]!.number;
    const last = members.at(-1)!.number;
    group.range = lineRangeText({ first, last, count: members.length,
      contiguous: last - first + 1 === members.length, lineIds: group.clip.lineIds });
  }
  return rows;
}

/** 段头参与片段连选，歌词连选只看当前可见的成员，始终排除搜索遗漏和手动收起的行。 */
export function filterLyricGroups(rows: ReturnType<typeof lyricGroups>, query: string, closed: ReadonlySet<string>) {
  const matches = (entry: NumberedLine) => !query || entry.line.text.toLowerCase().includes(query);
  const visibleLines: NumberedLine[] = [];
  const groups: (NumberedLine | (ClipGroup & { matches: NumberedLine[]; open: boolean }))[] = [];
  for (const row of rows) {
    if ('line' in row) {
      if (matches(row)) {
        visibleLines.push(row);
        groups.push(row);
      }
      continue;
    }
    const members = query ? row.members.filter(matches) : row.members;
    if (!members.length) continue;
    const open = !closed.has(row.key);
    groups.push({ ...row, matches: members, open });
    if (open) visibleLines.push(...members);
  }
  return { groups, visibleLines };
}
