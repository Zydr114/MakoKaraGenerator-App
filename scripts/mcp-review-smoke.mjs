// node scripts/mcp-review-smoke.mjs — 仅使用本次启动的独立 Electron、工程和后端。
// 不接管已有实例，不读取系统剪贴板，不在日志中输出页面内容、启动配置、MCP 地址或令牌。
// 可选 MAKO_REVIEW_SCREENSHOT=1 仅将隔离工程的批注、对比和接管请求截图保存至本次会话目录。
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

const settings = { scope: '.app-settings', timeout: 10_000 };
const toggle = '.picture [data-testid="annotation-toggle"]';
const overlay = '.picture .preview-frame .annotation-overlay[data-ready=true]';
const controls = { scope: '.annotation-frame-tools', timeout: 15_000 };
const frameReady = (page, n) => page.waitFor(`!!document.querySelector('${overlay}') &&
  document.querySelector('.annotation-frame-tools > span')?.textContent.endsWith('帧 ${n}')`, step, 30_000);
const waitForEditing = page => page.waitFor(`document.querySelector('${toggle}')?.matches(':disabled,[data-disabled]') &&
  document.querySelector('.annotation-bar')?.textContent.includes('Agent 制作中')`, step, 15_000);

async function screenshot(page, file, anchor = overlay) {
  if (process.env.MAKO_REVIEW_SCREENSHOT !== '1') return;
  // 恢复写入后可关闭批注层。接管截图以当前请求为准，仍须排除连接设置和弹窗。
  await page.waitFor(`!!document.querySelector(${JSON.stringify(anchor)}) &&
    !document.querySelector('.app-settings, .mcp-prompt, [role=dialog]')`, step, 10_000);
  await writeFile(join(out, file), await page.screenshot(), { flag: 'wx', mode: 0o600 });
}

async function openSettings(page) {
  await ui.click(page, 'button', '应用设置', { scope: '.app-bar' });
  await ui.click(page, 'tab', 'Agent 连接', settings);
}

async function closeSettings(page) {
  // 撤销后原授权按钮会卸载，焦点可能离开对话框。点可见的关闭按钮。
  await ui.click(page, 'button', '关闭', settings);
  await page.waitFor("!document.querySelector('.app-settings')", '关闭设置', 10_000);
}

async function enable(page, endpoint) {
  await openSettings(page);
  await ui.wait(page, 'textbox', '监听端口', settings);
  assert.equal(await ui.value(page, '监听端口', settings), '27643');
  await ui.fill(page, '监听端口', new URL(endpoint).port, settings);
  assert(await ui.isSelected(page, 'switch', '允许编辑当前工程', settings));
  assert(!await ui.isSelected(page, 'switch', '允许效果包与模板库', settings));
  await ui.setChecked(page, 'switch', '允许效果包与模板库', true, settings);
  await ui.click(page, 'button', '开启本机 MCP', settings);
  step = '校验通用连接提示词和配置';
  // 先在测试页屏蔽真实剪贴板。只把校验结果传出页面。
  assert(await page.eval(`(() => {
    const url = ${JSON.stringify(endpoint)};
    const stub = { writeText: async text => {
      if (text.startsWith('{')) {
        window.validConfig = JSON.stringify(JSON.parse(text)) === JSON.stringify({ mcpServers: { mako: { url } } });
      } else {
        window.validPrompt = [url, 'mako_attach', 'mako_help', 'CodeMode', '无需令牌'].every(word => text.includes(word))
          && !text.includes('Bearer ') && !text.includes(${JSON.stringify(project)});
      }
    } };
    Object.defineProperty(navigator, 'clipboard', { value: stub });
    return navigator.clipboard === stub;
  })()`));
  await ui.click(page, 'button', '复制连接提示词', settings);
  await page.waitFor('window.validPrompt === true', step, 5_000);
  await ui.click(page, 'button', '复制配置', settings);
  await page.waitFor('window.validConfig === true', step, 5_000);
  await closeSettings(page);
}

