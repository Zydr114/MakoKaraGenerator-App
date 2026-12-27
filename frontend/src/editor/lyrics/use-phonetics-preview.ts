import { useEffect, useMemo, useRef, useState } from 'react';
import type { EditorLine } from '../model/lyrics';
import { branchScopeName } from '../model/branches';
import type { DictCacheStatus } from '../phonetics/dict-store';
import { getEnglish, type CmuDict } from '../phonetics/english';
import {
  defaultJapaneseFuriganaService,
  extractNextJapaneseContext,
  resolveLineFuriganaFromRaw,
  type RawLineFuriganaTokenization,
} from '../phonetics/japanese-furigana';
import { analyzeLineLanguage, neighborTextsForLine, type Language } from '../phonetics/language';
import { overridesForLineFromMap, type PhoneticsPreview } from '../phonetics/pipeline';
import {
  detectLineDictionaryNeeds,
  extractLineProtectedRanges,
  phoneticsPrefsFingerprint,
  planLinePhonetics,
  restoreMaskedAnalysis,
  userDictionaryVersion,
  type PhoneticsAction,
  type PhoneticsScope,
} from '../phonetics/planner';
import type { TimingPreferences } from '../phonetics/timing-preferences';
import { loadUserDictionary, type UserDictionaryEntry } from '../phonetics/user-dictionary';
import type { EditorSession, EditorState } from '../session/editor-session';
import { useObservable } from '../ui/hooks';
import { lineHasChildTiming } from './timing-keymap';

export interface PreviewTokenizer {
  tokenizeLinesRaw(
    lines: readonly string[],
    userDictionary?: readonly UserDictionaryEntry[],
    maskedRangesPerLine?: ReadonlyArray<readonly { start: number; end: number }[]>,
    nextContextsPerLine?: ReadonlyArray<string | undefined>,
  ): Promise<RawLineFuriganaTokenization[]>;
}

export interface PhoneticsOptions {
  prefs: TimingPreferences;
  languages: Record<string, Language>;
  dictStatus: DictCacheStatus;
  englishDictReady?: boolean;
  dictRevision?: number;
  previewTokenizer?: PreviewTokenizer;
  englishDictLoader?: () => ReturnType<typeof getEnglish>;
  userDictionaryLoader?: () => UserDictionaryEntry[];
}

function exampleLine(branchId: string): EditorLine {
  const text = '見ている・世界（Beautiful）';
  const id = '__preview_fallback__';
  return { id, branchId, text, tokens: [{ id: '__preview_tok__', lineId: id, text }], ruby: [] };
}

function previewTarget(state: EditorState) {
  return { branchId: state.branchId, lineId: state.selection?.lineId, revision: state.linesRevision };
}

/**
 * 编排等变更只推进工程修订，不一定重读歌词。首次展开时补读一次。
 * 面板打开后再发生目标变化则由用户明确刷新，重读失败也不自动循环请求。
 */
export function usePhoneticsTarget(session: EditorSession) {
  const state = useObservable(session.state$);
  const target = previewTarget(state);
  const behind = !target.revision || target.revision !== session.latestRevision;
  const waiting = state.syncing || state.pendingCommands > 0;
  const [opened, setOpened] = useState(target);
  const [requested, setRequested] = useState(behind);
  const refreshing = useRef(false);
  useEffect(() => {
    if (!requested || waiting || refreshing.current) return;
    if (!behind) {
      setOpened(previewTarget(state));
      setRequested(false);
      return;
    }
    refreshing.current = true;
    const finish = () => {
      refreshing.current = false;
      const current = previewTarget(session.state);
      if (current.revision === session.latestRevision) setOpened(current);
      setRequested(false);
    };
    void session.refresh().then(finish, finish);
  }, [session, state, requested, waiting, behind]);

  return {
    state,
    syncing: waiting || requested,
    behind,
    stale: behind || opened.revision !== target.revision || opened.branchId !== target.branchId || opened.lineId !== target.lineId,
    refresh: () => behind ? setRequested(true) : setOpened(target),
  };
}

