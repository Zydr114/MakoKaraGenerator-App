import { useState } from 'react';
import type { MotionBlurSettings } from '../../protocol';
import { motionBlurText } from '../model/motion-blur';
import type { EditorSession, EditorState } from '../session/editor-session';
import { undoAction } from '../session/undo-action';
import { Segmented, Switch } from '../ui/choices';
import { useCommitDraftScope } from '../ui/commit-drafts';
import { toast } from '../ui/feedback';
import { NumberField } from '../ui/fields';

const SAMPLE_LABEL = '每帧采样';
const PRESETS = [
  { value: '4', label: '低' }, { value: '8', label: '中' }, { value: '16', label: '高' },
] as const;

/** 工程设置与单次导出共用。采样质量不改变快门角度。 */
export function MotionBlurFields({ value, disabled = false, onChange }: {
  value: MotionBlurSettings;
  disabled?: boolean;
  onChange: (value: MotionBlurSettings) => void;
}) {
  const drafts = useCommitDraftScope();
  const [custom, setCustom] = useState(false);
  const quality = custom ? 'custom' : PRESETS.find(p => Number(p.value) === value.sampleCount)?.value ?? 'custom';
  return (
    <>
      <Segmented
        label="采样质量" size="sm" stretch disabled={disabled}
        options={[...PRESETS, { value: 'custom', label: '自定义' }]} value={quality}
        onChange={next => {
          setCustom(next === 'custom');
          if (next === 'custom') return;
          drafts?.set(`${drafts.prefix}/${SAMPLE_LABEL}`, undefined);
          if (Number(next) !== value.sampleCount) onChange({ ...value, sampleCount: Number(next) });
        }}
      />
      <div className="g2">
        <NumberField label="快门角度" suffix="°" min={0} max={360} disabled={disabled}
          value={value.shutterAngle} onCommit={shutterAngle => onChange({ ...value, shutterAngle })} />
        <NumberField key={quality} label={SAMPLE_LABEL} suffix="次" min={1} max={16} integer disabled={disabled || quality !== 'custom'}
          value={value.sampleCount} onCommit={sampleCount => onChange({ ...value, sampleCount })} />
      </div>
      <p className="note">{value.shutterAngle === 0 || value.sampleCount === 1
        ? '当前无模糊。快门角度需大于 0°，每帧至少采样 2 次。'
        : '角度越大，运动拖影越长。采样越多，拖影越平滑，渲染也越慢。'}</p>
    </>
  );
}

export function ProjectMotionBlur({ session, state }: { session: EditorSession; state: EditorState }) {
  const [retry, setRetry] = useState(0);
  const value = state.settings?.motionBlur;
  if (!value) return <p>当前后端未提供运动模糊设置。</p>;
  const { projectRevision, isReadOnly } = state.summary;
  const disabled = isReadOnly || !session.supportsCommand('composition.setMotionBlur') ||
    !!state.pendingCommands || state.syncing || !!state.refreshFailed;
  const change = async (motionBlur: MotionBlurSettings) => {
    // 每次提交整个快门，不能将旧表单中的另一个参数覆盖到新的修订上。
    const receipt = await session.command({ type: 'composition.setMotionBlur', motionBlur }, {
      guard: current => current === projectRevision && !session.state.summary.isReadOnly,
    });
    if (!receipt) setRetry(attempt => attempt + 1);
    if (receipt?.changed) toast(`运动模糊 · ${motionBlurText(motionBlur)}`,
      receipt.canUndo ? undoAction(session, receipt.projectRevision) : undefined);
  };
  return (
    <>
      <Switch label="启用运动模糊" checked={value.enabled} disabled={disabled}
        onChange={enabled => void change({ ...value, enabled })} />
      <p>对预览和导出生效。导出时可以单独调整。</p>
      {value.enabled && <MotionBlurFields key={retry} value={value} disabled={disabled} onChange={change} />}
    </>
  );
}