async function review(page, remote, bindingId, published) {
  const { roundId, preview } = published;
  assert(published.state === 'pending' && !published.film && preview?.artifactId);
  assert(preview.frameCount === 30 && preview.hasAudio && preview.width === 320 && preview.height === 180);
  const read = () => remote.call('mako_review_read', { bindingId, roundId });
  step = '在画面工作区定位送审快照第二帧';
  await page.waitFor("document.querySelector('.annotation-bar')?.textContent.includes('待反馈')", step, 15_000);
  await ui.click(page, toggle, '批注');
  await frameReady(page, 0);
  await ui.click(page, 'button', '下一帧', controls);
  await frameReady(page, 1);
  step = '在预览上框选并保存批注';
  const box = await page.eval(`document.querySelector('${overlay}').getBoundingClientRect().toJSON()`);
  const pointer = (type, x, y) => page.send('Input.dispatchMouseEvent', {
    type, x: box.left + box.width * x, y: box.top + box.height * y,
    button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1,
  });
  await pointer('mousePressed', 0.2, 0.4);
  await pointer('mouseMoved', 0.7, 0.65);
  await pointer('mouseReleased', 0.7, 0.65);
  const text = '这一段请向上移动';
  const selected = { scope: '.review-note[data-selected]', timeout: 10_000 };
  await ui.fill(page, '批注内容', text, selected);
  step = '核对当前帧歌词几何与批注的实际关联';
  await page.waitFor(`document.querySelector('.review-note[data-selected] small')?.textContent === '歌词行 · 测试'`, step, 15_000);
  step = '在第 3 帧设置终点，核对区间色带包含首尾三帧';
  for (const n of [2, 3]) {
    await ui.click(page, 'button', '下一帧', controls);
    await frameReady(page, n);
  }
  assert(!await page.eval(`!!document.querySelector('${overlay} .review-box')`));
  await ui.click(page, 'button', '设为终点', selected);
  await ui.wait(page, 'button', '提交意见', { scope: '.review-feedback', timeout: 15_000 });
  assert(await page.eval(`(() => {
    const range = document.querySelector('.timeline-minimap .annotation-range');
    return range && Math.abs(parseFloat(range.style.left) - 100 / 30) < 0.01 &&
      Math.abs(parseFloat(range.style.width) - 10) < 0.01 && !!document.querySelector('${overlay} .review-box');
  })()`));
  assert.equal((await read()).notes.length, 0);
  step = '跳转区间起止，检查中间帧与范围外画面';
  await ui.click(page, 'button', '下一帧', controls);
  await frameReady(page, 4);
  assert(!await page.eval(`!!document.querySelector('${overlay} .review-box')`));
  await ui.click(page, 'button', '定位终点', selected);
  await frameReady(page, 3);
  await ui.click(page, 'button', '上一帧', controls);
  await frameReady(page, 2);
  assert(await page.eval(`!!document.querySelector('${overlay} .review-box')`));
  await ui.click(page, '.timeline-minimap .annotation-marker', '定位批注 1', { timeout: 10_000 });
  await frameReady(page, 1);
  assert(await page.eval(`!!document.querySelector('${overlay} .review-box')`));
  await screenshot(page, 'review.png');
  step = '提交并核对 Agent 读取的批注';
  await ui.click(page, 'button', '提交意见', { scope: '.review-feedback' });
  await ui.clickInDialog(page, '提交意见');
  await page.waitFor("document.querySelector('.review-feedback')?.textContent.includes('意见已提交')", step, 15_000);
  const result = await read();
  const [note] = result.notes;
  assert(result.state === 'submitted' && result.submittedReviewRevision && result.notes.length === 1);
  assert.equal(result.preview.artifactId, preview.artifactId);
  assert(note.frameIndex === 1 && note.timeUs === '33333' && note.scope === 'line' && note.text === text);
  assert(note.endFrameIndex === 3 && note.endTimeUs === '100000');
  for (const [key, expected] of Object.entries({ x: 0.2, y: 0.4, width: 0.5, height: 0.25 }))
    assert(Math.abs(note.region[key] - expected) < 0.01);
  for (const [frameIndex, timeUs] of [[note.frameIndex, note.timeUs], [note.endFrameIndex, note.endTimeUs]]) {
    const frame = await remote.call('mako_review_frame', { bindingId, roundId, artifactId: preview.artifactId, frameIndex });
    assert(frame.sourceSha256 === preview.sourceSha256 && frame.timeUs === timeUs);
  }
  return result;
}

