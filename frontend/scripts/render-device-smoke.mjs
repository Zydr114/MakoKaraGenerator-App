// 渲染设备的浏览器冒烟（渲染设备设计 §4 第 5 步）：用真实 Chrome 走一遍 CPU／GPU 偏好。
// 顶栏状态胶囊的菜单列出跟随默认、CPU、GPU 与设备摘要 → API 新建样本并从首页接回 → 外观页成片预览是 CPU 帧
// → 选 GPU：已开的预览不重开就换成 GPU 帧 → 编排页预览与测量、样式库缩略图在 GPU 下照常
// → 导出页：正式验证与导出都用 GPU，实时抽帧、任务卡片和报告一致，下载并解码首末帧 → 改回跟随默认，预览回到 CPU 帧
// → 偏好在刷新后还在。GPU 不可用时（可以用 VK_ICD_FILENAMES=/nonexistent 启动后端来模拟），改为确认 GPU 一项禁用并写明原因，
// 偏好已经是 GPU 时预览明确报错，验证和导出禁用；在顶栏改用 CPU 后验证、导出与预览恢复。
//
// 前提：使用独立的 Vite + Server，ffmpeg 在 PATH 中。
// 用法：node scripts/render-device-smoke.mjs [--url http://localhost:5173] [--screenshot out.png] [--headed]

import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { launchChrome } from './cdp.mjs';
import { shell, ui, uiJs } from './ui-query.mjs';
import { createWebProject } from './web-project.mjs';

const { values } = parseArgs({
  options: {
    url: { type: 'string', default: 'http://localhost:5173' },
    headed: { type: 'boolean' },
    screenshot: { type: 'string' },
  },
});
const ORIGIN = new URL(values.url).origin;

// ── 素材：4 秒的 WAV、两行逐字打好轴的增强 LRC ──

function makeWav(seconds = 4, sampleRate = 22050) {
  const samples = seconds * sampleRate;
  const buffer = Buffer.alloc(44 + samples * 2);
  buffer.write('RIFF', 0, 'ascii');
  buffer.writeUInt32LE(36 + samples * 2, 4);
  buffer.write('WAVEfmt ', 8, 'ascii');
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36, 'ascii');
  buffer.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++) {
    const t = i / sampleRate;
    buffer.writeInt16LE(Math.round(Math.sin(2 * Math.PI * 440 * t) * 8000 * Math.exp(-(t % 1) * 3)), 44 + i * 2);
  }
  return buffer;
}

const assets = mkdtempSync(join(tmpdir(), 'mako-render-device-smoke-'));
const wavPath = join(assets, '设备冒烟.wav');
const lrcPath = join(assets, '设备冒烟.lrc');
writeFileSync(wavPath, makeWav());
writeFileSync(lrcPath, '[00:00.20]<00:00.20>朝<00:00.60>の<00:01.00>光<00:01.40>\n[00:01.60]<00:01.60>你<00:02.20>好<00:03.00>\n');
const projectName = `设备冒烟 ${Date.now()}`;

// ── 页面操作 ──

const checks = [];
function check(ok, label) {
  checks.push({ ok: !!ok, label });
  console.log(`${ok ? '✓' : '✗'} ${label}`);
  if (!ok) process.exitCode = 1;
}

async function snapshot(page, label) {
  if (!values.screenshot) return;
  await page.eval(`new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))`);
  await writeFile(values.screenshot.replace(/\.png$/, `-${label}.png`), await page.screenshot());
}

