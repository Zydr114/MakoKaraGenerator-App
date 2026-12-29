// 时间轴紧凑单行工具栏（48px）：使用 Select 与 MenuTrigger + Menu 收纳声学模式、辅助层、色带与吸附。

import { memo, type ReactNode } from 'react';
import type { Selection as AriaSelection } from 'react-aria-components';
import type { SnapMode } from '../model/timeline';
import { Button, IconButton } from '../ui/Button';
import { Switch } from '../ui/choices';
import { Select } from '../ui/fields';
import { Menu, MenuItem, MenuSection, MenuSeparator, MenuTrigger } from '../ui/Menu';
import { Tooltip } from '../ui/Tooltip';
import type {
  SpectrogramColorMap,
  TimelinePreferences,
  TimelineViewMode,
} from './timeline-preferences';

const VIEW_MODE_OPTIONS: ReadonlyArray<{ value: TimelineViewMode; label: string }> = [
  { value: 'waveform', label: '波形' },
  { value: 'spectrogram', label: '频谱' },
  { value: 'overlay', label: '叠加' },
  { value: 'split', label: '分屏' },
];

type DbPreset = 'wide' | 'standard' | 'focused';

const DB_PRESETS: Record<DbPreset, { minDb: number; maxDb: number }> = {
  wide: { minDb: -95, maxDb: -5 },
  standard: { minDb: -85, maxDb: -10 },
  focused: { minDb: -70, maxDb: -10 },
};

function currentDbPreset(minDb: number, maxDb: number): DbPreset {
  if (minDb <= -90) return 'wide';
  if (minDb >= -75) return 'focused';
  return 'standard';
}

function toKeySet(selection: AriaSelection, all: readonly string[]): Set<string> {
  return selection === 'all' ? new Set(all) : new Set([...selection].map(String));
}

