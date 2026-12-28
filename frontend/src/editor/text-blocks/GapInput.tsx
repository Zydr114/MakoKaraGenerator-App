import { useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { isImeKey } from '../ui/is-editing';

interface Props {
  label: string;
  active: boolean;
  empty: boolean;
  style: CSSProperties;
  selectedText: string | undefined;
  onPick: (extend: boolean) => void;
  onInput: (text: string) => void;
  onKey: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
}

/** 块间使用原生插入光标。候选串暂留在输入框，只有确定上屏的内容才会创建块。 */
export function GapInput({ label, active, empty, style, selectedText, onPick, onInput, onKey }: Props) {
  const composing = useRef(false);
  const [draft, setDraft] = useState('');
  const commit = (input: HTMLTextAreaElement) => {
    composing.current = false;
    const text = input.value;
    setDraft('');
    if (text) onInput(text);
  };
  return <div className="it-gap" style={style} data-content={draft || (empty ? '输入文字' : '')}>
    <textarea className="it-gap-input" rows={1} tabIndex={empty ? 0 : -1} aria-label={label}
      data-current={active} data-marked={selectedText != null} value={draft} placeholder={empty ? '输入文字' : undefined}
      onFocus={() => { if (!active) onPick(false); }}
      onMouseDown={event => {
        if (event.button !== 0 || composing.current) return;
        if (event.shiftKey || selectedText != null) {
          event.preventDefault();
          onPick(event.shiftKey);
        }
      }}
      onKeyDown={event => { if (!composing.current && !isImeKey(event.nativeEvent)) onKey(event); }}
      onCompositionStart={() => { composing.current = true; }}
      onCompositionEnd={event => { if (composing.current) commit(event.currentTarget); }}
      onBlur={event => { if (composing.current) commit(event.currentTarget); }}
      onChange={event => {
        if (composing.current) setDraft(event.currentTarget.value);
        else commit(event.currentTarget);
      }}
      onCopy={event => {
        if (selectedText == null) return;
        event.preventDefault();
        event.clipboardData.setData('text/plain', selectedText);
      }}
      onCut={event => {
        if (selectedText == null) return;
        event.preventDefault();
        event.clipboardData.setData('text/plain', selectedText);
        onInput('');
      }} />
  </div>;
}
