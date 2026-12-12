'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {createStartupLog, firstFrameWatch, backendReceiver, diagnosticsEnabled} = require('./startup-log.cjs');

test('preview diagnostic logging is opt-in', () => {
  assert.equal(diagnosticsEnabled(undefined), false);
  assert.equal(diagnosticsEnabled('0'), false);
  assert.equal(diagnosticsEnabled('true'), false);
  assert.equal(diagnosticsEnabled('1'), true);
});

test('backend records survive arbitrary stderr chunk boundaries without copying raw diagnostics', () => {
  const records = [];
  const accept = backendReceiver((event, fields) => records.push({event, ...fields}));
  const progress = {id:2, operation:'measurement', stage:'failed', pid:null,
    code:'SceneMeasurementDeadlineExceeded', ms:19900, totalMs:20002};
  const line = data => `PREVIEW_DIAGNOSTIC ${JSON.stringify(data)}\r\n`;
  const input = 'private path\nPREVIEW_DIAGNOSTIC {\n' + line({...progress, code:'/tmp/private'}) +
    line({...progress, message:'private'}) + 'x'.repeat(3000) + '\n' + line(progress);
  for (let n=0; n<input.length; n+=7) accept(Buffer.from(input.slice(n,n+7)));
  assert.deepEqual(records, Array(2).fill({event:'backend', ...progress}));
});

test('a long wait samples progress until draw, restart or detach, never every frame', t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const entries = [];
  const watch = firstFrameWatch((event, data) => entries.push({event, ...data}), () => ({attached:true}));
  watch.begin();
  t.mock.timers.tick(4999);
  assert.equal(entries.length, 1);
  t.mock.timers.tick(1);
  t.mock.timers.tick(15000);
  for (let frameSeq=1; frameSeq<=2; frameSeq++) {
    watch.received({frameSeq, producerReadyMonotonicNs:'7000000', renderStartMonotonicNs:'4000000'});
  }
  watch.drawn({frameSeq:2, drawMs:5});
  watch.drawn({frameSeq:3, drawMs:4});
  t.mock.timers.tick(60000);
  assert.deepEqual(entries.map(x=>x.event), ['requested','waiting','waiting','first-frame','drawn']);
  assert.equal(entries[3].renderMs,3);
  assert.equal(entries[4].drawMs,5);
  watch.begin();
  watch.begin();
  watch.stop();
  t.mock.timers.tick(60000);
  assert.equal(entries.length,7);
});

test('only owned log names rotate, and an unavailable directory disables logging', async t => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-preview-log-'));
  t.after(() => fs.rmSync(base, {recursive:true, force:true}));
  const directory = path.join(base, 'preview-logs');
  fs.mkdirSync(directory);
  for(let n=0;n<9;n++) fs.writeFileSync(path.join(directory, `preview-100000000000${n}-1.jsonl`), '');
  const unrelated = path.join(directory,'other.jsonl');
  fs.writeFileSync(unrelated,'unrelated');
  assert.equal(createStartupLog(unrelated),null);
  const log = createStartupLog(base);
  log.write('launch',{platform:'win32'});
  await log.close();
  const names = fs.readdirSync(directory).filter(name=>name.startsWith('preview-')).sort();
  assert.equal(names.length,8);
  assert.equal(names[0],'preview-1000000000002-1.jsonl');
  assert.equal(fs.readFileSync(unrelated,'utf8'),'unrelated');
  assert.equal(JSON.parse(fs.readFileSync(path.join(directory,names.at(-1)),'utf8')).platform,'win32');
});
