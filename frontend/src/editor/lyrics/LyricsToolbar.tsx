import type { PictureEntry } from '../picture/picture-selection';
import { memo, useMemo, useState } from 'react';
import { Button as AriaButton, Dialog as AriaDialog, DialogTrigger, Heading, Popover } from 'react-aria-components';
import type { AppearanceState, AppearanceStore } from '../appearance/appearance-store';
import { lineAppearance, linePlacement } from '../model/line-placement';
import { isTimed, type EditorLine } from '../model/lyrics';
import type { OrchestrationModel } from '../model/orchestration';
import type { ApplicationIndex } from '../model/preset-applications';
import type { OrchestrationState, OrchestrationStore } from '../orchestration/orchestration-store';
import type { UnannotatedSpot } from '../phonetics/annotate';
import type { DictCacheStatus } from '../phonetics/dict-store';
import type { PhoneticsPreview } from '../phonetics/pipeline';
import type { ScrollMode, TimingPreferences } from '../phonetics/timing-preferences';
import type { EditorSession, EditorState } from '../session/editor-session';
import { Button, IconButton } from '../ui/Button';
import { toast } from '../ui/feedback';
import { Segmented, SliderField, Switch } from '../ui/choices';
import { tones, type TapFeedback } from '../audio/tap-feedback';
import { Dialog } from '../ui/Dialog';
import { NumberField, Select, TextField } from '../ui/fields';
import { useObservableSelector } from '../ui/hooks';
import { Icon } from '../ui/Icon';
import { Menu, MenuItem, MenuSeparator, MenuTrigger } from '../ui/Menu';
import type { Language } from '../phonetics/singing';
import type { PerformerScope } from '../model/performers';
import { PerformersPopover, type PerformerEntry } from './PerformersPopover';
import { PhoneticsPopover } from './PhoneticsPopover';
import { TimingCalibration } from './TimingCalibration';
import { TimingKeySettings } from './TimingKeySettings';
import { toMicros } from '../model/time';
import { lineHasAnyTiming, lineHasChildTiming, timingKeyLabels, type LyricsWorkMode } from './timing-keymap';

const STAGE_FONT_PRESETS = [
  { size: 34, label: '标准 34px' },
  { size: 42, label: '大号 42px' },
  { size: 52, label: '超大 52px' },
] as const;

const NONE = { subscribe: () => () => undefined, get: () => undefined };

const SCROLL_MODE_OPTIONS: ReadonlyArray<{ value: ScrollMode; label: string }> = [
  { value: 'follow', label: '跟随播放' },
  { value: 'lock', label: '锁定当前行' },
  { value: 'free', label: '自由滚动' },
];

export function LyricsModeControls(props: {
  session: EditorSession;
  state: EditorState;
  mode: LyricsWorkMode;
  onModeChange: (mode: LyricsWorkMode) => void;
  onModePointerPress: (mode: LyricsWorkMode, target: Element) => void;
  onBranches?: ((mode: 'create' | 'manage') => void) | undefined;
}) {
  const { state, session, onBranches } = props;
  return <>
      <Segmented<LyricsWorkMode>
        label="歌词模式"
        size="sm"
        value={props.mode}
        onChange={props.onModeChange}
        onPointerPress={props.onModePointerPress}
        options={[
          { value: 'quickEdit', label: '全文快编', icon: 'description' },
          { value: 'edit', label: '编辑', icon: 'edit' },
          { value: 'timing', label: '打轴', icon: 'ads_click' },
        ]}
      />

      <span className="lt-divider" aria-hidden />

      {onBranches && state.branches && <>
        <Button variant="tonal" size="sm" icon="add" onPress={() => onBranches('create')}
          isDisabled={state.summary.isReadOnly || state.syncing || !!state.pendingCommands || !!state.refreshFailed ||
            !(session.supportsCommand('lyrics.addBranch') || session.supportsCommand('lyrics.addTranslationBranch'))}>
          新建分支
        </Button>
        <Button variant="ghost" size="sm" icon="layers" onPress={() => onBranches('manage')}>
          管理分支（{state.branches.length}）
        </Button>
      </>}
  </>;
}

/**
 * 顶部歌词快捷工具条（Phase 3 §5.1）：
 * - 模式切换（全文快编 / 编辑 / 打轴）；
 * - 切分与注音预览（本句 / 当前轨、语言和合拍细则）；
 * - 词典管理入口；
 * - 时间戳工具（重切本行 / 重切整来源 / 整行平移 / 补全缺失词元时间 / 清除本行时间）；
 * - 滚动模式与按键延迟补偿/悔棋设置弹窗；
 * - 右侧紧凑的外观（样式分配）与显示在（编排容器）快捷跳转芯片（保留原 LineLinks 全部能力）。
 */
