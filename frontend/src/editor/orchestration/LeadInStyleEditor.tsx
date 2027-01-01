import { useRef, useState, type ChangeEvent, type ReactNode } from 'react';
import type { LeadInStyleSpec, SceneTextAppearance, StaticMaterial } from '../../protocol';
import { CountdownAppearanceEditor } from '../appearance/CountdownAppearanceEditor';
import {
  LEAD_IN_ANIMATION_OPTIONS,
  LEAD_IN_APPEARANCE_OPTIONS,
  LEAD_IN_DIRECTION_OPTIONS,
  LEAD_IN_POSITION_OPTIONS,
  LEAD_IN_RETENTION_OPTIONS,
  LEAD_IN_SHAPE_OPTIONS,
  LEAD_IN_SIZE_OPTIONS,
  LEAD_IN_STYLE_PRESETS,
  LEAD_IN_SVG_COLOR_OPTIONS,
  LEAD_IN_VERTICAL_ALIGN_OPTIONS,
  MAX_LEAD_IN_SVG_BYTES,
  inlineSvgBlock,
  leadInTextBlock,
  normalizeLeadInStylePatch,
  type LeadInStylePatch,
} from '../model/orchestration-lead-ins';
import { fromSeconds } from '../model/orchestration-properties';
import { Button } from '../ui/Button';
import { Switch } from '../ui/choices';
import { CommitField, NumberField, Select, TextField } from '../ui/fields';
import { Tooltip } from '../ui/Tooltip';
import { Group, Note } from '../workspace/panel';

type Style = LeadInStyleSpec<StaticMaterial>;
type Appearance = SceneTextAppearance<StaticMaterial>;

export type ReadLyricAppearance = (current: Appearance) => Promise<Appearance>;

/** 画面检查器直接给出当前选项。保持控件挂载，收起分组时不丢弃未提交的 SVG 等草稿。 */
function StyleGroup(props: {
  embedded: boolean;
  title: string;
  current: string | undefined;
  children: ReactNode;
  extra?: ReactNode;
}) {
  if (!props.embedded) return <><Group title={props.title}>{props.children}</Group>{props.extra}</>;
  return (
    <details className="picture-section">
      <summary>{props.title}<span>{props.current}</span></summary>
      <div className="grp">{props.children}</div>
      {props.extra}
    </details>
  );
}

