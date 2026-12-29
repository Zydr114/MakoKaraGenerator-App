import { useState } from 'react';
import type { StackAlignment } from '../../protocol';
import '../theme/stack.css';

const AXIS = ['Start', 'Center', 'End'] as const;
const NAMES = ['左上角', '顶部居中', '右上角', '左侧居中', '正中', '右侧居中', '左下角', '底部居中', '右下角'];

/** 九宫格共用屏幕方向。方向键只移动焦点，按空格或回车才提交，避免经过一格就写入一条历史。 */
export function AlignmentGrid({ label, horizontal, vertical, active = true, disabled, onChange }: {
  label: string;
  horizontal: StackAlignment;
  vertical: StackAlignment;
  active?: boolean;
  disabled: boolean;
  onChange: (horizontal: StackAlignment, vertical: StackAlignment) => void;
}) {
  const [focus, setFocus] = useState<number>();
  const selected = AXIS.indexOf(vertical) * 3 + AXIS.indexOf(horizontal);
  return <div className="alignment-grid" role="group" aria-label={label}
    onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setFocus(undefined); }}>
    {NAMES.map((name, index) => {
      const x = index % 3;
      const y = Math.floor(index / 3);
      return <button key={name} type="button" title={name} aria-label={name} disabled={disabled}
        aria-pressed={active && selected === index} tabIndex={(focus ?? selected) === index ? 0 : -1}
        onFocus={() => setFocus(index)}
        onKeyDown={event => {
          if (event.key === ' ') event.stopPropagation();
          const delta = { ArrowLeft: x > 0 ? -1 : 0, ArrowRight: x < 2 ? 1 : 0,
            ArrowUp: y > 0 ? -3 : 0, ArrowDown: y < 2 ? 3 : 0 }[event.key];
          if (delta === undefined) return;
          event.preventDefault();
          event.stopPropagation();
          event.currentTarget.parentElement?.querySelectorAll('button')[index + delta]?.focus();
        }}
        onClick={() => onChange(AXIS[x]!, AXIS[y]!)} />;
    })}
  </div>;
}