/** 旧版准备页缩略图已由任务实时抽帧取代。额外检查下载的视频首帧和末帧确实都能解码。 */
async function downloadAndDecode(page, device) {
  const path = join(assets, `${projectName}.mp4`);
  await ui.click(page, 'button', '下载成片', { scope: '.export-go' });
  const deadline = Date.now() + 60_000;
  while (!existsSync(path)) {
    if (Date.now() > deadline) throw new Error('下载成片未完成');
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  const frames = execFileSync('ffmpeg', [
    '-loglevel', 'error', '-i', path,
    '-vf', 'select=eq(n\\,0)+eq(n\\,119),scale=16:9', '-fps_mode', 'passthrough', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-',
  ]);
  check(frames.length === 2 * 16 * 9 * 3, `下载 ${device} 导出的 MP4，首帧和第 120 帧均可解码`);
}

/** 正式验证：检查帧数填 5（回车提交），再点开始验证。 */
async function startValidation(page) {
  await ui.fill(page, '检查帧数', '5', { enter: true, scope: '[aria-label="正式验证"]' });
  await ui.click(page, 'button', '开始验证', { scope: '[aria-label="正式验证"]' });
}

async function gotoPage(page, value, ready) {
  await shell.goto(page, value);
  await page.waitFor(ready, `切到「${value}」页`);
}

// 顶栏状态胶囊（界面改版 §2.5）：写“已连接，CPU”；点开是渲染设备菜单，菜单只在打开时渲染
const deviceText = `((document.querySelector('.status-chip .status-text')?.textContent ?? '').split('，')[1] ?? '')`;
const menuOpen = `!!document.querySelector('.render-device-menu')`;
const DEVICE_LABEL = { default: '跟随后端默认', cpu: 'CPU', gpu: 'GPU' };
const deviceItem = (value) => `__ui.find('menuitem', ${JSON.stringify(DEVICE_LABEL[value])}, ${value === 'default'}, '.render-device-menu')`;

async function openDeviceMenu(page) {
  if (await page.eval(menuOpen)) return;
  await ui.click(page, 'button', '（渲染设备）', { partial: true, scope: '.app-bar' });
  await page.waitFor(menuOpen, '打开渲染设备菜单');
}

async function closeDeviceMenu(page) {
  if (!(await page.eval(menuOpen))) return;
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await page.waitFor(`!(${menuOpen})`, '关闭渲染设备菜单');
}

/** 打开菜单等检测完，读出三项的文字、设备摘要、是否选中、是否禁用，再关上。 */
async function readDevices(page, what) {
  await openDeviceMenu(page);
  await page.waitFor(uiJs(`const d = ${deviceItem('gpu')}?.querySelector('.menu-desc')?.textContent; return !!d && d !== '还没有检测';`), what, 60_000);
  const devices = await page.eval(
    uiJs(`return JSON.stringify(Object.fromEntries(${JSON.stringify(Object.keys(DEVICE_LABEL))}.map((value) => {
      const el = { default: ${deviceItem('default')}, cpu: ${deviceItem('cpu')}, gpu: ${deviceItem('gpu')} }[value];
      return [value, { label: __ui.text(el), detail: el.querySelector('.menu-desc')?.textContent ?? '', checked: el.getAttribute('aria-checked') === 'true', disabled: __ui.disabled(el) }];
    })));`),
  );
  await closeDeviceMenu(page);
  return JSON.parse(devices);
}

async function chooseDevice(page, value) {
  await openDeviceMenu(page);
  await ui.click(page, 'menuitem', DEVICE_LABEL[value], { partial: value === 'default', scope: '.render-device-menu', what: `渲染设备「${value}」可选` });
  await page.waitFor(`!(${menuOpen})`, '菜单关闭');
}

const previewTitle = `document.querySelector('.preview-panel .preview-title')?.textContent ?? ''`;

// 黑底短样本只有字幕会绘出亮色像素。直接读解码后的同源预览，避免把设备标题当成出图证据。
async function expectCaption(page, device) {
  await page.waitFor(`(${previewTitle}).startsWith('成片 · ${device} · 修订') && (() => {
    const img = document.querySelector('.preview-panel .preview-frame img');
    if (!img?.naturalWidth) return false;
    const canvas = document.createElement('canvas');
    canvas.width = 320;
    canvas.height = 180;
    const context = canvas.getContext('2d');
    context.drawImage(img, 0, 0, 320, 180);
    const pixels = context.getImageData(0, 0, 320, 180).data;
    let lit = 0;
    for (let i = 0; i < pixels.length; i += 4) if (pixels[i] + pixels[i + 1] + pixels[i + 2] > 128) lit++;
    return lit > 10;
  })()`, `${device} 实际预览可见字幕`, 60_000);
}

async function closeCurrentProject(page) {
  await shell.closeProject(page);
  await page.waitFor(`!!document.querySelector('.home')`, '回到首页', 60_000);
}

const settingsOpen = `!!document.querySelector('.project-settings:not([data-exiting])')`;
const check$ = (id) => `document.querySelector('[data-check="${id}"]')?.dataset.level`;

async function createProject(page) {
  await createWebProject(page, { audio: wavPath, lyrics: lrcPath, name: projectName });
  await shell.enterTiming(page);
  await page.waitFor(`document.querySelectorAll('.line-list [role=row]').length === 2`, '接入逐字歌词测试样本', 60_000);
  // 片头是纯黑帧，定位到首句中间才能判断字幕是否实际出图。
  await ui.click(page, 'button', '全曲');
  const rect = await page.eval(`document.querySelector('.timeline-stage-base').getBoundingClientRect().toJSON()`);
  const point = { x: rect.left + rect.width * 0.8 / 4, y: rect.top + 11, button: 'left', clickCount: 1 };
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, buttons: 1 });
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point });
  await page.waitFor(`Math.abs(Number(document.querySelector('.transport-time-cur')?.textContent.split(':').at(-1)) - 0.8) < 0.01`, '定位到第一句中间');
}

