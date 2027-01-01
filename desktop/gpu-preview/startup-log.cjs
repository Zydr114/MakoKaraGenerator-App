'use strict';
const fs = require('node:fs');
const path = require('node:path');

const prefix = 'PREVIEW_DIAGNOSTIC ';
const namePattern = /^preview-\d{13}-\d+\.jsonl$/;
const codePattern = /^[A-Za-z0-9_]{1,80}$/;
const diagnosticsEnabled = value => value === '1';

// Only accept the fixed backend timing record. Never copy raw stderr or IPC payloads.
function backendReceiver(write) {
  let pending = '';
  return chunk => {
    const lines = (pending + chunk.toString()).split('\n');
    pending = lines.pop();
    if (pending.length > 1024) pending = '-';
    for (const line of lines) {
      if (!line.startsWith(prefix) || line.length > 1024) continue;
      try {
        const {id, operation, stage, pid, code, ms, totalMs} = JSON.parse(line.slice(prefix.length));
        if (!Number.isSafeInteger(id) || !Number.isFinite(ms) || !Number.isFinite(totalMs) ||
            (pid !== null && !Number.isSafeInteger(pid)) ||
            ![operation, stage, code ?? 'none'].every(s => typeof s === 'string' && codePattern.test(s))) continue;
        write('backend', {id, operation, stage, pid, code, ms, totalMs});
      } catch { /* Ignore incomplete or unrelated records. */ }
    }
  };
}

function createStartupLog(base) {
  let output;
  let bytes = 0;
  try {
    const directory = path.join(base, 'preview-logs');
    fs.mkdirSync(directory, {recursive:true, mode:0o700});
    if (!fs.lstatSync(directory).isDirectory()) return null;
    const old = fs.readdirSync(directory).filter(name => namePattern.test(name)).sort().reverse();
    for (const name of old.slice(7)) {
      try { fs.unlinkSync(path.join(directory, name)); } catch { /* Best effort. */ }
    }
    output = fs.createWriteStream(path.join(directory, `preview-${Date.now()}-${process.pid}.jsonl`), {flags:'wx', mode:0o600});
    output.on('error', () => {});
  } catch { return null; }
  const write = (event, fields) => {
    if (!output.writable || bytes >= 2 * 1024 * 1024 || output.writableNeedDrain) return;
    try {
      const line = JSON.stringify({at:new Date().toISOString(), event, ...fields}) + '\n';
      bytes += Buffer.byteLength(line);
      output.write(line);
    } catch { /* Diagnostic failures must never stop a preview. */ }
  };
  return {write, receive:backendReceiver(write), close:() => new Promise(resolve => output.end(resolve))};
}

function firstFrameWatch(write, snapshot) {
  let timer, started, receivedAt, generation;
  let attempt = 0;
  const stop = () => { clearTimeout(timer); timer = undefined; };
  const mark = (event, fields = {}) => {
    if (timer) write(event, {attempt, elapsedMs:Math.round(performance.now() - started), ...fields});
  };
  function begin(replacement) {
    stop();
    attempt++;
    generation = replacement?.inputGeneration;
    started = performance.now();
    receivedAt = undefined;
    const check = () => {
      try { mark('waiting', snapshot()); } catch { mark('snapshot-unavailable'); }
      timer = setTimeout(check, 15000);
      timer.unref();
    };
    timer = setTimeout(check, 5000);
    timer.unref();
    if (generation === undefined) mark('requested');
    else mark('input-updated', {pid:replacement.workerPid, generation});
  }
  return {
    begin, mark, stop,
    get waiting() { return !!timer; },
    received(metadata) {
      if (!timer || receivedAt !== undefined || (generation !== undefined && metadata.inputGeneration !== generation)) return;
      receivedAt = performance.now();
      const renderMs = (Number(metadata.producerReadyMonotonicNs) - Number(metadata.renderStartMonotonicNs)) / 1e6;
      mark('first-frame', {frame:Number.isSafeInteger(metadata.frameSeq) ? metadata.frameSeq : undefined, renderMs});
    },
    drawn(data) {
      if (!timer || (generation !== undefined && data.inputGeneration !== generation)) return;
      mark('drawn', {frame:Number.isSafeInteger(data.frameSeq) ? data.frameSeq : undefined, drawMs:Number.isFinite(data.drawMs) ? data.drawMs : undefined,
        firstReceiveToDrawMs:receivedAt === undefined ? undefined : performance.now() - receivedAt});
      stop();
    },
  };
}

module.exports = {createStartupLog, firstFrameWatch, backendReceiver, diagnosticsEnabled};