export const LyricsToolbar = memo(function LyricsToolbar(props: {
  lineRange?: EditorState['lineRange'];
  performerScopes: readonly PerformerScope[];
  performerEntry: PerformerEntry | null;
  closePerformerEntry: () => void;
  session: EditorSession;
  state: EditorState;
  mode: LyricsWorkMode;
  onBranches?: (mode: 'create' | 'manage') => void;
  onModeChange: (mode: LyricsWorkMode) => void;
  onModePointerPress: (mode: LyricsWorkMode, target: Element) => void;
  selectedLine: EditorLine | undefined;
  dictStatus: DictCacheStatus;
  englishDictReady?: boolean;
  dictRevision?: number;
  furiganaBusy: boolean;
  languages: Record<string, Language>;
  onLanguage: (key: string, value: Language) => void;
  openPhoneticsRequest?: number;
  onApplyPhonetics: (preview: PhoneticsPreview) => void;
  prefs: TimingPreferences;
  feedback: TapFeedback;
  onUpdatePrefs: (patch: Partial<TimingPreferences>) => void;
  unannotatedSpots: readonly UnannotatedSpot[];
  onJumpNextUnannotated: () => void;
  onDismissUnannotated: () => void;
  onOpenDictManager: () => void;
  onResplitLine: () => void;
  onResplitBranch: () => void;
  onFillMissingTimes: () => void;
  onClearLineTokenTimesOnly: () => void;
  onClearLineTiming: () => void;
  onClearBranchTiming: () => void;
  appearance: AppearanceStore | null;
  orchestration: OrchestrationStore | null;
  onOpenPicture?: ((entry: PictureEntry) => void) | undefined;
  onOpenPage?: ((page: 'appearance' | 'orchestration') => void) | undefined;
}) {
  const {
    session,
    state,
    mode,
    selectedLine,
    lineRange,
    dictStatus,
    furiganaBusy,
    prefs,
    onUpdatePrefs,
    onOpenDictManager,
    appearance,
    orchestration,
    onOpenPage,
  } = props;

  const rubyKey = timingKeyLabels('openRubyPopover', prefs.keymapOverrides).join('/');
  const strikeKeys = timingKeyLabels('strikeBeat', prefs.keymapOverrides).join('/');
  const [shiftOpen, setShiftOpen] = useState(false);
  const [shiftText, setShiftText] = useState('');
  const [prefsOpen, setPrefsOpen] = useState(false);
  const [calibrating, setCalibrating] = useState(false);
  const [editingKeys, setEditingKeys] = useState(false);

  const model = useObservableSelector<OrchestrationState | undefined, OrchestrationModel | undefined>((onOpenPage && orchestration?.state$) ?? NONE, (s) => s?.model);
  const index = useObservableSelector<AppearanceState | undefined, ApplicationIndex | undefined>((onOpenPage && appearance?.state$) ?? NONE, (s) => s?.applications?.index);
  const lines = selectedLine ? (state.linesByBranch[selectedLine.branchId] ?? state.lines) : state.lines;
  const branchName = selectedLine ? (state.branches?.find((b) => b.id === selectedLine.branchId)?.name ?? '主歌词') : '主歌词';
  const look = selectedLine && index ? lineAppearance(index, model, selectedLine, lines, branchName) : undefined;
  const placement = selectedLine && model ? linePlacement(model, selectedLine, lines) : undefined;
  const openRange = (page: 'appearance' | 'orchestration') => {
    if (!onOpenPage) return;
    if (!lineRange || session.navigationRange !== lineRange) {
      toast('选区已变化，请重新确认要编辑的句子。');
      return;
    }
    // 与顶栏共用目标解析、缺失行和数量上限检查。明确从快捷入口跳转时重新聚焦这份选区。
    session.shareLineRange(lineRange.lineIds, lineRange.anchorId);
    onOpenPage(page);
  };

  const shiftMs = shiftText.trim() === '' ? null : Number(shiftText);
  const shiftErr = shiftText.trim() !== '' && (shiftMs === null || !Number.isFinite(shiftMs) || shiftMs === 0) ? '请输入非零毫秒数，例如 -120' : undefined;
  const canShift = !!selectedLine && isTimed(selectedLine) && session.supportsCommand('lyrics.shiftLine');
  const hasAnyBranchTiming = useMemo(() => state.lines.some(lineHasAnyTiming), [state.lines]);

  const applyShift = async () => {
    if (!selectedLine || shiftMs === null || shiftErr || !canShift) return;
    const res = await session.command({
      type: 'lyrics.shiftLine',
      target: { branchId: selectedLine.branchId, lineId: selectedLine.id },
      deltaUs: toMicros(Math.round(shiftMs * 1000)),
    });
    if (res) {
      setShiftText('');
      setShiftOpen(false);
    }
  };

  return (
    // 嵌在 role="toolbar" 中的 React Aria 分段按钮会将方向键交给父级。这里各组独立导航。
    <div className="lyrics-toolbar" role="group" aria-label="歌词工作区工具栏">
      <LyricsModeControls {...props} />

      {/* 统一入口：切分与注音（预设、实时预览、合拍细则、语言覆盖、一键切分并注音、手动重切与词典管理） */}
      <PhoneticsPopover
        key={JSON.stringify([session.projectSessionId, state.branchId])}
        session={session}
        mode={mode}
        openRequest={props.openPhoneticsRequest ?? 0}
        dictStatus={dictStatus}
        {...(props.englishDictReady !== undefined ? { englishDictReady: props.englishDictReady } : {})}
        {...(props.dictRevision !== undefined ? { dictRevision: props.dictRevision } : {})}
        busy={furiganaBusy}
        prefs={prefs}
        languages={props.languages}
        onUpdatePrefs={onUpdatePrefs}
        onLanguage={props.onLanguage}
        onApply={props.onApplyPhonetics}
        onResplitLine={props.onResplitLine}
        onResplitBranch={props.onResplitBranch}
        onOpenDictManager={onOpenDictManager}
      />

      {mode !== 'quickEdit' && props.unannotatedSpots.length > 0 && (
        <span className="lt-unannotated-pill" role="status">
          <button
            type="button"
            className="lt-unannotated-go"
            title={`点击跳到下一处未注音汉字，按 ${rubyKey} 可手动补充`}
            onClick={props.onJumpNextUnannotated}
          >
            <Icon name="warning" />
            <span>{props.unannotatedSpots.length} 处未注音</span>
          </button>
          <button
            type="button"
            className="lt-unannotated-close"
            aria-label="收起未注音提示"
            onClick={props.onDismissUnannotated}
          >
            <Icon name="close" />
          </button>
        </span>
      )}

      {/* 纯时间戳工具 */}
      <MenuTrigger>
        <Button variant="ghost" size="sm" icon="schedule" trailingIcon="arrow_drop_down" isDisabled={mode === 'quickEdit'}>
          时间工具
        </Button>
        <Menu
          label="时间工具"
          onAction={(id) => {
            if (id === 'shiftLine') setShiftOpen(true);
            else if (id === 'fillMissing') props.onFillMissingTimes();
            else if (id === 'clearLineTokens') props.onClearLineTokenTimesOnly();
            else if (id === 'clearLineFull') props.onClearLineTiming();
            else if (id === 'clearBranchFull') props.onClearBranchTiming();
          }}
        >
          <MenuItem id="shiftLine" icon="swap_horiz" disabled={!canShift}>
            整行平移…
          </MenuItem>
          <MenuItem
            id="fillMissing"
            icon="autorenew"
            disabled={state.summary.isReadOnly || !selectedLine || !isTimed(selectedLine) || !session.supportsCommand('lyrics.setTokenTimes')}
            description={selectedLine && isTimed(selectedLine) ? '只补本句缺失的词元时间，保留已有时间' : '请先设置本句的开始和结束时间'}
          >
            按字数估算缺失时间
          </MenuItem>
          <MenuSeparator />
          <MenuItem
            id="clearLineTokens"
            icon="undo"
            disabled={
              !selectedLine ||
              !lineHasChildTiming(selectedLine) ||
              (!session.supportsCommand('lyrics.clearLineTiming') && !session.supportsCommand('lyrics.clearTokenTime'))
            }
            description="保留行的起止时间"
          >
            清除本行逐字时间
          </MenuItem>
          <MenuItem
            id="clearLineFull"
            icon="delete"
            danger
            disabled={
              !selectedLine ||
              !lineHasAnyTiming(selectedLine) ||
              (!session.supportsCommand('lyrics.clearLineTiming') && !session.supportsCommand('lyrics.clearTokenTime'))
            }
            {...(mode === 'timing' ? { shortcut: timingKeyLabels('clearLineTiming', prefs.keymapOverrides).join('/') } : {})}
            description="包括行时间，回到行首重打"
          >
            清除本行全部时间
          </MenuItem>
          <MenuItem
            id="clearBranchFull"
            icon="delete"
            danger
            disabled={
              state.lines.length === 0 ||
              !hasAnyBranchTiming ||
              !session.supportsCommand('lyrics.clearBranchTiming')
            }
            description="文本、分段与注音保留"
          >
            清除全部时间…
          </MenuItem>
        </Menu>
      </MenuTrigger>

      {/* 整行平移对话框（从时间工具触发） */}
      <Dialog
        open={shiftOpen}
        onClose={() => setShiftOpen(false)}
        title="整行平移"
        description="整行和已打轴的词元、注音一起前移或后移。"
        className="ask"
        actions={
          <>
            <Button variant="text" size="sm" onPress={() => setShiftOpen(false)}>
              取消
            </Button>
            <Button variant="filled" size="sm" isDisabled={shiftMs === null || !!shiftErr} onPress={() => void applyShift()}>
              平移
            </Button>
          </>
        }
      >
        <TextField
          label="偏移量"
          value={shiftText}
          error={shiftErr}
          helper="正数延后，负数提前"
          onChange={setShiftText}
          onEnter={() => void applyShift()}
          autoFocus
          suffix="ms"
        />
      </Dialog>

      {/* 打轴偏好与延迟补偿弹窗（含滚动模式） */}
      <DialogTrigger isOpen={prefsOpen} onOpenChange={setPrefsOpen}>
        <Button variant="ghost" size="sm" icon="tune" className="lt-offset-btn" aria-label="打轴设置">
          {prefs.tagOffsetMs !== 0 ? `打轴设置 · ${prefs.tagOffsetMs > 0 ? '+' : ''}${prefs.tagOffsetMs}ms` : '打轴设置'}
        </Button>
        <Popover className="popover lt-prefs-pop" offset={6} placement="bottom start">
          <AriaDialog className="lt-prefs-dialog" aria-label="打轴设置">
            <Heading slot="title" className="shift-title">
              打轴与画布偏好
            </Heading>
            <Button icon="keyboard" onPress={() => { setPrefsOpen(false); setEditingKeys(true); }}>
              自定义打轴快捷键…
            </Button>
            <Select<ScrollMode>
              label="画布滚动模式"
              size="sm"
              value={prefs.scrollMode}
              options={SCROLL_MODE_OPTIONS}
              onChange={(scrollMode) => onUpdatePrefs({ scrollMode })}
              title="动态画布滚动模式"
            />
            <div className="lt-fs-group">
              <NumberField
                label="画布当前行字号"
                size="sm"
                suffix="px"
                integer
                min={28}
                max={60}
                value={prefs.stageFontSize}
                helper="其他行和注音按比例缩放"
                onCommit={(stageFontSize) => onUpdatePrefs({ stageFontSize })}
              />
              <div className="lt-fs-presets" role="group" aria-label="画布字号预设">
                {STAGE_FONT_PRESETS.map((preset) => (
                  <button
                    key={preset.size}
                    type="button"
                    className={`lt-fs-preset${prefs.stageFontSize === preset.size ? ' is-active' : ''}`}
                    onClick={() => onUpdatePrefs({ stageFontSize: preset.size })}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            </div>
            <NumberField label="撤回回听前导" size="sm" suffix="ms" integer min={0} max={10000}
              value={prefs.replayLeadMs} helper="0 关闭回听" onCommit={replayLeadMs => onUpdatePrefs({ replayLeadMs })} />
            <Button variant="tonal" icon="schedule" onPress={() => { setPrefsOpen(false); setCalibrating(true); }}>
              按键延迟校准 · {prefs.tagOffsetMs} ms
            </Button>
            <Switch label="打轴按键音" checked={prefs.sound} onChange={sound => onUpdatePrefs({ sound })} />
            {prefs.sound && <>
              <SliderField label="音量" value={prefs.volume} min={0} max={100} step={1} format={v => `${v}%`} onCommit={volume => onUpdatePrefs({ volume })} />
              {(['strike', 'close'] as const).map(kind => {
                const label = kind === 'strike' ? '开拍' : '收尾';
                return <div className="lt-fs-presets" key={kind}>
                  <Select size="sm" label={label} labelPlacement="side" value={prefs[kind]} options={tones}
                    onChange={tone => onUpdatePrefs({ [kind]:tone })} />
                  <IconButton size="sm" icon="play_arrow" label={`试听${label}`} onPress={() => props.feedback.play(prefs[kind], prefs.volume)} />
                </div>;
              })}
            </>}
            <Switch
              label={`长按 ${strikeKeys} 录长音（松手收尾）`}
              checked={prefs.holdToClose}
              onChange={(holdToClose) => onUpdatePrefs({ holdToClose })}
            />
            {prefs.holdToClose && (
              <NumberField
                label="长按判定阈值"
                size="sm"
                suffix="ms"
                integer
                min={80}
                max={1500}
                value={prefs.holdThresholdMs}
                helper="按住超过此时长松手自动收尾，短按保持连打"
                onCommit={(holdThresholdMs) => onUpdatePrefs({ holdThresholdMs })}
              />
            )}
            <Switch
              label="显示下一个轴点提示器"
              checked={prefs.showNextBeatHint}
              onChange={(showNextBeatHint) => onUpdatePrefs({ showNextBeatHint })}
            />
            <Switch
              label={`打开注音框（${rubyKey}）时暂停播放`}
              checked={prefs.pauseOnRubyPopover}
              onChange={(pauseOnRubyPopover) => onUpdatePrefs({ pauseOnRubyPopover })}
            />
          </AriaDialog>
        </Popover>
      </DialogTrigger>

      {editingKeys && (
        <TimingKeySettings overrides={prefs.keymapOverrides} onClose={() => setEditingKeys(false)}
          onApply={keymapOverrides => {
            onUpdatePrefs({ keymapOverrides });
            setEditingKeys(false);
          }} />
      )}
      {calibrating && <TimingCalibration prefs={prefs} save={onUpdatePrefs} close={() => setCalibrating(false)} />}
      <PerformersPopover hideTrigger={mode === 'edit'} session={session} state={state} scopes={props.performerScopes}
        entry={props.performerEntry} closeEntry={props.closePerformerEntry} />
      <span className="spacer" />

      {selectedLine && (props.onOpenPicture || look || placement) && (
        <div className="lt-links" role="group" aria-label="调整歌词画面">
          {props.onOpenPicture && (
            <AriaButton className="lt-chip" aria-label={lineRange ? `在画面页调整选中的 ${lineRange.lineIds.length} 句` : '在画面页调整本句'}
              onPress={() => {
                if (lineRange && session.navigationRange !== lineRange) return toast('选区已变化，请重新确认要编辑的句子。');
                props.onOpenPicture?.(lineRange
                  ? { kind: 'lines', branchId: lineRange.branchId, lineId: lineRange.anchorId, lineIds: lineRange.lineIds }
                  : { kind: 'lines', branchId: selectedLine.branchId, lineId: selectedLine.id });
              }}>
              <Icon name="image" /><span className="lt-chip-text">调整画面</span><Icon name="chevron_right" className="lt-chip-go" />
            </AriaButton>
          )}
          {onOpenPage && look && appearance && (
            <AriaButton
              className="lt-chip"
              aria-label={lineRange ? `前往外观页，已选 ${lineRange.lineIds.length} 句`
                : `本句外观${look.name ? `，模板「${look.name}」，${look.source}` : ''}。前往外观页`}
              onPress={() => {
                if (lineRange) return openRange('appearance');
                appearance.focusLyricLine(selectedLine);
                onOpenPage('appearance');
              }}
            >
              <Icon name="palette" />
              <span className="lt-chip-text">{lineRange ? `外观 · ${lineRange.lineIds.length} 句` : look.name ?? '本句外观'}</span>
              <Icon name="chevron_right" className="lt-chip-go" />
            </AriaButton>
          )}
          {onOpenPage && placement && orchestration && (
            <AriaButton
              className="lt-chip"
              aria-label={lineRange ? `前往编排页，已选 ${lineRange.lineIds.length} 句`
                : `显示在：${placement.title}，${placement.detail}。前往编排页`}
              onPress={() => {
                if (lineRange) return openRange('orchestration');
                orchestration.setBranch(selectedLine.branchId);
                if (placement.clipId) orchestration.selectClip(placement.clipId);
                else orchestration.select(placement.containerId);
                onOpenPage('orchestration');
              }}
            >
              <Icon name="dashboard" />
              <span className="lt-chip-text">{lineRange ? `编排 · ${lineRange.lineIds.length} 句` : placement.title}</span>
              <Icon name="chevron_right" className="lt-chip-go" />
            </AriaButton>
          )}
        </div>
      )}
    </div>
  );
});
