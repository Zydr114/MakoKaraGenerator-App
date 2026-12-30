import { commonZhCN } from './common';
import { homeZhCN } from './home';
import { sessionZhCN } from './session';
import { settingsZhCN } from './settings';
import { shellZhCN } from './shell';
import { workspaceZhCN } from './workspace';

export const zhCN = {
  ...commonZhCN,
  ...homeZhCN,
  ...sessionZhCN,
  ...settingsZhCN,
  ...shellZhCN,
  ...workspaceZhCN,
} as const;
