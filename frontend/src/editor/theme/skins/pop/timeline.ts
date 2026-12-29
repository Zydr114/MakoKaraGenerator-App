import type { TimelineStyle } from '../../timeline';

export const popTimeline = {
  radius: { line: 9, token: 10, ruby: 7, band: 6, branchLine: 7, branchDetail: 5, handle: 3, tooltip: 9 },
  labelSize: 12,
  tokenSize: 12,
  detailSize: 11,
  weight: 600,
  waveform: {
    light: {
      waveRms: '#6236c3', waveRmsPlayed: '#0067c8',
      playhead: '#d90869', playheadGlow: 'rgba(255, 36, 134, 0.26)',
    },
    dark: {
      waveRms: '#e1caff', waveRmsPlayed: '#91edff',
      playhead: '#ffe347', playheadGlow: 'rgba(255, 227, 71, 0.3)',
    },
  },
} satisfies TimelineStyle;
