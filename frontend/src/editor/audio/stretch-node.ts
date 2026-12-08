// Vite publishes the installed ES module verbatim. Its WASM is embedded, and the
// same module registers the processor when evaluated inside AudioWorkletGlobalScope.
import moduleUrl from 'signalsmith-stretch?url';

export interface StretchNode extends AudioWorkletNode {
  latency(): Promise<number>;
  addBuffers(channels: Float32Array[], transfer: ArrayBuffer[]): Promise<number>;
  schedule(segment: { active: boolean; output: number; input?: number; rate?: number; semitones?: number }): Promise<unknown>;
}

type StretchFactory = {
  (context: AudioContext, options: AudioWorkletNodeOptions): Promise<StretchNode>;
  moduleUrl: string;
};

export async function prepareStretch(context: AudioContext, buffer: AudioBuffer, signal: AbortSignal) {
  const { default: create } = await import(/* @vite-ignore */ moduleUrl) as { default: StretchFactory };
  signal.throwIfAborted();
  create.moduleUrl = moduleUrl;
  // Leave one unconnected input: upstream accesses inputs[0] even in buffer mode.
  const node = await create(context, {
    numberOfInputs: 1,
    numberOfOutputs: 1,
    outputChannelCount: [buffer.numberOfChannels],
    processorOptions: { skipInactiveProcessing: true },
  });
  try {
    signal.throwIfAborted();
    // Transfer private copies. The AudioBuffer remains usable for bypass and peaks.
    const channels = Array.from({ length: buffer.numberOfChannels }, (_, i) => buffer.getChannelData(i).slice());
    await node.addBuffers(channels, channels.map(channel => channel.buffer));
    const latency = await node.latency();
    signal.throwIfAborted();
    return { node, latency };
  } catch (error) {
    node.disconnect();
    node.port.close();
    throw error;
  }
}
