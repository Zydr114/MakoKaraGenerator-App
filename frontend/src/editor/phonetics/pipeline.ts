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
  userDictionaryVersion,
  validateConflictOverwriteContext,
  type ConflictOverwriteContext,
  type ConflictValidationResult,
  type DictionaryAvailability,
  type DictionaryKind,
  type LinePhoneticsPlan,
  type LineProtectedRanges,
  type PhoneticsScope,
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
        kind: 'prepare' | 'furigana';
        scope: PhoneticsScope;
        branchId: string;
        lineId?: string;
        lineText?: string;
        revision: Revision;
        requiredDicts: DictionaryKind[];
      };
    }
  | {
      status: 'prepare-no-ja-dict';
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

/**
 * 执行一轮「切分并注音」或「仅注音」管线（默认保护已有读音，不覆盖冲突）。
 * 若产生可替换的日语读音冲突，则在首次写入完成并刷新后采集精确的后置快照与目标上下文，
 * 供后续「查看冲突 → 替换冲突读音」严格绑定原始目标并防误覆盖。
 */
export async function executePhoneticsPipeline(
  kind: 'prepare' | 'furigana',
  scope: PhoneticsScope,
  deps: PhoneticsPipelineDeps,
): Promise<PhoneticsPipelineOutcome> {
  const { session } = deps;
  if (session.state.linesRevision !== session.latestRevision) await session.refresh();
  const run = new AnalysisRun(session, scope);
  if (run.allLines.length === 0) return { status: 'empty' };

  const prefs = deps.getPrefs();
  const languages = deps.getLanguages();
  const dictionary = deps.loadUserDictionary();
  const branchLines = session.state.lines;
  const branchContext = session.state.branches?.find((b) => b.id === run.branch)?.language ?? '';
  const { analyses: untimedAnalyses, protectedRanges: untimedProtected } = analyzeLinesLanguageForBranch(
    branchLines,
    run.branch,
    branchContext,
    run.lines,
    languages,
    dictionary,
  );
  const { analyses: timedAnalyses, protectedRanges: timedProtected } = analyzeLinesLanguageForBranch(
    branchLines,
    run.branch,
    branchContext,
    run.timedLines,
    languages,
    dictionary,
  );
  const untimedTexts = untimedAnalyses.map((a) => a.maskedText);
  const timedTexts = timedAnalyses.map((a) => a.maskedText);
  const allTexts = [...untimedTexts, ...timedTexts];

  const untimedNeeds = run.lines.map((line, i) =>
    detectLineDictionaryNeeds(
      line.text,
      false,
      kind,
      prefs,
      untimedTexts[i]!,
      dictionary,
      untimedAnalyses[i],
      untimedProtected[i],
    ),
  );
  const timedNeeds = run.timedLines.map((line, i) =>
    detectLineDictionaryNeeds(
      line.text,
      true,
      kind,
      prefs,
      timedTexts[i]!,
      dictionary,
      timedAnalyses[i],
      timedProtected[i],
    ),
  );
  const needEng = untimedNeeds.some((n) => n.needsEnglish);
  const needJa = untimedNeeds.some((n) => n.needsJapanese) || timedNeeds.some((n) => n.needsJapanese);
  const hasUserDictWork =
    untimedNeeds.some((n) => n.hasUserDictionaryRuby) || timedNeeds.some((n) => n.hasUserDictionaryRuby);

  const [englishDict, status] = await Promise.all([
    needEng ? deps.getEnglishDict() : deps.getEnglishDict().catch(() => undefined),
    deps.getJapaneseDictStatus(),
  ]);
  deps.onDictStatus?.(status);
  deps.onEnglishDictReady?.(!!englishDict);

  const ambiguousOnlyCount =
    untimedAnalyses.filter((a) => a.hasAmbiguousHan).length +
    timedAnalyses.filter((a) => a.hasAmbiguousHan).length;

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
        kind,
        scope,
        branchId: run.branch,
        ...(targetLine ? { lineId: targetLine.id, lineText: targetLine.text } : {}),
        revision: session.latestRevision,
        requiredDicts: missingDicts,
      },
    };
  }

  const englishSplitter =
    kind === 'prepare' && prefs.englishSyllables && englishDict
      ? (word: string, existingParts?: readonly string[]) =>
          splitPronunciation(word, englishDict, {
            ...(existingParts ? { existingParts } : {}),
            overwriteExisting: false,
          })
      : undefined;

  const lineIndexById = new Map(branchLines.map((l, idx) => [l.id, idx]));

  // 无 NAIST-jdic 但无需日语词典的场景：
  // 1) 若用户词典即可独立完成注音（含 furigana 或 prepare），走共享规划器 + annotateDetailed；
  // 2) 若仅为纯假名/英文切分（prepare），直接应用切分命令。
  if (!status.installed && !hasUserDictWork && kind === 'prepare') {
    const edits: ProjectEditCommand[] = [];
    const englishStats = { splitWords: 0, preservedWords: 0, pendingWords: 0 };
    for (const line of run.lines) {
      const lineIndex = lineIndexById.get(line.id) ?? 0;
      const plan = planLinePhonetics({
        line,
        lineIndex,
        action: 'prepare',
        prefs,
        overrides: overridesForLineFromMap(languages, run.branch, line.id),
        branchLanguage: branchContext,
        neighborTexts: neighborTextsForLine(branchLines, lineIndex),
        userDictionary: dictionary,
        dictAvailability: { japanese: false, english: !!englishDict },
        ...(englishDict ? { englishDict } : englishSplitter ? { englishSplitter } : {}),
        overwriteRubyConflicts: false,
        overwriteEnglishSplits: false,
        revision: run.revision,
      });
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
    return { status: 'prepare-no-ja-dict', done, skippedTimed: run.skipped, ambiguousOnlyCount, englishStats };
  }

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
    untimedRestored = restoreAnalyzedLines(run.lines, untimedAnalyses, analyzedAll.slice(0, run.lines.length));
    timedRestored = restoreAnalyzedLines(run.timedLines, timedAnalyses, analyzedAll.slice(run.lines.length));
  } else {
    // 用户词典已完全满足：无需调用 Kuromoji Worker，规划器会自动从 userDictionary 合成 FuriganaSpan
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

  const linePlans = new Map<string, LinePhoneticsPlan>();
  run.lines.forEach((line, i) => {
    const lineIndex = lineIndexById.get(line.id) ?? i;
    linePlans.set(
      line.id,
      planLinePhonetics({
        line,
        lineIndex,
        action: kind,
        prefs,
        overrides: overridesForLineFromMap(languages, run.branch, line.id),
        branchLanguage: branchContext,
        neighborTexts: neighborTextsForLine(branchLines, lineIndex),
        userDictionary: dictionary,
        dictAvailability: { japanese: status.installed, english: !!englishDict },
        furiganaSpans: untimedRestored.spans[i] ?? [],
        ...(untimedRestored.morphemeSurfaces[i] ? { morphemeSurfaces: untimedRestored.morphemeSurfaces[i] } : {}),
        ...(untimedRestored.morphemes[i] ? { morphemes: untimedRestored.morphemes[i] } : {}),
        ...(englishDict && kind === 'prepare' ? { englishDict } : englishSplitter ? { englishSplitter } : {}),
        overwriteRubyConflicts: false,
        overwriteEnglishSplits: false,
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
        action: kind,
        prefs,
        overrides: overridesForLineFromMap(languages, run.branch, line.id),
        branchLanguage: branchContext,
        neighborTexts: neighborTextsForLine(branchLines, lineIndex),
        userDictionary: dictionary,
        dictAvailability: { japanese: status.installed, english: !!englishDict },
        furiganaSpans: timedRestored.spans[i] ?? [],
        overwriteRubyConflicts: false,
        overwriteEnglishSplits: false,
        revision: run.revision,
      }),
    );
  });

  const report = await annotateDetailed(run, untimedRestored.spans, {
    ...(kind === 'prepare'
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
  if (session.state.linesRevision !== session.latestRevision) await session.refresh();

  const prefs = deps.getPrefs();
  const languages = deps.getLanguages();
  const dictionary = deps.loadUserDictionary();
  const [englishDict, status] = await Promise.all([
    deps.getEnglishDict().catch(() => undefined),
    deps.getJapaneseDictStatus(),
  ]);
  deps.onDictStatus?.(status);
  deps.onEnglishDictReady?.(!!englishDict);

  const validation = validateLiveConflictContext(ctx, {
    session,
    prefs,
    languages,
    userDictionary: dictionary,
    dictAvailability: { japanese: status.installed, english: !!englishDict },
  });
  if (!validation.ok) {
    return { status: 'stale', reason: validation.reason ?? '目标已变化，请重新分析。' };
  }

  const run = new AnalysisRun(session, ctx.scope, {
    targetLineIds: ctx.targetLineIds,
    expectedBranchId: ctx.branchId,
    expectedRevision: ctx.revision,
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
  const preWriteCheck = validateLiveConflictContext(ctx, {
    session,
    prefs: deps.getPrefs(),
    languages: deps.getLanguages(),
    userDictionary: deps.loadUserDictionary(),
    dictAvailability: { japanese: status.installed, english: !!englishDict },
  });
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

  return { status: 'completed', report };
}
