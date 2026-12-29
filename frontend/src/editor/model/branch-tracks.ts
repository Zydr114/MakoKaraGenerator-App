// 多分支轨模型。当前轨与参考轨复用跟随时间、Token 和 Ruby 的投影。

import type { LyricBranchRole, LyricBranchSummary, LyricBranchTimingMode } from '../../protocol';
import { trackLines } from './line-tracks';
import { isTimed, type EditorLine } from './lyrics';
import { rubyBands } from './ruby-segments';

export function validTrackRange({ startUs, endUs }: { startUs: number; endUs: number }): boolean {
  return Number.isSafeInteger(startUs) && Number.isSafeInteger(endUs) && startUs >= 0 && startUs < endUs;
}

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
      if (!isTimed(line) || !validTrackRange(line)) continue;
      const tokens: BranchTrackToken[] = [];
      for (const token of line.tokens) {
        if (!isTimed(token) || !validTrackRange(token)) continue;
        tokens.push({
          id: token.id,
          lineId: line.id,
          text: token.text,
          startUs: token.startUs,
          endUs: token.endUs,
          estimated: token.status === 'estimated',
        });
      }
      const ruby: BranchTrackRuby[] = rubyBands([line]).filter(validTrackRange).map((band) => ({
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

  return trackLines(timingMode, lines, primaryLines).filter(validTrackRange).map(line => ({ ...line, tokens: [], ruby: [] }));
}

const EMPTY_BRANCH_TRACKS: readonly BranchTrackModel[] = [];
const EMPTY_LINES: readonly EditorLine[] = [];
// 会话在局部回读后仅替换受影响的行数组。跟随来源还要在主歌词时间变化时重建。
const branchCache = new WeakMap<LyricBranchSummary, {
  raw: readonly EditorLine[]; primary: readonly EditorLine[]; track: BranchTrackModel;
}>();

/** 主歌词优先，其他来源保序。旧接口传入 activeBranchId 时只返回其余来源。 */
export function buildBranchTracks(state: {
  branches?: readonly LyricBranchSummary[] | undefined;
  primaryBranchId?: string | undefined;
  activeBranchId?: string | undefined;
  linesByBranch: Readonly<Record<string, readonly EditorLine[]>>;
}): readonly BranchTrackModel[] {
  const { branches, primaryBranchId, activeBranchId, linesByBranch } = state;
  if (!branches?.length) return EMPTY_BRANCH_TRACKS;
  const primaryLines = primaryBranchId ? (linesByBranch[primaryBranchId] ?? EMPTY_LINES) : EMPTY_LINES;

  const others = branches.filter((branch) => branch.id !== activeBranchId);
  if (others.length === 0) return EMPTY_BRANCH_TRACKS;
  const ordered = [
    ...others.filter((branch) => branch.id === primaryBranchId),
    ...others.filter((branch) => branch.id !== primaryBranchId),
  ];

  return ordered.map((branch) => {
    const isPrimary = branch.id === primaryBranchId;
    const rawLines = linesByBranch[branch.id] ?? EMPTY_LINES;
    const primary = branch.timingMode === 'followPrimary' ? primaryLines : EMPTY_LINES;
    const cached = branchCache.get(branch);
    if (cached && cached.raw === rawLines && cached.primary === primary && cached.track.isPrimary === isPrimary) return cached.track;
    const lines = buildBranchTrackLines(branch.timingMode, rawLines, primary);
    const hasTimedTokens = lines.some((line) => line.tokens.length > 0);
    const hasTimedRuby = lines.some((line) => line.ruby.length > 0);
    const track: BranchTrackModel = {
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
    branchCache.set(branch, { raw: rawLines, primary, track });
    return track;
  });
}
