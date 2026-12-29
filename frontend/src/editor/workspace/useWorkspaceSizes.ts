import { useRef, useState } from 'react';
import type { LayoutPage, WorkspaceLayout } from '../theme/layout';
import type { SkinId } from '../theme/skin';
import { layoutKey, parseLayout, type LayoutSizes } from './layout-prefs';

/** 首次读取沿用旧的按页偏好。之后只写当前风格，不污染其他风格的默认值。 */
function readSizes(key: string, page: LayoutPage, layout: WorkspaceLayout) {
  let raw = null;
  try {
    raw = localStorage.getItem(key) ?? localStorage.getItem(`mako.layout.${page}`);
  } catch {
    // 浏览器禁用存储时仍可使用分隔条。
  }
  return parseLayout(raw, page, layout);
}

export function useWorkspaceSizes(skin: SkinId, page: LayoutPage, layout: WorkspaceLayout) {
  const key = layoutKey(page, skin);
  const [record, setRecord] = useState(() => ({ key, sizes: readSizes(key, page, layout) }));
  // 切换风格不卸载工作区，避免丢失输入草稿、选区和预览。
  if (record.key !== key) setRecord({ key, sizes: readSizes(key, page, layout) });
  const latest = useRef(record.sizes);
  latest.current = record.sizes;
  const resize = (patch: Partial<LayoutSizes>) => {
    latest.current = { ...latest.current, ...patch };
    setRecord({ key, sizes: latest.current });
  };
  const commit = () => {
    try {
      localStorage.setItem(key, JSON.stringify(latest.current));
    } catch {
      // 存储不可用时只保留当前界面的修改。
    }
  };
  return { sizes: record.sizes, latest, resize, commit };
}
