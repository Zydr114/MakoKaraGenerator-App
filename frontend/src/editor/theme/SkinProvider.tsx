import { createContext, useContext, useMemo, useSyncExternalStore, type ReactNode } from 'react';
import { DEFAULT_SKIN, skinLayout, type SkinId } from './skin';
import { themeStore } from './theme-store';
import { workspaceLayout, type LayoutPage, type SkinLayout } from './layout';

export const SkinContext = createContext<{ id: SkinId; layout: SkinLayout }>({
  id: DEFAULT_SKIN, layout: skinLayout(DEFAULT_SKIN),
});

/** 每个根只订阅一次风格。变更图标和布局时不重建内容，门户也能接收更新。 */
export function SkinProvider({ children }: { children: ReactNode }) {
  const source = themeStore().state$;
  const id = useSyncExternalStore(source.subscribe, () => source.get().skin);
  const value = useMemo(() => ({ id, layout: skinLayout(id) }), [id]);
  return <SkinContext value={value}>{children}</SkinContext>;
}

export function useSkin() {
  return useContext(SkinContext);
}

/** 页面只需要知道是否共用当前参数组，具体皮肤和断点由布局层决定。 */
export function useLinkedQuickPanel(page: LayoutPage) {
  return workspaceLayout(useSkin().layout, page).quickPanel === 'linked';
}
