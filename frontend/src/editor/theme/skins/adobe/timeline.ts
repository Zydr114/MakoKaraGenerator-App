import type { TimelineStyle } from '../../timeline';

// 波形与字幕轨独立于用户强调色。频谱和叠加模式继续使用公共高对比画笔。
export const adobeTimeline = {
  radius: { line: 0, token: 0, ruby: 0, band: 0, branchLine: 0, branchDetail: 0, handle: 1, tooltip: 2 },
  fontScale: 1.1,
  labelSize: 12,
  tokenSize: 12,
  detailSize: 11,
  weight: 500,
  waveform: {
    dark: {
      trackSurface: '#191c1f', rulerBg: '#252525', gridSub: '#ffffff14',
      waveAxis: '#68c5a65c', wavePeak: '#16835e', waveRms: '#28b581',
      wavePeakPlayed: '#25a677', waveRmsPlayed: '#5ed6ac',
      waveVocal: '#4fc8be', waveVocalPlayed: '#86e6ce',
      lineBarFill: '#12243c', lineBarBorder: '#406793',
      tokenCapsuleFill: '#0e1b32', tokenCapsuleBorder: '#425b79',
      rubyCapsuleFill: '#243551', rubyCapsuleBorder: '#557295',
      playheadOutline: '#102339',
      minimapBg: '#202427', minimapWave: '#389778',
    },
    light: {
      trackSurface: '#f1f4f6', rulerBg: '#e4e8ec', gridSub: '#183b5319',
      waveAxis: '#1c6c594d', wavePeak: '#469c81', waveRms: '#237c61',
      wavePeakPlayed: '#12825e', waveRmsPlayed: '#00563e',
      waveVocal: '#247776', waveVocalPlayed: '#035960',
      lineBarFill: '#d8e6f4', lineBarBorder: '#7496b9',
      tokenCapsuleFill: '#c9dcf0', tokenCapsuleBorder: '#6c8aac',
      rubyCapsuleFill: '#dfebf7', rubyCapsuleBorder: '#7496b9',
      playheadOutline: '#f5f9ff',
      minimapBg: '#e4e8ec', minimapWave: '#35816b',
    },
  },
} satisfies TimelineStyle;
