// 样式库与外观页冒烟（W3 设计 §5，W4 设计 §9.5）：从独立桌面测试实例的首页开始。
// 新建工程 → 样式库：内置只读、复制并编辑颜色、保存后重读一致、试样与缩略图（G17：改草稿试样跟着变、不写库）、改名
// → 歌词页与外观页切换时播放头和播放状态保持
// → 外观页：多选两行、选择器灰显不适用的模板、试看（G16：不写工程，帧与应用后相同）、一次应用一条历史（预览帧变化，
//   撤销后帧与应用前相同）、重做
// → 分配管理（G15）：目标浏览器标模板名、停用／启用、库里改模板工程不变、按库里当前版本更新、移除后撤销恢复
// → 文本单元应用逐字强调 → 删除库里的模板后工程里的分配照常（不能再更新）
// → 含效果的模板（W7 设计 §5 第 5～8 条）：样式库里做“波纹”（包材质）和“读来源”（读取输入“翻译”）两个模板，新建工程并造出片段；
//   行上试看与应用、撤销后帧不变；文本单元上灰显；没选来源不能应用，选好后分配写明映射；
//   工程与本句同名配方，停用本句并前往来源层，再返回原句、逐步撤销；
//   应用到默认容器（包括里面的句子）、片段（片段外的句子不变）；时间轴片段轨点选同步；
//   外观来源写明分配和目标，点来源选中那个目标；在样式库中编辑副本，保存并返回试看，应用后撤销 → 删除本次的模板。
//
// 控件按 ARIA 角色和可访问名称找（scripts/ui-query.mjs）；外观目标树的行按 data-target-key 点，检查器的路径在 .ihead 的 data-path 上。
// Web 没有本地工程文件桥，仅检查新建与打开的能力边界并提示改用桌面。效果包取后端 tests/Fixtures/ScriptEffectsV2。
// 个人库里只增删本次创建的模板。
// 工程静帧与试看比较完整 PNG 摘要，连续预览在同一路径比较应用、停用、撤销、重做的像素。
// 用法：node scripts/appearance-smoke.mjs --desktop-port 9386 [--screenshot out.png]

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { connectDesktop, launchChrome } from './cdp.mjs';
import { shell, ui, uiJs } from './ui-query.mjs';
import { packSampleEffect, sampleEffectsDir } from './effect-packages.mjs';

const { values } = parseArgs({
  options: {
    url: { type: 'string', default: 'http://localhost:5173' },
    'desktop-port': { type: 'string' },
    headed: { type: 'boolean' },
    screenshot: { type: 'string' },
  },
});
const ORIGIN = new URL(values.url).origin;

// ── 素材：12 秒 WAV 与四行 LRC（与 editor-smoke 相同） ──

function makeWav(seconds = 12, sampleRate = 22050) {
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
    const envelope = Math.exp(-(t % 1) * 4) * Math.min(1, i / 500, (samples - i) / 500);
    buffer.writeInt16LE(Math.round(Math.sin(2 * Math.PI * 330 * t) * 12000 * envelope), 44 + i * 2);
  }
  return buffer;
}

const assets = mkdtempSync(join(tmpdir(), 'mako-appearance-smoke-'));
const wavPath = join(assets, '外观冒烟.wav');
const lrcPath = join(assets, '外观冒烟.lrc');
writeFileSync(wavPath, makeWav());
writeFileSync(lrcPath, '[00:00.50]朝の光浴びて\n[00:03.00]青い空見上げ\n[00:06.00]Hello karaoke\n[00:09.00]你好，世界\n');
const stamp = Date.now().toString(36);
let fixtureName;
const copyName = `冒烟红-${stamp}`;
const renamed = `冒烟改名-${stamp}`;
const waveName = `冒烟波纹-${stamp}`;
const inputName = `冒烟读来源-${stamp}`;
const inkPath = join(assets, 'CustomInk.mkfx');
const emphasisPath = join(assets, 'WordEmphasis.mkfx');

// ── 页面操作 ──

const checks = [];
function check(ok, label) {
  checks.push({ ok: !!ok, label });
  console.log(`${ok ? '✓' : '✗'} ${label}`);
  if (!ok) process.exitCode = 1;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const blur = (page) => page.eval(`document.activeElement?.blur()`);

// 样式库
const templateName = `document.querySelector('.template-name')?.textContent`;
const detailTags = `[...document.querySelectorAll('.template-detail .phead .tag')].map((t) => t.textContent)`;
const sampleImage = '.template-sample [data-status=ready]:not([data-stale]) :is(canvas, img:not([data-stale]))';
// 试样标题（样本、目标、时刻）加画布说明（“未保存的修改，……”）
const sampleText = `((document.querySelector('.template-sample')?.dataset.title ?? '') + ' ' + (document.querySelector('.template-sample .canvas-hint')?.textContent ?? ''))`;
const readyThumbs = (scope) => `document.querySelectorAll(${JSON.stringify(`${scope} .template-thumb[data-status=ready] img`)}).length`;
const listIdOf = (name) => `[...document.querySelectorAll('.library-list [data-template-id]')].find((i) => i.querySelector('.trow-text b')?.textContent === ${JSON.stringify(name)})?.dataset.templateId`;
const listText = `(document.querySelector('.library-list')?.textContent ?? '')`;

// 外观页
const revision = `(document.querySelector('.status-bar')?.textContent.match(/修订 (\\d+)/) ?? [])[1]`;
const inspPath = `(document.querySelector('.appearance-inspector .ihead')?.dataset.path ?? '')`;
const lineRow = (i) => `document.querySelectorAll('.appearance-targets .at.line-row')[${i}]`;
/** 目标树一行标的模板名（停用时带“（已停用）”）。 */
const rowTemplate = (row) => `(${row})?.querySelector('.asg > span')?.textContent`;
const assignedLines = `document.querySelectorAll('.appearance-targets .at.line-row .asg').length`;
/** 外观目标树里名称为 label 的一行（工程默认、来源、编排对象、片段）。 */
const targetRow = (label) => `[...document.querySelectorAll('.appearance-targets .at')].find((r) => r.querySelector('.tx')?.textContent === ${JSON.stringify(label)})`;
const appRow = `document.querySelector('.appearance-inspector .application-row')`;
const playheadText = `(document.querySelector('.transport-time-cur')?.textContent ?? '')`;

/** 按 CSS 选择器点（真实鼠标）：ui.click 的角色参数也接受选择器，名称不限。 */
const clickAt = (page, selector, opts = {}) => ui.click(page, selector, null, opts);

/** 真实鼠标点元素中心并带修饰键（2 是 Ctrl，8 是 Shift）。 */
async function clickWith(page, selector, modifiers = 0) {
  const p = await page.eval(uiJs(`const el = document.querySelector(${JSON.stringify(selector)}); if (!el) throw new Error(${JSON.stringify(`找不到 ${selector}`)}); return __ui.point(el);`));
  for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
    await page.send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: type === 'mouseMoved' ? 'none' : 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1, modifiers });
  }
}

/** 点外观目标树的一行（行号从 0 起）。 */
async function clickLine(page, i, modifiers = 0) {
  await page.waitFor(`!!${lineRow(i)}`, `第 ${i + 1} 行`, 30_000);
  const key = await page.eval(`${lineRow(i)}.dataset.targetKey`);
  await clickWith(page, `.appearance-targets .at[data-target-key="${key}"]`, modifiers);
}

/** 展开一行的文本单元，点第一个。 */
async function clickFirstToken(page, i) {
  const key = await page.eval(`${lineRow(i)}.dataset.targetKey`);
  if (!(await page.eval(`!!document.querySelector('.appearance-targets .tokchips .tok')`))) await clickAt(page, `.appearance-targets .at[data-target-key="${key}"] button.car`);
  await page.waitFor(`document.querySelectorAll('.appearance-targets .tokchips .tok').length > 0`, '展开文本单元');
  await clickAt(page, '.appearance-targets .tokchips .tok');
}

