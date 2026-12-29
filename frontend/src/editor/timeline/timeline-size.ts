import { createContext } from 'react';

/** 各工作区共享的画布总高度（像素）。包括总览、时间尺、波形与参考轨，不含工具栏。 */
export const TimelineHeight = createContext<number | undefined>(undefined);