export function LeadInStyleEditor(props: {
  embedded: boolean;
  style: Style;
  disabled: boolean;
  onChange: (style: Style) => void;
  readLyricAppearance: ReadLyricAppearance | undefined;
}) {
  const { style, onChange, readLyricAppearance, embedded } = props;
  const { placement, retention, shape, animation, appearance, effects } = style;
  const [syncing, setSyncing] = useState(false);
  const [syncError, setSyncError] = useState<string>();
  const disabled = props.disabled || syncing;
  const field = { labelPlacement: 'inside', size: 'sm', disabled } as const;
  const patch = (change: LeadInStylePatch) => {
    if (!disabled) onChange(normalizeLeadInStylePatch(style, change));
  };
  const setPlacement = (change: Partial<Style['placement']>) => patch({ placement: change });
  const setShape = (change: Partial<Style['shape']>) => patch({ shape: change });
  const setAnimation = (change: Partial<Style['animation']>) => patch({ animation: change });
  const flashes = animation.mode === 'BlinkThenStepFill' || animation.mode === 'BlinkThenWipeFill' || animation.mode === 'BlinkThenErase';
  const sweeps = animation.mode === 'BlinkThenWipeFill' || animation.mode === 'BlinkThenErase';
  const slides = animation.mode === 'ExtinguishSlide';

  const syncLyric = async () => {
    if (!readLyricAppearance || !appearance.custom || disabled) return;
    setSyncError(undefined);
    setSyncing(true);
    try {
      const custom = await readLyricAppearance(appearance.custom);
      onChange(normalizeLeadInStylePatch(style, { appearance: { custom } }));
    } catch (error) {
      setSyncError(error instanceof Error ? error.message : '读取歌词配色失败。');
    } finally {
      setSyncing(false);
    }
  };

  return (
    <div className="lead-in-style">
      <Group title="预设">
        <div className="lead-in-presets">
          {LEAD_IN_STYLE_PRESETS.map((preset) => (
            <Tooltip key={preset.id} label={preset.note}>
              <Button variant="tonal" size="sm" isDisabled={disabled} onPress={() => onChange(preset.style)}>
                {preset.label}
              </Button>
            </Tooltip>
          ))}
        </div>
      </Group>

      <StyleGroup embedded={embedded} title="定位与留存" current={LEAD_IN_POSITION_OPTIONS.find(o => o.value === placement.position)?.label}>
        <Select {...field} label="位置" value={placement.position} options={LEAD_IN_POSITION_OPTIONS} onChange={(position) => setPlacement({ position })} />
        <Select {...field} label="起唱后" value={retention} options={LEAD_IN_RETENTION_OPTIONS} onChange={(retention) => patch({ retention })} />
        <Select {...field} label="与歌词的间距" value={placement.gapMode} options={LEAD_IN_SIZE_OPTIONS} onChange={(gapMode) => setPlacement({ gapMode })} />
        {placement.gapMode === 'FixedPx' && (
          <NumberField {...field} label="固定间距" suffix="px" value={placement.gapPx} min={0} max={512} onCommit={(gapPx) => setPlacement({ gapPx })} />
        )}
        <div className="g2">
          <NumberField {...field} label="水平偏移" suffix="px" value={placement.offsetXPx} min={-2000} max={2000} onCommit={(offsetXPx) => setPlacement({ offsetXPx })} />
          <NumberField {...field} label="垂直偏移" suffix="px" value={placement.offsetYPx} min={-2000} max={2000} onCommit={(offsetYPx) => setPlacement({ offsetYPx })} />
        </div>
      </StyleGroup>

      <StyleGroup embedded={embedded} title="图形与尺寸" current={LEAD_IN_SHAPE_OPTIONS.find(o => o.value === shape.kind)?.label}>
        <Select {...field} label="图形" value={shape.kind} options={LEAD_IN_SHAPE_OPTIONS} onChange={(kind) => setShape({ kind })} />
        <div className="g2">
          <NumberField {...field} label="单元数量" value={shape.count} min={1} max={16} integer onCommit={(count) => setShape({ count })} />
          <NumberField {...field} label="单元间距比" value={shape.spacingRatio} min={0} max={2} onCommit={(spacingRatio) => setShape({ spacingRatio })} />
        </div>
        <div className="g2">
          <Select {...field} label="尺寸模式" value={shape.sizeMode} options={LEAD_IN_SIZE_OPTIONS} onChange={(sizeMode) => setShape({ sizeMode })} />
          {shape.sizeMode === 'Auto' ? (
            <NumberField key="sizeRatio" {...field} label="尺寸比例" value={shape.sizeRatio} min={0.15} max={2} onCommit={(sizeRatio) => setShape({ sizeRatio })} />
          ) : (
            <NumberField key="fixedSize" {...field} label="固定尺寸" suffix="px" value={shape.fixedSizePx} min={4} max={512} onCommit={(fixedSizePx) => setShape({ fixedSizePx })} />
          )}
        </div>
        {shape.kind === 'VolumeBars' && (
          <>
            <div className="g2">
              <NumberField {...field} label="柱高比" value={shape.heightRatio} min={1} max={6} onCommit={(heightRatio) => setShape({ heightRatio })} />
              <NumberField {...field} label="柱宽比" value={shape.columnWidthRatio} min={0.08} max={1} onCommit={(columnWidthRatio) => setShape({ columnWidthRatio })} />
            </div>
            <Select {...field} label="垂直对齐" value={shape.verticalAlign} options={LEAD_IN_VERTICAL_ALIGN_OPTIONS} onChange={(verticalAlign) => setShape({ verticalAlign })} />
          </>
        )}
        {(shape.kind === 'VolumeBars' || shape.kind === 'RoundedRect') && (
          <NumberField {...field} label="圆角比例" value={shape.cornerRadiusRatio} min={0} max={0.5} onCommit={(cornerRadiusRatio) => setShape({ cornerRadiusRatio })} />
        )}
        {shape.kind === 'Text' && (
          <div className="g2">
            {shape.markTexts.map((text, index) => (
              <CommitField
                key={index}
                {...field}
                label={`单元 ${index + 1} 文字`}
                value={text}
                validate={leadInTextBlock}
                onCommit={(next) => setShape({ markTexts: shape.markTexts.with(index, next) })}
              />
            ))}
          </div>
        )}
        {shape.kind === 'CustomSvg' && (
          <>
            <Select {...field} label="SVG 着色" value={shape.svgColorMode} options={LEAD_IN_SVG_COLOR_OPTIONS} onChange={(svgColorMode) => setShape({ svgColorMode })} />
            <LeadInSvgEditor key={shape.svgXml} value={shape.svgXml ?? ''} disabled={disabled} onChange={(svgXml) => setShape({ svgXml })} />
          </>
        )}
      </StyleGroup>

      <StyleGroup embedded={embedded} title="前奏倒计时动画" current={LEAD_IN_ANIMATION_OPTIONS.find(o => o.value === animation.mode)?.label}>
        <Select {...field} label="动画模式" value={animation.mode} options={LEAD_IN_ANIMATION_OPTIONS} onChange={(mode) => setAnimation({ mode })} />
        <Select {...field} label="推进方向" value={animation.direction} options={LEAD_IN_DIRECTION_OPTIONS} onChange={(direction) => setAnimation({ direction })} />
        {flashes && (
          <div className="g2">
            <NumberField {...field} label="闪烁次数" value={animation.flashCount} min={0} max={16} integer onCommit={(flashCount) => setAnimation({ flashCount })} />
            <NumberField {...field} label="闪烁占比" value={animation.flashDurationRatio} min={0} max={4} onCommit={(flashDurationRatio) => setAnimation({ flashDurationRatio })} />
            <NumberField {...field} label="最低不透明度" value={animation.flashMinOpacity} min={0} max={1} onCommit={(flashMinOpacity) => setAnimation({ flashMinOpacity })} />
            <NumberField {...field} label="闪烁过渡占比" value={animation.flashTransitionRatio} min={0} max={1} onCommit={(flashTransitionRatio) => setAnimation({ flashTransitionRatio })} />
          </div>
        )}
        {sweeps && (
          <NumberField {...field} label="羽化比例" value={animation.featherRatio} min={0} max={0.5} onCommit={(featherRatio) => setAnimation({ featherRatio })} />
        )}
        {(animation.mode === 'ExtinguishFade' || slides) && (
          <NumberField {...field} label="熄灭过渡占比" value={animation.extinguishTransitionRatio} min={0} max={1} onCommit={(extinguishTransitionRatio) => setAnimation({ extinguishTransitionRatio })} />
        )}
        {slides && (
          <div className="g2">
            <NumberField {...field} label="滑出角度" suffix="°" value={animation.slideAngleDeg} min={-360} max={360} onCommit={(slideAngleDeg) => setAnimation({ slideAngleDeg })} />
            <NumberField {...field} label="滑出距离" suffix="px" value={animation.slideDistancePx} min={0} max={512} onCommit={(slideDistancePx) => setAnimation({ slideDistancePx })} />
          </div>
        )}
        <details className="lead-in-details">
          <summary>时序微调</summary>
          <div className="g2">
            <NumberField {...field} label="等待时间" suffix="秒" value={Number(animation.waitingTimeUs) / 1_000_000} min={0} max={60} onCommit={(seconds) => setAnimation({ waitingTimeUs: fromSeconds(seconds) })} />
            <NumberField {...field} label="时间偏移" suffix="秒" value={Number(animation.timeOffsetUs) / 1_000_000} min={-10} max={10} onCommit={(seconds) => setAnimation({ timeOffsetUs: fromSeconds(seconds) })} />
          </div>
          <Note>等待时间从前奏倒计时时长中扣除。负偏移让前奏倒计时提前结束。</Note>
        </details>
      </StyleGroup>

      <StyleGroup embedded={embedded} title="外观与特效联动" current={LEAD_IN_APPEARANCE_OPTIONS.find(o => o.value === appearance.mode)?.label}
        extra={appearance.mode === 'Custom' && appearance.custom && (
          <CountdownAppearanceEditor
            appearance={appearance.custom}
            disabled={disabled}
            syncing={syncing}
            canSyncLyric={!!readLyricAppearance}
            syncError={syncError}
            onChange={(custom) => patch({ appearance: { custom } })}
            onSyncLyric={() => void syncLyric()}
          />
        )}
      >
        <Select {...field} label="外观模式" value={appearance.mode} options={LEAD_IN_APPEARANCE_OPTIONS} onChange={(mode) => {
          setSyncError(undefined);
          patch({ appearance: { mode } });
        }} />
        {appearance.mode === 'Auto' && <Note>{LEAD_IN_APPEARANCE_OPTIONS[0]?.description}</Note>}
        <NumberField {...field} label="整体不透明度" value={appearance.opacity} min={0} max={1} onCommit={(opacity) => patch({ appearance: { opacity } })} />
        <Switch label="参与文字出入场与材质特效" checked={effects.participateInTextEffects} disabled={disabled} onChange={(participateInTextEffects) => patch({ effects: { participateInTextEffects } })} />
        <Switch label="联动唱字强调" checked={effects.syncSingingEmphasis} disabled={disabled} onChange={(syncSingingEmphasis) => patch({ effects: { syncSingingEmphasis } })} />
        <Note>关闭文字特效联动可避免单字退场特效在起唱前提前散开音量柱。</Note>
      </StyleGroup>
    </div>
  );
}

