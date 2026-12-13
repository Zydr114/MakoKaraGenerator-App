export const tones = [
  { value: 'wood', label: '木块', hz: 630, decay: 85 },
  { value: 'tick', label: '短滴', hz: 1360, decay: 130 },
  { value: 'bell', label: '清铃', hz: 960, decay: 32 },
] as const;
export type Tone = typeof tones[number]['value'];

export class TapFeedback {
  private ctx: AudioContext | undefined;
  private samples = new Map<Tone, AudioBuffer>();
  constructor(private create = () => new AudioContext({ latencyHint:'interactive' })) {}

  prepare() {
    try {
      const ctx = this.ctx ??= this.create();
      if (ctx.state === 'suspended') void ctx.resume().catch(() => {});
      if (!this.samples.size) for (const tone of tones) {
        const buffer = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * .18), ctx.sampleRate);
        const data = buffer.getChannelData(0);
        for (let i = 0; i < data.length; i++) {
          const t = i / ctx.sampleRate;
          const phase = 2 * Math.PI * tone.hz * t;
          data[i] = .35 * Math.exp(-t * tone.decay) * (Math.sin(phase) + .3 * Math.sin(phase * 2.7));
        }
        this.samples.set(tone.value, buffer);
      }
      return ctx;
    } catch { return undefined; }
  }

  play(tone: Tone, volume: number) {
    if (volume <= 0) return;
    const ctx = this.prepare();
    if (!ctx) return;
    try {
      const source = ctx.createBufferSource();
      source.buffer = this.samples.get(tone)!;
      const gain = ctx.createGain();
      gain.gain.value = volume / 100;
      source.connect(gain);
      gain.connect(ctx.destination);
      source.start();
    } catch { /* 反馈不可用不影响打轴。 */ }
  }

  dispose() {
    void this.ctx?.close().catch(() => {});
    this.ctx = undefined;
    this.samples.clear();
  }
}
