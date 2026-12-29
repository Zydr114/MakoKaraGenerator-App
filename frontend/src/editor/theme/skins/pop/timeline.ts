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
      lineBarFill: '#c6efff', lineBarBorder: '#44629a',
      tokenCapsuleFill: '#ffc6e8', tokenCapsuleBorder: '#a53b81',
      rubyCapsuleFill: '#ebd5ff', rubyCapsuleBorder: '#754aae',
      playheadOutline: '#281947', playhead: '#d90869', playheadGlow: 'rgba(255, 36, 134, 0.26)',
    },
    dark: {
      waveRms: '#e1caff', waveRmsPlayed: '#91edff',
      lineBarFill: '#213e6a', lineBarBorder: '#60cfff',
      tokenCapsuleFill: '#68295f', tokenCapsuleBorder: '#ff83c9',
      rubyCapsuleFill: '#48297b', rubyCapsuleBorder: '#bf97ff',
      playheadOutline: '#130f2f', playhead: '#ffe347', playheadGlow: 'rgba(255, 227, 71, 0.3)',
    },
  },
} satisfies TimelineStyle;
