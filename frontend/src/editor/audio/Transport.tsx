import { memo, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { Button as AriaButton, Dialog, DialogTrigger, Popover, ToggleButton } from 'react-aria-components';
import { timingKeyLabels, type LyricsWorkMode } from '../lyrics/timing-keymap';
import { isTimed, type EditorLine } from '../model/lyrics';
import type { TimedLine } from '../model/word-preview';
import type { TimingActionId, TimingPreferences } from '../phonetics/timing-preferences';
import { formatTime } from '../model/time';
import { useSkin } from '../theme/SkinProvider';
import { Button } from '../ui/Button';
import { Switch } from '../ui/choices';
import { Select } from '../ui/fields';
import { useObservable } from '../ui/hooks';
import { Icon } from '../ui/Icon';
import { Tooltip } from '../ui/Tooltip';
import type { AudioController } from './audio-controller';

const PRESET_RATES = [
  { value: '0.25', label: '0.25×' },
  { value: '0.5', label: '0.5×' },
  { value: '0.6', label: '0.6×' },
  { value: '0.75', label: '0.75×' },
  { value: '0.85', label: '0.85×' },
  { value: '1', label: '1.0×' },
  { value: '1.25', label: '1.25×' },
  { value: '1.5', label: '1.5×' },
  { value: '2', label: '2.0×' },
] as const;

function rateOptionsFor(currentRate: number): { value: string; label: string }[] {
  const key = String(currentRate);
  if (PRESET_RATES.some((item) => item.value === key)) {
    return [...PRESET_RATES];
  }
  const merged = [...PRESET_RATES, { value: key, label: `${currentRate.toFixed(2).replace(/\.?0+$/, '')}×` }];
  return merged.sort((a, b) => Number(a.value) - Number(b.value));
}

/** 根据音频总时长生成同位宽占位串（数字统一取 '8'），为播放头预留精确稳定的渲染宽度且永不裁切长音频时间。 */
export function transportTimeReserveText(durationUs: number): string {
  const safeUs = Number.isFinite(durationUs) && durationUs > 0 ? durationUs + 1000 : 0;
  return formatTime(safeUs).replace(/\d/g, '8');
}

function TransportKey(props: {
  icon: 'skip_previous' | 'stop' | 'skip_next';
  label: string;
  disabled: boolean;
  onPress: () => void;
}) {
  return (
    <Tooltip label={props.label} placement="top">
      <AriaButton className="btn icon outlined lg transport-key" aria-label={props.label}
        isDisabled={props.disabled} onPress={props.onPress}>
        <Icon name={props.icon} filled />
      </AriaButton>
    </Tooltip>
  );
}

/**
 * 播放条：播放／暂停、播放头时间、速度、循环本行、打点模式（外观页没有打点，不传 onStampMode）。
 * 放在时间轴工具栏的最前面（界面改版 §2.6），播放按钮用第三色（幕后）。
 */
export const Transport = memo(function Transport(props: {
  audio: AudioController;
  /** 当前来源的句子，只用于播放头导航，保留工作区选区及编辑状态。 */
  lines?: readonly EditorLine[];
  loopLine: boolean;
  onLoopLine: (on: boolean) => void;
  loopAvailable: boolean;
  stampMode?: boolean;
  onStampMode?: (on: boolean) => void;
  stampAvailable?: boolean;
  /** 仅歌词页采用打轴键位，外观、编排沿用各自的快捷键。 */
  lyricsMode?: LyricsWorkMode;
  keymapOverrides?: TimingPreferences['keymapOverrides'];
  /** 就绪时的快捷键说明。 */
  help?: string;
  /** 循环开关的文字，缺省“循环本行”（编排页循环选中的几句）。 */
  loopLabel?: string;
}) {
  const state = useObservable(props.audio.state$);
  const expanded = useSkin().layout.transport === 'expanded';
  const { durationUs, loop } = state;
  const cues = useMemo(() => {
    if (!expanded || !props.lines) return [];
    const start = loop?.startUs ?? 0;
    const end = Math.min(durationUs, loop?.endUs ?? durationUs);
    return props.lines.filter((line): line is TimedLine => isTimed(line) && line.status !== 'invalid' &&
      line.endUs > line.startUs && line.startUs >= start && line.startUs < end)
      .sort((a, b) => a.startUs - b.startUs);
  }, [expanded, props.lines, durationUs, loop]);
  const skip = (direction: 'previous' | 'next') => {
    const now = props.audio.playheadUs();
    // 句内向前跳到上一句，间奏中向前跳到最近唱完的一句。同一时刻开始的句子只停一次。
    const last = cues.findLast(line => line.startUs <= now);
    const target = direction === 'next' ? cues.find(line => line.startUs > now)
      : last && now < last.endUs ? cues.findLast(line => line.startUs < last.startUs) ?? last : last;
    if (target) props.audio.seek(target.startUs);
  };
  const firstUs = cues[0]?.startUs;
  const lastUs = cues.at(-1)?.startUs;
  const [canSkip, setCanSkip] = useState({ previous: false, next: false });
  // 只在越过首末句起点时更新 React，不在时钟回调里遍历歌词。
  const syncSkip = useEffectEvent((us: number) => {
    const previous = firstUs !== undefined && us > firstUs;
    const next = lastUs !== undefined && us < lastUs;
    if (previous !== canSkip.previous || next !== canSkip.next) setCanSkip({ previous, next });
  });
  const time = useRef<HTMLSpanElement>(null);
  const sizer = useRef<HTMLSpanElement>(null);
  const reserveText = transportTimeReserveText(state.durationUs);

  // 播放头文字直接写 DOM（叠于隐藏占位之上并开启 contain: strict，零全页回流、零裁切），播放中约 30fps 节流，暂停/seek 时即时同步。
  useEffect(() => {
    let frame = 0;
    let last = '';
    let lastStamp = 0;
    let reserveLen = reserveText.length;
    const syncText = () => {
      const us = props.audio.playheadUs();
      if (expanded) syncSkip(us);
      const text = formatTime(us);
      if (text.length > reserveLen && sizer.current) {
        sizer.current.textContent = text.replace(/\d/g, '8');
        reserveLen = text.length;
      }
      if (text !== last && time.current) {
        time.current.textContent = text;
        last = text;
      }
    };
    syncText();
    const unsubReset = props.audio.timelineReset$.subscribe(syncText);
    if (!state.playing) {
      return () => unsubReset();
    }
    const tick = (now: number) => {
      frame = requestAnimationFrame(tick);
      if (now - lastStamp >= 32) {
        lastStamp = now;
        syncText();
      }
    };
    frame = requestAnimationFrame(tick);
    return () => {
      unsubReset();
      cancelAnimationFrame(frame);
    };
  }, [props.audio, state.playing, reserveText, expanded, firstUs, lastUs]);

  const keys = (action: TimingActionId) => timingKeyLabels(action, props.keymapOverrides).join('/');
  const lyricsKeys = props.lyricsMode === 'timing' || props.lyricsMode === 'edit';
  const help = state.status !== 'ready' ? undefined
    : lyricsKeys
      ? `${keys('togglePlay')} 播放／暂停 · ${keys('speedDown')}/${keys('speedUp')} 调速 · ${keys('seekBack')}/${keys('seekForward')} 快退／快进 · Ctrl／⌘ + 滚轮缩放波形`
      : props.lyricsMode === 'quickEdit' ? '全文快编时可点击播放 · Ctrl／⌘ + 滚轮缩放波形'
      : props.stampMode ? `按住 ${keys('strikeBeat')} 记起点，松开记终点并前进`
      : (props.help ?? '空格 播放／暂停 · ←→ 选元素 · ↑↓ 选行');
  const rateHelp = lyricsKeys
    ? `播放速度 0.25×～2×，${keys('speedDown')} 减速、${keys('speedUp')} 加速，按住 Shift 每次调 5%`
    : '播放速度 0.25×～2×，按住 Shift 点击减速或加速，每次调 5%';

  const rates = rateOptionsFor(state.rate);
  const controls = (
    <>
      <div className="transport-rate-group" title={rateHelp}>
        <AriaButton
          className="transport-rate-step"
          isDisabled={state.rate <= 0.25}
          onPress={(e) => props.audio.stepRate(e.shiftKey ? -0.05 : -0.1)}
          aria-label="减速"
        >
          −
        </AriaButton>
        <Select
          label="速度"
          labelPlacement="none"
          size="sm"
          value={String(state.rate)}
          options={rates}
          onChange={(v) => props.audio.setRate(Number(v))}
          className="transport-rate"
        />
        <AriaButton
          className="transport-rate-step"
          isDisabled={state.rate >= 2.0}
          onPress={(e) => props.audio.stepRate(e.shiftKey ? 0.05 : 0.1)}
          aria-label="加速"
        >
          +
        </AriaButton>
      </div>
      <span className="transport-pitch" title="开启：变速不变调。关闭：音高随速度变化，但音质无拉伸失真。">
        <ToggleButton className="transport-pitch-button" isSelected={state.preservePitch} onChange={(on) => props.audio.setPreservePitch(on)}>
          保调
        </ToggleButton>
      </span>
      <Switch label={props.loopLabel ?? '循环本行'} checked={props.loopLine} disabled={!props.loopAvailable} onChange={props.onLoopLine} />
      {props.onStampMode && <Switch label="打点模式" checked={!!props.stampMode} disabled={!props.stampAvailable} onChange={props.onStampMode} />}
    </>
  );

  return (
    <div className="transport" data-transport={expanded ? 'expanded' : undefined}>
      {expanded && <>
        <TransportKey label="上一句" icon="skip_previous" disabled={state.status !== 'ready' || !canSkip.previous} onPress={() => skip('previous')} />
        <TransportKey label="停止" icon="stop" disabled={state.status !== 'ready'} onPress={() => {
          props.audio.pause();
          props.audio.seek(loop?.startUs ?? 0);
        }} />
      </>}
      <Tooltip label={`${state.playing ? '暂停' : '播放'}（${keys('togglePlay')}）`} disabled={!lyricsKeys} placement="top">
        <AriaButton className={expanded ? 'play transport-key' : 'play'} isDisabled={state.status !== 'ready'} onPress={() => props.audio.toggle()} aria-label={state.playing ? '暂停' : '播放'}>
          <Icon name={state.playing ? 'pause' : 'play_arrow'} filled />
        </AriaButton>
      </Tooltip>
      {expanded && <TransportKey label="下一句" icon="skip_next" disabled={state.status !== 'ready' || !canSkip.next} onPress={() => skip('next')} />}
      <span className="transport-time">
        <span className="transport-time-slot">
          <span ref={sizer} className="transport-time-sizer" aria-hidden>{reserveText}</span>
          <span ref={time} className="transport-time-cur">0:00.000</span>
        </span>
        <small>/ {formatTime(state.durationUs)}</small>
      </span>
      {controls}
      <DialogTrigger>
        <Button size="sm" className="transport-settings" trailingIcon="arrow_drop_down" aria-label="播放设置">
          {rates.find(item => item.value === String(state.rate))?.label}
        </Button>
        <Popover className="popover" placement="top start" offset={4}>
          <Dialog className="transport-settings-panel" aria-label="播放设置">
            {controls}
          </Dialog>
        </Popover>
      </DialogTrigger>
      {/* 说明只显示一行，放不下时省略，完整文字在悬停提示里。 */}
      <span className="transport-help" title={state.error ?? help}>
        {state.status === 'loading' && '正在读取音频……'}
        {state.error ? <span className="notice-error">{state.error}</span> : help}
      </span>
    </div>
  );
});