/** 仅在弹窗打开时调用，不在打拍或播放期间分析歌词。分拍细则变化可复用分词结果。 */
export function usePhoneticsPreview(
  state: EditorState,
  scope: PhoneticsScope,
  action: PhoneticsAction,
  options: PhoneticsOptions,
  ready: boolean,
) {
  const {
    prefs, languages, dictStatus, dictRevision = 0, englishDictReady,
    previewTokenizer = defaultJapaneseFuriganaService,
    englishDictLoader = getEnglish,
    userDictionaryLoader = loadUserDictionary,
  } = options;
  const { branchId, lines, linesRevision } = state;
  const branch = state.branches?.find((b) => b.id === branchId);
  const branchLanguage = branch?.language ?? '';
  const selectedLineId = state.selection?.lineId;
  const selectedIndex = useMemo(() => lines.findIndex((l) => l.id === selectedLineId), [lines, selectedLineId]);
  const selectedLine = lines[selectedIndex];
  const firstNonEmpty = useMemo(() => lines.findIndex((l) => l.text.trim()), [lines]);
  const lineIndex = scope === 'line' || selectedLine?.text.trim() ? selectedIndex : firstNonEmpty;
  const line = useMemo(() => lines[lineIndex] ?? exampleLine(branchId), [lines, lineIndex, branchId]);
  const targetLineIds = useMemo(
    () => (scope === 'branch' ? lines : selectedLine ? [selectedLine] : []).filter((l) => l.text.trim()).map((l) => l.id),
    [scope, lines, selectedLine],
  );
  const userDictionary = useMemo(() => userDictionaryLoader(), [dictRevision, userDictionaryLoader]);
  const userDictVersion = useMemo(() => userDictionaryVersion(userDictionary), [userDictionary]);
  const overrides = useMemo(() => overridesForLineFromMap(languages, branchId, line.id), [languages, branchId, line.id]);
  const neighborTexts = useMemo(() => lineIndex < 0 ? [] : neighborTextsForLine(lines, lineIndex), [lines, lineIndex]);
  const nextContext = useMemo(() => {
    if (lineIndex < 0) return undefined;
    for (let i = lineIndex + 1; i < lines.length; i++) {
      const text = lines[i]?.text.trim();
      if (text) return extractNextJapaneseContext(text);
    }
    return undefined;
  }, [lineIndex, lines]);

  const protectedRanges = useMemo(() => extractLineProtectedRanges(line), [line]);
  const analysis = useMemo(() => analyzeLineLanguage(line.text, {
    overrides, branchLanguage, neighborTexts, userDictionary,
    protectedRanges: protectedRanges.splitProtectedRanges,
  }), [line.text, overrides, branchLanguage, neighborTexts, userDictionary, protectedRanges]);
  const { maskedText, maskedRanges } = analysis;
  const needs = useMemo(() => detectLineDictionaryNeeds(
    line.text, lineHasChildTiming(line), action, prefs, maskedText, userDictionary, analysis, protectedRanges,
  ), [line, action, prefs, maskedText, userDictionary, analysis, protectedRanges]);

  const [retry, setRetry] = useState(0);
  const [english, setEnglish] = useState<{ key: string; dict?: CmuDict; failed?: boolean }>();
  const englishKey = JSON.stringify([dictRevision, englishDictReady, retry]);
  // 这里只读本地缓存。整轨中其他行可能需要英文词典。
  const loadEnglish = ready && lineIndex >= 0 && prefs.englishSyllables && action !== 'furigana';
  useEffect(() => {
    if (!loadEnglish) return;
    let active = true;
    void englishDictLoader().then((dict) => {
      if (active) setEnglish({ key: englishKey, ...(dict ? { dict } : {}) });
    }).catch(() => {
      if (active) setEnglish({ key: englishKey, failed: true });
    });
    return () => { active = false; };
  }, [loadEnglish, englishKey, englishDictLoader]);
  const englishResult = loadEnglish && english?.key === englishKey ? english : undefined;
  const englishDict = englishResult?.dict;

  const needsJapanese = ready && lineIndex >= 0 && dictStatus.installed && (needs.needsJapanese || needs.wantsJapaneseMorphemes);
  const rawCache = useRef(new Map<string, RawLineFuriganaTokenization>());
  const [tokenization, setTokenization] = useState<{ key: string; raw?: RawLineFuriganaTokenization }>();
  const rawKey = JSON.stringify([
    branchId, maskedText, maskedRanges, nextContext, userDictVersion, dictStatus.installedAt,
    dictStatus.version, dictRevision, retry,
  ]);
  useEffect(() => {
    if (!needsJapanese) return;
    const cached = rawCache.current.get(rawKey);
    if (cached) {
      setTokenization({ key: rawKey, raw: cached });
      return;
    }
    let active = true;
    void previewTokenizer.tokenizeLinesRaw([maskedText], userDictionary, [maskedRanges], [nextContext])
      .then(([raw]) => {
        if (!active) return;
        if (raw) {
          if (rawCache.current.size >= 32) rawCache.current.clear();
          rawCache.current.set(rawKey, raw);
        }
        setTokenization({ key: rawKey, ...(raw ? { raw } : {}) });
      })
      .catch(() => {
        if (active) setTokenization({ key: rawKey });
      });
    return () => { active = false; };
  }, [needsJapanese, rawKey, previewTokenizer, maskedText, userDictionary, maskedRanges, nextContext]);

  // 按当前输入键同步判定就绪状态。渲染与 effect 之间的那一帧也不能提交旧结果。
  const japaneseResult = needsJapanese && tokenization?.key === rawKey ? tokenization : undefined;
  const loading = (needsJapanese && !japaneseResult) || (loadEnglish && !englishResult);
  const failed = (japaneseResult && !japaneseResult.raw) || englishResult?.failed;
  const restored = useMemo(() => japaneseResult?.raw
    ? restoreMaskedAnalysis(
        line.text, maskedText, resolveLineFuriganaFromRaw(japaneseResult.raw, { singing: prefs.singing }), maskedRanges,
      )
    : undefined,
  [line.text, maskedText, japaneseResult, prefs.singing, maskedRanges]);
  const plan = useMemo(() => planLinePhonetics({
    line, lineIndex, action, prefs, overrides, branchLanguage, neighborTexts, userDictionary,
    dictAvailability: { japanese: dictStatus.installed, english: !!englishDict },
    ...(linesRevision !== undefined ? { revision: linesRevision } : {}),
    ...(restored ? { furiganaSpans: restored.spans } : {}),
    ...(restored?.morphemeSurfaces ? { morphemeSurfaces: restored.morphemeSurfaces } : {}),
    ...(restored?.morphemes ? { morphemes: restored.morphemes } : {}),
    ...(englishDict ? { englishDict } : {}),
  }), [line, lineIndex, action, prefs, overrides, branchLanguage, neighborTexts, userDictionary,
    dictStatus.installed, englishDict, restored, linesRevision]);

  const preview: PhoneticsPreview | undefined = !ready || loading || failed || lineIndex < 0 || !targetLineIds.length
    ? undefined
    : {
        projectSessionId: state.summary.projectSessionId, scope, selectedLineId, targetLineIds, branchLanguage,
        prefsFingerprint: phoneticsPrefsFingerprint(prefs), languages, userDictVersion, japanese: dictStatus,
        englishDict, plan, spans: restored?.spans ?? [],
      };
  return {
    branchName: branch ? branchScopeName(state) : '当前歌词轨',
    selectedIndex, selectedLine, lineIndex, plan, preview, loading, failed, retry: () => setRetry((n) => n + 1),
  };
}
