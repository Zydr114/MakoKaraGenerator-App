import { useState } from 'react';

const KEY = 'mako.experimental.picture';

/** 应用级偏好，与工程和界面风格无关。只有明确开启时才显示画面页。 */
export function usePicturePreference() {
  const [enabled, setEnabled] = useState(() => {
    try {
      return localStorage.getItem(KEY) === 'true';
    } catch {
      return false;
    }
  });

  function change(next: boolean) {
    setEnabled(next);
    try {
      localStorage.setItem(KEY, String(next));
    } catch {
      // 存储不可用时，本次会话仍能切换。
    }
  }
  return { enabled, change };
}