async function takeOver(page, remote, bindingId, feedback) {
  step = '第二轮根据意见上移歌词并更改帧率';
  const base = { bindingId, expectedRevision: feedback.projectRevision };
  const { primaryBranchId: branchId } = await remote.call('mako_project_read', { ...base, view: 'branches' });
  const { lines } = await remote.call('mako_project_read', { ...base, branchId, view: 'lyrics' });
  assert(branchId && lines.length === 1 && lines[0].id);
  assert.equal(feedback.notes[0].branchId, branchId);
  assert.equal(feedback.notes[0].lineId, lines[0].id);
  const { roundId } = await remote.call('mako_round_begin', { ...base, operationId: 'second',
    parentRoundId: feedback.roundId, submittedReviewRevision: feedback.submittedReviewRevision });
  await waitForEditing(page);
  const changed = await remote.call('mako_edit', { ...base, roundId, operationId: 'adjust', edits: [
    { type: 'orchestration.setLineLocalTransform', branchId, lineId: lines[0].id,
      transform: { offsetXRatio: 0, offsetYRatio: -0.1, rotationDegrees: 0, scale: 1 } },
    { type: 'composition.setFrameRate', numerator: 15, denominator: 1 },
  ] });
  assert.notEqual(changed.projectRevision, base.expectedRevision);
  step = '第二轮制作时暂停接管并主动批注';
  await ui.click(page, 'button', '暂停接管', { scope: '.annotation-bar' });
  await ui.click(page, toggle, '批注', { timeout: 15_000 });
  await ui.wait(page, 'button', '完成协作', { scope: '.review-feedback', timeout: 15_000 });
  const status = await remote.call('mako_status', { bindingId });
  assert(status.paused && !status.round && status.review.state === 'pending' && status.review.preview?.artifactId);
  assert(status.review.preview.fpsNumerator === 15 && status.review.preview.sourceSha256 !== feedback.preview.sourceSha256);
  step = '对比上一轮，核对两侧相同时刻与各自帧号';
  await frameReady(page, 0);
  await ui.click(page, 'button', '下一帧', controls);
  await frameReady(page, 1);
  await ui.click(page, 'button', '对比上一轮', controls);
  await page.waitFor(`(() => {
    const panes = [...document.querySelectorAll('.review-comparison figure')];
    return panes.length === 2 && panes.every((pane, i) => {
      const img = pane.querySelector('img');
      return img?.complete && img.naturalWidth === 320 && img.naturalHeight === 180 &&
        img.alt === (i ? '本轮' : '上一轮') && pane.querySelector('figcaption')?.textContent.endsWith(i ? '帧 1' : '帧 2') &&
        !!pane.querySelector('.annotation-overlay[data-ready=true]') === !!i;
    });
  })()`, step, 60_000);
  await screenshot(page, 'comparison.png');
  await ui.click(page, 'button', '对比上一轮', controls);
  await page.waitFor("!document.querySelector('.review-comparison')", step, 10_000);
  await frameReady(page, 1);
  step = '用户确认完成协作';
  await ui.click(page, 'button', '完成协作', { scope: '.review-feedback' });
  await ui.clickInDialog(page, '完成协作');
  await ui.wait(page, 'button', '重新打开', { scope: '.review-feedback', timeout: 15_000 });
  const done = await remote.call('mako_review_read', { bindingId, roundId: status.review.roundId });
  assert(done.state === 'approved' && done.parentRoundId === feedback.roundId);
}

