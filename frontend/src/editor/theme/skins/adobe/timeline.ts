import type { TimelineStyle } from '../../timeline';

export const adobeTimeline = {
  radius: { line: 1, token: 1, ruby: 1, band: 0, branchLine: 1, branchDetail: 0, handle: 1, tooltip: 2 },
  labelSize: 11,
  tokenSize: 11,
  detailSize: 10,
  weight: 500,
} satisfies TimelineStyle;
