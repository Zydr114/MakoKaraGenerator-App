// Hot input updates deliberately keep the producer epoch. Never use a PID + epoch
// match on its own or stale factory/first-frame timings will leak into later edits.
const factoryFields = ['input', 'factory', 'compile', 'resources', 'timeline', 'subscriptions', 'load', 'indexes', 'declare', 'particles'];
const firstFrameFields = ['prepare', 'layout', 'evaluate', 'draw'];

export function readPreviewStages(log) {
  const stages = [...log.matchAll(/PREVIEW_STAGES (\{.*\})/g)].map(match => JSON.parse(match[1]));
  const records = new Map();
  for (const match of log.matchAll(/worker_telemetry_untrusted pid=(\d+) PREVIEW_RUNTIME (\d+):(\d+) ([\d. ]+)/g)) {
    const [, pid, epoch, generation, values] = match;
    const timings = values.trim().split(' ').map(Number);
    if (!timings.every(Number.isFinite)) continue;
    const key = `${pid}:${epoch}:${generation}:${timings.length}`;
    // Duplicate or ambiguous reports leave this field unpopulated.
    records.set(key, records.has(key) ? null : timings);
  }
  for (const stage of stages) {
    for (const [name, fields] of [['workerMs', factoryFields], ['firstFrameMs', firstFrameFields]]) {
      const timings = records.get(`${stage.pid}:${stage.epoch}:${stage.generation}:${fields.length}`);
      if (timings) stage[name] = Object.fromEntries(fields.map((key, i) => [key, timings[i]]));
    }
  }
  return stages;
}

export function matchesPreviewStage(stage, state) {
  return stage.streamId === state.streamId && stage.epoch === state.producerEpoch &&
    stage.generation === state.inputGeneration;
}

export function isSingleWorkerReplacement(prior, next) {
  return !!prior && !!next && next.pid === prior.pid && next.streamId === prior.streamId &&
    BigInt(next.generation) === BigInt(prior.generation) + 1n &&
    (next.operation === 'hot-replace' ? next.epoch === prior.epoch : next.operation === 'replace' && next.epoch !== prior.epoch);
}