/** 进导出页，用修复入口把输出时长定为音频时长。 */
async function openExportReady(page) {
  await shell.goto(page, '导出视频');
  await page.waitFor(`document.querySelector('.export-page')?.dataset.mode === 'prepare' && !document.querySelector('.export-stage')`, '导出准备页');
  await page.waitFor(`${check$('duration')} === 'block'`, '导出页', 30_000);
  await ui.click(page, 'button', '去设置', { scope: '[data-check="duration"]' });
  await page.waitFor(settingsOpen, '修复入口打开工程设置');
  await ui.click(page, 'button', '按音频时长', { scope: '[data-group="duration"]' });
  await page.waitFor(`${check$('duration')} === 'ok'`, '输出时长确定', 20_000);
  await ui.click(page, 'button', '关闭工程设置');
  await page.waitFor(`!document.querySelector('.project-settings')`, '关闭工程设置');
  await page.waitFor(`document.querySelector('.export-sum')?.textContent.includes('120 帧')`, '音频时长对应 120 帧');
  await snapshot(page, 'prepare');
}

async function verifyOutput(page, device) {
  check(
    await ui.read(page, 'switch', '实时抽帧', 'return el.checked;', { scope: '.export-preview-pref' })
      && (await page.eval(`document.querySelector('.export-preview-pref')?.textContent.endsWith('${device}')`)),
    `准备页默认打开实时抽帧，标明 ${device}`,
  );
  await startValidation(page);
  await page.waitFor(`document.querySelector('[aria-label="正式验证"] .job-result[data-state]')?.textContent.includes('验证通过')`, '正式验证完成', 180_000);
  check(
    (await page.eval(`document.querySelector('[aria-label="正式验证"] .job-device')?.textContent`)) === `渲染设备：${device}`,
    `正式验证通过，卡片写“渲染设备：${device}”（任务固定的设备）`,
  );
  check(await page.eval(`document.querySelector('[aria-label="正式验证"] .job-result')?.textContent.includes('普通 5 帧、透明 5 帧')`), '正式验证检查了普通和透明画面各 5 帧');
  await snapshot(page, 'validated');
  await ui.click(page, 'button', '开始导出', { scope: '.export-go' });
  await page.waitFor(`document.querySelector('.export-page')?.dataset.mode === 'monitor' && !!document.querySelector('.export-stage')`, '自动转入导出监控');
  await page.waitFor(`document.querySelector('.export-live-frame img')?.naturalWidth > 0`, `${device} 任务实际抽帧`, 120_000);
  await snapshot(page, 'monitor');
  await page.waitFor(`document.querySelector('[aria-label="导出任务"] .job-result[data-state="succeeded"]')?.textContent.includes('导出完成')`, '导出完成', 300_000);
  const facts = await page.eval(`document.querySelector('[aria-label="导出任务"] .export-facts').textContent`);
  check(
    facts.includes(`设备${device}`) && (await page.eval(`document.querySelector('[aria-label="导出任务"] .job-device')?.textContent`)) === `渲染设备：${device}`,
    `导出完成，卡片和报告摘要都写 ${device}`,
  );

  check(
    facts.includes('120/120') && (await page.eval(`document.querySelector('.export-position')?.textContent.includes('120 / 120 帧')`)),
    `${device} 任务监控与导出报告均显示 120/120 帧`,
  );
  await snapshot(page, 'exported');
  await downloadAndDecode(page, device);
}

