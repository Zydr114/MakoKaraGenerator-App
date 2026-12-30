import { commonZhCN } from './common';
import { homeZhCN } from './home';
import { shellZhCN } from './shell';

export const zhCN = {
  ...commonZhCN,
  ...homeZhCN,
  ...shellZhCN,
} as const;
