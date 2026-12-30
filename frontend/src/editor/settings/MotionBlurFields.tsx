import { useState } from 'react';
import type { MotionBlurSettings } from '../../protocol';
import { useI18n } from '../i18n';
import { motionBlurText } from '../model/motion-blur';
import type { EditorSession, EditorState } from '../session/editor-session';
import { undoAction } from '../session/undo-action';
import { Segmented, Switch } from '../ui/choices';
import { useCommitDraftScope } from '../ui/commit-drafts';
import { toast } from '../ui/feedback';
import { NumberField } from '../ui/fields';

/** 工程设置与单次导出共用。采样质量不改变快门角度。 */
export function MotionBlurFields({ value, disabled = false, onChange }: {
  value: MotionBlurSettings;
  disabled?: boolean;
  onChange: (value: MotionBlurSettings) => void;
}) {
  const { t } = useI18n();
  const sampleLabel = t('settings.motionBlur.sampleLabel');
  const presets = [
    { value: '4', label: t('settings.motionBlur.low') },
    { value: '8', label: t('settings.motionBlur.medium') },
    { value: '16', label: t('settings.motionBlur.high') },
  ] as const;
  const drafts = useCommitDraftScope();
  const [custom, setCustom] = useState(false);
  const quality = custom ? 'custom' : presets.find(p => Number(p.value) === value.sampleCount)?.value ?? 'custom';
  return (
    <>
      <Segmented
        label={t('settings.motionBlur.quality')} size="sm" stretch disabled={disabled}
        options={[...presets, { value: 'custom', label: t('settings.motionBlur.custom') }]} value={quality}
        onChange={next => {
          setCustom(next === 'custom');
          if (next === 'custom') return;
          drafts?.set(`${drafts.prefix}/${sampleLabel}`, undefined);
          if (Number(next) !== value.sampleCount) onChange({ ...value, sampleCount: Number(next) });
        }}
      />
      <div className="g2">
        <NumberField label={t('settings.motionBlur.shutterAngle')} suffix="°" min={0} max={360} disabled={disabled}
          value={value.shutterAngle} onCommit={shutterAngle => onChange({ ...value, shutterAngle })} />
        <NumberField key={quality} label={sampleLabel} suffix={t('settings.motionBlur.sampleUnit')} min={1} max={16} integer disabled={disabled || quality !== 'custom'}
          value={value.sampleCount} onCommit={sampleCount => onChange({ ...value, sampleCount })} />
      </div>
      <p className="note">{value.shutterAngle === 0 || value.sampleCount === 1
        ? t('settings.motionBlur.noBlurHint')
        : t('settings.motionBlur.blurHint')}</p>
    </>
  );
}

export function ProjectMotionBlur({ session, state }: { session: EditorSession; state: EditorState }) {
  const { t } = useI18n();
  const [retry, setRetry] = useState(0);
  const value = state.settings?.motionBlur;
  if (!value) return <p>{t('settings.motionBlur.unsupported')}</p>;
  const { projectRevision, isReadOnly } = state.summary;
  const disabled = isReadOnly || !session.supportsCommand('composition.setMotionBlur') ||
    !!state.pendingCommands || state.syncing || !!state.refreshFailed;
  const change = async (motionBlur: MotionBlurSettings) => {
    // 每次提交整个快门，不能将旧表单中的另一个参数覆盖到新的修订上。
    const receipt = await session.command({ type: 'composition.setMotionBlur', motionBlur }, {
      guard: current => current === projectRevision && !session.state.summary.isReadOnly,
    });
    if (!receipt) setRetry(attempt => attempt + 1);
    if (receipt?.changed) toast(t('settings.motionBlur.toast', { detail: motionBlurText(motionBlur) }),
      receipt.canUndo ? undoAction(session, receipt.projectRevision) : undefined);
  };
  return (
    <>
      <Switch label={t('settings.motionBlur.enable')} checked={value.enabled} disabled={disabled}
        onChange={enabled => void change({ ...value, enabled })} />
      <p>{t('settings.motionBlur.scopeNote')}</p>
      {value.enabled && <MotionBlurFields key={retry} value={value} disabled={disabled} onChange={change} />}
    </>
  );
}