export const TimelineToolbar = memo(function TimelineToolbar(props: {
  leading?: ReactNode;
  /** 与声学图层分开的内容轨菜单分组。 */
  contentLayers?: ReactNode;
  prefs: TimelinePreferences;
  onUpdatePrefs: (patch: Partial<TimelinePreferences>) => void;
  hasFrameRate: boolean;
  hasAudio: boolean;
  analysisUnavailableReason?: string | undefined;
  spanText: string;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onFitAll: () => void;
}) {
  const {
    leading,
    prefs,
    onUpdatePrefs,
    hasFrameRate,
    hasAudio,
    analysisUnavailableReason,
    spanText,
    onZoomIn,
    onZoomOut,
    onFitAll,
  } = props;

  const snapOptions: ReadonlyArray<{ value: SnapMode; label: string; disabled?: boolean }> = [
    { value: 'frame', label: '吸附帧', disabled: !hasFrameRate },
    { value: 'onset', label: '吸附瞬态', disabled: !hasAudio || !!analysisUnavailableReason },
    { value: 'off', label: '不吸附' },
  ];

  const activeLayers: string[] = [];
  if (prefs.waveformSource === 'vocal') activeLayers.push('vocal');
  if (prefs.showRms) activeLayers.push('rms');
  if (prefs.channelMode === 'stereo') activeLayers.push('stereo');
  if (prefs.showOnsets) activeLayers.push('onsets');
  if (prefs.showPitch) activeLayers.push('pitch');

  const activeLayerCount =
    (prefs.waveformSource === 'vocal' ? 1 : 0) +
    (prefs.showOnsets ? 1 : 0) +
    (prefs.showPitch ? 1 : 0) +
    (prefs.channelMode === 'stereo' ? 1 : 0);

  const handleLayersChange = (keys: AriaSelection) => {
    const set = toKeySet(keys, ['vocal', 'rms', 'stereo', 'onsets', 'pitch']);
    onUpdatePrefs({
      waveformSource: set.has('vocal') ? 'vocal' : 'mix',
      showRms: set.has('rms'),
      channelMode: set.has('stereo') ? 'stereo' : 'mono',
      showOnsets: set.has('onsets'),
      showPitch: set.has('pitch'),
    });
  };

  const handleColorMapChange = (keys: AriaSelection) => {
    const [first] = [...toKeySet(keys, ['inferno', 'magma', 'viridis', 'turbo'])];
    if (first === 'inferno' || first === 'magma' || first === 'viridis' || first === 'turbo') {
      onUpdatePrefs({ colorMap: first as SpectrogramColorMap });
    }
  };

  const handleDbPresetChange = (keys: AriaSelection) => {
    const [first] = [...toKeySet(keys, ['wide', 'standard', 'focused'])];
    if (first === 'wide' || first === 'standard' || first === 'focused') {
      const range = DB_PRESETS[first];
      onUpdatePrefs({ spectrogramMinDb: range.minDb, spectrogramMaxDb: range.maxDb });
    }
  };

  const dbPreset = currentDbPreset(prefs.spectrogramMinDb, prefs.spectrogramMaxDb);
  const analysisDisabled = !hasAudio || !!analysisUnavailableReason;
  const snapMode = prefs.snapMode === 'frame' && !hasFrameRate ? 'off' : prefs.snapMode;
  const layersLabel = props.contentLayers ? '内容轨与声学图层' : '声学辅助层与频谱设置';

  return (
    <div className="timeline-toolbar">
      {leading}
      {leading && <span className="timeline-sep" aria-hidden />}

      <Select
        label="声学视图"
        labelPlacement="none"
        size="sm"
        icon={prefs.viewMode === 'spectrogram' ? 'equalizer' : prefs.viewMode === 'split' ? 'splitscreen' : 'waves'}
        value={prefs.viewMode}
        options={VIEW_MODE_OPTIONS}
        onChange={(viewMode) => onUpdatePrefs({ viewMode })}
        className="timeline-select timeline-select-view"
      />

      <MenuTrigger>
        <Button
          variant="ghost"
          size="sm"
          icon="layers"
          trailingIcon="arrow_drop_down"
          className="timeline-layers-btn"
          aria-label={layersLabel}
        >
          <span>图层{activeLayerCount > 0 ? ` (${activeLayerCount})` : ''}</span>
        </Button>
        <Menu label={layersLabel} placement="top start">
          {props.contentLayers}
          {props.contentLayers && <MenuSeparator />}
          <MenuSection
            title="声学辅助层"
            selectionMode="multiple"
            selectedKeys={activeLayers}
            onSelectionChange={handleLayersChange}
          >
            <MenuItem id="vocal" disabled={analysisDisabled} description="中置提取 + 250Hz–3.8kHz 带通">
              人声聚焦滤波
            </MenuItem>
            <MenuItem id="rms" description="双层波形内芯均方根能量">
              RMS 能量芯
            </MenuItem>
            <MenuItem id="stereo" disabled={analysisDisabled} description="上下分离显示左右声道">
              双声道波形
            </MenuItem>
            <MenuItem id="onsets" disabled={analysisDisabled} description="频谱通量起音竖线（兼作瞬态磁吸）">
              瞬态 Onset 标记
            </MenuItem>
            <MenuItem id="pitch" disabled={analysisDisabled} description="频域中置人声多谐波 F0 音高轮廓">
              F0 人声音高轮廓
            </MenuItem>
          </MenuSection>
          <MenuSeparator />
          <MenuSection
            title="频谱色带"
            selectionMode="single"
            selectedKeys={[prefs.colorMap]}
            onSelectionChange={handleColorMapChange}
          >
            <MenuItem id="inferno">Inferno（暖焰）</MenuItem>
            <MenuItem id="magma">Magma（熔岩）</MenuItem>
            <MenuItem id="viridis">Viridis（翠影）</MenuItem>
            <MenuItem id="turbo">Turbo（虹谱）</MenuItem>
          </MenuSection>
          <MenuSeparator />
          <MenuSection
            title="频谱动态范围"
            selectionMode="single"
            selectedKeys={[dbPreset]}
            onSelectionChange={handleDbPresetChange}
          >
            <MenuItem id="wide">宽动态（-95 ~ -5 dB）</MenuItem>
            <MenuItem id="standard">标准（-85 ~ -10 dB）</MenuItem>
            <MenuItem id="focused">聚焦人声（-70 ~ -10 dB）</MenuItem>
          </MenuSection>
        </Menu>
      </MenuTrigger>

      <Select
        label="吸附模式"
        labelPlacement="none"
        size="sm"
        icon="straighten"
        value={snapMode}
        options={snapOptions}
        onChange={(snapMode) => onUpdatePrefs({ snapMode })}
        className="timeline-select timeline-select-snap"
      />

      <Switch
        label="固定播放头"
        checked={prefs.fixedPlayhead}
        onChange={(fixedPlayhead) => onUpdatePrefs({ fixedPlayhead })}
        className="timeline-fixed-switch"
      />

      <MenuTrigger>
        <IconButton className="timeline-more" icon="more_horiz" label="更多时间轴设置" size="sm" tooltip={false} />
        <Menu label="更多时间轴设置" placement="top end">
          <MenuSection title="声学视图" selectionMode="single" selectedKeys={[prefs.viewMode]}>
            {VIEW_MODE_OPTIONS.map(({ value, label }) => (
              <MenuItem key={value} id={value} onAction={() => onUpdatePrefs({ viewMode: value })}>{label}</MenuItem>
            ))}
          </MenuSection>
          <MenuSeparator />
          <MenuSection title="吸附模式" selectionMode="single" selectedKeys={[snapMode]}>
            {snapOptions.map(({ value, label, disabled }) => (
              <MenuItem key={value} id={value} disabled={!!disabled} onAction={() => onUpdatePrefs({ snapMode: value })}>{label}</MenuItem>
            ))}
          </MenuSection>
          <MenuSeparator />
          <MenuSection selectionMode="multiple" selectedKeys={prefs.fixedPlayhead ? ['fixed'] : []}>
            <MenuItem id="fixed" onAction={() => onUpdatePrefs({ fixedPlayhead: !prefs.fixedPlayhead })}>固定播放头</MenuItem>
          </MenuSection>
        </Menu>
      </MenuTrigger>

      <div className="timeline-toolbar-right">
        <IconButton icon="zoom_out" label="缩小" size="sm" onPress={onZoomOut} />
        <IconButton icon="zoom_in" label="放大" size="sm" onPress={onZoomIn} />
        <Button variant="ghost" size="sm" onPress={onFitAll}>
          全曲
        </Button>
        <span className="timeline-span" title="当前视口可见时长">
          {spanText}
        </span>
        <Tooltip label="点轨名切换当前轨 · 单击块选中 · 双击块切轨并定位 · 滚轮平移 · Ctrl／⌘ + 滚轮缩放 · 中键拖移 · Alt 临时关闭吸附">
          <IconButton className="timeline-tips" icon="info" label="时间轴操作提示" size="sm" tooltip={false} />
        </Tooltip>
      </div>
    </div>
  );
});
