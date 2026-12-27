// 多分支参考轨模型（Focus + Context）：生成除当前活跃分支外的所有分支数据（主歌词优先，其余保序），
// 供时间轴下方可垂直滚动的多分支轨区渲染紧凑行轨与展开态 Token / Ruby 轨。纯函数，不依赖 React。

import type { LyricBranchRole, LyricBranchSummary, LyricBranchTimingMode } from '../../protocol';
import { isTimed, type EditorLine } from './lyrics';
import { rubyBands } from './ruby-segments';

export interface BranchTrackToken {
  id: string;
  lineId: string;
  text: string;
  startUs: number;
  endUs: number;
  estimated: boolean;
}

export interface BranchTrackRuby {
  id: string;
  lineId: string;
  tokenId: string;
  rubyId: string;
  segmentId: string;
  text: string;
  startUs: number;
  endUs: number;
  follow: boolean;
}

export interface BranchTrackLine {
  lineId: string;
  text: string;
  startUs: number;
  endUs: number;
  follow: boolean;
  tokens: readonly BranchTrackToken[];
  ruby: readonly BranchTrackRuby[];
}

export interface BranchTrackModel {
  branchId: string;
  name: string;
  role: LyricBranchRole;
  timingMode: LyricBranchTimingMode;
  isPrimary: boolean;
  /** 仅独立计时的分支允许在参考轨中直接拖拽修改时间。 */
  editable: boolean;
  empty: string;
  lines: readonly BranchTrackLine[];
  hasTimedTokens: boolean;
  hasTimedRuby: boolean;
}

function buildBranchTrackLines(
  timingMode: LyricBranchTimingMode,
  lines: readonly EditorLine[],
  primaryLines: readonly EditorLine[],
): BranchTrackLine[] {
  if (timingMode === 'none') return [];
  if (timingMode === 'independent') {
    const result: BranchTrackLine[] = [];
    for (const line of lines) {
      if (!isTimed(line)) continue;
      const tokens: BranchTrackToken[] = [];
      for (const token of line.tokens) {
        if (!isTimed(token)) continue;
        tokens.push({
          id: token.id,
          lineId: line.id,
          text: token.text,
          startUs: token.startUs,
          endUs: token.endUs,
          estimated: token.status === 'estimated',
        });
      }
      const ruby: BranchTrackRuby[] = rubyBands([line]).map((band) => ({
        id: band.id,
        lineId: band.lineId,
        tokenId: band.tokenId,
        rubyId: band.rubyId,
        segmentId: band.segmentId,
        text: band.text,
        startUs: band.startUs,
        endUs: band.endUs,
        follow: band.follow,
      }));
      result.push({
        lineId: line.id,
        text: line.text,
        startUs: line.startUs,
        endUs: line.endUs,
        follow: false,
        tokens,
        ruby,
      });
    }
    return result;
  }

  const primaryById = new Map(primaryLines.map((line) => [line.id, line]));
  const result: BranchTrackLine[] = [];
  for (const line of lines) {
    const primary = line.primaryLineId ? primaryById.get(line.primaryLineId) : undefined;
    if (!primary || !isTimed(primary)) continue;
    result.push({
      lineId: line.id,
      text: line.text,
      startUs: primary.startUs,
      endUs: primary.endUs,
      follow: true,
      tokens: [],
      ruby: [],
    });
  }
  return result;
}

/**
 * 构建除当前活跃分支外的所有多分支参考轨：
 * - 若当前不在主歌词分支，主歌词分支排在最前；
 * - 其余分支按项目中的原始顺序排列；
 * - 不计时/跟随主歌词分支不可直接拖边界；独立计时分支支持行/Token/Ruby 展开与边界拖拽。
 */
const EMPTY_BRANCH_TRACKS: readonly BranchTrackModel[] = [];

export function buildBranchTracks(state: {
  branches?: readonly LyricBranchSummary[] | undefined;
  primaryBranchId?: string | undefined;
  activeBranchId: string;
  linesByBranch: Readonly<Record<string, readonly EditorLine[]>>;
}): readonly BranchTrackModel[] {
  const { branches, primaryBranchId, activeBranchId, linesByBranch } = state;
  if (!branches || branches.length < 2) return EMPTY_BRANCH_TRACKS;
  const primaryLines = primaryBranchId ? (linesByBranch[primaryBranchId] ?? []) : [];

  const others = branches.filter((branch) => branch.id !== activeBranchId);
  if (others.length === 0) return EMPTY_BRANCH_TRACKS;
  const ordered = [
    ...others.filter((branch) => branch.id === primaryBranchId),
    ...others.filter((branch) => branch.id !== primaryBranchId),
  ];

  return ordered.map((branch) => {
    const isPrimary = branch.id === primaryBranchId;
    const rawLines = linesByBranch[branch.id] ?? [];
    const lines = buildBranchTrackLines(branch.timingMode, rawLines, primaryLines);
    const hasTimedTokens = lines.some((line) => line.tokens.length > 0);
    const hasTimedRuby = lines.some((line) => line.ruby.length > 0);
    return {
      branchId: branch.id,
      name: branch.name,
      role: branch.role,
      timingMode: branch.timingMode,
      isPrimary,
      editable: branch.timingMode === 'independent',
      empty: branch.timingMode === 'none' ? '这个来源不计时' : '这个来源还没有时间',
      lines,
      hasTimedTokens,
      hasTimedRuby,
    };
  });
}
