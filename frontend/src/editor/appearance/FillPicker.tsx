import { useContext, useLayoutEffect, useState, type ReactNode } from 'react';
import { PickerFeedback } from '../ui/ColorPickerPopover';
import type { AppearanceStore, SelectionStyleState } from './appearance-store';
import { PictureActions } from './picture-actions';
import { FillPreview, useTrialFrame, type FillPath } from './fill-preview';

interface Props {
  store: AppearanceStore;
  styles: SelectionStyleState;
  path: FillPath;
}

/** 只在弹窗打开时挂载。已有外层试调独占画布，普通入口不抢占。 */
function Trial({ store, styles, path, value, initial }: Props & { value: string; initial: string }) {
  const beginFill = useContext(PictureActions)?.beginFill;
  useLayoutEffect(() => { beginFill?.(); }, [beginFill]);
  const note = useTrialFrame(store, styles, path, value, initial);
  return <span className="hint" role="status">{note || '仅比较色样。'}</span>;
}

function Feedback(props: Props & { value: string; initial: string }) {
  const context = useContext(FillPreview);
  const picture = useContext(PictureActions);
  const [occupied] = useState(!!context?.active || (!picture && !!props.store.state.trial));
  if (occupied) return <span className="hint">已有试调占用画布，仅比较色样。</span>;
  const side = props.path === 'sung.fill' ? 'sung' : 'unsung';
  if (props.styles.selection?.first[side].fill.kind !== 'solid') {
    return <span className="hint">渐变或表达式仅预览色样。</span>;
  }
  return <Trial {...props} />;
}

export function FillPicker({ children, ...props }: Props & { children: ReactNode }) {
  return <PickerFeedback value={(value, initial) => <Feedback {...props} value={value} initial={initial} />}>
    {children}
  </PickerFeedback>;
}
