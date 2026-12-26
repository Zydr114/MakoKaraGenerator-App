// 歌词切分与注音批量执行管线及绑定快照的冲突确认执行器：
// - 由 Workspace.tsx 与集成测试共用，避免 UI 闭包捕获陈旧目标或跨行/跨来源误覆盖。

import type { ProjectEditCommand, Revision } from '../../protocol';
import type { EditorLine } from '../model/lyrics';
import type { EditorSession } from '../session/editor-session';
import { annotateDetailed, type AnnotateReport } from './annotate';
import type { DictCacheStatus } from './dict-store';
import { splitPronunciation, type CmuDict } from './english';
import {
  extractNextJapaneseContext,
  type FuriganaOptions,
  type FuriganaSpan,
  type LineFuriganaAnalysis,
  type TextRange,
} from './japanese-furigana';
import {
  analyzeLineLanguage,
  neighborTextsForLine,
  type Language,
  type LineLanguageAnalysis,
} from './language';
import {
  captureLineSnapshot,
  detectLineDictionaryNeeds,
  extractLineProtectedRanges,
  phoneticsPrefsFingerprint,
  planLinePhonetics,
  restoreMaskedAnalysis,
  rubyConflictKey,
  snapshotMatchesLine,
  userDictionaryVersion,
  validateConflictOverwriteContext,
  type ConflictOverwriteContext,
  type ConflictValidationResult,
  type DictionaryAvailability,
  type DictionaryKind,
  type LinePhoneticsPlan,
  type LineProtectedRanges,
  type PhoneticsScope,
  type PhoneticsAction,
} from './planner';
import { AnalysisRun } from './singing';
import type { TimingPreferences } from './timing-preferences';
import type { UserDictionaryEntry } from './user-dictionary';

export interface FuriganaAnalyzerService {
  analyzeLinesDetailed(
    lines: readonly string[],
    options?: FuriganaOptions & {
      maskedRangesPerLine?: ReadonlyArray<readonly TextRange[]>;
      nextContextsPerLine?: ReadonlyArray<string | undefined>;
    },
  ): Promise<LineFuriganaAnalysis[]>;
}

export interface PhoneticsPipelineDeps {
  session: EditorSession;
  getPrefs: () => TimingPreferences;
  getLanguages: () => Record<string, Language>;
  loadUserDictionary: () => readonly UserDictionaryEntry[];
  getJapaneseDictStatus: () => Promise<DictCacheStatus>;
  getEnglishDict: () => Promise<CmuDict | undefined>;
  furiganaService: FuriganaAnalyzerService;
  /** 打开其他工程或离开工作区后，尚未写入的分析任务失效。 */
  isActive?: () => boolean;
  onDictStatus?: (status: DictCacheStatus) => void;
  onEnglishDictReady?: (ready: boolean) => void;
}

export type PhoneticsPipelineOutcome =
  | { status: 'empty' }
  | { status: 'no-japanese'; ambiguousOnlyCount: number; skippedTimed: number }
  | {
      status: 'missing-dicts';
      missingDicts: DictionaryKind[];
      pendingAction: {
        kind: PhoneticsAction;
        scope: PhoneticsScope;
        branchId: string;
        lineId?: string;
        lineText?: string;
        revision: Revision;
        requiredDicts: DictionaryKind[];
      };
    }
  | {
      status: 'prepare-no-ja-dict' | 'split-only';
      planned: number;
      done: number;
      skippedTimed: number;
      ambiguousOnlyCount: number;
      englishStats: { splitWords: number; preservedWords: number; pendingWords: number };
    }
  | {
      status: 'completed';
      report: AnnotateReport;
      conflictContext?: ConflictOverwriteContext;
    };

export type ConflictConfirmOutcome =
  | { status: 'stale'; reason: string }
  | { status: 'completed'; report: AnnotateReport };

