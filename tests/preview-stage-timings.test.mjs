import { test } from 'node:test';
import assert from 'node:assert/strict';
import { editRequestTimings, isSingleWorkerReplacement, matchesPausedSeek, matchesPreviewStage, readPreviewStages } from '../scripts/preview-stage-timings.mjs';

const first = { pid: 42, streamId: 'stream', epoch: '18446744073709551611', generation: '1', operation: 'create' };
const hot = { ...first, generation: '2', operation: 'hot-replace' };
const reopen = { ...first, generation: '3', epoch: '18446744073709551612', operation: 'replace' };
const stage = value => 'PREVIEW_STAGES ' + JSON.stringify(value);
const timing = (value, values) => `worker_telemetry_untrusted pid=${value.pid} PREVIEW_RUNTIME ${value.epoch}:${value.generation} ${values.join(' ')}`;

test('hot updates only match timings for their own input generation', () => {
  const stages = readPreviewStages([
    stage(first), stage(hot), stage(reopen),
    timing(hot, [15, 14, 13, 12]), timing(first, [1, 2, 3, 4]),
    timing(first, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]),
    timing(hot, [3, 2, 1, 0, 0.02, 0.01, 6, 7, 8, 9]),
    timing({ ...reopen, pid: 44 }, [9, 9, 9, 9]),
    timing({ ...reopen, epoch: first.epoch }, [1, 1, 1, 1]),
    timing(reopen, [2, 2, 2, 2]), timing(reopen, [3, 3, 3, 3]),
  ].join('\n'));
  assert.equal(stages[0].workerMs.input, 1);
  assert.equal(stages[0].firstFrameMs.draw, 4);
  assert.equal(stages[1].workerMs.timeline, 0.02);
  assert.equal(stages[1].firstFrameMs.layout, 14);
  assert.equal(stages[2].firstFrameMs, undefined);
  assert.equal(stages.findIndex(s => matchesPreviewStage(s, {
    streamId: hot.streamId, producerEpoch: hot.epoch, inputGeneration: hot.generation,
  })), 1);
});

test('hot replacement keeps the epoch while pool recreation requires a fresh one', () => {
  assert.ok(isSingleWorkerReplacement(first, hot));
  assert.ok(isSingleWorkerReplacement(hot, reopen));
  assert.ok(!isSingleWorkerReplacement(first, { ...hot, operation: 'replace' }));
  assert.ok(!isSingleWorkerReplacement(hot, { ...reopen, operation: 'hot-replace' }));
  assert.ok(!isSingleWorkerReplacement(first, reopen));
  assert.ok(!isSingleWorkerReplacement(first, { ...hot, pid: 99 }));
});

test('paused seek only accepts the new timeline and control in the requested generation', () => {
  const stream = { streamId: 'active', producerEpoch: '10001', inputGeneration: '5' };
  const previous = { ...stream, controlSeq: 8, timelineResetId: 'a:3', timeUs: 2_000_000 };
  const frame = { ...stream, controlSeq: 9, timelineResetId: 'a:4', timeUs: 2_000_200 };
  assert.ok(matchesPausedSeek(frame, stream, previous, 2000));
  assert.ok(!matchesPausedSeek(previous, stream, previous, 2000));
  for (const stale of [{ controlSeq: 8 }, { timelineResetId: 'a:3' }, { inputGeneration: '4' },
    { producerEpoch: '10000' }, { streamId: 'retired' }, { timeUs: 2_001_000 }]) {
    assert.ok(!matchesPausedSeek({ ...frame, ...stale }, stream, previous, 2000));
  }
  assert.ok(matchesPausedSeek(frame, stream, undefined, 2000));
  assert.ok(matchesPausedSeek(frame, stream, { ...previous, producerEpoch: '9000', controlSeq: 10 }, 2000));
});

test('edit timings isolate the command and matching source request and preserve missing data', () => {
  const entry = (path, startTime, responseEnd) => ({ name: 'http://localhost/api/v1/' + path, startTime, responseEnd });
  const entries = [entry('project-sessions/p/commands', 2, 47), entry('project-sessions/p/commands', 6, 15),
    entry('gpu-preview-streams/a/source', 21, 65), entry('gpu-preview-streams/b/source', 25, 75)];
  assert.deepEqual(editRequestTimings(entries, 5, 'a'), {
    beforeCommandMs: 1, commandMs: 9, beforeRequestMs: 16, sourceRequestMs: 44,
  });
  assert.deepEqual(editRequestTimings(entries, 7, 'c'), {
    beforeCommandMs: null, commandMs: null, beforeRequestMs: null, sourceRequestMs: null,
  });
});
