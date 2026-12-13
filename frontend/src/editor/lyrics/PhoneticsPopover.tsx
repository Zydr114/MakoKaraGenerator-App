import { useMemo } from 'react';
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
import type { LyricsWorkMode } from './timing-keymap';
import './phonetics-popover.css';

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
  { value: 'zh', label: '强制中文（不加日语注音）' },
  { value: 'en', label: '强制英语（不加日语注音）' },
];

const FALLBACK_PREVIEW = '見ている・世界（Beautiful）';

/**
 * 统一的「切分与注音」弹窗：
 * 整合原「智能切分」「日语自动注音」「手动重切」「词典入口」，
 * 采用「选方案 → 看当前行预览 → 按需微调细则 → 底部执行」自上而下的心智动线。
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

  const activePreset = detectSingingPreset(prefs.singing);
  const canResplit = session.supportsCommand('lyrics.resplitLine');
  const canRuby = session.supportsCommand('lyrics.setRubySegments');
  const canResplitBranch = session.supportsCommand('lyrics.resplitBranch');
  const hasLines = state.lines.length > 0;
  const branchContext = state.branches?.find((b) => b.id === state.branchId)?.language ?? '';

  const previewSource = selectedLine?.text.trim() ? selectedLine.text : FALLBACK_PREVIEW;
  const isUsingFallbackPreview = !selectedLine?.text.trim();

  const previewTokens = useMemo(() => {
    const tokens = singingSegments(previewSource, prefs);
    // Keep preview concise when a line is extremely long.
    return tokens.length > 28 ? [...tokens.slice(0, 28), '…'] : tokens;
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
      <Popover className="popover pp-popover" offset={6} placement="bottom start">
        <AriaDialog className="pp-dialog" aria-label="切分与注音">
          {({ close }) => (
            <>
              <div className="pp-head">
                <Heading slot="title" className="pp-title">
                  切分与注音
                </Heading>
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
              </div>

              {/* 1. 预设方案 */}
              <section className="pp-section" aria-label="分拍预设方案">
                <div className="pp-sec-head">
                  <span className="pp-sec-title">分拍方案</span>
                  {activePreset === 'custom' && <Tag tone="accent">自定义细则</Tag>}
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
                          <span className="spacer" />
                          <span className="pp-preset-ex" lang="ja">
                            {preset.example}
                          </span>
                        </div>
                        <span className="pp-preset-desc">{preset.desc}</span>
                      </button>
                    );
                  })}
                </div>
              </section>

              {/* 2. 当前行即时预览 */}
              <section className="pp-preview" aria-label="切分预览">
                <div className="pp-preview-head">
                  <span>{isUsingFallbackPreview ? '示例预览' : '当前行预览'}</span>
                  <span className="pp-preview-meta">
                    自动识别：{LANGUAGE_LABELS[detectedLang]} · {previewTokens.filter((t) => t.trim() && t !== '…').length} 段
                  </span>
                </div>
                <div className="pp-preview-chips" lang="ja">
                  {previewTokens.map((tok, i) => (
                    <span key={i} className={cls('pp-chip', !tok.trim() && 'is-ws')}>
                      {!tok.trim() ? '␣' : tok}
                    </span>
                  ))}
                </div>
                <p className="pp-preview-note">
                  执行时会结合日语词典保留词界、尽量拆到单字注音（如 世界 → 世[せ]|界[か・い]），并保留熟字训（今日/大人/二人）。
                </p>
              </section>

              {/* 3. 核心开关 */}
              <section className="pp-toggles">
                <div className="pp-toggle-item">
                  <Switch
                    label="假名正文按规则合拍"
                    checked={prefs.groupKana}
                    onChange={(groupKana) => onUpdatePrefs({ groupKana })}
                  />
                  <span className="pp-helper">
                    {prefs.groupKana
                      ? '正文假名与注音按相同规则合拍（仅限词内）'
                      : '已关闭：正文假名逐字切分，下方细则仅影响注音拍点'}
                  </span>
                </div>
                <div className="pp-toggle-item">
                  <Switch
                    label="英文按音节切分"
                    checked={prefs.englishSyllables}
                    onChange={(englishSyllables) => onUpdatePrefs({ englishSyllables })}
                  />
                  <span className="pp-helper">例：beautiful → beau | ti | ful（需安装 CMUdict 英文词典）</span>
                </div>
              </section>

              {/* 4. 自定义 7 项细则（带直观示例） */}
              <details className="pp-details">
                <summary className="pp-details-summary">
                  <Icon name="keyboard_arrow_down" className="pp-chevron" />
                  <span>自定义日语合拍细则</span>
                  <span className="spacer" />
                  <span className="pp-summary-hint">
                    已开 {Object.values(prefs.singing).filter(Boolean).length}/7
                  </span>
                </summary>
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
              </details>

              {/* 5. 语言识别覆盖（持久化） */}
              <details className="pp-details">
                <summary className="pp-details-summary">
                  <Icon name="keyboard_arrow_down" className="pp-chevron" />
                  <span>语言识别覆盖</span>
                  <span className="spacer" />
                  <span className="pp-summary-hint">
                    {overrideCount > 0 ? `已覆盖 ${overrideCount} 项` : `自动：${LANGUAGE_LABELS[detectedLang]}`}
                  </span>
                </summary>
                <div className="pp-lang-body">
                  <p className="pp-helper">
                    含假名的行自动按日语处理；纯中文行可在下方强制标为中文以跳过日语注音。设置自动保存。
                  </p>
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
              </details>

              {/* 6. 底部执行区：主操作（一键切分并注音）+ 独立微调动作 */}
              <footer className="pp-footer">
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

                <div className="pp-secondary-grid">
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

                <div className="pp-util-row">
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
              </footer>
            </>
          )}
        </AriaDialog>
      </Popover>
    </DialogTrigger>
  );
}