export function overridesForLineFromMap(
  languages: Readonly<Record<string, Language>>,
  branchId: string,
  lineId: string,
): Language[] {
  return [
    languages[`line:${branchId}:${lineId}`] ?? 'auto',
    languages[`branch:${branchId}`] ?? 'auto',
    languages.project ?? 'auto',
  ];
}

function analyzeLinesLanguageForBranch(
  branchLines: readonly EditorLine[],
  branchId: string,
  branchLanguage: string,
  targetLines: readonly EditorLine[],
  languages: Readonly<Record<string, Language>>,
  dictionary: readonly UserDictionaryEntry[],
): { analyses: LineLanguageAnalysis[]; protectedRanges: LineProtectedRanges[] } {
  const indexById = new Map(branchLines.map((l, idx) => [l.id, idx]));
  const protectedRanges = targetLines.map((line) => extractLineProtectedRanges(line));
  const analyses = targetLines.map((line, i) => {
    const idx = indexById.get(line.id) ?? -1;
    return analyzeLineLanguage(line.text, {
      overrides: overridesForLineFromMap(languages, branchId, line.id),
      branchLanguage,
      neighborTexts: neighborTextsForLine(branchLines, idx),
      userDictionary: dictionary,
      protectedRanges: protectedRanges[i]!.splitProtectedRanges,
    });
  });
  return { analyses, protectedRanges };
}

function nextContextsForLines(
  branchLines: readonly EditorLine[],
  targetLines: readonly EditorLine[],
): Array<string | undefined> {
  const indexById = new Map(branchLines.map((l, idx) => [l.id, idx]));
  return targetLines.map((line) => {
    const idx = indexById.get(line.id);
    if (idx === undefined) return undefined;
    for (let j = idx + 1; j < branchLines.length; j++) {
      const text = branchLines[j]?.text.trim();
      if (text) return extractNextJapaneseContext(text);
    }
    return undefined;
  });
}

function restoreAnalyzedLines(
  targetLines: readonly EditorLine[],
  analyses: readonly LineLanguageAnalysis[],
  analyzed: readonly LineFuriganaAnalysis[],
) {
  const restored = analyzed.map((entry, i) =>
    restoreMaskedAnalysis(targetLines[i]!.text, analyses[i]!.maskedText, entry, analyses[i]!.maskedRanges),
  );
  return {
    spans: restored.map((r) => r.spans),
    morphemeSurfaces: restored.map((r) => r.morphemeSurfaces),
    morphemes: restored.map((r) => r.morphemes),
  };
}

/** 同步校验当前编辑器状态是否仍与冲突确认上下文完全一致（用于点击「查看冲突」前快速校验）。 */
export function validateLiveConflictContext(
  ctx: ConflictOverwriteContext,
  live: {
    session: EditorSession;
    prefs: TimingPreferences;
    languages: Readonly<Record<string, Language>>;
    userDictionary: readonly UserDictionaryEntry[];
    dictAvailability: DictionaryAvailability;
  },
): ConflictValidationResult {
  const { session, prefs, languages, userDictionary, dictAvailability } = live;
  if (ctx.projectSessionId !== session.projectSessionId || session.state.summary.isReadOnly || session.state.syncing) {
    return { ok: false, reason: '工程已切换、只读或正在同步，请重新分析。' };
  }
  const branchId = session.state.branchId;
  const branchLanguage = session.state.branches?.find((b) => b.id === branchId)?.language ?? '';
  return validateConflictOverwriteContext(ctx, {
    branchId,
    branchLanguage,
    latestRevision: session.latestRevision,
    linesRevision: session.state.linesRevision,
    lines: session.state.lines,
    prefsFingerprint: phoneticsPrefsFingerprint(prefs),
    overridesForLine: (bId, lId) => overridesForLineFromMap(languages, bId, lId),
    userDictVersion: userDictionaryVersion(userDictionary),
    dictAvailability,
  });
}

