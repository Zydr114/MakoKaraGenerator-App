type Clock = Pick<AudioContext, 'currentTime' | 'baseLatency' | 'outputLatency'> & Partial<Pick<AudioContext, 'getOutputTimestamp'>>;

export function heardTime(ctx: Clock, eventMs: number, now = performance.now()) {
  const pair = ctx.getOutputTimestamp?.();
  if (pair?.performanceTime && pair.contextTime !== undefined) {
    return Math.min(ctx.currentTime, pair.contextTime + (eventMs - pair.performanceTime) / 1000);
  }
  return ctx.currentTime - (ctx.baseLatency || 0) - (ctx.outputLatency || 0) - Math.max(0, now - eventMs) / 1000;
}

export const period = 500;
export function recordSample(samples: Map<number, number>, ms: number) {
  const beat = Math.round(ms / period);
  const delta = ms - beat * period;
  if (beat >= 4 && beat < 20 && Math.abs(delta) <= 200 && !samples.has(beat)) samples.set(beat, delta);
}

function median(values: number[]) {
  values.sort((a,b) => a-b);
  return (values[Math.floor(values.length / 2)]! + values[Math.floor((values.length - 1) / 2)]!) / 2;
}

export function estimateOffset(samples: Map<number, number>) {
  const all = [...samples.values()];
  if (all.length < 8) return;
  const mid = median(all);
  const mad = median(all.map(v => Math.abs(v-mid)));
  const valid = all.filter(v => Math.abs(v-mid) <= Math.max(20, 3.5 * mad));
  if (valid.length < 8) return;
  return { offset: Math.round(median(valid)), spread: Math.round(mad), count: valid.length };
}
