'use strict';

const DEFAULT_ACTIVE_MS = 2;
const DEFAULT_MAX_IDLE_MS = 50;

/**
 * Adaptive polling scheduler for Linux DMA-BUF broker.receive sessions.
 * Keeps 2 ms latency while active (playing, outstanding leases, pending controls,
 * or recent packet/send activity), backs off progressively up to 50 ms when paused
 * and idle, and resets immediately when send() is called.
 */
function createAdaptiveDmaBufPoller({
  stream,
  pollOnce,
  isIdle,
  activeIntervalMs = DEFAULT_ACTIVE_MS,
  maxIdleIntervalMs = DEFAULT_MAX_IDLE_MS,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
}) {
  let stopped = false;
  let intervalMs = activeIntervalMs;
  let scheduledDelayMs = null;

  function clearScheduled() {
    if (stream.poll != null) {
      clearTimer(stream.poll);
      stream.poll = null;
    }
    scheduledDelayMs = null;
  }

  function schedule(delayMs) {
    if (stopped || stream.isolated || !stream.connection) return;
    clearScheduled();
    scheduledDelayMs = delayMs;
    stream.poll = setTimer(tick, delayMs);
  }

  function tick() {
    stream.poll = null;
    scheduledDelayMs = null;
    if (stopped || stream.isolated || !stream.connection) return;

    const receivedAny = pollOnce();
    if (stopped || stream.isolated || !stream.connection) return;

    if (receivedAny || !isIdle()) {
      intervalMs = activeIntervalMs;
    } else {
      intervalMs = Math.min(maxIdleIntervalMs, intervalMs * 2);
    }
    schedule(intervalMs);
  }

  function reset() {
    intervalMs = activeIntervalMs;
    if (stopped || stream.isolated || !stream.connection) return;
    if (scheduledDelayMs !== null && scheduledDelayMs > activeIntervalMs) {
      schedule(activeIntervalMs);
    }
  }

  function stop() {
    stopped = true;
    clearScheduled();
  }

  schedule(activeIntervalMs);

  return {
    reset,
    stop,
    getCurrentIntervalMs: () => intervalMs,
  };
}

module.exports = {
  DEFAULT_ACTIVE_MS,
  DEFAULT_MAX_IDLE_MS,
  createAdaptiveDmaBufPoller,
};
