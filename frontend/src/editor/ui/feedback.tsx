// 成功反馈（整体设计 §4.6，界面改版 §2.4）：底部提示条约 4 秒，新的顶替旧的，不排队；错误不用会自动消失的提示。
// 由根上的 <ToastHost /> 显示。

import { useEffect, useLayoutEffect, useState } from 'react';
import { ObservableValue } from '../../client';
import type { Revision } from '../../protocol';
import { useI18n } from '../i18n';
import type { EditorSession } from '../session/editor-session';
import { Button, IconButton } from './Button';
import { useObservable } from './hooks';

interface ToastMessage {
  id: number;
  message: string;
  action?: { label: string; run: () => void; receipt?: { session: EditorSession; revision: Revision } };
}

const current = new ObservableValue<ToastMessage | undefined>(undefined);
let nextId = 1;

/** 显示一条成功消息；新消息顶替旧消息，不排队。 */
export function toast(message: string, action?: ToastMessage['action']): void {
  current.set({ id: nextId++, message, ...(action ? { action } : {}) });
}

const SHOW_MS = 4000;

export function ToastHost({ page, session }: { page?: string; session?: EditorSession | null }) {
  const { t } = useI18n();
  const shown = useObservable(current);
  // 切页、关闭工程、顶栏撤销或其他修订都使旧提示失效，不让用户点已过期的恢复按钮。
  useLayoutEffect(() => {
    if (!shown) return;
    const clear = () => { if (current.get() === shown) current.set(undefined); };
    const receipt = shown.action?.receipt;
    const validate = () => {
      if (receipt && (receipt.session !== session || receipt.session.isDisposed || receipt.session.latestRevision !== receipt.revision)) clear();
    };
    validate();
    const unsubscribe = receipt?.session.state$.subscribe(validate);
    return () => { unsubscribe?.(); clear(); };
  }, [page, session, shown]);
  // 鼠标停在提示条上或焦点在里面时不计时，移开后重新计时。
  const [hovered, setHovered] = useState<number>();
  const [focused, setFocused] = useState<number>();
  const held = hovered === shown?.id || focused === shown?.id;
  useEffect(() => {
    if (!shown || held) return;
    const timer = setTimeout(() => {
      if (current.get() === shown) current.set(undefined);
    }, SHOW_MS);
    return () => clearTimeout(timer);
  }, [shown, held]);
  const dismiss = () => { if (current.get() === shown) current.set(undefined); };
  // 区域一直在：先有 aria-live 区域，后放进去的文字才会被读出。
  return (
    <div className="toast-region" role="status" aria-live="polite">
      {shown && (
        <div
          key={shown.id}
          className="toast"
          onPointerEnter={() => setHovered(shown.id)}
          onPointerLeave={() => setHovered(undefined)}
          onFocus={() => setFocused(shown.id)}
          onBlur={() => setFocused(undefined)}
        >
          <span className="toast-text">{shown.message}</span>
          {shown.action && (
            <Button
              variant="text"
              size="sm"
              onPress={() => {
                shown.action!.run();
                dismiss();
              }}
            >
              {shown.action.label}
            </Button>
          )}
          <IconButton icon="close" size="sm" label={t('ui.toast.close')} tooltip={false} onPress={dismiss} />
        </div>
      )}
    </div>
  );
}
