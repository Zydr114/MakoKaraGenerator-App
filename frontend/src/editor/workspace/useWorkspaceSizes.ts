import { useLayoutEffect, useRef, useState } from 'react';
import type { LayoutPage, SkinLayout, WorkspaceLayout } from '../theme/layout';
import type { SkinId } from '../theme/skin';
import {
  clampTimeline, layoutKey, parseLayout, parseTimelineHeight, TIMELINE_HEIGHT_KEY, timelineSize,
  type LayoutSizes,
} from './layout-prefs';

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

// 存储禁用时也让本次运行的各页共享高度。正常路径直接以本机记录为准。
let memoryHeight: number | undefined;

function readHeight(skin: SkinId) {
  try {
    const saved = localStorage.getItem(TIMELINE_HEIGHT_KEY);
    const legacy = saved === null
      ? localStorage.getItem(layoutKey('lyrics', skin)) ?? localStorage.getItem('mako.layout.lyrics')
      : null;
    return parseTimelineHeight(saved, legacy);
  } catch {
    return memoryHeight;
  }
}

export function useTimelineSize(skin: SkinId, page: LayoutPage, windowHeight: number, quickEdit = false,
  preset?: SkinLayout['timelineHeight']) {
  const [height, setHeight] = useState(() => readHeight(skin));
  const latest = useRef(height);
  const commit = () => {
    try {
      localStorage.setItem(TIMELINE_HEIGHT_KEY, JSON.stringify(latest.current ?? null));
    } catch {
      memoryHeight = latest.current;
    }
  };
  // 首次打开工作区就确定迁移来源，切换风格、修改侧栏或双击复位都不会再回读旧键。
  useLayoutEffect(() => {
    if (page === 'library') return;
    try {
      if (localStorage.getItem(TIMELINE_HEIGHT_KEY) === null) commit();
    } catch {
      // 存储禁用时没有需要迁移的记录。
    }
  }, [page]);
  const { value, max } = timelineSize(windowHeight, height, quickEdit, preset);
  const update = (px?: number) => {
    latest.current = px === undefined ? undefined : Math.min(clampTimeline(px), max);
    setHeight(latest.current);
  };
  return { value, max, update, commit };
}
