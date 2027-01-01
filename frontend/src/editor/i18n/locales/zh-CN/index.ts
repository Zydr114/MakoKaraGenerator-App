import { commonZhCN } from './common';
import { homeZhCN } from './home';
import { sessionZhCN } from './session';
import { settingsZhCN } from './settings';
import { shellZhCN } from './shell';
import { uiZhCN } from './ui';
import { workspaceZhCN } from './workspace';

export const zhCN = {
  ...commonZhCN,
  ...homeZhCN,
  ...sessionZhCN,
  ...settingsZhCN,
  ...shellZhCN,
  ...uiZhCN,
  ...workspaceZhCN,
} as const;