const browser = await launchChrome({ headed: values.headed });
let page;
const errors = [];
let restoreLegacy;
try {
  browser.cdp.on((message) => {
    if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.exception?.description ?? 'exception');
    if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') errors.push(message.params.args.map((a) => a.value ?? a.description).join(' '));
  });

  page = await browser.openPage(`${ORIGIN}/`, { width: 1280, height: 720 });
  await page.send('DOM.enable');
  await browser.cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: assets });
  // 从“跟随后端默认”开始。
  await page.eval(`localStorage.removeItem('mako.renderBackend'); location.reload()`);
  await page.waitFor(`document.readyState === 'complete' && ${shell.connected}`, '连接 Server');
  restoreLegacy = await shell.useLegacyPages(page);

  // 1. 状态胶囊的菜单：检测结果与三项
  const devices = await readDevices(page, '检测渲染设备');
  const gpuDetail = devices.gpu.detail;
  const gpuAvailable = !gpuDetail.startsWith('不可用');
  check(
    (await page.eval(deviceText)) === 'CPU' && devices.default.label === '跟随后端默认（CPU）' && devices.default.checked,
    '状态胶囊写“已连接，CPU”；菜单里选中“跟随后端默认（CPU）”',
  );
  check(!!devices.cpu.detail, `CPU 一项有设备摘要（${devices.cpu.detail}）`);
  if (!gpuAvailable) {
    // GPU 不可用（例如用 VK_ICD_FILENAMES=/nonexistent 启动后端）：菜单禁用 GPU；偏好已经是 GPU 时，预览报错且阻止提交，不悄悄用 CPU。
    check(devices.gpu.disabled, `GPU 不可用：这一项禁用并写明原因（${gpuDetail}）`);
    await page.eval(`localStorage.setItem('mako.renderBackend', 'gpu'); location.reload()`);
    await page.waitFor(`document.readyState === 'complete' && ${shell.connected}`, '刷新后重新连接');
    const reloaded = await readDevices(page, '刷新后检测渲染设备');
    check(
      (await page.eval(deviceText)) === 'GPU（不可用）' && !reloaded.gpu.disabled && reloaded.gpu.checked,
      '偏好已经是 GPU：不自动改，胶囊写“GPU（不可用）”，菜单里这一项仍可见可选',
    );

    await createProject(page);
    await gotoPage(page, 'appearance', `!!document.querySelector('.preview-panel')`);
    await page.waitFor(`!!document.querySelector('.preview-panel .preview-retry')`, '外观页预览因设备停住', 60_000);
    await snapshot(page, 'blocked');
    const blocked = await page.eval(`document.querySelector('.preview-panel .preview-frame').textContent`);
    check(
      blocked.includes('渲染设备不可用') && blocked.includes('改用别的渲染设备') && (await page.eval(`!document.querySelector('.preview-panel .preview-frame img')`)),
      `成片预览创建失败：写明设备原因与“重试”，没有用 CPU 出帧（${blocked.slice(0, 60)}…）`,
    );

    await openExportReady(page);
    await page.waitFor(`${check$('device')} === 'block'`, '不可用 GPU 阻断验证与导出', 5000);
    const reason = await page.eval(`document.querySelector('[data-check="device"]').textContent`);
    check(
      reason.includes('GPU') && reason.includes('顶栏') && reason.includes('渲染设备'),
      `准备检查解释 GPU 不可用并给出修复位置（${reason}）`,
    );
    check(
      await ui.read(page, 'button', '开始验证', 'return __ui.disabled(el);', { scope: '[aria-label="正式验证"]' })
        && await ui.read(page, 'button', '开始导出', 'return __ui.disabled(el);', { scope: '.export-go' }),
      '所选 GPU 不可用时不可提交正式验证或导出',
    );

    await chooseDevice(page, 'cpu');
    await page.waitFor(`${check$('device')} !== 'block'`, '明确选择 CPU 后清除阻断');
    check(
      (await page.eval(deviceText)) === 'CPU' && (await page.eval(`localStorage.getItem('mako.renderBackend')`)) === 'cpu',
      '明确选择 CPU 后，顶栏和本机偏好均更新',
    );
    await snapshot(page, 'cpu-prepared');
    await verifyOutput(page, 'CPU');
    await ui.click(page, 'button', '返回编辑', { scope: '.app-bar' });
    await gotoPage(page, 'appearance', `!!document.querySelector('.preview-panel')`);
    await expectCaption(page, 'CPU');
    await snapshot(page, 'cpu-recovered');
    check(true, '在顶栏改用 CPU 后，成片预览恢复出帧（标题写 CPU）');
    await chooseDevice(page, 'default');
    await closeCurrentProject(page);
  } else {
    check(gpuDetail.includes('Vulkan'), `GPU 一项有设备摘要与 Vulkan 版本（${gpuDetail}）`);

    // 2. 新建工程，外观页的成片预览是 CPU 帧
    await createProject(page);
    await gotoPage(page, 'appearance', `!!document.querySelector('.preview-panel')`);
    await expectCaption(page, 'CPU');
    await snapshot(page, 'cpu-preview');
    check(true, `外观页成片预览标题写明设备（${await page.eval(previewTitle)}）`);

    // 3. 选 GPU：已开的预览换设备
    await chooseDevice(page, 'gpu');
    await expectCaption(page, 'GPU');
    check(
      (await page.eval(deviceText)) === 'GPU' && (await page.eval(`localStorage.getItem('mako.renderBackend')`)) === 'gpu',
      '选 GPU：胶囊改成“GPU”并记在本机；已开的成片预览不用重开就换成 GPU 帧',
    );

    await snapshot(page, 'gpu-preview');
    // 外观页的候选试看（一次性渲染）
    await ui.click(page, '.appearance-targets .at.line-row', null);
    await page.waitFor(`(document.querySelector('.appearance-inspector .ihead')?.dataset.path ?? '').includes('第 1 行')`, '选中第 1 行');
    await ui.click(page, 'button', '选择模板…', { scope: '.template-grp' });
    await ui.waitDialog(page, '选择模板');
    await ui.click(page, '.template-picker .template-card[data-template-id="builtin:line-classic"]', null);
    await page.waitFor(`document.querySelector('.picker-trial img[data-sha]')?.naturalWidth > 0 || !!document.querySelector('.picker-trial .preview-error')`, '试看画面', 60_000);
    check(await page.eval(`!!document.querySelector('.picker-trial img[data-sha]')`), '外观页选择器的候选试看在 GPU 下出图');
    await snapshot(page, 'gpu-trial');
    await ui.clickInDialog(page, '取消');
    await ui.waitDialogClosed(page, '选择模板');

    // 4. 编排页的预览与测量、样式库缩略图
    await gotoPage(page, 'orchestration', `!!document.querySelector('.orchestration .preview-panel')`);
    await expectCaption(page, 'GPU');
    await page.waitFor(`!!document.querySelector('.orchestration .canvas-overlay') || !!document.querySelector('.orchestration .canvas-status.err')`, '编排页同帧测量', 60_000);
    check(
      (await page.eval(`!!document.querySelector('.orchestration .canvas-overlay') && !document.querySelector('.orchestration .canvas-status.err')`)),
      '编排页：成片预览是 GPU 帧，同帧测量在 GPU 下出叠加层',
    );
    await snapshot(page, 'gpu-canvas');
    await gotoPage(page, 'library', `!!document.querySelector('.library')`);
    await page.waitFor(`document.querySelectorAll('.library .template-thumb[data-status=ready] img').length > 0`, '样式库缩略图', 60_000);
    check(
      (await page.eval(`document.querySelectorAll('.library .template-thumb[data-status=error]').length`)) === 0,
      `样式库缩略图在 GPU 下照常出图（${await page.eval(`document.querySelectorAll('.library .template-thumb[data-status=ready] img').length`)} 张）`,
    );

    // 5. 准备页写明设备，提交后再展示任务监控和抽帧。
    await openExportReady(page);
    await verifyOutput(page, 'GPU');

    // 6. 改回跟随默认：预览回到 CPU 帧；正在显示的任务结果仍写原来的设备
    await chooseDevice(page, 'default');
    check(
      (await page.eval(`document.querySelector('[aria-label="正式验证"] .job-device')?.textContent`)) === '渲染设备：GPU',
      '改回跟随默认后，已完成验证仍写 GPU',
    );
    await ui.click(page, 'button', '调整导出设置');
    await page.waitFor(`document.querySelector('.export-page')?.dataset.mode === 'prepare' && document.querySelector('.export-preview-pref')?.textContent.endsWith('CPU')`, '下次导出将使用 CPU');
    check(
      (await page.eval(`document.querySelector('[aria-label="导出任务"] .job-device')?.textContent`)) === '渲染设备：GPU',
      '下次导出显示 CPU，已完成导出任务仍记录 GPU',
    );
    await ui.click(page, 'button', '返回编辑', { scope: '.app-bar' });
    await gotoPage(page, 'appearance', `!!document.querySelector('.preview-panel')`);
    await expectCaption(page, 'CPU');
    check((await page.eval(`localStorage.getItem('mako.renderBackend')`)) === null, '改回跟随默认：本机偏好删掉，外观页预览回到 CPU 帧');

    // 7. 偏好在刷新后还在
    await chooseDevice(page, 'gpu');
    await closeCurrentProject(page);
    await page.eval(`location.reload()`);
    await page.waitFor(`document.readyState === 'complete' && ${shell.connected}`, '刷新后重新连接');
    const reloaded = await readDevices(page, '刷新后检测渲染设备');
    check((await page.eval(deviceText)) === 'GPU' && reloaded.gpu.checked, '刷新页面后偏好还是 GPU');
    await chooseDevice(page, 'default');
  }

  if (values.screenshot) {
    await writeFile(values.screenshot, await page.screenshot());
    console.log(`  截图已保存：${values.screenshot}`);
  }
  check(errors.length === 0, `页面没有未处理异常${errors.length ? `：${errors.join(' | ')}` : ''}`);
  console.log(`\n${checks.filter((c) => c.ok).length}/${checks.length} 项通过`);
} catch (error) {
  console.error(`✗ ${error instanceof Error ? error.message : error}`);
  process.exitCode = 1;
  if (page) {
    const failure = join(tmpdir(), 'mako-render-device-smoke-failure.png');
    await writeFile(failure, await page.screenshot()).catch(() => undefined);
    console.error(`  失败时的页面：${failure}`);
    const text = await page.eval(`document.body.innerText`).catch(() => '');
    console.error(`  页面文字：${String(text).slice(0, 600).replace(/\n+/g, ' ⏎ ')}`);
  }
  for (const message of errors) console.error(`  页面异常：${message}`);
} finally {
  await restoreLegacy?.().catch(error => console.warn('恢复旧版设置失败', error));
  await browser.close();
  rmSync(assets, { recursive: true, force: true });
}
