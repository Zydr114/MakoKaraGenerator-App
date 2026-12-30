import { commonZhCN } from './common';
import { homeZhCN } from './home';
import { settingsZhCN } from './settings';
import { shellZhCN } from './shell';
import { workspaceZhCN } from './workspace';

export const zhCN = {
  ...commonZhCN,
  ...homeZhCN,
  ...settingsZhCN,
  ...shellZhCN,
  ...workspaceZhCN,
} as const;
