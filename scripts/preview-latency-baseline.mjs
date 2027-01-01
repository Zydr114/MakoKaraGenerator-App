// Isolated production desktop preview latency probe. See docs/preview-latency-baseline.md.
import { spawn, execFileSync } from 'node:child_process';
import { copyFile, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { arch, platform, release } from 'node:os';
import { parseArgs } from 'node:util';
import { createServer } from 'node:net';
import { connectPage, createProject } from './gpu-preview-p3.mjs';
import { stopLauncherGracefully } from './process-identity.mjs';
import { verifyDesktopDeployment } from './desktop-build.mjs';
import { editRequestTimings, isSingleWorkerReplacement, matchesPausedSeek, matchesPreviewStage, readPreviewStages } from './preview-stage-timings.mjs';
import { shell, ui } from '../frontend/scripts/ui-query.mjs';

const root = resolve(import.meta.dirname, '..');
const { values } = parseArgs({ options: {
  rounds: { type: 'string', default: '3' }, port: { type: 'string', default: '5197' },
  'cdp-port': { type: 'string', default: '9257' }, project: { type: 'string' }, 'verify-canvas': { type: 'boolean', default: false },
  'play-seconds': { type: 'string', default: '0' },
  stages: { type: 'boolean', default: false },
  'full-input': { type: 'boolean', default: false },
  'verify-single-worker': { type: 'boolean', default: false },
  seeks: { type: 'boolean', default: false },
  'seeks-during-replace': { type: 'boolean', default: false },
  stress: { type: 'boolean', default: false },
} });
if (values['seeks-during-replace']) values.seeks = true;
if (values.seeks && !values.project) throw new Error('--seeks requires a full-length --project');
if (values.stress) values['verify-single-worker'] = true;
if (values['verify-single-worker']) values.stages = true;
const rounds = Number(values.rounds);
const limit = values.stress ? 500 : 50;
if (!Number.isInteger(rounds) || rounds < 1 || rounds > limit) throw new Error(`rounds must be 1..${limit}`);
const playSeconds = Number(values['play-seconds']);
if (!Number.isFinite(playSeconds) || playSeconds < 0 || playSeconds > 180) throw new Error('play-seconds must be 0..180');
for (const port of [values.port, values['cdp-port']]) {
  if (!/^\d+$/.test(port) || Number(port) < 1024 || Number(port) > 65535) throw new Error('Invalid port');
}
const stamp = new Date().toISOString().replaceAll(/[^0-9TZ]/g, '').toLowerCase();
const session = `latency-${stamp}-${process.pid}`;
const out = join(root, '.local', 'preview-latency', session);
await mkdir(out, { recursive: true, mode: 0o700 });
const result = { schemaVersion: 1, startedAt: new Date().toISOString(), session, rounds, options: values,
  gitHead: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
  gitStatus: execFileSync('git', ['status', '--short'], { cwd: root, encoding: 'utf8' }).trim(),
  environment: { platform: platform(), arch: arch(), kernel: release(), node: process.version,
    transport: process.env.MAKO_PREVIEW_TRANSPORT ?? 'default', display: process.env.XDG_SESSION_TYPE ?? 'unknown' }, samples: [] };
let launcher, cdp, log = '';
try {
  if (values.port === values['cdp-port']) throw new Error('Application and CDP ports must differ');
  for (const port of [values.port, values['cdp-port']]) {
    await new Promise((done, reject) => {
      const server = createServer();
      server.once('error', reject);
      server.listen(Number(port), '127.0.0.1', () => server.close(done));
    });
  }
  const deployment = JSON.parse(await readFile(join(root, '.local/backend-current.json'), 'utf8'));
  await verifyDesktopDeployment(root, deployment.dist);
  const hash = async path => createHash('sha256').update(await readFile(path)).digest('hex');
  result.deployment = { ...deployment, verified: true,
    frontendIndexSha256: await hash(join(root, 'frontend/dist/index.html')) };
  let fixture, projectCopy;
  if (values.project) {
    const source = resolve(values.project);
    projectCopy = join(out, 'project.mkgproj');
    await copyFile(source, projectCopy);
    const sourceSha256 = await hash(source), copySha256 = await hash(projectCopy);
    if (sourceSha256 !== copySha256) throw new Error('Project copy differs from source');
    result.project = { source, sourceSha256, copy: projectCopy, copySha256 };
  } else {
    const rate = 16000, count = rate * 6, header = Buffer.alloc(44), body = Buffer.alloc(count * 2);
    header.write('RIFF'); header.writeUInt32LE(36 + body.length, 4); header.write('WAVEfmt ', 8);
    header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22);
    header.writeUInt32LE(rate, 24); header.writeUInt32LE(rate * 2, 28); header.writeUInt16LE(2, 32);
    header.writeUInt16LE(16, 34); header.write('data', 36); header.writeUInt32LE(body.length, 40);
    for (let i = 0; i < count; i++) body.writeInt16LE(Math.round(Math.sin(2 * Math.PI * 440 * i / rate) * 8000), i * 2);
    const audio = join(out, 'tone.wav'), lyrics = join(out, 'lyrics.lrc');
    await writeFile(audio, Buffer.concat([header, body]));
    await writeFile(lyrics, '[00:00.00]预览基线\n[00:02.00]第二行歌词\n[00:04.00]第三行歌词\n');
    fixture = { audio, lyrics };
  }
  launcher = spawn(process.execPath, [join(root, 'scripts/app.mjs'), 'desktop', '--session-name', session,
    '--port', values.port, '--cdp-port', values['cdp-port']],
  { cwd: root, env: { ...process.env, MAKO_PREVIEW_STAGES: values.stages ? '1' : '0',
    MAKO_PREVIEW_FULL_INPUT: values['full-input'] ? '1' : '0', MAKO_APP_SHUTDOWN_STDIN: '1' }, stdio: ['pipe', 'pipe', 'pipe'] });
  for (const stream of [launcher.stdout, launcher.stderr]) stream.on('data', chunk => { log += chunk; });
  launcher.on('error', error => { log += String(error); });
  const connection = await connectPage(Number(values['cdp-port']));
  cdp = connection.cdp;
  const page = connection.page;
  await page.waitFor(shell.connected, 'Server connection', 120000);
  await page.eval(`(() => {
    window.__latencyEvents = [];
    window.makoDesktopPreview.onPreviewState(event => {
      if (event.type === 'drawn') {
        window.__latencyEvents.push({ event, time: performance.now() });
        if (window.__latencyEvents.length > 4096) window.__latencyEvents.shift();
      }
    });
  })()`);
  if (projectCopy) {
    await page.waitFor('!!document.querySelector(".home")', 'Project home', 120000);
    await page.eval(`(() => { const input = document.createElement('input'); input.type = 'file'; input.id = '__latencyProject'; document.body.append(input); })()`);
    const { root: documentRoot } = await page.send('DOM.getDocument', { depth: -1 });
    const { nodeId } = await page.send('DOM.querySelector', { nodeId: documentRoot.nodeId, selector: '#__latencyProject' });
    await page.send('DOM.setFileInputFiles', { nodeId, files: [projectCopy] });
    await page.eval(`(() => { const input = document.getElementById('__latencyProject'); const transfer = new DataTransfer(); transfer.items.add(input.files[0]); window.__latencyOpen = performance.now(); document.querySelector('.home').dispatchEvent(new DragEvent('drop', { bubbles: true, dataTransfer: transfer })); input.remove(); })()`);
    await page.waitFor(shell.projectOpen, 'Open project copy', 180000);
    await shell.goto(page, 'orchestration');
    await ui.click(page, 'button', '（渲染设备）', { partial: true, scope: '.app-bar' });
    await ui.click(page, 'menuitem', 'GPU', { scope: '.render-device-menu', timeout: 120000 });
    await ui.wait(page, 'select', 'GPU 预览规格', { what: 'Production GPU preview', timeout: 180000 });
    await page.waitFor(`!!document.querySelector('[aria-label="播放"]:not([disabled])')`, 'Audio ready', 180000);
  } else {
    await createProject(page, fixture);
  }
  await page.waitFor('!!window.makoGpuPreviewAcceptance?.current()', 'Initial preview', 180000);
  // Subscribe before opening. A fast initial frame can arrive before audio initialization finishes.
  await page.waitFor(`(() => {
    const stream = window.makoGpuPreviewAcceptance.current();
    if (!stream) return false;
    const first = window.__latencyEvents.find(({event:e}) => e.streamId === stream.streamId &&
      e.producerEpoch === stream.producerEpoch && e.inputGeneration === stream.inputGeneration);
    if (!first) return false;
    window.__latencyInitial = { frame: first.event, openToDrawnMs: window.__latencyOpen === undefined
      ? null : first.time - window.__latencyOpen };
    return true;
  })()`, 'Initial drawn frame', 180000);
  result.initial = await page.eval('window.__latencyInitial');
  if (playSeconds > 0) {
    await ui.click(page, 'button', '播放');
    await page.waitFor(`window.__latencyEvents.some(x => x.event.timeUs >= ${Math.round(playSeconds * 1_000_000)})`,
      'Playback target frame', (playSeconds + 60) * 1000);
    await ui.click(page, 'button', '暂停');
    await page.waitFor('!!document.querySelector(\'[aria-label="播放"]:not([disabled])\')', 'Playback paused', 10000);
    await page.waitFor('performance.now() - window.__latencyEvents.at(-1).time >= 1000', 'Paused frame settled', 30000);
  }
  result.playback = { requestedSeconds: playSeconds,
    lastDrawnTimeUs: await page.eval('window.__latencyEvents.at(-1)?.event.timeUs ?? null') };
  if (values.seeks) {
    result.seeks = [];
    // Hold only the source PUT in our isolated acceptance session. No timing
    // assumption about Worker speed and no production delay hook are needed.
    let held;
    if (values['seeks-during-replace']) {
      const current = await page.eval('window.makoGpuPreviewAcceptance.current()');
      const paused = Promise.withResolvers();
      cdp.on(({ method, params }) => {
        if (method !== 'Fetch.requestPaused') return;
        if (params.request.method === 'PUT') paused.resolve(params.requestId);
        else void page.send('Fetch.continueRequest', { requestId: params.requestId }).catch(paused.reject);
      });
      await page.send('Fetch.enable', { patterns: [{
        urlPattern: '*/gpu-preview-streams/' + encodeURIComponent(current.streamId) + '/source', requestStage: 'Request',
      }] });
      const { sourceRevision } = await page.eval('window.makoGpuPreviewAcceptance.setBackground(32,24,16,255)');
      const timer = setTimeout(() => paused.reject(new Error('No in-flight source PUT to hold')), 15000);
      try { held = { requestId: await paused.promise, current, sourceRevision }; }
      finally { clearTimeout(timer); }
    }
    // Match both the production timeline's displayed millisecond and this stream generation.
    // The timer is captured by the page itself. CDP scheduling and polling are outside the interval.
    for (const fraction of [.24, .78, .32, .68, .43, .14, .59, .37]) {
      const point = await page.eval(`(() => {
        const timeline = document.querySelector('canvas[aria-label="时间轴"]');
        const bounds = timeline.getBoundingClientRect();
        const label = document.querySelector('.transport-time-cur');
        window.__latencyPriorFrame = window.__latencyEvents.at(-1)?.event;
        window.__latencyEvents = [];
        window.__latencyPrevious = label.textContent;
        window.__latencyStart = undefined;
        timeline.addEventListener('pointerdown', () => { window.__latencyStart = performance.now(); }, { capture:true, once:true });
        return {x:bounds.x + bounds.width * ${fraction}, y:bounds.y + 8};
      })()`);
      for (const type of ['mousePressed', 'mouseReleased']) {
        await page.send('Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount: 1 });
      }
      await page.waitFor(`(() => {
        const stream = window.makoGpuPreviewAcceptance.current();
        const text = document.querySelector('.transport-time-cur')?.textContent;
        if (!stream || !text || text === window.__latencyPrevious) return false;
        const targetMs = Math.round(text.split(':').reduce((a, n) => a * 60 + Number(n), 0) * 1000);
        const match = window.__latencyEvents.find(({event:e,time}) => time >= window.__latencyStart &&
          (${matchesPausedSeek})(e, stream, window.__latencyPriorFrame, targetMs));
        if (!match) return false;
        window.__latencyMatch = { targetMs, frame: match.event, latencyMs: match.time - window.__latencyStart };
        return true;
      })()`, 'Matching paused timeline frame', 15000);
      const sample = await page.eval('window.__latencyMatch');
      result.seeks.push(sample);
      console.log(`seek ${sample.targetMs} ms in ${sample.latencyMs.toFixed(1)} ms`);
    }
    if (held) {
      const { current, requestId, sourceRevision } = held;
      if (!result.seeks.every(({frame}) => frame.streamId === current.streamId &&
          frame.producerEpoch === current.producerEpoch && frame.inputGeneration === current.inputGeneration)) {
        throw new Error('Unexpected stream change while holding source PUT');
      }
      await page.send('Fetch.continueRequest', { requestId });
      await page.send('Fetch.disable');
      const last = result.seeks.at(-1).frame;
      await page.waitFor(`(() => {
        const stream = window.makoGpuPreviewAcceptance.current();
        if (!stream || stream.source.sourceRevision !== ${JSON.stringify(sourceRevision)} ||
            stream.inputGeneration === ${JSON.stringify(current.inputGeneration)}) return false;
        return window.__latencyEvents.some(({ event: e }) => e.streamId === stream.streamId &&
          e.producerEpoch === stream.producerEpoch && e.inputGeneration === stream.inputGeneration &&
          e.timelineResetId === ${JSON.stringify(last.timelineResetId)} && e.timeUs === ${last.timeUs});
      })()`, 'Updated source drawn at the final seek position', 15000);
      const next = await page.eval('window.makoGpuPreviewAcceptance.current()');
      if (next.streamId !== current.streamId || next.producerEpoch !== current.producerEpoch ||
          next.poolGeneration !== current.poolGeneration) throw new Error('Lost the original pool during hot replacement');
      result.seekDuringReplacement = { previousGeneration: current.inputGeneration, generation: next.inputGeneration,
        sourceRevision, timeUs: last.timeUs };
    }
  }
  const targets = values.stress ? ['edit'] : ['appearance', 'orchestration', 'edit'];
  for (let i = 0; i < rounds; i++) {
    for (const target of targets) {
      const before = await page.eval('window.makoGpuPreviewAcceptance.current()');
      await page.eval(`window.__latencyEvents = []; window.__latencyStart = undefined;`);
      let revision;
      if (target === 'edit') {
        if (values.stages) await page.eval('performance.clearResourceTimings()');
        revision = await page.eval(`(async () => { window.__latencyStart = performance.now(); return (await window.makoGpuPreviewAcceptance.setBackground(${i % 2 ? 48 : 24},16,32,255)).sourceRevision; })()`);
      } else {
        if (values['verify-canvas']) await page.eval(`window.__latencyPixels = document.querySelector('#mako-gpu-preview').toDataURL()`);
        await page.eval(`window.__latencyCanvas = document.querySelector('#mako-gpu-preview'); window.__latencyPresented = undefined;
          (() => { const check = () => { const canvas = document.querySelector('.${target} #mako-gpu-preview');
            if (window.__latencyStart !== undefined && canvas === window.__latencyCanvas && canvas?.isConnected && canvas.getBoundingClientRect().width > 0) {
              window.__latencyPresented = performance.now(); return;
            } requestAnimationFrame(check);
          }; requestAnimationFrame(check); })()`);
        await page.eval(`document.querySelector('.app-bar').addEventListener('click', () => { window.__latencyStart = performance.now(); }, { once: true, capture: true })`);
        await shell.goto(page, target);
        revision = before.source.sourceRevision;
      }
      await page.waitFor(`(() => { const current = window.makoGpuPreviewAcceptance?.current();
        return current && current.source.sourceRevision === ${JSON.stringify(revision)} &&
          ((${JSON.stringify(target)} !== 'edit' && current.streamId === ${JSON.stringify(before.streamId)} && current.inputGeneration === ${JSON.stringify(before.inputGeneration)} && window.__latencyPresented !== undefined) ||
          ((current.streamId !== ${JSON.stringify(before.streamId)} || current.inputGeneration !== ${JSON.stringify(before.inputGeneration)}) &&
          window.__latencyEvents.some(x => x.event.streamId === current.streamId && x.event.producerEpoch === current.producerEpoch && x.event.inputGeneration === current.inputGeneration && x.time >= window.__latencyStart))); })()`, `${target} matching frame`, 180000);
      const sample = await page.eval(`(() => { const current = window.makoGpuPreviewAcceptance.current();
        const frame = window.__latencyEvents.find(x => x.event.streamId === current.streamId && x.event.producerEpoch === current.producerEpoch && x.event.inputGeneration === current.inputGeneration && x.time >= window.__latencyStart);
        const response = window.makoGpuPreviewAcceptance.timings().find(x => x.streamId === current.streamId && x.inputGeneration === current.inputGeneration);
        const reused = ${JSON.stringify(target)} !== 'edit' && current.streamId === ${JSON.stringify(before.streamId)} && current.inputGeneration === ${JSON.stringify(before.inputGeneration)};
        return { start: window.__latencyStart, drawn: reused ? window.__latencyPresented : frame.time, frame: frame?.event ?? null, current, response: reused ? null : response, reused }; })()`);
      if (values['verify-canvas'] && sample.reused) {
        sample.canvasPixelsMatch = await page.eval(`document.querySelector('#mako-gpu-preview').toDataURL() === window.__latencyPixels`);
        if (!sample.canvasPixelsMatch) throw new Error(`${target} retained canvas pixels changed`);
      }
      if (values['verify-canvas'] && target === 'edit') {
        sample.canvasSha256 = await page.eval(`(async () => {
          const canvas = document.querySelector('#mako-gpu-preview');
          const pixels = document.createElement('canvas');
          pixels.width = canvas.width; pixels.height = canvas.height;
          const ctx = pixels.getContext('2d'); ctx.drawImage(canvas, 0, 0);
          const bytes = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
          return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), x => x.toString(16).padStart(2, '0')).join('');
        })()`);
      }
      if (values.stages) {
        sample.pageState = await page.eval(`({visibility:document.visibilityState, focused:document.hasFocus()})`);
        if (target === 'edit') {
          Object.assign(sample, await page.eval(`(${editRequestTimings})(performance.getEntriesByType('resource'),
            window.__latencyStart, ${JSON.stringify(sample.current.streamId)})`));
        }
      }
      if (values.stress && platform() === 'linux') {
        const stage = [...log.matchAll(/PREVIEW_STAGES (\{.*\})/g)].map(m => JSON.parse(m[1]))
          .find(s => matchesPreviewStage(s, sample.current));
        if (!Number.isSafeInteger(stage?.pid) || stage.pid < 1) throw new Error('Missing worker process');
        sample.resources = await workerResources(stage.pid);
      }
      result.samples.push({ round: i + 1, target, revision, previous: before, ...sample,
        latencyMs: sample.drawn - sample.start, responseMs: sample.response ? sample.response.rendererPerformanceMs - sample.start : null });
      console.log(`${i + 1} ${target}: ${(sample.drawn - sample.start).toFixed(1)} ms`);
      await writeFile(join(out, 'result.json'), JSON.stringify(result, null, 2) + '\n');
    }
  }
  result.summary = Object.fromEntries([...targets, ...(values.seeks ? ['seek'] : [])].map(target => {
    const samples = target === 'seek' ? result.seeks : result.samples.filter(sample => sample.target === target);
    const times = samples.map(sample => sample.latencyMs).sort((a, b) => a - b);
    const middle = Math.floor(times.length / 2);
    const median = times.length % 2 ? times[middle] : (times[middle - 1] + times[middle]) / 2;
    return [target, { count: times.length, minMs: times[0], medianMs: median, maxMs: times.at(-1) }];
  }));
  result.completed = true;
} catch (error) {
  result.error = error.stack ?? String(error);
  console.error(result.error);
  process.exitCode = 1;
} finally {
  if (cdp) cdp.ws.close();
  if (launcher && launcher.exitCode === null) {
    const exited = new Promise(done => launcher.once('exit', done));
    stopLauncherGracefully(launcher);
    let timeout;
    await Promise.race([exited, new Promise(done => { timeout = setTimeout(done, 30000); })]);
    clearTimeout(timeout);
    result.launcherExitCode = launcher.exitCode;
    if (launcher.exitCode !== 0) {
      if (launcher.exitCode === null) launcher.kill('SIGTERM');
      result.shutdownError = 'Owned launcher did not exit successfully within 30 seconds';
      process.exitCode = 1;
    }
  }
  result.finishedAt = new Date().toISOString();
  if (values.stages) {
    result.stages = readPreviewStages(log);
    for (const sample of result.samples.filter(s => !s.reused)) {
      sample.stageIndex = result.stages.findIndex(s => matchesPreviewStage(s, sample.current));
      sample.afterResponseMs = sample.responseMs === null ? null : sample.latencyMs - sample.responseMs;
      if (values['verify-single-worker'] && sample.target === 'edit') {
        const prior = result.stages.find(s => matchesPreviewStage(s, sample.previous));
        const next = result.stages[sample.stageIndex];
        if (!isSingleWorkerReplacement(prior, next)) {
          result.diagnosticError = 'Expected one worker with the next input generation and matching output epoch';
          process.exitCode = 1;
        }
      }
      if (!result.stages[sample.stageIndex]?.workerMs) {
        result.diagnosticError = 'Missing or ambiguous preview timing record';
        process.exitCode = 1;
      }
    }
  }
  await writeFile(join(out, 'launcher.log'), log);
  await writeFile(join(out, 'result.json'), JSON.stringify(result, null, 2) + '\n');
  console.log(`Results: ${out}`);
}

async function workerResources(pid) {
  const root = `/proc/${pid}`;
  const status = await readFile(`${root}/status`, 'utf8');
  const fds = await readdir(`${root}/fd`);
  const clients = new Map();
  for (const fd of fds) {
    const info = await readFile(`${root}/fdinfo/${fd}`, 'utf8').catch(error => {
      if (error.code === 'ENOENT') return '';
      throw error;
    });
    const client = info.match(/^drm-client-id:\s*(\d+)/m);
    const vram = info.match(/^drm-memory-vram:\s*(\d+) KiB/m);
    if (client && vram) clients.set(client[1], Number(vram[1]));
  }
  return { pid, rssKiB: Number(status.match(/^VmRSS:\s*(\d+)/m)[1]), fds: fds.length,
    vramKiB: clients.size ? [...clients.values()].reduce((a, b) => a + b, 0) : null };
}
