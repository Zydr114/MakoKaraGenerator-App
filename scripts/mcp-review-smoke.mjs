// node scripts/mcp-review-smoke.mjs — 仅使用本次启动的独立 Electron、工程和后端。
// 不接管已有实例，不读取系统剪贴板，不记录页面内容、启动配置、MCP 地址或令牌。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { appRuntimePaths } from '../desktop/runtime/app-paths.cjs';
import { shell, ui } from '../frontend/scripts/ui-query.mjs';
import { makeWav } from '../frontend/test/support/fixtures.ts';
import { desktopBuildState } from './build-state.mjs';
import { connectPage } from './gpu-preview-p3.mjs';
import { getProcessIdentity, stopLauncherGracefully } from './process-identity.mjs';

const root = resolve(import.meta.dirname, '..');
const session = 'review-' + randomUUID();
const { runtimeRoot, run } = appRuntimePaths(root);
const out = join(runtimeRoot, 'acceptance', session);
const project = '审片验收-' + session.slice(-8);
let step = '检查桌面构建（请先运行 pnpm run build:desktop）', launcher, cdp;

async function port() {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const number = server.address().port;
  await new Promise(done => server.close(done));
  return String(number);
}

function agent(endpoint) {
  let id = 0;
  async function rpc(method, params) {
    const response = await fetch(endpoint, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(60_000),
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': '2025-11-25' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }),
    });
    assert.equal(response.status, 200);
    const text = await response.text();
    const data = text.split(/\r?\n/).find(line => line.startsWith('data:') && line.slice(5).trim());
    const message = JSON.parse(data ? data.slice(5) : text);
    assert(message.id === id && !message.error && !message.result.isError);
    return message.result.structuredContent;
  }
  return {
    initialize: () => rpc('initialize', {
      protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'desktop-review-test', version: '1' },
    }),
    call: (name, args = {}) => rpc('tools/call', { name, arguments: args }),
  };
}