/** 弹窗只预览一行。提交时该行直接用预览计划，其余行使用同一组输入补算。 */
export interface PhoneticsPreview {
  projectSessionId: string;
  scope: PhoneticsScope;
  selectedLineId: string | undefined;
  targetLineIds: readonly string[];
  branchLanguage: string;
  prefsFingerprint: string;
  languages: Readonly<Record<string, Language>>;
  userDictVersion: string;
  japanese: DictCacheStatus;
  englishDict: CmuDict | undefined;
  plan: LinePhoneticsPlan;
  spans: FuriganaSpan[];
}

function sameJapaneseDictionary(a: DictCacheStatus, b: DictCacheStatus) {
  return a.installed === b.installed && a.version === b.version && a.installedAt === b.installedAt;
}

async function readPhoneticsDictionaries(deps: PhoneticsPipelineDeps, requireEnglish = false) {
  const [englishDict, status] = await Promise.all([
    requireEnglish ? deps.getEnglishDict() : deps.getEnglishDict().catch(() => undefined),
    deps.getJapaneseDictStatus(),
  ]);
  if (deps.isActive?.() !== false) {
    deps.onDictStatus?.(status);
    deps.onEnglishDictReady?.(!!englishDict);
  }
  return { englishDict, status };
}

function matchesPreview(preview: PhoneticsPreview, deps: PhoneticsPipelineDeps): boolean {
  const { session } = deps;
  const { state } = session;
  const { snapshot } = preview.plan;
  if (
    deps.isActive?.() === false || preview.projectSessionId !== session.projectSessionId ||
    state.summary.isReadOnly || state.syncing ||
    !snapshot.revision || state.linesRevision !== snapshot.revision || session.latestRevision !== snapshot.revision ||
    state.branchId !== snapshot.branchId || state.selection?.lineId !== preview.selectedLineId ||
    (state.branches?.find((b) => b.id === state.branchId)?.language ?? '') !== preview.branchLanguage ||
    !snapshotMatchesLine(snapshot, state.lines[snapshot.lineIndex], session.latestRevision) ||
    phoneticsPrefsFingerprint(deps.getPrefs()) !== preview.prefsFingerprint ||
    userDictionaryVersion(deps.loadUserDictionary()) !== preview.userDictVersion
  ) return false;
  const languages = deps.getLanguages();
  if (Object.keys(languages).length !== Object.keys(preview.languages).length ||
      Object.entries(preview.languages).some(([key, value]) => value !== languages[key])) return false;

  if (preview.scope === 'line') {
    return preview.targetLineIds.length === 1 && preview.targetLineIds[0] === snapshot.lineId &&
      preview.selectedLineId === snapshot.lineId;
  }
  let i = 0;
  for (const line of state.lines) {
    if (line.text.trim() && preview.targetLineIds[i++] !== line.id) return false;
  }
  return i === preview.targetLineIds.length && preview.targetLineIds.includes(snapshot.lineId);
}

/**
 * 三种操作共用同一条管线。对预览绑定的操作，不在刷新后重新推断目标。
 * 首次写入后另采集冲突快照，供「查看冲突 → 替换冲突读音」使用。
 */