/** 编排对象的显示：结构或片段。 */
async function showObjects(page, view) {
  const name = view === 'clips' ? '片段' : '结构';
  const opts = { partial: view === 'clips', scope: '.target-objects header' };
  await ui.wait(page, 'button', name, opts);
  if (!(await ui.isSelected(page, 'button', name, opts))) await ui.click(page, 'button', name, opts);
}

/** 选中目标树里名称为 label 的一行，等检查器路径包括 path；view 给出时先切编排对象的显示。 */
async function selectRow(page, label, path, view) {
  if (view) await showObjects(page, view);
  await page.waitFor(`!!${targetRow(label)}`, `目标「${label}」`, 30_000);
  const key = await page.eval(`${targetRow(label)}.dataset.targetKey`);
  await clickWith(page, `.appearance-targets .at[data-target-key="${key}"]`);
  await page.waitFor(`${inspPath}.includes(${JSON.stringify(path)})`, `选中「${label}」`);
}

async function key(page, keyName, code, keyCode, modifiers = 0) {
  for (const type of ['keyDown', 'keyUp']) await page.send('Input.dispatchKeyEvent', { type, key: keyName, code, windowsVirtualKeyCode: keyCode, modifiers });
}

async function gotoPage(page, value, ready) {
  await shell.goto(page, value);
  await page.waitFor(ready, `进入 ${value}`);
}

const currentRevision = (page) => page.eval(revision);

/** 桌面连续预览在 canvas，试看在 PNG。以原始尺寸逐像素比较，避免 PNG 编码器差异。 */
const pixelHash = (selector, expectedFill = null) => `(async () => {
  const el = document.querySelector(${JSON.stringify(selector)});
  if (!el) return '';
  let bytes;
  if (el.dataset.previewTransport === 'shm') {
    // SHM 的 WebGL2 在合成后会清空默认绘图缓冲区。读取当前正在显示的原尺寸纹理，
    // 与 preload 的 uSwizzleBgra 一致还原通道，并恢复原先的只读帧缓冲绑定。
    const gl = el.getContext('webgl2');
    const program = gl?.getParameter(gl.CURRENT_PROGRAM);
    const texture = gl?.getParameter(gl.TEXTURE_BINDING_2D);
    if (!program || !texture) throw new Error('共享内存预览纹理尚未就绪');
    const swizzle = gl.getUniformLocation(program, 'uSwizzleBgra');
    if (!swizzle) throw new Error('无法确定共享内存预览的通道顺序');
    const previous = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING);
    const reader = gl.createFramebuffer();
    if (!reader) throw new Error('无法读取预览纹理');
    try {
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, reader);
      gl.framebufferTexture2D(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
      if (gl.checkFramebufferStatus(gl.READ_FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('预览纹理不完整');
      bytes = new Uint8Array(el.width * el.height * 4);
      gl.readPixels(0, 0, el.width, el.height, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
      if (gl.getError() !== gl.NO_ERROR) throw new Error('读取共享内存预览失败');
      if (gl.getUniform(program, swizzle)) {
        for (let i = 0; i < bytes.length; i += 4) [bytes[i], bytes[i + 2]] = [bytes[i + 2], bytes[i]];
      }
    } finally {
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, previous);
      gl.deleteFramebuffer(reader);
    }
  } else {
    const image = el instanceof HTMLImageElement;
    if (image) await el.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image ? el.naturalWidth : el.width;
    canvas.height = image ? el.naturalHeight : el.height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(el, 0, 0);
    bytes = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  }
  if (!bytes.some(value => value !== 0)) throw new Error('预览帧全透明，无法验证画面');
  // 连续预览切换模板时可能暂时保留上一张 ready 画面，先核实新模板的实际填充像素。
  const fill = ${JSON.stringify(expectedFill)};
  if (fill && !bytes.some((value, i) => i % 4 === 0 && value === fill[0] && bytes[i + 1] === fill[1]
    && bytes[i + 2] === fill[2] && bytes[i + 3] === 255)) return '';
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return [...hash].slice(0, 8).map((x) => x.toString(16).padStart(2, '0')).join('');
})()`;

/** 标题中的修订与时刻必须同时匹配，避免取到上一个播放头位置的帧。 */
async function frameHash(page, label) {
  const rev = await currentRevision(page);
  const title = `document.querySelector('.appearance .preview-title')?.textContent ?? ''`;
  const selector = '.appearance .preview-frame :is(canvas, img)';
  await page.waitFor(
    `!!${playheadText} && (${title}).includes('修订 ${rev} ·') && (${title}).includes(${playheadText}) && !/渲染中|准备中/.test(${title}) && !!document.querySelector('${selector}')`,
    `${label}（修订 ${rev}）`,
    60_000,
  );
  await sleep(200);
  return page.eval(pixelHash(selector));
}

/**
 * 试看用的是静态 PNG，桌面连续流采用另一条成像路径。以同一工程、修订、时刻、设备、
 * 尺寸向页面已连接的正式客户端请求工程静帧，完整比对两张 PNG，不以流的近似色值放宽检查。
 */
async function appliedStill(page, request, timeUs) {
  // 时间轴定位可落在毫秒之间。核对显示时刻，再用候选帧的完整微秒值渲染同一帧。
  if (Math.round(timeUs / 1000) !== 1500) throw new Error(`候选时刻不在 0:01.500，实际为 ${timeUs} µs`);
  const revision = await currentRevision(page);
  return page.eval(`(async () => {
    const url = performance.getEntriesByType('resource').map(e => e.name).find(name =>
      name.includes('/assets/connection-') || name.includes('/src/editor/connection.ts'));
    if (!url) throw new Error('找不到当前工程的客户端模块');
    const connection = await import(url);
    const client = Object.values(connection).find(v => typeof v?.preview?.renderStill === 'function' && typeof v?.clientState === 'function');
    const stream = window.makoGpuPreviewAcceptance?.current();
    const source = stream?.source;
    const size = ${JSON.stringify(request.size)};
    if (!client || source?.kind !== 'project' || source.sourceRevision !== ${JSON.stringify(revision)} ||
        stream.size.width !== size.width || stream.size.height !== size.height) throw new Error('当前成片的修订或尺寸与试看不匹配');
    const still = await client.preview.renderStill({
      projectSessionId: source.sourceId, sourceRevision: source.sourceRevision, size,
      timeUs: '${timeUs}', renderBackend: ${JSON.stringify(request.renderBackend)},
    });
    if (!still.verified || still.frame.sourceRevision !== source.sourceRevision || still.frame.timeUs !== '${timeUs}' ||
        still.frame.width !== size.width || still.frame.height !== size.height) throw new Error('工程静帧回执与请求不匹配');
    return still.sha256;
  })()`);
}

/** 在首页用新建对话框建工程（12 秒 WAV、四行 LRC）。 */
async function newProject(page) {
  fixtureName = `外观冒烟 ${stamp}-${Date.now()}`;
  await shell.newProject(page, { name: fixtureName, audio: wavPath, lyrics: lrcPath });
  await page.waitFor(`document.querySelectorAll('.line-list [role=row]').length === 4`, '工作区显示 4 行', 120_000);
}

/** 关闭工程（不保存）。在样式库里关闭时留在样式库，再从顶栏标志回首页。 */
async function closeProject(page) {
  if (await page.eval(`document.querySelector('.app-bar .project-name')?.textContent`) !== fixtureName) throw new Error('当前工程已切换，停止测试。');
  await shell.closeProject(page);
  if (!(await page.eval(`!!document.querySelector('.home')`))) await ui.click(page, 'button', '首页', { scope: '.app-bar' });
  await page.waitFor(`!!document.querySelector('.home')`, '回到首页');
}

