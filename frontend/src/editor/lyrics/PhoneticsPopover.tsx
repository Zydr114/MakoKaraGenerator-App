import { useEffect, useRef, useState } from 'react';
import { Dialog as AriaDialog, DialogTrigger, Heading, Popover } from 'react-aria-components';
import { graphemes } from '../model/token-segments';
import type { Language } from '../phonetics/language';
import {
  detectSingingPreset, formatPresetExample, SINGING_PRESETS, type SingingPresetId, type SingingRules,
} from '../phonetics/mora-splitter';
import type { PhoneticsPreview } from '../phonetics/pipeline';
import type { PhoneticsAction, PhoneticsScope } from '../phonetics/planner';
import type { TimingPreferences } from '../phonetics/timing-preferences';
import type { EditorSession } from '../session/editor-session';
import { Button, IconButton } from '../ui/Button';
import { RadioGroup, Segmented, Switch } from '../ui/choices';
import { Select } from '../ui/fields';
import { useObservable } from '../ui/hooks';
import { Icon } from '../ui/Icon';
import { Tabs } from '../ui/Tabs';
import { PhoneticsPlanPreview } from './PhoneticsPlanPreview';
import type { LyricsWorkMode } from './timing-keymap';
import { usePhoneticsPreview, type PhoneticsOptions } from './use-phonetics-preview';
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

interface PopoverProps extends PhoneticsOptions {
  session: EditorSession;
  mode: LyricsWorkMode;
  busy: boolean;
  openRequest?: number;
  onUpdatePrefs: (patch: Partial<TimingPreferences>) => void;
  onLanguage: (key: string, value: Language) => void;
  onApply: (preview: PhoneticsPreview) => void;
  onResplitLine: () => void;
  onResplitBranch: () => void;
  onOpenDictManager: () => void;
}

/** 范围和操作在同一轨内保留，切换工程或轨道时由工具栏重新挂载。 */
export function PhoneticsPopover(props: PopoverProps) {
  const { session, mode, busy, dictStatus, openRequest = 0 } = props;
  const [isOpen, setIsOpen] = useState(false);
  const [scope, setScope] = useState<PhoneticsScope>('branch');
  const [action, setAction] = useState<PhoneticsAction>('prepare');
  const previousRequest = useRef(openRequest);
  const disabled = mode === 'quickEdit' || busy ||
    (!session.supportsCommand('lyrics.resplitLine') && !session.supportsCommand('lyrics.setRubySegments'));

  useEffect(() => {
    if (previousRequest.current === openRequest) return;
    previousRequest.current = openRequest;
    if (!disabled) setIsOpen(true);
  }, [disabled, openRequest]);

  return (
    <DialogTrigger isOpen={isOpen} onOpenChange={setIsOpen}>
      <Button
        variant="tonal"
        size="sm"
        icon="translate"
        trailingIcon="arrow_drop_down"
        isPending={busy}
        isDisabled={disabled}
        aria-label="切分与注音"
        className="lt-furigana-btn"
      >
        <span>切分与注音</span>
        <span
          aria-hidden="true"
          className={`lt-dict-dot ${dictStatus.installed ? 'ready' : 'missing'}`}
          title={dictStatus.installed ? 'NAIST-jdic 日语词典已就绪' : '日语自动注音可按需下载或导入词典'}
        />
      </Button>
      <Popover className="pp-popover" offset={6} placement="bottom start" containerPadding={16}>
        <AriaDialog className="pp-dialog" aria-label="切分与注音">
          {({ close }) => (
            <PhoneticsPanel {...props} scope={scope} action={action} setScope={setScope} setAction={setAction} close={close} />
          )}
        </AriaDialog>
      </Popover>
    </DialogTrigger>
  );
}