function LeadInSvgEditor(props: { value: string; disabled: boolean; onChange: (value: string) => void }) {
  const [draft, setDraft] = useState(props.value);
  const [fileError, setFileError] = useState<string>();
  const [importing, setImporting] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const svgError = inlineSvgBlock(draft);
  const disabled = props.disabled || importing;

  const importFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (file.size > MAX_LEAD_IN_SVG_BYTES) {
      setFileError('所选 SVG 文件超过 64 KiB。');
      return;
    }
    setImporting(true);
    try {
      setDraft(await file.text());
      setFileError(undefined);
    } catch {
      setFileError('无法读取所选 SVG 文件。');
    } finally {
      setImporting(false);
    }
  };

  return (
    <>
      <TextField
        label="SVG 源码（最多 64 KiB）"
        className="lead-in-svg-editor"
        rows={5}
        value={draft}
        disabled={disabled}
        error={fileError ?? svgError}
        onChange={(value) => {
          setDraft(value);
          setFileError(undefined);
        }}
      />
      <div className="lead-in-svg-actions">
        <input type="file" ref={input} accept=".svg,image/svg+xml" hidden onChange={(event) => void importFile(event)} />
        <Button variant="text" size="sm" icon="upload_file" isDisabled={disabled && !importing} isPending={importing} onPress={() => input.current?.click()}>
          导入 SVG…
        </Button>
        <Button variant="tonal" size="sm" isDisabled={disabled || !!fileError || !!svgError || draft.trim() === props.value.trim()} onPress={() => props.onChange(draft.trim())}>
          应用 SVG
        </Button>
      </div>
    </>
  );
}
