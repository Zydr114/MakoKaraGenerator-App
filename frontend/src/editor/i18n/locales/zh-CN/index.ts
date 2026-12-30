import { commonZhCN } from './common';
import { homeZhCN } from './home';
import { settingsZhCN } from './settings';
import { shellZhCN } from './shell';

export const zhCN = {
  ...commonZhCN,
  ...homeZhCN,
  ...settingsZhCN,
  ...shellZhCN,
} as const;
