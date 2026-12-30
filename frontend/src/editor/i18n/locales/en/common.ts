import type { commonZhCN } from '../zh-CN/common';

export const commonEn: Record<keyof typeof commonZhCN, string> = {
  'common.expression': 'Expr',
  'common.listSeparator': ', ',
  'common.deletedBranch': 'Deleted source',
  'common.recovery.today': 'Today {time}',
  'common.recovery.yesterday': 'Yesterday {time}',
  'common.recovery.monthDay': '{month}/{day} {time}',
  'common.recovery.yearMonthDay': '{year}/{month}/{day} {time}',
  'common.recovery.hasOriginalPath': 'Original save path remembered',
  'common.recovery.noOriginalPath': 'No save path yet',
};