/** 样式库里按名称选中模板。 */
async function selectTemplate(page, name) {
  await page.waitFor(`!!${listIdOf(name)}`, `列表里的 ${name}`);
  const id = await page.eval(listIdOf(name));
  await clickAt(page, `[role=row]:has([data-template-id="${id}"])`);
  await page.waitFor(`${templateName} === ${JSON.stringify(name)}`, `选中 ${name}`);
}

/** 样式库：把选中的模板复制成 name 并进入编辑。 */
async function copyTemplate(page, name) {
  await ui.click(page, 'button', '复制并编辑');
  await ui.waitDialog(page, '复制到我的模板');
  await ui.fill(page, '名称', name, { scope: '@dialog' });
  await ui.clickInDialog(page, '复制');
  await ui.waitDialogClosed(page, '复制到我的模板', { timeout: 30_000 });
  await page.waitFor(`${templateName} === ${JSON.stringify(name)} && !!document.querySelector('.template-tabs')`, `复制为 ${name}`, 30_000);
}

async function copyClassic(page, name) {
  await clickAt(page, '[role=row]:has([data-template-id="builtin:line-classic"])');
  await page.waitFor(`${templateName} === '经典整行'`, '内置详情');
  await copyTemplate(page, name);
}

async function importPackage(page, path, packageId) {
  await ui.setFile(page, '导入效果包…', path);
  await page.waitFor(`!!document.querySelector('.package-pending[data-status=ready]')`, '效果包检查', 60_000);
  await ui.click(page, 'button', '加入模板', { scope: '.package-pending' });
  await page.waitFor(`!!document.querySelector('.package-item[data-package-id="${packageId}"]')`, `加入 ${packageId}`);
}

const dirty = `${detailTags}.includes('未保存')`;
async function saveTemplate(page) {
  await ui.click(page, 'button', '保存', { scope: '.template-actions' });
  await page.waitFor(`${detailTags}[0] === '我的模板' && !${dirty}`, '保存完成', 30_000);
}

/** 底部的提示条可能盖住时间轴：有就点掉。 */
async function dismissToast(page) {
  if (await ui.exists(page, 'button', '关闭提示')) await ui.click(page, 'button', '关闭提示', { timeout: 3_000 }).catch(() => undefined);
  await page.waitFor(`!document.querySelector('.toast-region .toast')`, '提示条消失', 10_000);
}

/** 点时间轴：seconds 秒处，y 是相对画布顶部的偏移（负数从底部算）。 */
async function clickTimeline(page, seconds, y = 10, modifiers = 0) {
  await dismissToast(page);
  const r = await page.eval(`(() => { const r = document.querySelector('.timeline-stage-base').getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; })()`);
  const span = Number(await page.eval(`document.querySelector('.timeline-span')?.textContent.match(/可见 ([\\d.]+) 秒/)?.[1] ?? '12'`));
  for (const type of ['mousePressed', 'mouseReleased']) {
    await page.send('Input.dispatchMouseEvent', { type, x: r.x + r.w * (seconds / span), y: y >= 0 ? r.y + y : r.y + r.h + y, button: 'left', clickCount: 1, modifiers });
  }
}

async function seek(page, seconds) {
  await clickTimeline(page, seconds);
  await page.waitFor(
    `(() => { const m = ${playheadText}.match(/(\\d+):(\\d+\\.\\d+)/); return !!m && Math.abs(Number(m[1]) * 60 + Number(m[2]) - ${seconds}) < 0.15; })()`,
    `定位到 ${seconds} 秒`,
  );
}

const cardOf = (name) => `[...document.querySelectorAll('.template-picker .template-card')].find((c) => c.querySelector('.template-card-name')?.textContent === ${JSON.stringify(name)})`;
const cardReason = (card) => `((${card})?.classList.contains('blocked') ? (${card}).querySelector('.template-card-reason')?.textContent ?? '' : '')`;

/** 打开选择器（“选择模板…”或“换模板…”），等 name 的卡片出来；返回卡片的表达式。 */
async function pickTemplate(page, name) {
  const change = await ui.exists(page, 'button', '换模板…', { scope: '.template-grp' });
  await ui.click(page, 'button', change ? '换模板…' : '选择模板…', { scope: '.template-grp' });
  await ui.waitDialog(page, '选择模板');
  const card = cardOf(name);
  await page.waitFor(`!!${card}`, `选择器里的「${name}」`, 30_000);
  // 等试样选项读到，卡片的适用说明稳定下来。
  await sleep(800);
  return card;
}

async function chooseCard(page, card) {
  const id = await page.eval(`${card}.dataset.templateId`);
  await clickAt(page, `.template-picker .template-card[data-template-id="${id}"]`);
}

async function applyTemplate(page, name, countText) {
  await chooseCard(page, await pickTemplate(page, name));
  await ui.wait(page, 'button', `应用到 ${countText}`, { scope: '@dialog', timeout: 60_000 });
  const before = Number(await currentRevision(page));
  await ui.clickInDialog(page, `应用到 ${countText}`);
  await ui.waitDialogClosed(page, '选择模板', { timeout: 30_000 });
  await page.waitFor(`Number(${revision}) === ${before + 1}`, `应用「${name}」`, 30_000);
}

async function undo(page) {
  const before = Number(await currentRevision(page));
  await blur(page);
  await key(page, 'z', 'KeyZ', 90, 2);
  await page.waitFor(`Number(${revision}) === ${before + 1}`, '撤销', 30_000);
}

/** 外观来源收起时展开。 */
async function openSources(page) {
  if (await ui.exists(page, 'button', '展开外观来源', { scope: '.style-sources' })) await ui.click(page, 'button', '展开外观来源', { scope: '.style-sources' });
}

/** 仅删除本次创建、名称精确匹配的个人模板，不按前缀批量删除。 */
async function deleteTemplate(page, name) {
  if (!name.includes(stamp)) throw new Error('拒绝删除本次测试之外的模板。');
  await selectTemplate(page, name);
  const id = await page.eval(listIdOf(name));
  await ui.menu(page, '模板操作', '删除…');
  await ui.clickInDialog(page, '删除');
  await page.waitFor(`!document.querySelector('.library-list [data-template-id="${id}"]')`, `删除 ${name}`);
}

