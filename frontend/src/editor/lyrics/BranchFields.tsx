import type { LyricBranchSummary, LyricBranchTimingMode, NewLyricBranch } from '../../protocol';
import { TIMING_MODE_TEXT, timingModeOptions } from '../model/branches';
import { Segmented } from '../ui/choices';
import { Select, TextField } from '../ui/fields';
import { BRANCH_PRESETS, defaultBranchDraft, type BranchDraft, type BranchPreset } from './branch-presets';
import '../theme/branch-dialog.css';

const presets = (Object.keys(BRANCH_PRESETS) as BranchPreset[]).map(value => ({ value, label: BRANCH_PRESETS[value].label }));
export const timingText = { ...TIMING_MODE_TEXT, independent: '独立计时' };
export const animationText = (effect: string) =>
  effect === 'Karaoke' ? '逐字扫色' : effect === 'Static' ? '整行静态' : effect === 'FollowPrimary' ? '跟随主歌词' : effect;

export function BranchHint({ timing, effect, annotation }: {
  timing: LyricBranchTimingMode;
  effect: string | undefined;
  annotation: boolean;
}) {
  return <p className="branch-hint" aria-live="polite">
    {annotation && '读音对照单独占一轨。只需行内注音时，可在快编里直接标注。'}
    {timing === 'none' ? '不计时的分支不会显示，缺少行时间仍可能影响导出。' : <>
      {timing === 'independent'
        ? '每行单独打轴，可与主歌词重叠。'
        : '关联后跟随主歌词的显示区间，不复制逐字拍点。未关联的行用自己的时间。'}
      {effect === 'Karaoke' && '逐字扫色需要本分支的拍点。'}
      {effect === 'Static' && '整行静态显示，保留已有时间。'}
    </>}
  </p>;
}

export function TimingField(props: {
  primary?: boolean;
  mode: LyricBranchTimingMode;
  disabled: boolean;
  onChange: (mode: LyricBranchTimingMode) => void;
}) {
  return <Select label="时间策略" value={props.mode} disabled={props.disabled} onChange={props.onChange}
    options={timingModeOptions(!!props.primary, props.mode).map(value => ({ value, label: timingText[value] }))} />;
}

/** 空白、文件、粘贴共用。换预设保留手填名称、文件名和语言。 */
export function BranchFields(props: {
  draft: BranchDraft;
  branches: readonly LyricBranchSummary[];
  onChange: (draft: BranchDraft) => void;
  disabled: boolean;
  compact?: boolean;
  legacyTranslation?: boolean;
  onEnter?: () => void;
}) {
  const { draft, branches, onChange, disabled } = props;
  const choosePreset = (preset: BranchPreset) => {
    const next = defaultBranchDraft(preset, branches);
    const recommended = defaultBranchDraft(draft.preset, branches).name;
    onChange({ ...next, language: draft.language, name: draft.name === recommended ? next.name : draft.name });
  };
  const animationOptions: NewLyricBranch['animationPolicy'][] = ['Karaoke', 'Static'];
  const duplicate = branches.some(b => b.name === draft.name.trim());
  return <>
    {!props.legacyTranslation && (props.compact
      ? <Select label="分支用途" value={draft.preset} options={presets} onChange={choosePreset} disabled={disabled} />
      : <Segmented label="分支用途" value={draft.preset} options={presets} onChange={choosePreset} stretch disabled={disabled} />)}
    <div className="g2">
      <TextField label="分支名称" value={draft.name} error={!draft.name.trim() ? '名称不能为空' : undefined}
        onChange={name => onChange({ ...draft, name })} disabled={disabled} autoFocus={!props.compact}
        {...(props.onEnter && { onEnter: props.onEnter })} {...(duplicate && { helper: '已有同名分支，会另建一轨。' })} />
      <TextField label="语言（选填）" value={draft.language} placeholder="ja、zh-Hans、en"
        onChange={language => onChange({ ...draft, language })} disabled={disabled} {...(props.onEnter && { onEnter: props.onEnter })} />
    </div>
    {props.legacyTranslation ? <p className="branch-hint">当前后端只支持新建跟随主歌词的翻译分支。</p> : <>
      <div className="g2">
        <TimingField mode={draft.timingMode} disabled={disabled} onChange={timingMode => onChange({ ...draft, timingMode })} />
        <Select label="显示效果" value={draft.animationPolicy} disabled={disabled}
          options={animationOptions.map(value => ({ value, label: animationText(value) }))}
          onChange={animationPolicy => onChange({ ...draft, animationPolicy })} />
      </div>
      <BranchHint timing={draft.timingMode} effect={draft.animationPolicy} annotation={draft.preset === 'annotation'} />
    </>}
  </>;
}
