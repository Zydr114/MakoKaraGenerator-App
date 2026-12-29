import type { TimelineStyle } from '../../timeline';

export const synthTimeline = {
  radius: { line: 2, token: 2, ruby: 2, band: 1, branchLine: 2, branchDetail: 1, handle: 1.5, tooltip: 3 },
  labelSize: 11.5,
  tokenSize: 11.5,
  detailSize: 10,
  weight: 600,
  waveform: {
    light: {
      trackSurface: '#faf7ed', rulerBg: '#efece3', gridSub: '#71654142',
      waveGrid: '#776c441c', waveAxis: '#746b5366',
      wavePeak: '#8a866e', waveRms: '#696549',
      wavePeakPlayed: '#12776a', waveRmsPlayed: '#005c51',
      waveVocal: '#777843', waveVocalPlayed: '#006d77',
      pitchStroke: '#237321', pitchGlow: '#f4ffe9ac',
      playhead: '#cf4009', playheadGlow: '#cf40092b',
      minimapBg: '#e2dfd5', minimapWave: '#797968',
    },
    dark: {
      trackSurface: '#09241e', rulerBg: '#0a1b18', gridSub: '#8bd5ae45',
      waveGrid: '#89e9ba1c', waveAxis: '#a4efcf66',
      wavePeak: '#568477', waveRms: '#80ae92',
      wavePeakPlayed: '#16c99d', waveRmsPlayed: '#50f4c1',
      waveVocal: '#87ab76', waveVocalPlayed: '#65e1eb',
      pitchStroke: '#bafa76', pitchGlow: '#081e17bf',
      playhead: '#ff762d', playheadGlow: '#ff762d3d',
      minimapBg: '#0b1d19', minimapWave: '#658a80',
    },
  },
} satisfies TimelineStyle;