/** 工程中的旧快照与库中已改色的定义不同。分两次走真实复制、返回和取消，排除误改原模板。 */
async function verifyCopySource(page, latest, applicationId, appliedHash) {
  const before = await currentRevision(page);
  const copy = `${renamed}（副本）`;
  const origin = latest ? '库中最新版' : '工程快照';
  const expectedColor = latest ? '#ffd040' : '#20c040';
  await ui.click(page, 'button', '在样式库中编辑副本', { scope: '.template-grp' });
  await ui.waitDialog(page, '在样式库中编辑副本');
  await ui.wait(page, 'radio', `库中最新版 · ${renamed}`, { scope: '@dialog' });
  if (latest) await ui.click(page, 'radio', `库中最新版 · ${renamed}`, { scope: '@dialog' });
  const checked = await ui.read(page, 'radio', `${origin} · ${renamed}`, 'return el.checked;', { scope: '@dialog' });
  await snapshot(page, latest ? 'copy-latest' : 'copy-snapshot');
  await ui.clickInDialog(page, `复制${origin}并编辑`);
  await page.waitFor(`${templateName} === ${JSON.stringify(copy)} && document.querySelector('.library-return')?.innerText.includes('第 1 行')`, '副本与原目标');
  await ui.wait(page, 'textbox', '未唱颜色');
  const sourceColor = await ui.value(page, '未唱颜色');
  await page.waitFor(`!!document.querySelector('${sampleImage}')`, '已复制的样式试样');
  await snapshot(page, latest ? 'editor-latest' : 'editor-snapshot');
  const originalId = await page.eval(listIdOf(renamed));
  const copyId = await page.eval(listIdOf(copy));
  check(checked && sourceColor === expectedColor && originalId && copyId && originalId !== copyId, `${origin}复制到独立模板，未唱色 ${sourceColor}，预期 ${expectedColor}`);

  await selectTemplate(page, renamed);
  await ui.wait(page, 'button', '回到副本', { scope: '.library-return' });
  await ui.click(page, 'button', '回到副本', { scope: '.library-return' });
  await page.waitFor(`${templateName} === ${JSON.stringify(copy)}`, '回到指定副本');
  await ui.fill(page, '未唱颜色', '#2040c0', { enter: true });
  await page.waitFor(dirty, '副本有修改');
  await ui.click(page, 'button', '保存并返回试看', { scope: '.library-return' });
  await ui.waitDialog(page, '选择模板');
  await page.waitFor(`document.querySelector('.picker-trial h3')?.textContent === ${JSON.stringify('试看 · ' + copy)} && !!document.querySelector('.picker-trial img[data-sha]')`, '返回试看副本');
  await page.waitFor(`!!document.querySelector('.template-picker [data-template-id="${copyId}"] .template-thumb[data-status=ready] img')`, '已选副本的缩略图');
  const returned = await page.eval(`${inspPath}.includes('第 1 行') && document.querySelector('.template-picker .dsub')?.textContent.includes('第 1 行')`);
  await snapshot(page, latest ? 'return-latest' : 'return-snapshot');
  await ui.clickInDialog(page, '取消');
  await ui.waitDialogClosed(page, '选择模板');
  const retained = await page.eval(`${appRow}?.dataset.applicationId === ${JSON.stringify(applicationId)} && ${revision} === ${JSON.stringify(before)}`);
  check(returned && candidate?.templateId === copyId && retained && await frameHash(page, '取消副本试看') === appliedHash,
    `${origin}副本返回原第 1 行，取消试看后工程修订、分配与画面不变`);
  await gotoPage(page, 'library', `!!document.querySelector('.library-list')`);
  await selectTemplate(page, copy);
  const savedCopy = await ui.value(page, '未唱颜色');
  await selectTemplate(page, renamed);
  const savedOriginal = await ui.value(page, '未唱颜色');
  check(savedCopy === '#2040c0' && savedOriginal === '#ffd040' && await page.eval(listIdOf(renamed)) === originalId,
    `只改了${origin}的副本（${savedCopy}），原模板仍为 ${savedOriginal}，ID 不变`);
  await deleteTemplate(page, copy);
  await gotoPage(page, 'appearance', `!!${appRow} && ${inspPath}.includes('第 1 行')`);
}

/** 同名配方同时存在于工程和本句，必须按分配身份单独调节。 */
async function verifyRecipeLayers(page, inputSelect) {
  const localId = await page.eval(`${appRow}.dataset.applicationId`);
  await selectRow(page, '工程默认', '工程默认');
  await chooseCard(page, await pickTemplate(page, inputName));
  await ui.click(page, 'select', inputSelect, { scope: '@dialog' });
  await clickAt(page, '[role=option][data-key="primary"]');
  const start = Number(await currentRevision(page));
  await ui.clickInDialog(page, '应用到 工程默认');
  await ui.waitDialogClosed(page, '选择模板');
  await page.waitFor(`Number(${revision}) === ${start + 1} && !!${appRow}`, '工程默认分配');
  const parentId = await page.eval(`${appRow}.dataset.applicationId`);
  await clickLine(page, 3);
  await page.waitFor(`${appRow}?.dataset.applicationId === ${JSON.stringify(localId)}`, '返回本句分配');
  await ui.click(page, 'tab', '效果参数');
  const local = `document.querySelector('.fx-card .fx-status')`;
  const upper = `document.querySelector('.fx-inherited-card')`;
  const inherited = `${upper}?.innerText.includes('工程默认') && ${upper}?.innerText.includes(${JSON.stringify(inputName)}) &&
    ${upper}?.querySelector('.fx-status')?.dataset.enabled === 'true' && ${upper}?.innerText.includes('1/1 已启用')`;
  await page.waitFor(`${local}?.dataset.enabled === 'true' && ${inherited}`, '本句和工程配方同时可见');
  check(localId !== parentId && await page.eval(`document.querySelector('.fx-scope')?.innerText.includes('当前帧是否可见请看预览')`),
    '本句和上层同名配方都有独立分配，状态提示区分启用和当前帧可见性');
  await snapshot(page, 'recipe-layers');
  await clickAt(page, '.fx-card-controls [role=switch]');
  await page.waitFor(`Number(${revision}) === ${start + 2} && ${local}?.textContent === '单独停用' && ${inherited}`, '只关闭本句');
  await ui.click(page, 'button', '查看上层来源', { partial: true, scope: '.fx-scope' });
  await snapshot(page, 'recipe-inherited');
  await ui.click(page, 'button', '前往来源层调整', { scope: '.fx-inherited-card' });
  await page.waitFor(`${appRow}?.dataset.applicationId === ${JSON.stringify(parentId)} && ${local}?.dataset.enabled === 'true' &&
    ${inspPath}.includes('工程默认') && !!document.querySelector('.fx-return')`, '来源层仍启用');
  await snapshot(page, 'recipe-parent');
  await ui.click(page, 'button', '返回 主歌词 / 第 4 行', { scope: '.fx-return' });
  await page.waitFor(`${appRow}?.dataset.applicationId === ${JSON.stringify(localId)} && ${local}?.textContent === '单独停用' && ${inherited}`, '返回本句');
  check(Number(await currentRevision(page)) === start + 2, '停用本句不会停用工程配方，跳到来源层再返回原句不产生新历史');
  await undo(page);
  await page.waitFor(`${local}?.dataset.enabled === 'true' && ${inherited}`, '撤销本句停用');
  await undo(page);
  await page.waitFor(`!${upper} && ${local}?.dataset.enabled === 'true' && ${appRow}?.dataset.applicationId === ${JSON.stringify(localId)}`, '只撤销工程效果');
  check(true, '逐步撤销还原本句开关、移除工程分配，原本句分配 ID 不变');
  await ui.click(page, 'tab', '基础样式', { partial: true });
}

async function snapshot(page, suffix) {
  if (!values.screenshot) return;
  await sleep(700);
  await writeFile(values.screenshot.replace(/\.png$/, `-${suffix}.png`), await page.screenshot());
}