export async function executePhoneticsPipeline(
  kind: PhoneticsAction,
  scope: PhoneticsScope,
  deps: PhoneticsPipelineDeps,
  preview?: PhoneticsPreview,
): Promise<PhoneticsPipelineOutcome> {
  const { session } = deps;
  const canStart = () => !preview ||
    (preview.plan.action === kind && preview.scope === scope && matchesPreview(preview, deps));
  const checkPreview = () => {
    if (!canStart()) throw new Error('歌词、范围或分析选项已变化，请重新预览。');
  };
  if (!preview && session.state.linesRevision !== session.latestRevision) await session.refresh();
  checkPreview();
  const run = new AnalysisRun(session, scope, preview ? { targetLineIds: preview.targetLineIds, canStart } : undefined);
  if (run.allLines.length === 0) return { status: 'empty' };

  const prefs = deps.getPrefs();
  const languages = deps.getLanguages();
  const dictionary = deps.loadUserDictionary();
  const branchLines = session.state.lines;
  const branchContext = session.state.branches?.find((b) => b.id === run.branch)?.language ?? '';
  const lineIndexById = new Map(branchLines.map((l, idx) => [l.id, idx]));
  // 仅切分跳过已有逐字或注音时间的行，不让这些行触发额外的分词或下载请求。
  const targets = kind === 'split' ? run.lines : [...run.lines, ...run.timedLines];
  const { analyses, protectedRanges } = analyzeLinesLanguageForBranch(
    branchLines, run.branch, branchContext, targets, languages, dictionary,
  );
  const needs = targets.map((line, i) => detectLineDictionaryNeeds(
    line.text, i >= run.lines.length, kind, prefs, analyses[i]!.maskedText, dictionary, analyses[i], protectedRanges[i],
  ));
  const needEng = needs.some((n) => n.needsEnglish);
  const needJa = needs.some((n) => n.needsJapanese);
  const hasUserDictWork = needs.some((n) => n.hasUserDictionaryRuby);
  const ambiguousOnlyCount = analyses.filter((a) => a.hasAmbiguousHan).length;
  const readDictionaries = async () => {
    const { englishDict, status } = await readPhoneticsDictionaries(deps, needEng);
    if (preview && (
      !sameJapaneseDictionary(preview.japanese, status) || (needEng && preview.englishDict !== englishDict)
    )) throw new Error('词典已变化，请重新预览。');
    checkPreview();
    return { englishDict, status };
  };
  const { englishDict, status } = await readDictionaries();

  if (kind === 'furigana' && !needJa && !hasUserDictWork) {
    return { status: 'no-japanese', ambiguousOnlyCount, skippedTimed: run.skipped };
  }
  const missingDicts: DictionaryKind[] = [];
  if (needJa && !status.installed) missingDicts.push('japanese');
  if (needEng && !englishDict) missingDicts.push('english');
  if (missingDicts.length > 0) {
    const targetLine = scope === 'line' ? run.allLines[0] : undefined;
    return {
      status: 'missing-dicts',
      missingDicts,
      pendingAction: {
        kind, scope, branchId: run.branch,
        ...(targetLine ? { lineId: targetLine.id, lineText: targetLine.text } : {}),
        revision: run.revision, requiredDicts: missingDicts,
      },
    };
  }

  const restored = new Map<string, ReturnType<typeof restoreMaskedAnalysis>>();
  const pending = targets.flatMap((line, i) =>
    line.id !== preview?.plan.snapshot.lineId && (needs[i]!.needsJapanese || needs[i]!.wantsJapaneseMorphemes)
      ? [{ line, analysis: analyses[i]! }] : [],
  );
  if (pending.length && status.installed) {
    const analyzed = await deps.furiganaService.analyzeLinesDetailed(
      pending.map(({ analysis }) => analysis.maskedText),
      {
        singing: prefs.singing,
        userDictionary: dictionary,
        maskedRangesPerLine: pending.map(({ analysis }) => analysis.maskedRanges),
        nextContextsPerLine: nextContextsForLines(branchLines, pending.map(({ line }) => line)),
      },
    );
    if (analyzed.length !== pending.length) throw new Error('分词结果不完整，未写入。请重新预览。');
    pending.forEach(({ line, analysis }, i) => {
      restored.set(line.id, restoreMaskedAnalysis(line.text, analysis.maskedText, analyzed[i], analysis.maskedRanges));
    });
    if (preview) await readDictionaries();
  }

  const linePlans = new Map<string, LinePhoneticsPlan>();
  for (const line of targets) {
    if (preview && preview.plan.snapshot.lineId === line.id) {
      linePlans.set(line.id, preview.plan);
      restored.set(line.id, { spans: preview.spans });
      continue;
    }
    const lineIndex = lineIndexById.get(line.id)!;
    const analysis = restored.get(line.id);
    linePlans.set(line.id, planLinePhonetics({
      line, lineIndex, action: kind, prefs,
      overrides: overridesForLineFromMap(languages, run.branch, line.id),
      branchLanguage: branchContext,
      neighborTexts: neighborTextsForLine(branchLines, lineIndex),
      userDictionary: dictionary,
      dictAvailability: { japanese: status.installed, english: !!englishDict },
      ...(analysis ? { furiganaSpans: analysis.spans } : {}),
      ...(analysis?.morphemeSurfaces ? { morphemeSurfaces: analysis.morphemeSurfaces } : {}),
      ...(analysis?.morphemes ? { morphemes: analysis.morphemes } : {}),
      ...(englishDict ? { englishDict } : {}),
      revision: run.revision,
    }));
  }

  checkPreview();
  if (kind === 'split' || (kind === 'prepare' && !status.installed && !hasUserDictWork)) {
    const edits: ProjectEditCommand[] = [];
    const englishStats = { splitWords: 0, preservedWords: 0, pendingWords: 0 };
    for (const line of run.lines) {
      const plan = linePlans.get(line.id)!;
      englishStats.splitWords += plan.stats.english.splitWords;
      englishStats.preservedWords += plan.stats.english.preservedWords;
      englishStats.pendingWords += plan.stats.english.pendingWords;
      if (plan.resplitSegments) {
        edits.push({
          type: 'lyrics.resplitLine',
          target: { branchId: run.branch, lineId: line.id },
          segments: plan.resplitSegments,
          estimateTimes: false,
        });
      }
    }
    const done = await run.write(edits);
    return {
      status: kind === 'split' ? 'split-only' : 'prepare-no-ja-dict',
      done, planned: edits.length, skippedTimed: run.skipped, ambiguousOnlyCount, englishStats,
    };
  }

  const spansFor = (line: EditorLine) => restored.get(line.id)?.spans ?? [];
  const report = await annotateDetailed(run, run.lines.map(spansFor), {
    timedSpans: run.timedLines.map(spansFor),
    linePlans,
  });

  const replaceableConflicts = report.conflicts.filter((c) => c.reason !== 'timed-ruby');
  let conflictContext: ConflictOverwriteContext | undefined;

  if (replaceableConflicts.length > 0 && run.current()) {
    // 采集首次执行（含非冲突部分已落盘）后的有效快照，精确绑定产生冲突的行与分析输入
    const postLines = session.linesOf(run.branch);
    const postLineById = new Map(postLines.map((l, idx) => [l.id, { line: l, index: idx }]));
    const conflictLineIds = [...new Set(replaceableConflicts.map((c) => c.lineId))];
    const postPassSnapshots = conflictLineIds
      .map((id) => {
        const found = postLineById.get(id);
        return found ? captureLineSnapshot(found.line, found.index, run.revision) : undefined;
      })
      .filter((snap): snap is NonNullable<typeof snap> => !!snap);

    if (postPassSnapshots.length === conflictLineIds.length) {
      const overridesByLineId: Record<string, readonly Language[]> = {};
      for (const lineId of conflictLineIds) {
        overridesByLineId[lineId] = overridesForLineFromMap(languages, run.branch, lineId);
      }
      conflictContext = {
        projectSessionId: session.projectSessionId,
        japanese: status,
        englishDict,
        kind,
        scope,
        branchId: run.branch,
        branchLanguage: branchContext,
        revision: run.revision,
        targetLineIds: conflictLineIds,
        postPassSnapshots,
        confirmedConflicts: replaceableConflicts,
        prefsFingerprint: phoneticsPrefsFingerprint(prefs),
        overridesByLineId,
        userDictVersion: userDictionaryVersion(dictionary),
        dictAvailability: { japanese: status.installed, english: !!englishDict },
      };
    }
  }

  return {
    status: 'completed',
    report,
    ...(conflictContext ? { conflictContext } : {}),
  };
}

