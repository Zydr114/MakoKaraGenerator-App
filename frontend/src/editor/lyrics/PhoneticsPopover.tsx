import { useEffect, useMemo, useRef, useState } from 'react';
import { Dialog as AriaDialog, DialogTrigger, Heading, Popover } from 'react-aria-components';
import type { EditorLine } from '../model/lyrics';
import type { DictCacheStatus } from '../phonetics/dict-store';
import { getEnglish } from '../phonetics/english';
import {
  defaultJapaneseFuriganaService,
  extractNextJapaneseContext,
  resolveLineFuriganaFromRaw,
  type RawLineFuriganaTokenization,
} from '../phonetics/japanese-furigana';
import {
  detectSingingPreset,
  formatPresetExample,
  SINGING_PRESETS,
  type SingingPresetId,
  type SingingRules,
} from '../phonetics/mora-splitter';
import {
  analyzeLineLanguage,
  neighborTextsForLine,
  type Language,
} from '../phonetics/language';
import {
  detectLineDictionaryNeeds,
  extractLineProtectedRanges,
  planLinePhonetics,
  restoreMaskedAnalysis,
  userDictionaryVersion,
  type PhoneticsAction,
} from '../phonetics/planner';
import type { TimingPreferences } from '../phonetics/timing-preferences';
import { loadUserDictionary, type UserDictionaryEntry } from '../phonetics/user-dictionary';
import type { EditorSession, EditorState } from '../session/editor-session';
import { Button } from '../ui/Button';
import { cls } from '../ui/cls';
import { Segmented, Switch } from '../ui/choices';
import { Select } from '../ui/fields';
import { Icon } from '../ui/Icon';
import { Tag } from '../ui/indicators';
import { Tabs } from '../ui/Tabs';
import type { LyricsWorkMode } from './timing-keymap';
import './phonetics-popover.css';

type RightTab = 'options' | 'rules';
type ActionScope = 'line' | 'branch';

export interface PreviewTokenizer {
  tokenizeLinesRaw(
    lines: readonly string[],
    userDictionary?: readonly UserDictionaryEntry[],
    maskedRangesPerLine?: ReadonlyArray<readonly { start: number; end: number }[]>,
    nextContextsPerLine?: ReadonlyArray<string | undefined>,
  ): Promise<RawLineFuriganaTokenization[]>;
}

interface PresetMeta {
  id: Exclude<SingingPresetId, 'custom'>;
  label: string;
  badge?: string;
  desc: string;
  example: string;
}

const PRESET_LIST: readonly PresetMeta[] = [
  {
    id: 'standard',
    label: '标准卡拉 OK',
    badge: '推荐',
    desc: '拗音、小假名与长音符合拍',
    example: formatPresetExample('standard'),
  },
  {
    id: 'compact',
    label: '紧凑演唱拍',
    desc: '合并词内长音假名与拨音',
    example: formatPresetExample('compact'),
  },
  {
    id: 'mora',
    label: '传统逐字',
    desc: '每个假名独立成拍',
    example: formatPresetExample('mora'),
  },
];

const RULE_ITEMS: ReadonlyArray<{
  key: keyof SingingRules;
  label: string;
  example: string;
}> = [
  { key: 'yoon', label: '合并拗音', example: 'きゃ・しゃ・ちょ → 1 拍' },
  { key: 'small', label: '合并其他小假名', example: 'ファ・ティ・ぁぃ → 1 拍' },
  { key: 'mark', label: '合并长音符 ー', example: 'スター → ス | ター' },
  { key: 'long', label: '合并长音假名', example: 'おう・えい → 1 拍（词内）' },
  { key: 'repeat', label: '合并同元音延长', example: 'おお・いい → 1 拍（词内）' },
  { key: 'stop', label: '合并促音 っ', example: 'きって → きっ | て' },
  { key: 'nasal', label: '合并拨音 ん', example: 'ほん → ほん' },
];

const LANGUAGE_OPTIONS: ReadonlyArray<{ value: Language; label: string }> = [
  { value: 'auto', label: '自动识别' },
  { value: 'ja', label: '强制日语' },
  { value: 'zh', label: '强制中文（跳过日语注音）' },
  { value: 'en', label: '强制英语（跳过日语注音）' },
];

const PREVIEW_ACTIONS: ReadonlyArray<{ value: PhoneticsAction; label: string }> = [
  { value: 'prepare', label: '切分并注音' },
  { value: 'split', label: '仅切分' },
  { value: 'furigana', label: '仅注音' },
];

