import { useState } from 'react';

// 新偏好独立存储。旧版实验开关的两个值都不表示用户希望显示旧工作区。
const KEY = 'mako.legacyInterface';

export function isLegacyPage(page: string): page is 'orchestration' | 'appearance' {
  return page === 'orchestration' || page === 'appearance';
}

/** 应用级偏好，与工程和界面风格无关。仅明确开启时显示独立的编排与外观页。 */
export function useLegacyInterface() {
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
