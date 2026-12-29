import { createContext, useContext } from 'react';
import type { AppearanceTarget } from '../model/appearance-targets';
import type { AppearanceStore } from './appearance-store';

/** 画面页的属性来源、效果来源和颜色控件也必须经过共享选区与共享画布。 */
export const PictureActions = createContext<{
  onTargets: (targets: readonly AppearanceTarget[]) => void;
  beginFill: () => void;
} | undefined>(undefined);

export function useAppearancePick(store: AppearanceStore) {
  const picture = useContext(PictureActions);
  return (target: AppearanceTarget) => {
    if (picture) picture.onTargets([target]);
    else store.setTargets([target]);
  };
}