const browser = values['desktop-port'] ? await connectDesktop({ port: values['desktop-port'] }) : await launchChrome({ headed: values.headed });
let page;
const errors = [];
let candidate;
let copied = false;
try {
  browser.cdp.on((message) => {
    if (message.method === 'Network.requestWillBeSent' && message.sessionId === page?.sessionId) {
      const { request } = message.params;
      if (request.method === 'POST' && request.url.endsWith('/preset-application-previews')) {
        candidate = JSON.parse(request.postData);
      }
    }
    if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.exception?.description ?? 'exception');
    if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') {
      errors.push(message.params.args.map((a) => a.value ?? a.description).join(' '));
    }
  });

  page = await browser.openPage(`${ORIGIN}/`, { width: 1440, height: 900 });
  await page.send('DOM.enable');
  await page.send('Network.enable');
  // 数歌词窗口的读取次数（W4 设计 §2.5）：资源计时的缓冲区默认只有 250 条。
  await page.eval(`performance.setResourceTimingBufferSize(100000)`);
  await shell.requireProjectHome(page);
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false });

  // 1. 新建工程
  await newProject(page);
  check(await ui.exists(page, 'button', '外观') && await ui.exists(page, 'button', '样式库'), '新建工程（4 行），顶栏出现“外观”“样式库”');
  // 桌面连续预览与试看的静帧显式使用同一渲染设备，逐像素比较。
  await ui.click(page, 'button', '（渲染设备）', { partial: true, scope: '.app-bar' });
  await page.waitFor(`!!document.querySelector('.render-device-menu')`, '设备菜单');
  await ui.click(page, 'menuitem', 'GPU', { scope: '.render-device-menu' });
  await page.waitFor(`!document.querySelector('.render-device-menu')`, '设备菜单关闭');


  // 2. 样式库：内置只读；复制并编辑；保存后重读一致；改名
  await gotoPage(page, 'library', `!!document.querySelector('.library-list [data-template-id="builtin:line-classic"]')`);
  await clickAt(page, '[role=row]:has([data-template-id="builtin:line-classic"])');
  await page.waitFor(`${templateName} === '经典整行'`, '内置详情');
  await ui.wait(page, 'button', '复制并编辑');
  const readOnly = !(await ui.exists(page, 'button', '保存', { scope: '.template-actions' })) && !(await ui.exists(page, 'textbox', '未唱颜色'));
  check(readOnly, '内置模板只读：只有“复制并编辑”，没有可编辑的表单');
  await copyTemplate(page, copyName);
  copied = true;
  await ui.fill(page, '未唱颜色', '#20c040', { enter: true });
  await ui.fill(page, '已唱颜色', '#ff2020', { enter: true });
  await saveTemplate(page);
  // 回到内置再选回来：详情按新的库修订重读。
  await clickAt(page, '[role=row]:has([data-template-id="builtin:line-classic"])');
  await page.waitFor(`${templateName} === '经典整行'`, '切到内置');
  await selectTemplate(page, copyName);
  await ui.wait(page, 'textbox', '未唱颜色');
  const colors = [await ui.value(page, '未唱颜色'), await ui.value(page, '已唱颜色')];
  check(colors[0] === '#20c040' && colors[1] === '#ff2020', `复制内置模板并改颜色，保存后重读的定义与草稿一致（${colors.join('、')}）`);

  // 2b. 样式库试样（G17）：缩略图；草稿改动后试样跟着变，不写库；放弃修改后回到已保存的画面
  await page.waitFor(`!!document.querySelector('${sampleImage}')`, '试样', 60_000);
  const savedSample = await page.waitFor(pixelHash(sampleImage, [0x20, 0xc0, 0x40]), '加载已保存的未唱填充', 60_000);
  await page.waitFor(`${readyThumbs('.library-list')} >= 3`, '样式库列表缩略图', 60_000);
  const libraryWrites = () => page.eval(`performance.getEntriesByType('resource').filter((e) => e.name.includes('/template-libraries/personal/commands')).length`);
  const writesBefore = await libraryWrites();
  await ui.fill(page, '未唱颜色', '#2040c0', { enter: true });
  const draftSample = await page.waitFor(`(async () => { const sha = await ${pixelHash(sampleImage, [0x20, 0x40, 0xc0])}; return ${sampleText}.includes('未保存的修改') && sha && sha !== ${JSON.stringify(savedSample)} && sha; })()`, '草稿试样', 60_000);
  const writesAfter = await libraryWrites();
  await ui.click(page, 'button', '放弃修改', { scope: '.template-actions' });
  await page.waitFor(`(async () => !${sampleText}.includes('未保存的修改') && await ${pixelHash(sampleImage)} === ${JSON.stringify(savedSample)})()`, '放弃修改后的试样', 60_000);
  check(
    writesAfter === writesBefore,
    `样式库试样：列表有缩略图；改草稿颜色后试样变化（${savedSample.slice(0, 16)} → ${draftSample.slice(0, 16)}），没有写库；放弃修改后回到已保存的画面`,
  );
  await ui.menu(page, '模板操作', '改名…');
  await ui.waitDialog(page, '模板改名');
  await ui.fill(page, '名称', renamed, { scope: '@dialog' });
  await ui.clickInDialog(page, '改名');
  await ui.waitDialogClosed(page, '模板改名', { timeout: 30_000 });
  await page.waitFor(`${templateName} === ${JSON.stringify(renamed)}`, '改名后');
  check(await page.eval(`${listText}.includes(${JSON.stringify(renamed)})`), `改名：列表与详情都显示“${renamed}”`);
  await snapshot(page, 'library');

  // 3. 歌词页与外观页共用播放器：定位、播放，切换页面后播放头和播放状态保持
  await gotoPage(page, 'appearance', `!!document.querySelector('.appearance .timeline-stage-base')`);
  await ui.click(page, 'button', '全曲', { scope: '.appearance .timeline-toolbar' });
  await sleep(200);
  await clickTimeline(page, 1.5);
  await page.waitFor(`${playheadText}.startsWith('0:01.5')`, '定位到 1.5 秒');
  await gotoPage(page, 'lyrics', `!!document.querySelector('.line-list')`);
  const kept = await page.eval(playheadText);
  await ui.click(page, 'button', '播放', { scope: '.transport' });
  await sleep(400);
  await gotoPage(page, 'appearance', `!!document.querySelector('.appearance')`);
  await sleep(400);
  const playing = await ui.exists(page, 'button', '暂停', { scope: '.transport' });
  await ui.click(page, 'button', '暂停', { scope: '.transport' });
  check(kept.startsWith('0:01.5') && playing, `切换页面：播放头保持（${kept}），歌词页开始播放后到外观页仍在播放`);
  // 回到 1.5 秒，后面的预览帧都取这个时刻。播放时视口跟着播放头走，先回到“全曲”。
  await ui.click(page, 'button', '全曲', { scope: '.appearance .timeline-toolbar' });
  await sleep(200);
  await clickTimeline(page, 1.5);
  await page.waitFor(`${playheadText}.startsWith('0:01.5')`, '回到 1.5 秒');
  const h0 = await frameHash(page, '应用前的帧');

  // 4. 多选两行，选择器灰显不适用的模板，一次应用
  await clickLine(page, 0);
  await clickLine(page, 1, 2);
  await page.waitFor(`${inspPath}.includes('第 1、2 行')`, '选中两行');
  await ui.click(page, 'button', '选择模板…', { scope: '.template-grp' });
  await ui.waitDialog(page, '选择模板');
  const tokenCard = `document.querySelector('.template-picker .template-card[data-template-id="builtin:token-highlight"]')`;
  await page.waitFor(`!!${tokenCard}`, '选择器卡片');
  const reason = await page.eval(cardReason(tokenCard));
  check(reason === '文本单元用途，只能用于文本单元或文本块', `不适用的模板灰显并写明原因：“逐字强调”用在行上（${reason}）`);
  const before = Number(await currentRevision(page));
  await chooseCard(page, cardOf(renamed));
  // 试看（G16）：当前修订、播放头时刻的候选帧，不写工程。
  await page.waitFor(`!!document.querySelector('.picker-trial img[data-sha]') && ${readyThumbs('.template-picker')} >= 2`, '试看画面与卡片缩略图', 60_000);
  const trial = await page.eval(`(() => {
    const t = document.querySelector('.picker-trial');
    return { title: t.querySelector('h3').textContent, tag: t.querySelector('.tag')?.textContent ?? '', caption: t.querySelector('.pvcap')?.textContent ?? '', sha: t.querySelector('img').dataset.sha, timeUs: Number(t.querySelector('img').dataset.timeUs), revision: ${revision} };
  })()`);
  const request = candidate;
  await snapshot(page, 'picker');
  const windowReads = () => page.eval(`performance.getEntriesByType('resource').filter((e) => e.name.includes('/lyrics/window')).length`);
  const readsBefore = await windowReads();
  await ui.clickInDialog(page, '应用到 2 行');
  await ui.waitDialogClosed(page, '选择模板', { timeout: 30_000 });
  await page.waitFor(`${assignedLines} === 2`, '应用后');
  const h1 = await frameHash(page, '应用后的帧');
  const appliedPng = await appliedStill(page, request, trial.timeUs);
  check(
    trial.title === `试看 · ${renamed}` &&
      trial.tag === '没有写入工程' &&
      trial.caption === '2 行，0:01.500' &&
      Number(request?.expectedProjectRevision) === before &&
      request.targets.length === 2 && request.targets.every(target => target.kind === 'line') &&
      Number(trial.revision) === before &&
      trial.sha === appliedPng,
    `选择器试看：标明模板、目标与时刻（${trial.caption}），没有写入工程（修订仍是 ${trial.revision}）；试看与应用后同一时刻工程静帧的 PNG 一致（${trial.sha.slice(0, 16)} → ${appliedPng.slice(0, 16)}）；卡片有缩略图`,
  );
  const reread = (await windowReads()) - readsBefore;
  check(
    Number(await currentRevision(page)) === before + 1 && h1 !== h0 && reread === 0,
    `两行一次应用：修订 ${before} → ${before + 1}（一条历史），预览帧变化，目标浏览器两行标出模板名；只涉及分配，没有重读歌词（歌词窗口读取 ${reread} 次）`,
  );
  await snapshot(page, 'applied');
  await ui.click(page, 'button', '撤销', { scope: '.applied-banner' });
  await page.waitFor(`${assignedLines} === 0`, '撤销后');
  const h2 = await frameHash(page, '撤销后的帧');
  check(h2 === h0, `撤销一次就整体还原，预览帧 SHA 与应用前相同（${h0}）`);
  await blur(page);
  await key(page, 'z', 'KeyZ', 90, 2 | 8);
  await page.waitFor(`${assignedLines} === 2`, '重做后');
  check((await frameHash(page, '重做后的帧')) === h1, 'Ctrl+Shift+Z 重做后两行的分配和画面都回来');

  // 5. 分配管理（G15）
  await clickLine(page, 0);
  await page.waitFor(`!!${appRow} && ${appRow}.textContent.includes(${JSON.stringify(renamed)})`, '检查器列出分配');
  const applicationId = await page.eval(`${appRow}.dataset.applicationId`);
  check(await ui.exists(page, 'button', '换模板…', { scope: '.template-grp' }), '单选第 1 行：检查器列出直接分配的模板，按钮变成“换模板…”');
  await clickAt(page, '.application-row [role=switch]');
  await page.waitFor(`!!document.querySelector('.application-row.disabled')`, '停用后');
  const disabledHash = await frameHash(page, '停用后的帧');
  const disabledLabel = await page.eval(rowTemplate(lineRow(0)));
  check(disabledHash === h0 && disabledLabel?.endsWith('（已停用）'), `停用：画面回到应用前，目标浏览器注明“${disabledLabel}”`);
  await clickAt(page, '.application-row [role=switch]');
  await page.waitFor(`!!document.querySelector('.application-row:not(.disabled)')`, '启用后');
  check((await frameHash(page, '启用后的帧')) === h1, '启用：画面回到应用后');

  await gotoPage(page, 'library', `!!document.querySelector('.library-list')`);
  await selectTemplate(page, renamed);
  await ui.fill(page, '未唱颜色', '#ffd040', { enter: true });
  await saveTemplate(page);
  await gotoPage(page, 'appearance', `!!document.querySelector('.appearance')`);
  check((await frameHash(page, '库修改后的帧')) === h1, '库与工程独立：在样式库改了已应用的模板，工程的预览帧不变');
  await verifyCopySource(page, false, applicationId, h1);
  await verifyCopySource(page, true, applicationId, h1);
  const updateHint = await ui.read(page, 'button', '更新', "return el.closest('[title]')?.title;", { scope: '.application-row' });
  check(updateHint === '用库中最新版更新这份工程快照，原模板保持不变', `更新说明：“${updateHint}”`);
  const beforeUpdate = Number(await currentRevision(page));
  const writesBeforeUpdate = await libraryWrites();
  await ui.click(page, 'button', '更新', { scope: '.application-row' });
  await page.waitFor(`Number(${revision}) === ${beforeUpdate + 1}`, '更新后');
  await page.waitFor(`document.querySelector('.toast-region')?.innerText.includes(${JSON.stringify('已更新“' + renamed + '”的工程快照')})`, '反馈已更新工程快照');
  await snapshot(page, 'updated-snapshot');
  const h3 = await frameHash(page, '更新后的帧');
  check(h3 !== h1 && (await page.eval(`${appRow}.dataset.applicationId`)) === applicationId && await libraryWrites() === writesBeforeUpdate, '“更新”只替换工程快照：一条历史，画面变化，分配 ID 不变，没有写库');
  await ui.click(page, 'button', '更新', { scope: '.application-row' });
  await page.waitFor(`document.querySelector('.status-bar .notice')?.textContent.includes('已经是库里的当前版本')`, '无变化提示');
  check(Number(await currentRevision(page)) === beforeUpdate + 1, '再点“更新”：内容相同，没有新历史，提示“已经是库里的当前版本”');
  await snapshot(page, 'application');

  await ui.click(page, 'button', '移除', { scope: '.application-row' });
  await page.waitFor(`!${appRow} && !${rowTemplate(lineRow(0))}`, '移除后');
  await undo(page);
  await page.waitFor(`!!${appRow}`, '撤销移除');
  check((await page.eval(`${appRow}.dataset.applicationId`)) === applicationId, '移除分配后 Ctrl+Z 撤销，分配以原 ID 回来');

  // 6. 文本单元：经典整行不能用，逐字强调可以
  await clickFirstToken(page, 0);
  await page.waitFor(`${inspPath}.includes('「')`, '选中文本单元');
  await ui.click(page, 'button', '选择模板…', { scope: '.template-grp' });
  await ui.waitDialog(page, '选择模板');
  const lineCard = `document.querySelector('.template-picker .template-card[data-template-id="builtin:line-classic"]')`;
  await page.waitFor(`!!${lineCard} && !!document.querySelector('.template-picker .template-card[data-template-id="builtin:token-highlight"]:not(.blocked)')`, '选择器卡片');
  const lineReason = await page.eval(cardReason(lineCard));
  await clickAt(page, '.template-picker .template-card[data-template-id="builtin:token-highlight"]');
  await ui.clickInDialog(page, '应用到 1 个文本单元');
  await ui.waitDialogClosed(page, '选择模板', { timeout: 30_000 });
  await page.waitFor(`!!document.querySelector('.appearance-targets .tok.has-template')`, '文本单元应用后');
  check(lineReason.startsWith('含文本单元不能用的属性'), `文本单元：“经典整行”灰显（${lineReason}），“逐字强调”应用后单元带模板标记`);

  // 7. 删除库里的模板：工程里的分配是固定副本，照常存在，只是不能再更新
  await gotoPage(page, 'library', `!!document.querySelector('.library-list')`);
  await selectTemplate(page, renamed);
  await ui.menu(page, '模板操作', '删除…');
  await ui.clickInDialog(page, '删除');
  await page.waitFor(`!${listText}.includes(${JSON.stringify(renamed)})`, '删除后');
  copied = false;
  await gotoPage(page, 'appearance', `!!document.querySelector('.appearance')`);
  await clickLine(page, 0);
  await page.waitFor(`!!${appRow} && !!${appRow}.querySelector('.ablocked')`, '不能更新的说明');
  const blockedNote = await page.eval(`${appRow}.textContent.includes(${JSON.stringify(renamed)}) && ${appRow}.querySelector('.ablocked').textContent`);
  const updateDisabled = await ui.read(page, 'button', '更新', 'return __ui.disabled(el);', { scope: '.application-row' });
  check(blockedNote === '库里已经没有这个模板，不能更新。' && updateDisabled, '删除库里的模板后，工程里的分配照常显示，“更新”不可用并说明原因');

  // 8. 含效果的模板（W7 设计 §5 第 5～8 条）
  if (!sampleEffectsDir()) {
    console.log('[skipped] 找不到后端的 tests/Fixtures/ScriptEffectsV2，跳过含效果模板的部分。');
  } else {
    writeFileSync(inkPath, packSampleEffect('CustomInk'));
    writeFileSync(emphasisPath, packSampleEffect('WordEmphasis'));

    // 8a. 样式库：“波纹”把未唱填充换成包材质；“读来源”加一个读取输入“翻译”的逐字强调
    await gotoPage(page, 'library', `!!document.querySelector('.library-list [data-template-id="builtin:line-classic"]')`);
    await copyClassic(page, waveName);
    copied = true;
    await ui.click(page, 'tab', '材质');
    await page.waitFor(`!!document.querySelector('.slot-material')`, '材质页签');
    await importPackage(page, inkPath, 'makokara.v2.custom-ink');
    await ui.click(page, 'button', '未唱填充', { scope: '.slot-buttons' });
    await ui.click(page, 'button', '效果包', { scope: '.slot-material .material-kind' });
    await page.waitFor(`document.querySelector('.slot-material')?.dataset.kind === 'package'`, '未唱填充换成包材质');
    await saveTemplate(page);
    await copyClassic(page, inputName);
    await ui.click(page, 'tab', '效果');
    await importPackage(page, emphasisPath, 'makokara.v2.word-emphasis');
    await ui.click(page, 'button', '加效果', { scope: '.add-effect' });
    await page.waitFor(`document.querySelectorAll('.recipe-item').length === 1`, '效果已加');
    await ui.choose(page, '读取', '指定输入', { scope: '.recipe-fields' });
    await ui.fill(page, '输入名', '翻译', { scope: '.recipe-fields', enter: true });
    await page.waitFor(`!document.querySelector('.template-problem')`, '填好输入名');
    await saveTemplate(page);
    const listed = await page.eval(listText);
    check(listed.includes(waveName) && listed.includes(inputName), `样式库：“${waveName}”的未唱填充用包材质，“${inputName}”的逐字强调读取输入“翻译”，都已保存`);

    // 8b. 新工程：第 2～3 句套单行居中（得到片段“歌词段布局”）。
    await closeProject(page);
    await newProject(page);
    await page.waitFor(`Number(${revision}) === 0`, '第二个工程从修订 0 开始');
    // 生产构建没有 Vite 源码入口。用时间轴真实选中两句，预演通过后再建立片段。
    await gotoPage(page, 'orchestration', `!!document.querySelector('.orchestration .timeline-stage-base')`);
    await ui.click(page, 'button', '全曲');
    await clickTimeline(page, 4.5, 37);
    await clickTimeline(page, 7.5, 37, 8);
    await page.waitFor(`document.querySelector('.assign-range .tag')?.textContent === '已选第 2～3 句'`, '选中第 2～3 句');
    await ui.click(page, 'button', '快速布局…');
    await ui.waitDialog(page, '快速布局 · 主歌词');
    await ui.click(page, 'radio', '单行居中', { scope: '@dialog' });
    const seeded = Number(await currentRevision(page)) + 1;
    await ui.clickInDialog(page, '套用到第 2～3 句');
    await ui.waitDialogClosed(page, '快速布局 · 主歌词');
    await page.waitFor(`Number(${revision}) === ${seeded} && document.querySelector('.clip-list')?.textContent.includes('歌词段布局')`, '建立第 2～3 句的片段');
    await gotoPage(page, 'appearance', `document.querySelectorAll('.appearance-targets .at.line-row').length === 4 && Number(${revision}) === ${seeded}`);
    await ui.click(page, 'button', '全曲', { scope: '.appearance .timeline-toolbar' });
    await sleep(200);

    // 8c. 行：含效果的模板试看与应用，一条历史，撤销后帧与应用前相同；外观来源写明分配和行
    await clickLine(page, 0);
    await page.waitFor(`${inspPath}.includes('第 1 行')`, '选中第 1 行');
    await seek(page, 1.5);
    const w0 = await frameHash(page, '应用前的帧');
    await chooseCard(page, await pickTemplate(page, waveName));
    await page.waitFor(`!!document.querySelector('.picker-trial img[data-sha]')`, '试看画面', 60_000);
    const { sha: waveTrial, timeUs } = await page.eval(`({ ...document.querySelector('.picker-trial img[data-sha]').dataset })`);
    const waveRequest = candidate;
    const wr = Number(await currentRevision(page));
    await ui.clickInDialog(page, '应用到 1 行');
    await ui.waitDialogClosed(page, '选择模板', { timeout: 30_000 });
    await page.waitFor(`Number(${revision}) === ${wr + 1}`, '应用波纹');
    const w1 = await frameHash(page, '应用后的帧');
    const wavePng = await appliedStill(page, waveRequest, Number(timeUs));
    check(w1 !== w0 && waveTrial === wavePng, `含效果的模板应用到行：试看与应用后的工程静帧 PNG 相同（${waveTrial.slice(0, 16)} → ${wavePng.slice(0, 16)}），一条历史（修订 ${wr} → ${wr + 1}），连续预览画面变化`);
    await openSources(page);
    // 组里各属性来源相同时合成一行：“未唱填充”组写一行“分配“…”（第 1 行）”（“来自……”和属性路径在悬停说明里）。
    const lineSource = `分配“${waveName}”（第 1 行）`;
    const unsungGroup = `[...document.querySelectorAll('.style-sources .source-group')].find((g) => g.querySelector('dt')?.textContent === '未唱填充')`;
    await page.waitFor(`[...(${unsungGroup})?.querySelectorAll('.source-row') ?? []].some((r) => r.textContent.includes(${JSON.stringify(lineSource)}))`, '外观来源', 30_000);
    await page.eval(`(${unsungGroup}).scrollIntoView({ block: 'center' })`);
    await snapshot(page, 'material-source');
    check(true, `外观来源：选中第 1 行，“未唱填充”写“${lineSource}”`);
    await undo(page);
    check((await frameHash(page, '撤销后的帧')) === w0, '撤销后帧与应用前相同');

    // 8d. 文本单元：灰显并写明原因
    await clickFirstToken(page, 0);
    await page.waitFor(`${inspPath}.includes('「')`, '选中文本单元');
    const tokenWave = await pickTemplate(page, waveName);
    const tokenReason = await page.eval(cardReason(tokenWave));
    check(!!tokenReason, `文本单元上“${waveName}”灰显：${tokenReason}`);
    await ui.clickInDialog(page, '取消');
    await ui.waitDialogClosed(page, '选择模板');

    // 8e. 来源输入：没选来源前不能应用；选好后应用，分配写明映射
    await clickLine(page, 3);
    await page.waitFor(`${inspPath}.includes('第 4 行')`, '选中第 4 行');
    await chooseCard(page, await pickTemplate(page, inputName));
    const inputSelect = '“翻译”读取的来源';
    await ui.wait(page, 'select', inputSelect, { scope: '@dialog', timeout: 60_000 });
    const unmapped = {
      text: await page.eval(`document.querySelector('.picker-inputs')?.textContent ?? ''`),
      blocked: await ui.read(page, 'button', '应用到 1 行', 'return __ui.disabled(el);', { scope: '@dialog' }),
    };
    await ui.click(page, 'select', inputSelect, { scope: '@dialog' });
    await clickAt(page, '[role=option][data-key="primary"]');
    await ui.wait(page, 'button', '应用到 1 行', { scope: '@dialog', timeout: 60_000 });
    const ir = Number(await currentRevision(page));
    await ui.clickInDialog(page, '应用到 1 行');
    await ui.waitDialogClosed(page, '选择模板', { timeout: 30_000 });
    await page.waitFor(`Number(${revision}) === ${ir + 1}`, '应用读来源');
    await page.waitFor(`(document.querySelector('.application-row .application-inputs')?.textContent ?? '').includes('读取：翻译 →')`, '分配写明映射');
    const mapping = await page.eval(`document.querySelector('.application-row .application-inputs').textContent`);
    check(unmapped.blocked && unmapped.text.includes('需要读取：翻译'), `需要来源输入的模板：没选来源前不能应用（${unmapped.text.slice(0, 40)}…），选好后应用，分配写明“${mapping.trim()}”`);
    await verifyRecipeLayers(page, inputSelect);
    await undo(page);
    await page.waitFor(`!${appRow} && ${assignedLines} === 0`, '撤销原第 4 行配方');

    // 8f. 编排对象：默认容器（包括里面的句子）、片段；时间轴片段轨点选同步
    await selectRow(page, '常规', '常规', 'structure');
    await seek(page, 1.5);
    await applyTemplate(page, waveName, '这个容器');
    const c1 = await frameHash(page, '应用到默认容器后的帧');
    check(c1 !== w0 && (await page.eval(rowTemplate(targetRow('常规')))) === waveName, `应用到默认容器（包括里面的句子）：第 1 句变化（${w0} → ${c1}），目标浏览器标出模板名`);
    await clickLine(page, 0);
    await page.waitFor(`${inspPath}.includes('第 1 行')`, '选中第 1 行');
    await openSources(page);
    const nodeSource = `分配“${waveName}”（画面 / 常规）`;
    await ui.click(page, 'button', nodeSource, { partial: true, scope: '.style-sources', timeout: 30_000 });
    await page.waitFor(`${targetRow('常规')}?.classList.contains('sel')`, '点来源选中容器', 10_000);
    check(true, `外观来源：第 1 行写“${nodeSource}”，点它选中“常规”`);
    await undo(page);

    await selectRow(page, '歌词段布局', '歌词段布局', 'clips');
    await seek(page, 4.5);
    const k0 = await frameHash(page, '第 2 句');
    await applyTemplate(page, waveName, '这个片段');
    const k1 = await frameHash(page, '应用到片段后的第 2 句');
    await seek(page, 1.5);
    const k2 = await frameHash(page, '应用到片段后的第 1 句');
    check(k1 !== k0 && k2 === w0, `应用到片段：片段里的第 2 句变化（${k0} → ${k1}），片段外的第 1 句不变`);

    await selectRow(page, '工程默认', '工程默认');
    await clickTimeline(page, 4.5, -10);
    await page.waitFor(`${targetRow('歌词段布局')}?.classList.contains('sel')`, '片段轨点选同步', 10_000);
    check(true, '在时间轴片段轨上点选片段，目标浏览器同步选中');

    await snapshot(page, 'objects');

    // 8g. 在样式库中编辑副本：改描边，保存并返回试看，应用后撤销
    await clickLine(page, 3);
    await page.waitFor(`${inspPath}.includes('第 4 行')`, '选中第 4 行');
    await applyTemplate(page, waveName, '1 行');
    await ui.click(page, 'button', '在样式库中编辑副本', { scope: '.template-grp' });
    await ui.clickInDialog(page, '复制工程快照并编辑');
    const copyOf = `${waveName}（副本）`;
    await page.waitFor(`!!document.querySelector('.library-return') && ${templateName} === ${JSON.stringify(copyOf)}`, '跳到样式库编辑副本', 30_000);
    const bar = await page.eval(`document.querySelector('.library-return').innerText`);
    const innerStroke = { scope: '[data-group="stroke"] [data-layer="0"]' };
    const stroke = await ui.exists(page, 'textbox', '宽度', innerStroke);
    if (stroke) await ui.fill(page, '宽度', '9', { ...innerStroke, enter: true });
    else await ui.fill(page, '已唱颜色', '#ff2020', { enter: true });
    await page.waitFor(dirty, '副本有修改');
    await ui.click(page, 'button', '保存并返回试看', { scope: '.library-return' });
    await page.waitFor(`!!document.querySelector('.appearance') && !!document.querySelector('.template-picker [role=dialog]')`, '回到外观页的选择器', 30_000);
    await page.waitFor(`!!document.querySelector('.picker-trial img') && (document.querySelector('.picker-trial h3')?.textContent ?? '').includes(${JSON.stringify(copyOf)})`, '试看副本', 60_000);
    await snapshot(page, 'effect-copy-trial');
    const er = Number(await currentRevision(page));
    await ui.clickInDialog(page, '应用到 1 行');
    await ui.waitDialogClosed(page, '选择模板', { timeout: 30_000 });
    await page.waitFor(`Number(${revision}) === ${er + 1}`, '应用副本');
    const rowShows = (name) =>
      page.waitFor(`${rowTemplate(lineRow(3))} === ${JSON.stringify(name)}`, `第 4 行标着 ${name}`, 10_000).then(
        () => true,
        () => false,
      );
    const appliedCopy = await rowShows(copyOf);
    await undo(page);
    const restored = await rowShows(waveName);
    if (!appliedCopy || !restored) console.log(`  返回栏：${bar}；应用后：${await page.eval(rowTemplate(lineRow(3)))}`);
    check(
      bar.includes('来自 外观') && bar.includes('第 4 行') && appliedCopy && restored,
      `编辑副本：返回栏写来源，改${stroke ? '描边宽度' : '已唱颜色'}后“保存并返回试看”，回到外观页试看副本；应用后第 4 行标着副本，撤销后回到“${waveName}”`,
    );

    // 8h. 删除本次的模板（工程里的分配是固定副本，不受影响）
    await gotoPage(page, 'library', `!!document.querySelector('.library-list')`);
    await deleteTemplate(page, copyOf);
    await deleteTemplate(page, waveName);
    await deleteTemplate(page, inputName);
    copied = false;
    check(!(await page.eval(`${listText}.includes(${JSON.stringify(stamp)})`)), '删除本次创建的模板（波纹、读来源和副本）');
  }

  if (values.screenshot) {
    await writeFile(values.screenshot, await page.screenshot());
    console.log(`  截图已保存：${values.screenshot}`);
  }
  await closeProject(page);
  check(errors.length === 0, `页面没有未处理异常${errors.length ? `：${errors.join(' | ')}` : ''}`);
  console.log(`\n${checks.filter((c) => c.ok).length}/${checks.length} 项通过`);
} catch (error) {
  console.error(`✗ ${error instanceof Error ? error.message : error}`);
  process.exitCode = 1;
  if (page) {
    const failure = values.screenshot?.replace(/\.png$/, '-failure.png') ?? join(tmpdir(), 'mako-appearance-smoke-failure.png');
    await writeFile(failure, await page.screenshot()).catch(() => undefined);
    console.error(`  失败时的页面：${failure}`);
    const text = await page.eval(`document.body.innerText`).catch(() => '');
    console.error(`  页面文字：${String(text).slice(0, 600).replace(/\n+/g, ' ⏎ ')}`);
  }
  for (const message of errors) console.error(`  页面异常：${message}`);
  if (copied) console.error(`  个人库里可能留下了名称带 ${stamp} 的冒烟模板（${copyName}、${renamed}、${waveName}、${inputName}），请在样式库里删除。`);
} finally {
  if (page) await page.send('Emulation.clearDeviceMetricsOverride').catch(() => undefined);
  await browser.close();
  rmSync(assets, { recursive: true, force: true });
}