function PhoneticsPanel(props: PopoverProps & {
  scope: PhoneticsScope;
  action: PhoneticsAction;
  setScope: (scope: PhoneticsScope) => void;
  setAction: (action: PhoneticsAction) => void;
  close: () => void;
}) {
  const { session, scope, action, setScope, setAction, close, prefs, languages, onUpdatePrefs, onLanguage } = props;
  // 工具栏在同句打拍时复用摘要。只有这个展开的面板订阅完整的歌词、修订和选区。
  const state = useObservable(session.state$);
  const { branchName, selectedIndex, selectedLine, lineIndex, plan, preview, loading, failed, retry } =
    usePhoneticsPreview(state, scope, action, props);
  const target = { branchId: state.branchId, lineId: state.selection?.lineId, revision: state.linesRevision };
  const [opened, setOpened] = useState(target);
  const [rightTab, setRightTab] = useState<RightTab>('options');
  const submitting = useRef(false);
  const stale = opened.revision !== target.revision || opened.branchId !== target.branchId || opened.lineId !== target.lineId;
  const syncing = state.syncing || state.pendingCommands > 0 || !target.revision || target.revision !== session.latestRevision;
  const canResplit = session.supportsCommand('lyrics.resplitLine');
  const canRuby = session.supportsCommand('lyrics.setRubySegments');
  const supported = action === 'split' ? canResplit : canRuby && (canResplit || (action === 'furigana' && !plan.resplitSegments));
  const readOnly = state.summary.isReadOnly;
  const lineName = selectedLine ? `第 ${selectedIndex + 1} 句` : '本句';
  const nameParts = graphemes(branchName);
  const shortName = nameParts.length <= 16 ? branchName : `${nameParts.slice(0, 9).join('')}…${nameParts.slice(-5).join('')}`;
  const branchLabel = `${shortName} ${state.lines.length} 行`;
  const targetRows = preview?.targetLineIds.length ?? state.lines.length;
  const rowLabel = targetRows === state.lines.length ? branchLabel : `${shortName} ${targetRows} 行（跳过空行）`;
  const actionLabel = PREVIEW_ACTIONS.find((item) => item.value === action)!.label;
  const submitLabel = scope === 'branch' ? `${actionLabel} · ${rowLabel}`
    : action === 'furigana' ? `仅给${lineName}注音`
    : action === 'split' ? `仅切分${lineName}` : `切分并注音 · ${lineName}`;
  const heading = lineIndex < 0
    ? scope === 'line' ? '示例预览（未选择句子）' : '示例预览（当前歌词轨为空）'
    : scope === 'branch' ? `第 ${lineIndex + 1} 句预览（仅统计本句）` : `${lineName}预览`;
  const missing = plan.missingDictionaries.map((kind) => kind === 'japanese' ? '日语词典 NAIST-jdic' : '英文词典 CMUdict');
  const missingLabel = missing.length ? `缺少${missing.join('、')}。歌词未改动，安装后点「返回预览」继续。` : undefined;
  const dictionaryUse = plan.missingDictionaries.map((kind) => kind === 'japanese' ? '日语汉字注音' : '英文音节切分').join('、');
  const blocked = props.busy || syncing || readOnly || stale || !supported || !preview || props.mode === 'quickEdit';
  const activePreset = detectSingingPreset(prefs.singing);
  const enabledRuleCount = Object.values(prefs.singing).filter(Boolean).length;
  const overrideCount = [
    selectedLine && languages[`line:${state.branchId}:${selectedLine.id}`], languages[`branch:${state.branchId}`], languages.project,
  ].filter(Boolean).length;
  const note = readOnly ? '只读工程，可预览，不能写入。'
    : syncing ? '正在同步歌词，请稍候。'
    : stale ? '歌词或选区已变化，请更新预览。'
    : failed ? '分析失败，歌词未改动。'
    : loading ? '正在分析本句…'
    : !supported ? '当前连接不支持此操作。'
    : !preview ? scope === 'line' ? '请重新选择有文字的句子。' : '这条轨道还没有歌词。'
    : missingLabel ? `词典用于${dictionaryUse}。`
    : scope === 'branch' ? '整轨可能分批写入，需要分次撤销。'
    : action !== 'split' && plan.resplitSegments ? '调整切点和写入注音可能需要分次撤销。'
    : '保留已有时间和冲突读音。';

  const apply = () => {
    if (!preview || blocked || submitting.current) return;
    submitting.current = true;
    close();
    props.onApply(preview);
  };

  return (
    <>
      <header className="pp-head">
        <Heading slot="title" className="pp-title">切分与注音</Heading>
        <Button size="sm" variant="text" onPress={() => { close(); props.onOpenDictManager(); }}>
          词典与自定义读音
        </Button>
        <IconButton icon="close" size="sm" label="关闭切分与注音" onPress={close} />
      </header>

      <div className="pp-scroll">
        <div className="pp-target">
          <span className="pp-scope-lbl" title={branchName}>范围</span>
          <Segmented<PhoneticsScope>
            label={shortName === branchName ? '作用范围' : `作用范围 · ${branchName}`}
            size="sm"
            value={scope}
            onChange={setScope}
            options={[
              { value: 'branch', label: branchLabel, disabled: !state.lines.length },
              { value: 'line', label: lineName, disabled: !selectedLine },
            ]}
          />
          <span className="pp-scope-lbl">操作</span>
          <Segmented<PhoneticsAction>
            label="预览与执行操作"
            size="sm"
            value={action}
            onChange={setAction}
            options={PREVIEW_ACTIONS}
          />
        </div>

        {loading || failed ? (
          <section className="pp-preview" aria-busy={!!loading}>
            <strong>{heading}</strong>
            <span>{loading ? '正在分析切点和读音…' : '无法生成预览，请重新分析或检查本地词典。'}</span>
          </section>
        ) : (
          <PhoneticsPlanPreview
            key={JSON.stringify([plan.snapshot.lineId, plan.snapshot.text, action])}
            plan={plan}
            heading={heading}
            missingDictLabel={missingLabel}
          />
        )}

        <details
          className="pp-advanced"
          onToggle={(event) => {
            const section = event.currentTarget;
            const viewport = section.parentElement;
            if (!section.open || !viewport) return;
            // 小窗口里 summary 可能刚好位于滚动区底端。展开后让第一组可操作项进入视口。
            const sectionRect = section.getBoundingClientRect();
            const viewportRect = viewport.getBoundingClientRect();
            if (sectionRect.top > viewportRect.bottom - 140) {
              viewport.scrollTop += sectionRect.top - viewportRect.top;
            }
          }}
        >
          <summary>
            <Icon name="chevron_right" />
            高级选项
            <span>{PRESET_LIST.find((preset) => preset.id === activePreset)?.label ?? '自定义细则'} · 语言与分拍 · 手动重切</span>
          </summary>
          <div className="pp-body">
            <section className="pp-col-presets" aria-label="分拍方案">
              <div className="pp-sec-head">
                <span className="pp-sec-title">分拍方案</span>
              </div>
              <RadioGroup<SingingPresetId>
                label="日语分拍预设"
                hideLabel
                className="pp-presets"
                variant="card"
                value={activePreset}
                onChange={(id) => {
                  if (id !== 'custom') onUpdatePrefs({ groupKana: id !== 'mora', singing: { ...SINGING_PRESETS[id] } });
                }}
                options={PRESET_LIST.map((preset) => ({
                  value: preset.id,
                  label: preset.label + (preset.badge ? ` · ${preset.badge}` : ''),
                  description: <>{preset.desc}<span className="pp-preset-ex" lang="ja">{preset.example}</span></>,
                }))}
              />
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
                          <span className="pp-sec-sub">{plan.languageAnalysis.summary.effectiveReason}</span>
                        </div>
                        <div className="pp-lang-selects">
                          {(
                            [
                              ...(selectedLine ? [[`line:${state.branchId}:${selectedLine.id}`, '本句'] as const] : []),
                              [`branch:${state.branchId}`, '当前轨'] as const,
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
          <div className="pp-util-row">
            <span className="pp-util-lbl">手动重切</span>
            <Button
              variant="ghost" size="sm" icon="call_split"
              isDisabled={readOnly || stale || syncing || !selectedLine || !canResplit}
              onPress={() => { close(); props.onResplitLine(); }}
            >
              重切{lineName}…
            </Button>
            <Button
              variant="ghost" size="sm" icon="tune"
              isDisabled={readOnly || stale || syncing || !state.lines.length || !session.supportsCommand('lyrics.resplitBranch')}
              onPress={() => { close(); props.onResplitBranch(); }}
            >
              按规则重切 · {branchLabel}…
            </Button>
          </div>
        </details>
      </div>

      <footer className="pp-footer">
        <span className="pp-helper" role="status">{note}</span>
        <div className="pp-action-group" title={scope === 'branch' && shortName !== branchName ? branchName : undefined}>
          {stale ? (
            <Button variant="tonal" isDisabled={syncing} onPress={() => setOpened(target)}>更新预览</Button>
          ) : failed ? (
            <Button variant="tonal" onPress={retry}>重新分析</Button>
          ) : (
            <Button variant="filled" icon="wand_stars" isDisabled={blocked} onPress={apply}>
              {missingLabel && preview ? '准备词典…' : submitLabel}
            </Button>
          )}
        </div>
      </footer>
    </>
  );
}
