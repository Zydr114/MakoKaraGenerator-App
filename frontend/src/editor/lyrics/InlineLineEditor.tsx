import { useRef, useState, type KeyboardEvent } from 'react';
import { Button } from '../ui/Button';
import { isImeKey } from '../ui/is-editing';

/** 编辑模式下双击行号或 Ctrl+Enter。只有本次打开的输入框能结束自己的编辑。 */
export function InlineLineEditor(props: {
  current: string;
  onCommit: (text: string) => Promise<boolean>;
  onClose: () => void;
}) {
  const [original, setOriginal] = useState(props.current);
  const [text, setText] = useState(original);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const inFlight = useRef(false);
  const conflict = original !== props.current && text !== props.current;
  const close = () => {
    const field = input.current;
    if (!field) return;
    if (field.parentElement?.contains(document.activeElement) || document.activeElement === document.body) {
      field.closest<HTMLElement>('.lyrics-stage-shell')?.focus({ preventScroll: true });
    }
    props.onClose();
  };

  const commit = async () => {
    if (inFlight.current || conflict) return;
    if (text === props.current) return close();
    inFlight.current = true;
    setBusy(true);
    setFailed(false);
    try {
      const applied = await props.onCommit(text);
      // 等待期间可能已换行、换轨，甚至重新打开过同一行。
      if (!input.current) return;
      if (applied) close();
      else {
        setFailed(true);
        if (document.activeElement === document.body) input.current.focus({ preventScroll: true });
      }
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (isImeKey(event.nativeEvent)) return;
    if (event.key === 'Enter' || event.key === 'Escape') {
      event.preventDefault();
      if (event.repeat || inFlight.current) return;
      if (event.key === 'Enter') void commit();
      else close();
    }
  };

  return (
    <div className="stage-inline-editor" aria-busy={busy}>
      <input ref={input} type="text" className="sie-input" value={text} readOnly={busy}
        autoFocus aria-label="修改本行歌词正文" onChange={e => { setText(e.target.value); setFailed(false); }}
        onKeyDown={onKeyDown} />
      {!busy && conflict ? (
        <Button variant="tonal" size="sm" onPress={() => {
          setOriginal(props.current);
          setFailed(false);
          input.current?.focus({ preventScroll: true });
        }}>继续编辑草稿</Button>
      ) : (
        <Button variant="filled" size="sm" isDisabled={busy} onPress={() => void commit()}>
          {busy ? '应用中…' : failed && text !== props.current ? '重试' : '应用'}
        </Button>
      )}
      <Button variant="text" size="sm" isDisabled={busy} onPress={close}>取消</Button>
      {!busy && conflict ? (
        <span className="sie-message" role="alert">本行已改为「{props.current}」。应用草稿会替换新版正文，取消可保留新版。</span>
      ) : failed && text !== props.current && (
        <span className="sie-message" role="alert">未能确认写入，草稿已保留。请核对下方提示后重试。</span>
      )}
    </div>
  );
}
