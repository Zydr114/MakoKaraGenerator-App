import { EXPORT_SPEED_PRESETS } from '../../protocol';
import { SPEED_LABELS, type EncodingDraft, type encodingControls } from '../model/export-encoding';
import { Segmented } from '../ui/choices';
import { Select, TextField } from '../ui/fields';
import { Note } from '../workspace/panel';

const speedOptions = [
  { value: 'default' as const, label: '跟随质量档位' },
  ...EXPORT_SPEED_PRESETS.map(value => ({ value, label: SPEED_LABELS[value] })),
];

export function EncodingFields(props: {
  controls: NonNullable<ReturnType<typeof encodingControls>>;
  draft: EncodingDraft;
  onChange: (draft: EncodingDraft) => void;
}) {
  const { controls, draft, onChange } = props;
  const quality = draft.mode === 'quality';
  return (
    <div className="export-encoding">
      <Segmented<EncodingDraft['mode']> label="视频控制" stretch size="sm" value={draft.mode}
        options={[{ value: 'quality', label: '质量值' }, { value: 'bitrate', label: '目标码率' }]}
        onChange={mode => onChange({ ...draft, mode, videoValue: '' })} />
      <TextField label={quality ? '质量值' : '视频码率'} labelPlacement="side"
        value={draft.videoValue} onChange={videoValue => onChange({ ...draft, videoValue })}
        {...(!quality && { suffix: 'kb/s' })} placeholder={controls.video.range} error={controls.video.error} />
      {controls.showSpeed && (
        <Select<EncodingDraft['speedPreset']> label="编码速度" labelPlacement="side" value={draft.speedPreset}
          options={speedOptions} onChange={speedPreset => onChange({ ...draft, speedPreset })} />
      )}
      {controls.showAudio && (
        <TextField label="音频码率" labelPlacement="side" suffix="kb/s" placeholder={controls.audio.range}
          value={draft.audioBitrate} onChange={audioBitrate => onChange({ ...draft, audioBitrate })} error={controls.audio.error} />
      )}
      <Note>{quality && '质量值越小，画质越高。'}留空沿用质量档位，切换格式会重置专业参数。</Note>
      {controls.autoSoftware && <Note>指定速度后，自动模式将使用软件编码器。</Note>}
    </div>
  );
}
