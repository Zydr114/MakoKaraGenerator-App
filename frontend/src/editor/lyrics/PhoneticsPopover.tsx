import { useMemo, useState } from 'react';
import { Dialog as AriaDialog, DialogTrigger, Heading, Popover } from 'react-aria-components';
import type { EditorLine } from '../model/lyrics';
import type { DictCacheStatus } from '../phonetics/dict-store';
import {
  detectSingingPreset,
  SINGING_PRESETS,
  type SingingPresetId,
  type SingingRules,
} from '../phonetics/mora-splitter';
import { languageFor, singingSegments, type Language } from '../phonetics/singing';
import type { TimingPreferences } from '../phonetics/timing-preferences';
import type { EditorSession, EditorState } from '../session/editor-session';
import { Button } from '../ui/Button';
import { cls } from '../ui/cls';
import { Switch } from '../ui/choices';
import { Select } from '../ui/fields';
import { Icon } from '../ui/Icon';
import { Tag } from '../ui/indicators';
import { Tabs } from '../ui/Tabs';
import type { LyricsWorkMode } from './timing-keymap';
import './phonetics-popover.css';

type RightTab = 'options' | 'rules';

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
    desc: '拗音、小假名与长音符合拍，不跨词黏连',
    example: '見ている → 見 | て | い | る',
  },
  {
    id: 'compact',
    label: '紧凑演唱拍',
    desc: '合并词内长音与拨音，适合快歌少按拍',
    example: '音楽 → おん | がく',
  },
  {
    id: 'mora',
    label: '传统逐字',
    desc: '每个假名独立一拍，完全按字符切开',
    example: 'きゃー → き | ゃ | ー',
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

const LANGUAGE_LABELS: Record<Language, string> = {
  auto: '自动',
  ja: '日语',
  zh: '中文',
  en: '英语',
};

const LANGUAGE_OPTIONS: ReadonlyArray<{ value: Language; label: string }> = [
  { value: 'auto', label: '自动识别' },
  { value: 'ja', label: '强制日语' },
  { value: 'zh', label: '强制中文（跳过日语注音）' },
  { value: 'en', label: '强制英语（跳过日语注音）' },
];

const FALLBACK_PREVIEW = '見ている・世界（Beautiful）';
const MAX_PREVIEW_CHIPS = 18;

/**
 * 统一的「切分与注音」纯粹浮层面板（无任何横/纵滚动条）：
 * - 左栏：3 组可读性优先的分拍方案预设卡片；
 * - 右栏：通过页签在「选项与语言」与「日语合拍细则（7 项）」间无跳动切换；
 * - 通栏预览：实时展示当前行切分结果，任一栏改动均即时反馈；
 * - 底部动作区：主操作（切分并注音）、分步操作（仅切分 / 仅注音）与手动重切入口。
 */
export function PhoneticsPopover(props: {
  session: EditorSession;
  state: EditorState;
  mode: LyricsWorkMode;
  selectedLine: EditorLine | undefined;
  dictStatus: DictCacheStatus;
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
}) {
  const {
    session,
    state,
    mode,
    selectedLine,
    dictStatus,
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
  } = props;

  const [rightTab, setRightTab] = useState<RightTab>('options');

  const activePreset = detectSingingPreset(prefs.singing);
  const enabledRuleCount = Object.values(prefs.singing).filter(Boolean).length;
  const canResplit = session.supportsCommand('lyrics.resplitLine');
  const canRuby = session.supportsCommand('lyrics.setRubySegments');
  const canResplitBranch = session.supportsCommand('lyrics.resplitBranch');
  const hasLines = state.lines.length > 0;
  const branchContext = state.branches?.find((b) => b.id === state.branchId)?.language ?? '';

  const previewSource = selectedLine?.text.trim() ? selectedLine.text : FALLBACK_PREVIEW;
  const isUsingFallbackPreview = !selectedLine?.text.trim();

  const { visibleTokens, hiddenCount, totalNonWs } = useMemo(() => {
    const all = singingSegments(previewSource, prefs);
    const nonWs = all.filter((t) => t.trim().length > 0).length;
    if (all.length <= MAX_PREVIEW_CHIPS) {
      return { visibleTokens: all, hiddenCount: 0, totalNonWs: nonWs };
    }
    return {
      visibleTokens: all.slice(0, MAX_PREVIEW_CHIPS),
      hiddenCount: all.length - MAX_PREVIEW_CHIPS,
      totalNonWs: nonWs,
    };
  }, [previewSource, prefs]);

  const detectedLang = useMemo(() => {
    const lineKey = selectedLine ? `line:${state.branchId}:${selectedLine.id}` : '';
    const overrides: Language[] = [
      (lineKey && languages[lineKey]) || 'auto',
      languages[`branch:${state.branchId}`] ?? 'auto',
      languages.project ?? 'auto',
    ];
    return languageFor(previewSource, overrides, branchContext);
  }, [previewSource, selectedLine, state.branchId, languages, branchContext]);

  const overrideCount = useMemo(() => {
    let n = 0;
    if (selectedLine && languages[`line:${state.branchId}:${selectedLine.id}`]) n++;
    if (languages[`branch:${state.branchId}`]) n++;
    if (languages.project) n++;
    return n;
  }, [selectedLine, state.branchId, languages]);

  return (
    <DialogTrigger>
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
                <section className="pp-col-presets" aria-label="分拍预设方案">
                  <div className="pp-sec-head">
                    <span className="pp-sec-title">分拍方案</span>
                    <span className="pp-sec-sub">一键切换常用规则</span>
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
                          <div className="pp-preset-top">
                            <span className="pp-preset-name">{preset.label}</span>
                            {preset.badge && <Tag tone="accent">{preset.badge}</Tag>}
                          </div>
                          <span className="pp-preset-desc">{preset.desc}</span>
                          <span className="pp-preset-ex" lang="ja">
                            {preset.example}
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
                                  ? '正文假名与注音按相同规则合拍（仅限词内）'
                                  : '已关闭：正文假名逐字切分，合拍细则仅影响注音拍点'}
                              </span>
                            </div>
                            <div className="pp-toggle-item">
                              <Switch
                                label="英文按音节切分"
                                checked={prefs.englishSyllables}
                                onChange={(englishSyllables) => onUpdatePrefs({ englishSyllables })}
                              />
                              <span className="pp-helper">beautiful → beau | ti | ful（需安装 CMUdict 词典）</span>
                            </div>
                          </div>

                          <div className="pp-lang-box">
                            <div className="pp-lang-head">
                              <span className="pp-sec-title">语言识别覆盖</span>
                              <span className="pp-sec-sub">
                                {overrideCount > 0 ? `已覆盖 ${overrideCount} 项 · 自动保存` : `自动：${LANGUAGE_LABELS[detectedLang]} · 自动保存`}
                              </span>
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

              {/* 通栏即时预览：改方案或细则时始终可见 */}
              <section className="pp-preview" aria-label="切分预览">
                <div className="pp-preview-head">
                  <span>{isUsingFallbackPreview ? '示例预览' : '当前行预览'}</span>
                  <span className="pp-preview-meta">
                    自动识别：{LANGUAGE_LABELS[detectedLang]} · 共 {totalNonWs} 段
                  </span>
                </div>
                <div className="pp-preview-chips" lang="ja">
                  {visibleTokens.map((tok, i) => (
                    <span key={i} className={cls('pp-chip', !tok.trim() && 'is-ws')}>
                      {!tok.trim() ? '␣' : tok}
                    </span>
                  ))}
                  {hiddenCount > 0 && (
                    <span className="pp-chip is-more" title={`其余 ${hiddenCount} 段未展开`}>
                      +{hiddenCount}
                    </span>
                  )}
                </div>
                <p className="pp-preview-note">
                  执行时结合日语词典保留词界、尽量拆到单字注音（如 世界 → 世[せ]|界[か・い]），并保留熟字训（今日/大人/二人）。
                </p>
              </section>

              {/* 底部通栏执行区 */}
              <footer className="pp-footer">
                <div className="pp-foot-row">
                  <div className="pp-primary-actions">
                    <Button
                      variant="filled"
                      size="sm"
                      icon="wand_stars"
                      isDisabled={!selectedLine || (!canResplit && !canRuby)}
                      onPress={() => {
                        close();
                        onPrepare('line');
                      }}
                    >
                      切分并注音（当前行）
                    </Button>
                    <Button
                      variant="tonal"
                      size="sm"
                      icon="lyrics"
                      isDisabled={!hasLines || (!canResplit && !canRuby)}
                      onPress={() => {
                        close();
                        onPrepare('branch');
                      }}
                    >
                      整个来源（{state.lines.length} 行）
                    </Button>
                  </div>
                  <div className="pp-sub-group">
                    <span className="pp-sec-lbl">仅切分</span>
                    <Button
                      variant="ghost"
                      size="sm"
                      isDisabled={!selectedLine || !canResplit}
                      onPress={() => {
                        close();
                        onSplitOnly('line');
                      }}
                    >
                      当前行
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      isDisabled={!hasLines || !canResplit}
                      onPress={() => {
                        close();
                        onSplitOnly('branch');
                      }}
                    >
                      整来源
                    </Button>
                  </div>
                </div>

                <div className="pp-foot-row">
                  <div className="pp-util-actions">
                    <Button
                      variant="text"
                      size="sm"
                      icon="call_split"
                      isDisabled={!selectedLine || !canResplit}
                      onPress={() => {
                        close();
                        onResplitLine();
                      }}
                    >
                      手动重切本行…
                    </Button>
                    <Button
                      variant="text"
                      size="sm"
                      isDisabled={!hasLines || !canResplitBranch}
                      onPress={() => {
                        close();
                        onResplitBranch();
                      }}
                    >
                      按规则重切整来源…
                    </Button>
                  </div>
                  <div className="pp-sub-group">
                    <span className="pp-sec-lbl">仅注音</span>
                    <Button
                      variant="ghost"
                      size="sm"
                      isDisabled={!selectedLine || !canRuby}
                      onPress={() => {
                        close();
                        onFuriganaOnly('line');
                      }}
                    >
                      当前行
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      isDisabled={!hasLines || !canRuby}
                      onPress={() => {
                        close();
                        onFuriganaOnly('branch');
                      }}
                    >
                      整来源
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