const FALLBACK_PREVIEW = '見ている・世界（Beautiful）';
const MAX_PREVIEW_CHIPS = 18;

function makeFallbackLine(branchId: string): EditorLine {
  return {
    id: '__preview_fallback__',
    branchId,
    text: FALLBACK_PREVIEW,
    tokens: [{ id: '__preview_tok__', lineId: '__preview_fallback__', text: FALLBACK_PREVIEW }],
    ruby: [],
  };
}

/**
 * 统一的「切分与注音」纯粹浮层面板（无任何横/纵滚动条）：
 * - 左栏：3 组可读性优先的分拍方案预设卡片；
 * - 右栏：通过页签在「选项与语言」与「日语合拍细则（7 项）」间无跳动切换；
 * - 通栏双层预览：与批量执行共用 planner.ts，实时展示正文切点与注音拍，支持三种操作预览切换；
 * - 底部动作区：共用范围选择器（默认「整个来源」）、主操作（切分并注音）、分步操作（仅切分 / 仅注音）与手动重切入口。
 */
export function PhoneticsPopover(props: {
  session: EditorSession;
  state: EditorState;
  mode: LyricsWorkMode;
  selectedLine: EditorLine | undefined;
  dictStatus: DictCacheStatus;
  englishDictReady?: boolean;
  dictRevision?: number;
  busy: boolean;
  prefs: TimingPreferences;
  languages: Record<string, Language>;
  onUpdatePrefs: (patch: Partial<TimingPreferences>) => void;
  onLanguage: (key: string, value: Language) => void;
  onPrepare: (scope: 'line' | 'branch') => void;
  onSplitOnly: (scope: 'line' | 'branch') => void;
  onFuriganaOnly: (scope: 'line' | 'branch') => void;
  onResplitLine: () => void;
  onResplitBranch: () => void;
  onOpenDictManager: () => void;
  previewTokenizer?: PreviewTokenizer;
  englishDictLoader?: () => ReturnType<typeof getEnglish>;
  userDictionaryLoader?: () => UserDictionaryEntry[];
}) {
  const {
    session,
    state,
    mode,
    selectedLine,
    dictStatus,
    englishDictReady,
    dictRevision = 0,
    busy,
    prefs,
    languages,
    onUpdatePrefs,
    onLanguage,
    onPrepare,
    onSplitOnly,
    onFuriganaOnly,
    onResplitLine,
    onResplitBranch,
    onOpenDictManager,
    previewTokenizer = defaultJapaneseFuriganaService,
    englishDictLoader = getEnglish,
    userDictionaryLoader = loadUserDictionary,
  } = props;

  const [isOpen, setIsOpen] = useState(false);
  const [rightTab, setRightTab] = useState<RightTab>('options');
  const [scope, setScope] = useState<ActionScope>('branch');
  const [previewAction, setPreviewAction] = useState<PhoneticsAction>('prepare');
  const [expandedPreview, setExpandedPreview] = useState(false);
  const [inspectedTokenKey, setInspectedTokenKey] = useState<string | null>(null);

  // Switch branch resets scope back to default ('branch').
  const prevBranchRef = useRef(state.branchId);
  useEffect(() => {
    if (prevBranchRef.current !== state.branchId) {
      prevBranchRef.current = state.branchId;
      setScope('branch');
      setExpandedPreview(false);
    }
  }, [state.branchId]);

  const activePreset = detectSingingPreset(prefs.singing);
  const enabledRuleCount = Object.values(prefs.singing).filter(Boolean).length;
  const canResplit = session.supportsCommand('lyrics.resplitLine');
  const canRuby = session.supportsCommand('lyrics.setRubySegments');
  const canResplitBranch = session.supportsCommand('lyrics.resplitBranch');

  const processableBranchLines = useMemo(
    () => state.lines.filter((l) => l.text.trim().length > 0),
    [state.lines],
  );
  const hasLines = state.lines.length > 0;
  const hasProcessableBranchLines = processableBranchLines.length > 0;
  const hasSelectedLine = !!selectedLine;
  const effectiveScope: ActionScope = hasSelectedLine ? scope : 'branch';
  const canRunScope =
    effectiveScope === 'line' ? !!selectedLine?.text.trim() : hasProcessableBranchLines;
  const scopeDesc = effectiveScope === 'line' ? '当前行' : `整个来源（${state.lines.length} 行）`;
  const branchContext = state.branches?.find((b) => b.id === state.branchId)?.language ?? '';

  // Resolve preview target line:
  // - 'line' scope always follows selectedLine
  // - 'branch' scope prefers selectedLine (when non-empty), else first non-empty line, else fallback sample
  const previewTarget = useMemo(() => {
    if (effectiveScope === 'line' && selectedLine) {
      const index = state.lines.findIndex((l) => l.id === selectedLine.id);
      return { line: selectedLine, lineIndex: index >= 0 ? index : 0, isFallback: false };
    }
    if (selectedLine?.text.trim()) {
      const index = state.lines.findIndex((l) => l.id === selectedLine.id);
      return { line: selectedLine, lineIndex: index >= 0 ? index : 0, isFallback: false };
    }
    const firstIndex = state.lines.findIndex((l) => l.text.trim().length > 0);
    if (firstIndex >= 0) {
      return { line: state.lines[firstIndex]!, lineIndex: firstIndex, isFallback: false };
    }
    return { line: makeFallbackLine(state.branchId), lineIndex: 0, isFallback: true };
  }, [effectiveScope, selectedLine, state.lines, state.branchId]);

  // Reset expand & inspected candidate state when target line changes
  useEffect(() => {
    setExpandedPreview(false);
    setInspectedTokenKey(null);
  }, [previewTarget.line.id, previewTarget.line.text, previewAction]);

  const userDictionary = useMemo(
    () => (isOpen ? userDictionaryLoader() : []),
    [isOpen, dictRevision, userDictionaryLoader],
  );
  const userDictVer = useMemo(() => userDictionaryVersion(userDictionary), [userDictionary]);

  const effectiveOverrides = useMemo<Language[]>(() => {
    const lineKey = !previewTarget.isFallback ? `line:${state.branchId}:${previewTarget.line.id}` : '';
    return [
      (lineKey && languages[lineKey]) || 'auto',
      languages[`branch:${state.branchId}`] ?? 'auto',
      languages.project ?? 'auto',
    ];
  }, [previewTarget.isFallback, previewTarget.line.id, state.branchId, languages]);

  const previewNeighborTexts = useMemo(
    () => (previewTarget.isFallback ? [] : neighborTextsForLine(state.lines, previewTarget.lineIndex)),
    [previewTarget.isFallback, previewTarget.lineIndex, state.lines],
  );

  const previewNextContext = useMemo(() => {
    if (previewTarget.isFallback) return undefined;
    for (let j = previewTarget.lineIndex + 1; j < state.lines.length; j++) {
      const t = state.lines[j]?.text.trim();
      if (t) return extractNextJapaneseContext(t);
    }
    return undefined;
  }, [previewTarget.isFallback, previewTarget.lineIndex, state.lines]);

  const previewProtectedRanges = useMemo(
    () => extractLineProtectedRanges(previewTarget.line),
    [previewTarget.line],
  );

  const previewLanguageAnalysis = useMemo(
    () =>
      analyzeLineLanguage(previewTarget.line.text, {
        overrides: effectiveOverrides,
        branchLanguage: branchContext,
        neighborTexts: previewNeighborTexts,
        userDictionary,
        protectedRanges: previewProtectedRanges.splitProtectedRanges,
      }),
    [
      previewTarget.line.text,
      effectiveOverrides,
      branchContext,
      previewNeighborTexts,
      userDictionary,
      previewProtectedRanges.splitProtectedRanges,
    ],
  );

  const maskedPreviewText = previewLanguageAnalysis.maskedText;

  // Cache raw tokenization per (maskedText, userDictVer, dictInstalled) so rapid preset / rule changes
  // reuse tokenization without re-calling the Worker.
  const rawCacheRef = useRef<Map<string, RawLineFuriganaTokenization>>(new Map());
  const requestSeqRef = useRef(0);
  const [rawTokenization, setRawTokenization] = useState<{
    key: string;
    raw: RawLineFuriganaTokenization;
  } | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);

  const [englishDict, setEnglishDict] = useState<Awaited<ReturnType<typeof getEnglish>>>(undefined);
  const [englishLoadedOnce, setEnglishLoadedOnce] = useState(false);

  // Load English dictionary state when popover opens or dictRevision / englishDictReady changes (no download!)
  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    void englishDictLoader()
      .then((dict) => {
        if (!cancelled) {
          setEnglishDict(dict);
          setEnglishLoadedOnce(true);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setEnglishDict(undefined);
          setEnglishLoadedOnce(true);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [isOpen, dictRevision, englishDictReady, englishDictLoader]);

  const englishReady = englishDictReady ?? (englishLoadedOnce ? !!englishDict : !!englishDict);

  const maskedRangesKey = useMemo(
    () => previewLanguageAnalysis.maskedRanges.map((r) => `${r.start}:${r.end}:${r.kind}`).join(','),
    [previewLanguageAnalysis.maskedRanges],
  );

  // Determine if preview line wants Japanese tokenization (only when popover is open & NAIST-jdic installed)
  const rawCacheKey = `${state.branchId}\0${maskedPreviewText}\0${maskedRangesKey}\0${previewNextContext ?? ''}\0${userDictVer}\0${dictStatus.installed ? '1' : '0'}\0${dictRevision}`;
  const needsJapaneseTokenize = useMemo(() => {
    if (!isOpen || !dictStatus.installed || !previewTarget.line.text.trim()) return false;
    const needs = detectLineDictionaryNeeds(
      previewTarget.line.text,
      false,
      'prepare',
      prefs,
      maskedPreviewText,
      userDictionary,
      previewLanguageAnalysis,
      previewProtectedRanges,
    );
    return needs.needsJapanese || needs.wantsJapaneseMorphemes;
  }, [
    isOpen,
    dictStatus.installed,
    previewTarget.line.text,
    prefs,
    maskedPreviewText,
    userDictionary,
    previewLanguageAnalysis,
    previewProtectedRanges,
  ]);

  useEffect(() => {
    // Invalidate previous in-flight requests on close, branch switch, dict uninstall, or input change.
    const seq = ++requestSeqRef.current;
    if (!isOpen || !dictStatus.installed) {
      rawCacheRef.current.clear();
      setRawTokenization(null);
      setPreviewLoading(false);
      return;
    }
    if (!needsJapaneseTokenize) {
      setRawTokenization(null);
      setPreviewLoading(false);
      return;
    }

    const cached = rawCacheRef.current.get(rawCacheKey);
    if (cached) {
      setRawTokenization({ key: rawCacheKey, raw: cached });
      setPreviewLoading(false);
      return;
    }

    setPreviewLoading(true);
    void previewTokenizer
      .tokenizeLinesRaw(
        [maskedPreviewText],
        userDictionary,
        [previewLanguageAnalysis.maskedRanges],
        [previewNextContext],
      )
      .then(([raw]) => {
        if (requestSeqRef.current !== seq) return;
        if (raw) {
          if (rawCacheRef.current.size > 32) rawCacheRef.current.clear();
          rawCacheRef.current.set(rawCacheKey, raw);
          setRawTokenization({ key: rawCacheKey, raw });
        }
        setPreviewLoading(false);
      })
      .catch(() => {
        if (requestSeqRef.current !== seq) return;
        setRawTokenization(null);
        setPreviewLoading(false);
      });
  }, [
    isOpen,
    dictStatus.installed,
    dictRevision,
    needsJapaneseTokenize,
    rawCacheKey,
    maskedPreviewText,
    previewLanguageAnalysis.maskedRanges,
    previewNextContext,
    userDictionary,
    previewTokenizer,
  ]);

  // Synchronously resolve morae & build shared LinePhoneticsPlan whenever prefs / previewAction / cache updates
  const previewPlan = useMemo(() => {
    const activeRaw = rawTokenization?.key === rawCacheKey ? rawTokenization.raw : undefined;
    const restored = activeRaw
      ? restoreMaskedAnalysis(
          previewTarget.line.text,
          maskedPreviewText,
          resolveLineFuriganaFromRaw(activeRaw, { singing: prefs.singing }),
          previewLanguageAnalysis.maskedRanges,
        )
      : undefined;

    return planLinePhonetics({
      line: previewTarget.line,
      lineIndex: previewTarget.lineIndex,
      action: previewAction,
      prefs,
      overrides: effectiveOverrides,
      branchLanguage: branchContext,
      neighborTexts: previewNeighborTexts,
      userDictionary,
      dictAvailability: { japanese: dictStatus.installed, english: englishReady },
      ...(restored?.spans.length ? { furiganaSpans: restored.spans } : {}),
      ...(restored?.morphemeSurfaces ? { morphemeSurfaces: restored.morphemeSurfaces } : {}),
      ...(restored?.morphemes ? { morphemes: restored.morphemes } : {}),
      ...(englishDict ? { englishDict } : {}),
    });
  }, [
    rawTokenization,
    rawCacheKey,
    previewTarget,
    maskedPreviewText,
    previewLanguageAnalysis.maskedRanges,
    previewNeighborTexts,
    prefs,
    previewAction,
    effectiveOverrides,
    branchContext,
    userDictionary,
    dictStatus.installed,
    englishReady,
    englishDict,
  ]);

  const langSummary = previewLanguageAnalysis.summary;

  const overrideCount = useMemo(() => {
    let n = 0;
    if (selectedLine && languages[`line:${state.branchId}:${selectedLine.id}`]) n++;
    if (languages[`branch:${state.branchId}`]) n++;
    if (languages.project) n++;
    return n;
  }, [selectedLine, state.branchId, languages]);

  const previewHeading = previewTarget.isFallback
    ? '示例预览（当前来源为空）'
    : `预览第 ${previewTarget.lineIndex + 1} 行 · 执行范围为${scopeDesc}`;

  const missingDictLabel = useMemo(() => {
    const missing: string[] = [];
    if (previewPlan.missingDictionaries.includes('japanese')) missing.push('日语词典 NAIST-jdic');
    if (previewPlan.missingDictionaries.includes('english')) missing.push('英文词典 CMUdict');
    return missing.length ? `缺少${missing.join('、')}` : undefined;
  }, [previewPlan.missingDictionaries]);

  const visibleTokens =
    expandedPreview || previewPlan.tokens.length <= MAX_PREVIEW_CHIPS
      ? previewPlan.tokens
      : previewPlan.tokens.slice(0, MAX_PREVIEW_CHIPS);
  const hiddenCount = Math.max(0, previewPlan.tokens.length - visibleTokens.length);
  const inspectedToken = useMemo(() => {
    if (!inspectedTokenKey) return undefined;
    return previewPlan.tokens.find((t, idx) => `${t.start}-${t.end}-${idx}` === inspectedTokenKey);
  }, [inspectedTokenKey, previewPlan.tokens]);
  const primaryWarning =
    missingDictLabel ??
    previewPlan.skipReason ??
    previewPlan.pendingConfirmations[0] ??
    (previewLanguageAnalysis.hasAmbiguousHan ? '存在待确认汉字，暂不自动注音' : undefined);

  return (
    <DialogTrigger isOpen={isOpen} onOpenChange={setIsOpen}>
      <Button
        variant="tonal"
        size="sm"
        icon="translate"
        trailingIcon="arrow_drop_down"
        isPending={busy}
        isDisabled={mode === 'quickEdit' || busy || (!canResplit && !canRuby)}
        className="lt-furigana-btn"
      >
        <span>切分与注音</span>
        <span
          className={`lt-dict-dot ${dictStatus.installed ? 'ready' : 'missing'}`}
          title={dictStatus.installed ? 'NAIST-jdic 日语词典已就绪' : '首次注音需按需下载日语词典'}
        />
      </Button>
      <Popover className="pp-popover" offset={6} placement="bottom start" containerPadding={16}>
        <AriaDialog className="pp-dialog" aria-label="切分与注音">
          {({ close }) => (
            <>
              <header className="pp-head">
                <Heading slot="title" className="pp-title">
                  切分与注音
                </Heading>
                {activePreset === 'custom' && <Tag tone="accent">自定义细则</Tag>}
                <span className="spacer" />
                <button
                  type="button"
                  className={cls('pp-dict-pill', dictStatus.installed ? 'is-ready' : 'is-missing')}
                  onClick={() => {
                    close();
                    onOpenDictManager();
                  }}
                  title="打开词典与自定义读音管理"
                >
                  <span className={`lt-dict-dot ${dictStatus.installed ? 'ready' : 'missing'}`} />
                  <span>{dictStatus.installed ? '词典已就绪' : '下载词典'}</span>
                  <Icon name="chevron_right" />
                </button>
              </header>

              {/* 主双栏区域：左栏分拍方案，右栏页签切换选项/细则，始终等高且无滚动条 */}
              <div className="pp-body">
                <section className="pp-col-presets" aria-label="分拍方案">
                  <div className="pp-sec-head">
                    <span className="pp-sec-title">分拍方案</span>
                  </div>
                  <div className="pp-presets" role="radiogroup" aria-label="日语分拍预设">
                    {PRESET_LIST.map((preset) => {
                      const selected = activePreset === preset.id;
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          role="radio"
                          aria-checked={selected}
                          className={cls('pp-preset-card', selected && 'is-active')}
                          onClick={() =>
                            onUpdatePrefs({
                              groupKana: preset.id !== 'mora',
                              singing: { ...SINGING_PRESETS[preset.id] },
                            })
                          }
                        >
                          <span className="pp-preset-radio" aria-hidden />
                          <span className="pp-preset-content">
                            <span className="pp-preset-top">
                              <span className="pp-preset-name">{preset.label}</span>
                              {preset.badge && <Tag tone="accent">{preset.badge}</Tag>}
                            </span>
                            <span className="pp-preset-desc">{preset.desc}</span>
                            <span className="pp-preset-ex" lang="ja">
                              {preset.example}
                            </span>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </section>

                <section className="pp-col-options" aria-label="细则与语言选项">
                  <Tabs<RightTab>
                    label="切分与语言设置页签"
                    variant="line"
                    className="pp-tabs"
                    panelClassName="pp-tab-body"
                    value={rightTab}
                    onChange={setRightTab}
                    options={[
                      {
                        value: 'options',
                        label: '选项与语言',
                        badge: overrideCount > 0 ? overrideCount : undefined,
                      },
                      {
                        value: 'rules',
                        label: '日语合拍细则',
                        badge: `${enabledRuleCount}/7`,
                      },
                    ]}
                  >
                    {(tab) =>
                      tab === 'options' ? (
                        <div className="pp-options-pane">
                          <div className="pp-toggles">
                            <div className="pp-toggle-item">
                              <Switch
                                label="假名正文按规则合拍"
                                checked={prefs.groupKana}
                                onChange={(groupKana) => onUpdatePrefs({ groupKana })}
                              />
                              <span className="pp-helper">
                                {prefs.groupKana
                                  ? '正文假名与注音共用合拍细则'
                                  : '正文逐字切分，合拍细则仅用于注音'}
                              </span>
                            </div>
                            <div className="pp-toggle-item">
                              <Switch
                                label="英文按音节切分"
                                checked={prefs.englishSyllables}
                                onChange={(englishSyllables) => onUpdatePrefs({ englishSyllables })}
                              />
                              <span className="pp-helper">beautiful → beau | ti | ful（需 CMUdict）</span>
                            </div>
                          </div>

                          <div className="pp-lang-box">
                            <div className="pp-lang-head">
                              <span className="pp-sec-title">语言识别覆盖</span>
                              <span className="pp-sec-sub">{langSummary.effectiveReason}</span>
                            </div>
                            <div className="pp-lang-selects">
                              {(
                                [
                                  ...(selectedLine ? [[`line:${state.branchId}:${selectedLine.id}`, '当前行'] as const] : []),
                                  [`branch:${state.branchId}`, '当前来源'] as const,
                                  ['project', '整个工程'] as const,
                                ] as const
                              ).map(([key, label]) => (
                                <Select<Language>
                                  key={key}
                                  size="sm"
                                  label={label}
                                  labelPlacement="side"
                                  value={languages[key] ?? 'auto'}
                                  options={LANGUAGE_OPTIONS}
                                  onChange={(v) => onLanguage(key, v)}
                                />
                              ))}
                            </div>
                          </div>
                        </div>
                      ) : (
                        <div className="pp-rules-list">
                          {RULE_ITEMS.map((item) => (
                            <div key={item.key} className="pp-rule-row">
                              <Switch
                                label={item.label}
                                checked={prefs.singing[item.key]}
                                onChange={(v) => onUpdatePrefs({ singing: { ...prefs.singing, [item.key]: v } })}
                              />
                              <span className="pp-rule-ex" lang="ja">
                                {item.example}
                              </span>
                            </div>
                          ))}
                        </div>
                      )
                    }
                  </Tabs>
                </section>
              </div>

              {/* 通栏双层即时预览：同时展示正文切点与注音拍，支持轻量切换三种操作的预览 */}
              <section className="pp-preview" aria-label="切分与注音预览">
                <div className="pp-preview-head">
                  <span className="pp-preview-title">
                    <span>{previewHeading}</span>
                    {previewPlan.estimated && <Tag tone="warn">估算</Tag>}
                    {previewLoading && <span className="pp-preview-loading">分析中…</span>}
                  </span>
                  <div className="pp-preview-modes" role="tablist" aria-label="预览操作切换">
                    {PREVIEW_ACTIONS.map((item) => (
                      <button
                        key={item.value}
                        type="button"
                        role="tab"
                        aria-selected={previewAction === item.value}
                        className={cls('pp-preview-mode-btn', previewAction === item.value && 'is-active')}
                        onClick={() => setPreviewAction(item.value)}
                      >
                        {item.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="pp-preview-sub">
                  <span className="pp-preview-meta">
                    {langSummary.effectiveReason} · 正文 {previewPlan.stats.contentTokenCount} 段 · 注音{' '}
                    {previewPlan.stats.rubyBeatCount} 拍
                    {previewPlan.stats.english.splitWords > 0
                      ? ` · 英文切分 ${previewPlan.stats.english.splitWords} 词`
                      : ''}
                    {previewPlan.stats.english.pendingWords > 0
                      ? ` · 英文待确认 ${previewPlan.stats.english.pendingWords} 词`
                      : ''}
                    {previewPlan.conflicts.length > 0 ? ` · 冲突保留 ${previewPlan.conflicts.length} 处` : ''}
                    {previewPlan.ambiguousReadings.length > 0
                      ? ` · 待核对读音 ${previewPlan.ambiguousReadings.length} 处`
                      : ''}
                  </span>
                  {primaryWarning && (
                    <span className="pp-preview-warn">{primaryWarning}</span>
                  )}
                </div>

                <div className="pp-preview-chips" lang="ja">
                  {visibleTokens.map((tok, i) => {
                    const tokKey = `${tok.start}-${tok.end}-${i}`;
                    const isWs = !tok.text.trim();
                    const hasRuby = !!tok.rubySegments?.length;
                    const candDetails = tok.readingCandidateDetails;
                    const hasAltReadings = !!candDetails && candDetails.length > 1;
                    const boundaryBadge =
                      previewAction === 'furigana' && tok.boundaryChange !== 'unchanged'
                        ? tok.boundaryChange === 'merged'
                          ? '合'
                          : '拆'
                        : undefined;
                    const engConflict = tok.englishResult?.conflict && tok.englishResult.proposedParts;
                    const altSummary = hasAltReadings
                      ? candDetails
                          .slice(1)
                          .map((c) => `${c.segments.join('・')}${c.surface ? `（${c.surface}）` : ''}`)
                          .join(' / ')
                      : undefined;
                    const chipTitle = tok.conflict
                      ? `冲突保留：现有「${tok.conflict.existing.join('・')}」/ 建议「${tok.conflict.proposed.join('・')}」`
                      : engConflict
                        ? `英文切点冲突：保留「${tok.englishResult!.parts.join(' / ')}」/ 建议「${tok.englishResult!.proposedParts!.join(' / ')}」`
                        : hasAltReadings
                          ? `${tok.confirmationReason ? `${tok.confirmationReason}｜` : ''}首选「${candDetails[0]!.segments.join('・')}」｜备选「${altSummary}」（点击查看候选）`
                          : boundaryBadge
                            ? tok.boundaryChange === 'merged'
                              ? '为挂载注音将合并词元边界'
                              : '为挂载注音将拆分词元边界'
                            : tok.skipReason;
                    const isInspected = inspectedTokenKey === tokKey;
                    const chipClass = cls(
                      'pp-chip',
                      isWs && 'is-ws',
                      hasRuby && 'has-ruby',
                      (tok.conflict || engConflict) && 'is-conflict',
                      tok.needsConfirmation && 'is-ambiguous-reading',
                      hasAltReadings && 'has-candidates',
                      isInspected && 'is-inspected',
                      boundaryBadge && 'has-boundary-change',
                    );
                    const chipContent = (
                      <>
                        {hasRuby && (
                          <span className="pp-chip-ruby" aria-label={`注音 ${tok.rubySegments!.join(' ')}`}>
                            {tok.rubySegments!.map((beat, bi) => (
                              <span key={bi} className="pp-ruby-beat">
                                {beat}
                              </span>
                            ))}
                          </span>
                        )}
                        <span className="pp-chip-base">
                          {isWs ? '␣' : tok.text}
                          {boundaryBadge && <span className="pp-boundary-badge">{boundaryBadge}</span>}
                          {hasAltReadings && (
                            <span
                              className={cls('pp-cand-dot', tok.needsConfirmation && 'is-confirm')}
                              aria-hidden
                            >
                              {tok.needsConfirmation ? '?' : '·'}
                            </span>
                          )}
                        </span>
                      </>
                    );
                    return hasAltReadings ? (
                      <button
                        key={tokKey}
                        type="button"
                        className={chipClass}
                        title={chipTitle}
                        aria-pressed={isInspected}
                        onClick={() => setInspectedTokenKey((cur) => (cur === tokKey ? null : tokKey))}
                      >
                        {chipContent}
                      </button>
                    ) : (
                      <span key={tokKey} className={chipClass} title={chipTitle}>
                        {chipContent}
                      </span>
                    );
                  })}
                  {hiddenCount > 0 && (
                    <button
                      type="button"
                      className="pp-chip is-more"
                      onClick={() => setExpandedPreview(true)}
                      aria-label={`展开其余 ${hiddenCount} 段`}
                    >
                      +{hiddenCount} 展开
                    </button>
                  )}
                  {expandedPreview && previewPlan.tokens.length > MAX_PREVIEW_CHIPS && (
                    <button
                      type="button"
                      className="pp-chip is-more"
                      onClick={() => setExpandedPreview(false)}
                    >
                      收起
                    </button>
                  )}
                </div>

                {(inspectedToken?.readingCandidateDetails?.length || previewPlan.ambiguousReadings.length > 0) && (
                  <div className="pp-preview-candidates" aria-label="日语候选读音核对">
                    {inspectedToken?.readingCandidateDetails && inspectedToken.readingCandidateDetails.length > 1 ? (
                      <span className="pp-cand-line">
                        <strong className="pp-cand-surface" lang="ja">
                          {inspectedToken.text}
                        </strong>
                        <span>
                          首选 {inspectedToken.readingCandidateDetails[0]!.segments.join('・')}
                          {inspectedToken.readingCandidateDetails[0]!.note
                            ? `（${inspectedToken.readingCandidateDetails[0]!.note}）`
                            : ''}
                          {' · 备选：'}
                          {inspectedToken.readingCandidateDetails
                            .slice(1)
                            .map(
                              (c) =>
                                `${c.segments.join('・')}${c.surface ? `[${c.surface}]` : ''}${c.note ? `（${c.note}）` : ''}`,
                            )
                            .join(' / ')}
                        </span>
                      </span>
                    ) : (
                      <span className="pp-cand-line">
                        <span>
                          待核对读音：
                          {previewPlan.ambiguousReadings
                            .slice(0, 3)
                            .map(
                              (amb) =>
                                `${amb.surface}（首选 ${amb.preferred.join('・')} / 备选 ${amb.candidates
                                  .slice(1)
                                  .map((c) => `${c.segments.join('・')}${c.surface ? `[${c.surface}]` : ''}`)
                                  .join('・')}）`,
                            )
                            .join('；')}
                        </span>
                      </span>
                    )}
                  </div>
                )}
              </section>

              {/* 底部执行区：范围与操作正交分层（共用范围默认整个来源 + 并列描边操作 + 填充主操作 + 低层级工具条） */}
              <footer className="pp-footer">
                <div className="pp-exec-row">
                  <div className="pp-scope-group">
                    <span className="pp-scope-lbl">范围</span>
                    <Segmented<ActionScope>
                      label="作用范围"
                      size="sm"
                      value={effectiveScope}
                      onChange={setScope}
                      options={[
                        { value: 'branch', label: `整个来源 (${state.lines.length})`, disabled: !hasProcessableBranchLines },
                        { value: 'line', label: '当前行', disabled: !hasSelectedLine },
                      ]}
                    />
                  </div>
                  <div className="pp-action-group" role="group" aria-label="执行操作">
                    <Button
                      variant="outlined"
                      size="sm"
                      className="pp-peer-btn"
                      aria-label={`对${scopeDesc}仅切分`}
                      isDisabled={!canRunScope || !canResplit}
                      onPress={() => {
                        close();
                        onSplitOnly(effectiveScope);
                      }}
                    >
                      仅切分
                    </Button>
                    <Button
                      variant="outlined"
                      size="sm"
                      className="pp-peer-btn"
                      aria-label={`对${scopeDesc}仅注音`}
                      isDisabled={!canRunScope || !canRuby}
                      onPress={() => {
                        close();
                        onFuriganaOnly(effectiveScope);
                      }}
                    >
                      仅注音
                    </Button>
                    <Button
                      variant="filled"
                      size="sm"
                      icon="wand_stars"
                      aria-label={`对${scopeDesc}切分并注音`}
                      isDisabled={!canRunScope || (!canResplit && !canRuby)}
                      onPress={() => {
                        close();
                        onPrepare(effectiveScope);
                      }}
                    >
                      切分并注音
                    </Button>
                  </div>
                </div>

                <div className="pp-util-row">
                  <span className="pp-util-lbl">高级重切</span>
                  <div className="pp-util-actions">
                    <Button
                      variant="ghost"
                      size="sm"
                      icon="call_split"
                      isDisabled={!selectedLine || !canResplit}
                      onPress={() => {
                        close();
                        onResplitLine();
                      }}
                    >
                      手动重切当前行…
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      icon="tune"
                      isDisabled={!hasLines || !canResplitBranch}
                      onPress={() => {
                        close();
                        onResplitBranch();
                      }}
                    >
                      按规则重切整个来源…
                    </Button>
                  </div>
                </div>
              </footer>
            </>
          )}
        </AriaDialog>
      </Popover>
    </DialogTrigger>
  );
}
