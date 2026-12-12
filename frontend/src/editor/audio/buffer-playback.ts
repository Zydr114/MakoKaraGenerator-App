import type { StretchNode } from './stretch-node';

interface Segment {
  output: number;
  input: number;
  rate: number;
}

const FADE = 0.008;

function fade(param: AudioParam, value: number, when: number): void {
  // A ramp ending at when + FADE can start at the previous event, seconds
  // before the handoff. A target has an explicit start and inherits the live gain.
  param.cancelScheduledValues(when);
  param.setTargetAtTime(value, when, FADE / 6);
  param.setValueAtTime(value, when + FADE);
}

/** All times are seconds. Both renderers and the editor use the same output-time segments. */
import { heardTime } from './tap-clock';

export class BufferPlayback {
  private segments: Segment[] = [];
  private position = 0;
  private lastHeard = 0;
  private nextTimestampMs = 0;
  private deviceTimeOffset: number | undefined;
  private rate = 1;
  private preserve = true;
  private source?: AudioBufferSourceNode | undefined;
  private readonly dry: GainNode;
  private readonly wet: GainNode;
  private wetConnected = false;
  private disconnectTimer?: ReturnType<typeof setTimeout> | undefined;
  private endTimer?: ReturnType<typeof setTimeout> | undefined;
  private readonly sources = new Set<AudioBufferSourceNode>();

  constructor(private readonly context: AudioContext, private readonly buffer: AudioBuffer,
    private readonly stretch: StretchNode, private readonly latency: number, private readonly ended: () => void) {
    this.dry = context.createGain();
    this.wet = context.createGain();
    for (const gain of [this.dry, this.wet]) {
      gain.gain.value = 0;
      gain.connect(context.destination);
    }
  }

  get playing(): boolean { return this.source !== undefined; }
  get duration(): number { return this.buffer.duration; }
  resume(): Promise<void> { return this.context.resume(); }

  private segmentAt(output: number): Segment | undefined {
    for (let i = this.segments.length - 1; i >= 0; --i) {
      const segment = this.segments[i]!;
      if (output >= segment.output) return segment;
    }
    return undefined;
  }

  private at(output: number): number {
    const segment = this.segmentAt(output);
    return segment ? Math.min(this.duration, segment.input + (output - segment.output) * segment.rate) : this.position;
  }

  get audibleRate(): number {
    return this.playing ? this.segmentAt(this.outputTime())?.rate ?? 0 : 0;
  }

  private outputTime(): number {
    if (this.context.state === 'running') {
      const now = performance.now();
      // Several editor surfaces sample the clock every frame. Cache the device
      // timestamp pair and interpolate without allocating a new pair on each read.
      if (now >= this.nextTimestampMs) {
        const stamp = this.context.getOutputTimestamp?.();
        this.deviceTimeOffset = stamp?.performanceTime && stamp.contextTime !== undefined
          ? stamp.contextTime - stamp.performanceTime / 1000 : undefined;
        this.nextTimestampMs = now + 50;
      }
      if (this.deviceTimeOffset !== undefined) return Math.min(this.context.currentTime, now / 1000 + this.deviceTimeOffset);
    }
    return this.context.currentTime - (this.context.baseLatency || 0) - (this.context.outputLatency || 0);
  }

  currentTime(): number {
    if (!this.playing) return this.position;
    // Device timestamp estimates can fluctuate between render quanta.
    this.lastHeard = Math.max(this.lastHeard, this.at(this.outputTime()));
    return this.lastHeard;
  }

  atKey(eventMs: number): number {
    return this.playing ? this.at(heardTime(this.context, eventMs)) : this.position;
  }

  play(): void {
    if (this.playing) return;
    if (this.position >= this.duration) this.position = 0;
    this.startSource();
  }

  private startSource(): void {
    const source = this.context.createBufferSource();
    source.buffer = this.buffer;
    source.connect(this.dry);
    this.sources.add(source);
    source.onended = () => {
      source.disconnect();
      this.sources.delete(source);
      if (source === this.source) this.finishWhenHeard();
    };
    this.source = source;
    this.lastHeard = this.position;
    this.nextTimestampMs = 0;
    const when = this.context.currentTime + (this.stretching ? this.latency : FADE);
    this.schedule(when, this.position);
    source.start(when, this.position);
  }

  private finishWhenHeard(): void {
    const remaining = this.duration - this.currentTime();
    if (remaining > 0) {
      this.endTimer = setTimeout(() => this.finishWhenHeard(), Math.max(10, remaining * 1000 / this.rate));
      return;
    }
    this.pause();
    this.ended();
  }

  private get stretching(): boolean { return this.preserve && this.rate !== 1; }

  configure(rate: number, preserve: boolean): void {
    if (this.rate === rate && this.preserve === preserve) return;
    this.rate = rate;
    this.preserve = preserve;
    if (!this.source) return;
    const now = this.context.currentTime;
    const last = this.segments.at(-1)!;
    // Coalesce rapid key repeats at the outstanding handoff. Keep the old
    // mapping until the DAC reaches it, including already-rendered audio.
    const when = last.output > now ? last.output : now + (this.stretching ? this.latency : FADE);
    const input = this.at(when);
    const heard = this.outputTime();
    while (this.segments.length > 1 && this.segments[1]!.output <= heard) this.segments.shift();
    if (this.segments.at(-1)?.output === when) this.segments.pop();
    this.schedule(when, input);
  }

  private schedule(output: number, input: number): void {
    this.segments.push({ output, input, rate: this.rate });
    this.source!.playbackRate.setValueAtTime(this.rate, output);
    clearTimeout(this.disconnectTimer);
    if (this.stretching) {
      if (!this.wetConnected) this.stretch.connect(this.wet);
      this.wetConnected = true;
      // In buffered mode upstream reads ahead by BOTH FFT latencies. 'output'
      // already denotes compensated output time; inputTime reports that read-ahead.
      void this.stretch.schedule({ active: true, output, input, rate: this.rate, semitones: 0 });
    } else {
      this.disconnectAfterFade(output);
    }
    fade(this.dry.gain, this.stretching ? 0 : 1, output);
    fade(this.wet.gain, this.stretching ? 1 : 0, output);
  }

  private disconnectAfterFade(output: number): void {
    if (!this.wetConnected) return;
    this.disconnectTimer = setTimeout(() => {
      this.stretch.disconnect();
      this.wetConnected = false;
      void this.stretch.schedule({ active: false, output: this.context.currentTime });
    }, Math.max(0, output + FADE - this.context.currentTime) * 1000);
  }

  pause(): void {
    if (!this.source) return;
    this.position = this.currentTime();
    const now = this.context.currentTime;
    clearTimeout(this.endTimer);
    clearTimeout(this.disconnectTimer);
    fade(this.dry.gain, 0, now);
    fade(this.wet.gain, 0, now);
    this.disconnectAfterFade(now);
    this.source.stop(now + FADE);
    this.source = undefined;
    this.segments = [];
  }

  seek(seconds: number): void {
    const wasPlaying = this.playing;
    this.pause();
    this.position = Math.min(this.duration, Math.max(0, seconds));
    if (wasPlaying) this.startSource();
  }

  dispose(): void {
    clearTimeout(this.endTimer);
    clearTimeout(this.disconnectTimer);
    this.source = undefined;
    for (const source of this.sources) {
      source.onended = null;
      source.stop();
      source.disconnect();
    }
    this.sources.clear();
    this.stretch.disconnect();
    this.stretch.onprocessorerror = null;
    this.stretch.port.close();
    this.dry.disconnect();
    this.wet.disconnect();
  }
}
