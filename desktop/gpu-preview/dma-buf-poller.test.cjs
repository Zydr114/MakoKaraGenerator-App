'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createAdaptiveDmaBufPoller } = require('./dma-buf-poller.cjs');

test('DMA-BUF adaptive poller backs off when paused/idle and resets immediately on send()', () => {
  const scheduled = [];
  let nextId = 1;
  const timers = new Map();

  const setTimer = (fn, delay) => {
    const id = nextId++;
    timers.set(id, { fn, delay });
    scheduled.push(delay);
    return id;
  };
  const clearTimer = (id) => {
    timers.delete(id);
  };

  let idle = true;
  let hasPacket = false;
  const stream = { connection: {}, isolated: false, poll: null };

  const poller = createAdaptiveDmaBufPoller({
    stream,
    pollOnce: () => {
      const hit = hasPacket;
      hasPacket = false;
      return hit;
    },
    isIdle: () => idle,
    setTimer,
    clearTimer,
  });

  assert.deepEqual(scheduled, [2]);

  // Simulate idle ticks: 2 -> 4 -> 8 -> 16 -> 32 -> 50 -> 50
  for (let i = 0; i < 6; i++) {
    const current = timers.get(stream.poll);
    assert.ok(current);
    timers.delete(stream.poll);
    current.fn();
  }
  assert.deepEqual(scheduled, [2, 4, 8, 16, 32, 50, 50]);
  assert.equal(poller.getCurrentIntervalMs(), 50);

  // Calling reset() (as send() does) cancels the 50 ms timer and immediately reschedules at 2 ms
  poller.reset();
  assert.equal(poller.getCurrentIntervalMs(), 2);
  assert.equal(scheduled.at(-1), 2);
  assert.equal(timers.size, 1);

  // Receiving a packet keeps the interval at 2 ms
  hasPacket = true;
  const next = timers.get(stream.poll);
  timers.delete(stream.poll);
  next.fn();
  assert.equal(poller.getCurrentIntervalMs(), 2);
  assert.equal(scheduled.at(-1), 2);

  // Stopping clears the pending timer
  poller.stop();
  assert.equal(stream.poll, null);
  assert.equal(timers.size, 0);
});