async function smoke() {
  const build = await desktopBuildState(root);
  assert(!build.deployment);
  step = '分配隔离端口';
  const [web, debug, mcp] = await Promise.all([port(), port(), port()]);
  assert.equal(new Set([web, debug, mcp, '27643']).size, 4);
  step = '启动隔离桌面实例';
  launcher = spawn(process.execPath, [join(root, 'scripts/app.mjs'), 'desktop', '--session-name', session,
    '--port', web, '--cdp-port', debug], { cwd: root, env: { ...process.env, MAKO_APP_SHUTDOWN_STDIN: '1' } });
  let tail = '', ready = false, rebuilding = false;
  launcher.stdout.setEncoding('utf8').on('data', chunk => {
    tail += chunk;
    rebuilding ||= tail.includes('先构建桌面版');
    ready ||= tail.includes('[app] 桌面页面');
    tail = tail.slice(-512);
  });
  launcher.stderr.resume();
  const deadline = Date.now() + (build.web ? 180_000 : 90_000);
  while (!ready) {
    if (rebuilding) step = '后端源码刚刚变动，请先构建桌面版';
    else if (build.web) step = '刷新过期的 Web 产物并启动桌面实例';
    assert(!rebuilding && launcher.exitCode == null && launcher.signalCode == null && Date.now() < deadline);
    await sleep(150);
  }
  step = '确认窗口、进程与临时工程目录归属';
  const config = JSON.parse(await readFile(join(run, `desktop-${launcher.pid}.json`), 'utf8'));
  assert(config.sessionName === session && config.launcherPid === launcher.pid && config.pageUrl === 'http://127.0.0.1:' + web);
  assert.equal((await getProcessIdentity(config.mainPid)).parentPid, launcher.pid);
  const endpoint = `http://127.0.0.1:${mcp}/mcp`;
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
  await shell.goto(page, 'picture');
  await page.waitFor("!!document.querySelector('.picture')", '打开画面页');
  assert(!await ui.exists(page, toggle, '批注'));
  step = '免令牌附着并显示画面页批注工具';
  const remote = agent(endpoint);
  await remote.initialize();
  const bound = await remote.call('mako_attach');
  assert(bound.local && bound.allowEdit && bound.allowLibrary && bound.project.name === project);
  const { bindingId } = bound;
  await ui.wait(page, toggle, '批注', { timeout: 15_000 });
  assert(!await ui.exists(page, 'button', '协作', { scope: '.app-bar' }));
  step = '保存恢复点并确认制作中禁用批注';
  const start = { bindingId, expectedRevision: bound.project.projectRevision };
  const { roundId, checkpointId } = await remote.call('mako_round_begin', { ...start, operationId: 'begin' });
  assert(roundId && checkpointId);
  await waitForEditing(page);
  await ui.wait(page, 'button', '暂停接管', { scope: '.annotation-bar' });
  const changed = await remote.call('mako_edit', { ...start, roundId, operationId: 'edit', edits: [
    { type: 'composition.setCanvasSize', width: 320, height: 180 },
    { type: 'composition.setFrameRate', numerator: 30, denominator: 1 },
    { type: 'composition.setOutputDuration', durationUs: '1000000' },
  ] });
  assert.notEqual(changed.projectRevision, start.expectedRevision);
  step = '无需视频或说明直接送审';
  const published = await remote.call('mako_round_publish', { bindingId, roundId, expectedRevision: changed.projectRevision,
    operationId: 'publish', renderBackend: 'cpu' });
  const feedback = await review(page, remote, bindingId, published);
  await takeOver(page, remote, bindingId, feedback);
  step = '恢复写入并拒绝关闭请求';
  await ui.click(page, 'button', '恢复写入', { scope: '.annotation-bar' });
  await ui.wait(page, 'button', '暂停接管', { scope: '.annotation-bar' });
  const current = await remote.call('mako_status', { bindingId });
  assert(!current.paused && current.review.state === 'approved');
  const request = await remote.call('mako_request_user', {
    bindingId, expectedRevision: current.project.projectRevision, action: 'close', operationId: 'request-close',
  });
  const scope = '.agent-request[aria-label="Agent 请求"]';
  await ui.wait(page, 'button', '拒绝', { scope, timeout: 15_000 });
  step = '核对关闭请求并截图';
  await screenshot(page, 'request.png', scope);
  step = '拒绝后核对工程和请求回执';
  await ui.click(page, 'button', '拒绝', { scope });
  await page.waitFor(`!document.querySelector('${scope}')`, step, 15_000);
  const kept = await remote.call('mako_status', { bindingId });
  assert.equal(kept.lastUserResponse.requestId, request.requestId);
  assert.equal(kept.lastUserResponse.accepted, false);
  assert(!kept.pendingRequest && !kept.paused);
  assert.deepEqual(kept.project, current.project);
  step = '关闭授权和测试工程';
  await openSettings(page);
  await ui.click(page, 'button', '关闭本机 MCP', settings);
  await ui.wait(page, 'button', '开启本机 MCP', settings);
  await closeSettings(page);
  await page.waitFor(`!document.querySelector('${toggle}, .review-feedback')`, step, 15_000);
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
    assert(!existsSync(join(run, `desktop-${launcher.pid}.json`))
      && !existsSync(join(run, `desktop-backend-${launcher.pid}.json`)), '本次启动器未完成隔离实例清理');
    if (!process.exitCode) assert.equal(launcher.exitCode, 0, '启动器未正常退出');
  }
}
if (!process.exitCode) console.log('桌面协作通过，覆盖独立端口、免令牌连接、快照送审、区间框选、同帧歌词匹配、时间轴定位、两端回读、暂停接管、跨帧率对比和拒绝关闭。');