/**
 * 严格按已绑定的 ConflictOverwriteContext 执行冲突替换：
 * 1. 重新读取实时工程、偏好、词典、语言覆盖并逐项核对快照；
 * 2. 任何目标或分析输入变化时立即中止且不执行任何写入；
 * 3. 仅处理原始冲突行（忽略当前 selection 切换），仅覆盖用户实际确认的冲突项，始终保护已计时注音。
 */
export async function executeConfirmedConflictOverwrite(
  ctx: ConflictOverwriteContext,
  deps: PhoneticsPipelineDeps,
): Promise<ConflictConfirmOutcome> {
  const { session } = deps;
  const active = () => deps.isActive?.() !== false && session.projectSessionId === ctx.projectSessionId;
  if (!active()) return { status: 'stale', reason: '已离开原工程，请重新分析。' };
  if (session.state.linesRevision !== session.latestRevision) await session.refresh();

  const initial = await readPhoneticsDictionaries(deps);
  const { englishDict, status } = initial;
  const validate = ({ status: japanese, englishDict: english } = initial): ConflictValidationResult => {
    if (!active()) return { ok: false, reason: '已离开原工程，请重新分析。' };
    if (!sameJapaneseDictionary(ctx.japanese, japanese) || ctx.englishDict !== english) {
      return { ok: false, reason: '词典已变化，冲突确认已失效，请重新分析。' };
    }
    return validateLiveConflictContext(ctx, {
      session,
      prefs: deps.getPrefs(),
      languages: deps.getLanguages(),
      userDictionary: deps.loadUserDictionary(),
      dictAvailability: { japanese: japanese.installed, english: !!english },
    });
  };
  const validation = validate();
  if (!validation.ok) return { status: 'stale', reason: validation.reason ?? '目标已变化，请重新分析。' };
  const prefs = deps.getPrefs();
  const languages = deps.getLanguages();
  const dictionary = deps.loadUserDictionary();
  let queueError: string | undefined;
  const run = new AnalysisRun(session, ctx.scope, {
    targetLineIds: ctx.targetLineIds,
    expectedBranchId: ctx.branchId,
    expectedRevision: ctx.revision,
    canStart: () => {
      const check = validate();
      if (!check.ok) queueError = check.reason ?? '目标已变化，请重新分析。';
      return check.ok;
    },
  });

  if (run.allLines.length !== ctx.targetLineIds.length) {
    return { status: 'stale', reason: '目标歌词行已变化，冲突确认已失效，请重新分析。' };
  }

  const branchLines = session.state.lines;
  const lineIndexById = new Map(branchLines.map((l, idx) => [l.id, idx]));
  const { analyses: untimedAnalyses } = analyzeLinesLanguageForBranch(branchLines, run.branch, ctx.branchLanguage, run.lines, languages, dictionary);
  const { analyses: timedAnalyses } = analyzeLinesLanguageForBranch(branchLines, run.branch, ctx.branchLanguage, run.timedLines, languages, dictionary);
  const allTexts = [...untimedAnalyses.map((a) => a.maskedText), ...timedAnalyses.map((a) => a.maskedText)];

  let untimedRestored: ReturnType<typeof restoreAnalyzedLines>;
  let timedRestored: ReturnType<typeof restoreAnalyzedLines>;
  if (status.installed) {
    const analyzedAll = await deps.furiganaService.analyzeLinesDetailed(allTexts, {
      singing: prefs.singing,
      userDictionary: dictionary,
      maskedRangesPerLine: [...untimedAnalyses, ...timedAnalyses].map((a) => a.maskedRanges),
      nextContextsPerLine: [
        ...nextContextsForLines(branchLines, run.lines),
        ...nextContextsForLines(branchLines, run.timedLines),
      ],
    });
    if (analyzedAll.length !== allTexts.length) {
      return { status: 'stale', reason: '分词结果不完整，未替换读音，请重新分析。' };
    }
    untimedRestored = restoreAnalyzedLines(run.lines, untimedAnalyses, analyzedAll.slice(0, run.lines.length));
    timedRestored = restoreAnalyzedLines(run.timedLines, timedAnalyses, analyzedAll.slice(run.lines.length));
  } else {
    untimedRestored = {
      spans: run.lines.map(() => []),
      morphemeSurfaces: run.lines.map(() => undefined),
      morphemes: run.lines.map(() => undefined),
    };
    timedRestored = {
      spans: run.timedLines.map(() => []),
      morphemeSurfaces: run.timedLines.map(() => undefined),
      morphemes: run.timedLines.map(() => undefined),
    };
  }

  // 仅放行用户实际看到并确认的日语读音冲突项
  const confirmedRubyConflictKeys = new Set(ctx.confirmedConflicts.map((c) => rubyConflictKey(c)));
  const englishSplitter =
    ctx.kind === 'prepare' && prefs.englishSyllables && englishDict
      ? (word: string, existingParts?: readonly string[]) =>
          splitPronunciation(word, englishDict, {
            ...(existingParts ? { existingParts } : {}),
            overwriteExisting: false,
          })
      : undefined;

  const linePlans = new Map<string, LinePhoneticsPlan>();
  run.lines.forEach((line, i) => {
    const lineIndex = lineIndexById.get(line.id) ?? i;
    linePlans.set(
      line.id,
      planLinePhonetics({
        line,
        lineIndex,
        action: ctx.kind,
        prefs,
        overrides: overridesForLineFromMap(languages, run.branch, line.id),
        branchLanguage: ctx.branchLanguage,
        neighborTexts: neighborTextsForLine(branchLines, lineIndex),
        userDictionary: dictionary,
        dictAvailability: { japanese: status.installed, english: !!englishDict },
        furiganaSpans: untimedRestored.spans[i] ?? [],
        ...(untimedRestored.morphemeSurfaces[i] ? { morphemeSurfaces: untimedRestored.morphemeSurfaces[i] } : {}),
        ...(untimedRestored.morphemes[i] ? { morphemes: untimedRestored.morphemes[i] } : {}),
        ...(englishDict && ctx.kind === 'prepare' ? { englishDict } : englishSplitter ? { englishSplitter } : {}),
        overwriteRubyConflicts: false,
        overwriteEnglishSplits: false,
        confirmedRubyConflictKeys,
        revision: run.revision,
      }),
    );
  });
  run.timedLines.forEach((line, i) => {
    const lineIndex = lineIndexById.get(line.id) ?? i;
    linePlans.set(
      line.id,
      planLinePhonetics({
        line,
        lineIndex,
        action: ctx.kind,
        prefs,
        overrides: overridesForLineFromMap(languages, run.branch, line.id),
        branchLanguage: ctx.branchLanguage,
        neighborTexts: neighborTextsForLine(branchLines, lineIndex),
        userDictionary: dictionary,
        dictAvailability: { japanese: status.installed, english: !!englishDict },
        furiganaSpans: timedRestored.spans[i] ?? [],
        overwriteRubyConflicts: false,
        overwriteEnglishSplits: false,
        confirmedRubyConflictKeys,
        revision: run.revision,
      }),
    );
  });

  // 写入前再次核对实时状态（异步分词期间可能发生编辑/切换）
  const preWriteCheck = validate(status.installed ? await readPhoneticsDictionaries(deps) : initial);
  if (!preWriteCheck.ok) {
    return { status: 'stale', reason: preWriteCheck.reason ?? '分析期间目标已变化，请重新分析。' };
  }

  const report = await annotateDetailed(run, untimedRestored.spans, {
    ...(ctx.kind === 'prepare'
      ? {
          prepare: {
            prefs,
            ...(englishSplitter ? { english: englishSplitter } : {}),
            morphemeSurfaces: untimedRestored.morphemeSurfaces,
          },
        }
      : {}),
    ...(run.timedLines.length > 0 ? { timedSpans: timedRestored.spans } : {}),
    overwriteConflicts: false,
    confirmedRubyConflictKeys,
    linePlans,
  });

  if (queueError) return { status: 'stale', reason: queueError };
  return { status: 'completed', report };
}