async function enable(page, endpoint) {
  const settings = { scope: '.app-settings', timeout: 10_000 };
  await ui.click(page, 'button', '应用设置', { scope: '.app-bar' });
  await ui.click(page, 'tab', 'Agent 连接', settings);
  await ui.setChecked(page, 'switch', '允许编辑当前工程', true, settings);
  await ui.setChecked(page, 'switch', '允许效果包与模板库', true, settings);
  await ui.click(page, 'button', '开启本机 MCP', settings);
  step = '校验 Pi 提示词';
  // 先在测试页屏蔽真实剪贴板。只把校验结果传出页面。
  assert(await page.eval(`(() => {
    const stub = { writeText: async text => {
      window.validPrompt = text.includes(${JSON.stringify(endpoint)}) && text.includes('mako_attach')
        && text.includes('无需令牌') && !text.includes('Bearer ') && !text.includes(${JSON.stringify(project)});
    } };
    Object.defineProperty(navigator, 'clipboard', { value: stub });
    return navigator.clipboard === stub;
  })()`));
  await ui.click(page, 'button', '复制 Pi 连接提示词', settings);
  await page.waitFor('window.validPrompt === true', step, 5_000);
  for (const type of ['keyDown', 'keyUp'])
    await page.send('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await page.waitFor("!document.querySelector('.app-settings')", '关闭设置');
  assert(!await ui.exists(page, 'button', '协作', { scope: '.app-bar' }));
}

async function review(page, remote, bindingId, roundId) {
  const read = () => remote.call('mako_review_read', { bindingId, roundId });
  const deadline = Date.now() + 150_000;
  let round = await read();
  while (round.state === 'rendering' && Date.now() < deadline) {
    await sleep(500);
    round = await read();
  }
  assert.equal(round.state, 'pending');
  const { film } = round;
  assert(film.frameCount === 30 && film.hasAudio && film.width === 320 && film.height === 180);
  step = '载入固定成片并定位第二帧';
  await page.waitFor("document.querySelector('.review-stage video')?.readyState >= 2", step, 30_000);
  await ui.click(page, 'button', '下一帧', { scope: '.review-player' });
  await page.waitFor(`document.querySelector('.review-stage[data-mark]') &&
    document.querySelector('[aria-label="定位成片帧"]')?.value === '1'`, step, 15_000);
  step = '在成片上框选并保存批注';
  const box = await page.eval("document.querySelector('.review-marks').getBoundingClientRect().toJSON()");
  const pointer = (type, x, y) => page.send('Input.dispatchMouseEvent', {
    type, x: box.left + box.width * x, y: box.top + box.height * y,
    button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1,
  });
  await pointer('mousePressed', 0.2, 0.4);
  await pointer('mouseMoved', 0.7, 0.65);
  await pointer('mouseReleased', 0.7, 0.65);
  const text = '这一处请向上移动';
  await ui.fill(page, '批注内容', text, { scope: '.review-note', timeout: 10_000 });
  await ui.wait(page, 'button', '提交修改意见', { timeout: 15_000 });
  assert.equal((await read()).notes.length, 0);
  step = '提交并核对 Agent 读取的批注';
  await ui.click(page, 'button', '提交修改意见');
  await ui.clickInDialog(page, '提交修改意见');
  await page.waitFor("document.querySelector('.review-page')?.textContent.includes('意见已提交')", step, 15_000);
  const result = await read();
  const [note] = result.notes;
  assert(result.state === 'submitted' && result.submittedReviewRevision && result.notes.length === 1);
  assert.equal(result.film.artifactId, film.artifactId);
  assert(note.frameIndex === 1 && note.timeUs === '33333' && note.scope === 'region' && note.text === text);
  for (const [key, expected] of Object.entries({ x: 0.2, y: 0.4, width: 0.5, height: 0.25 }))
    assert(Math.abs(note.region[key] - expected) < 0.01);
}

async function smoke() {
  const build = await desktopBuildState(root);
  assert(!build.deployment && !build.web);
  step = '分配隔离端口';
  const [web, debug] = await Promise.all([port(), port()]);
  assert(web !== debug);
  step = '启动隔离桌面实例';
  launcher = spawn(process.execPath, [join(root, 'scripts/app.mjs'), 'desktop', '--session-name', session,
    '--port', web, '--cdp-port', debug], { cwd: root, env: { ...process.env, MAKO_APP_SHUTDOWN_STDIN: '1' } });
  let tail = '', ready = false, rebuilding = false;
  launcher.stdout.setEncoding('utf8').on('data', chunk => {
    tail += chunk;
    rebuilding ||= tail.includes('先构建桌面版') || tail.includes('先重新构建 Web');
    ready ||= tail.includes('[app] 桌面页面');
    tail = tail.slice(-512);
  });
  launcher.stderr.resume();
  const deadline = Date.now() + 90_000;
  while (!ready) {
    assert(!rebuilding && launcher.exitCode == null && launcher.signalCode == null && Date.now() < deadline);
    await sleep(150);
  }
  step = '确认窗口、进程与临时工程目录归属';
  const config = JSON.parse(await readFile(join(run, `desktop-${launcher.pid}.json`), 'utf8'));
  assert(config.sessionName === session && config.launcherPid === launcher.pid && config.pageUrl === 'http://127.0.0.1:' + web);
  assert.equal((await getProcessIdentity(config.mainPid)).parentPid, launcher.pid);
  const endpoint = new URL('/mcp', config.baseUrl).href;
  assert(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/.test(endpoint));
  const connection = await connectPage(Number(debug));
  cdp = connection.cdp;
  const { page } = connection;
  assert.equal(await page.eval('location.origin'), config.pageUrl);
  assert.equal(await page.eval('window.makoDesktopPreview.readPreviewState().then(s => s.mainPid)'), config.mainPid);
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  await shell.requireProjectHome(page);
  const location = await page.eval("window.makoDesktopFiles.suggestSaveLocation({ defaultName: 'review' })");
  assert.equal(location.directory, join(out, 'desktop-profile', 'projects'));
  step = '新建一秒测试工程';
  const audio = join(out, 'test.wav'), lyrics = join(out, 'test.lrc');
  await writeFile(audio, makeWav(1));
  await writeFile(lyrics, '[00:00.00]<00:00.00>测试<00:01.00>\n');
  await shell.newProject(page, { name: project, audio, lyrics });
  step = '设置本机 MCP';
  await enable(page, endpoint);
  step = '免令牌附着并打开协作工作区';
  const remote = agent(endpoint);
  await remote.initialize();
  const bound = await remote.call('mako_attach');
  assert(bound.local && bound.allowEdit && bound.allowLibrary && bound.project.name === project);
  const { bindingId } = bound;
  await ui.click(page, 'button', '协作', { scope: '.app-bar', timeout: 15_000 });
  await page.waitFor("!!document.querySelector('.review-page')", step);
  step = '保存恢复点并送审';
  const start = { bindingId, expectedRevision: bound.project.projectRevision };
  const { roundId, checkpointId } = await remote.call('mako_round_begin', { ...start, operationId: 'begin' });
  assert(roundId && checkpointId);
  const changed = await remote.call('mako_edit', { ...start, roundId, operationId: 'edit', edits: [
    { type: 'composition.setCanvasSize', width: 320, height: 180 },
    { type: 'composition.setFrameRate', numerator: 30, denominator: 1 },
    { type: 'composition.setOutputDuration', durationUs: '1000000' },
  ] });
  assert.notEqual(changed.projectRevision, start.expectedRevision);
  await page.waitFor(`document.querySelector('.review-history')?.textContent.includes(${JSON.stringify('工程修订 ' + changed.projectRevision)})`,
    '同步工程修订', 15_000);
  step = '生成固定成片';
  await remote.call('mako_round_publish', { bindingId, roundId, expectedRevision: changed.projectRevision,
    operationId: 'publish', summary: '验收初稿', renderBackend: 'cpu' });
  await review(page, remote, bindingId, roundId);
  step = '关闭授权和测试工程';
  await ui.click(page, 'button', '关闭本机 MCP', { scope: '.review-page' });
  await page.waitFor("!document.querySelector('[data-page=collaboration]')", step, 15_000);
  await shell.closeProject(page);
}

for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => stopLauncherGracefully(launcher));
try {
  await smoke();
} catch (error) {
  const line = error.stack?.match(/mcp-review-smoke\.mjs:(\d+):/)?.[1];
  console.error('审片验收失败，阶段为' + step + (line ? '（第 ' + line + ' 行）' : ''));
  process.exitCode = 1;
} finally {
  cdp?.ws.close();
  if (launcher?.pid) {
    stopLauncherGracefully(launcher);
    if (launcher.exitCode == null && launcher.signalCode == null)
      await once(launcher, 'exit', { signal: AbortSignal.timeout(60_000) });
    assert(launcher.exitCode === 0 && !existsSync(join(run, `desktop-${launcher.pid}.json`))
      && !existsSync(join(run, `desktop-backend-${launcher.pid}.json`)), '本次启动器未完成隔离实例清理');
  }
}
if (!process.exitCode) console.log('桌面协作通过，覆盖免令牌连接、送审、视频解码、区域批注与提交回读。');
