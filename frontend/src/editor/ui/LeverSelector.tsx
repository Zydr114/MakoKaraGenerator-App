import { useId } from 'react';
import '../theme/lever-selector.css';

/** 联锁选择器。单选组原生处理方向键、焦点和互斥，工作区不接收这些按键。 */
export function LeverSelector({ label, options, value, onChange }: {
  label: string;
  options: readonly { id: string; label: string }[];
  value: string;
  onChange: (id: string) => void;
}) {
  const group = useId();
  return (
    <div className="lever-selector" role="radiogroup" aria-labelledby={group} onKeyDown={event => {
      if (event.key === ' ' || event.key.startsWith('Arrow')) event.stopPropagation();
    }}>
      <span className="lever-legend" id={group}>{label}</span>
      <div className="lever-options">
        {options.map(option => (
          <label className="lever-option" key={option.id}>
            <input type="radio" name={group} value={option.id} checked={value === option.id}
              onChange={() => onChange(option.id)} />
            <span className="lever-light" aria-hidden />
            <span className="lever-base" aria-hidden><i className="lever-arm" /></span>
            <span>{option.label}</span>
          </label>
        ))}
      </div>
    </div>
  );
}
