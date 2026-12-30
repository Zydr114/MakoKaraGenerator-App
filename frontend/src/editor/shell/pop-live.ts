import { t } from '../i18n';

export const KANA = ['マ', 'コ', 'カ', 'ラ'] as const;
export const TAP_TIMEOUT_MS = 3000;

export function recordTap(taps: readonly number[], now: number) {
  const last = taps.at(-1);
  // 即使后台标签页延迟了清空计时器，也不把旧的点击带进新一轮。
  return last === undefined || now - last >= TAP_TIMEOUT_MS ? [now] : [...taps, now];
}

function rate(a: number, b: number, c: number) {
  const min = Math.min(a, b, c);
  const max = Math.max(a, b, c);
  if (min >= 470 && max <= 530) {
    return { title: 'HUMAN METRONOME', text: t('shell.poplive.rate.metronome'), gold: true };
  }
  if (max <= 220) return { title: 'OVERDRIVE!', text: t('shell.poplive.rate.overdrive') };
  if (min >= 1000) return { title: 'BALLAD!', text: t('shell.poplive.rate.ballad') };
  if (max - min <= 60) return { title: 'PERFECT!', text: t('shell.poplive.rate.perfect') };
  if (a > b && b > c && a >= 1.6 * c) return { title: 'ACCELERANDO!', text: t('shell.poplive.rate.accelerando') };
  if (max >= 2 * min) return { title: 'JAZZ!', text: t('shell.poplive.rate.jazz') };
  return { title: 'NICE TIMING!', text: t('shell.poplive.rate.nice') };
}

/** 留出揭幕和收尾的时间，字与字之间严格沿用点击间隔。 */
export function makeShow(taps: readonly number[]) {
  const [first, second, third, fourth] = taps;
  if (first === undefined || second === undefined || third === undefined || fourth === undefined) return null;
  const cues = taps.map(t => 420 + t - first);
  return {
    cues,
    duration: 420 + fourth - first + 650,
    rating: rate(second - first, third - second, fourth - third),
  };
}
