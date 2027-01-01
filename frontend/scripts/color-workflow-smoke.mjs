// 需要独立 Vite + Server 或停在首页的隔离 Electron 实例。使用真实成片、工程命令与撤销。
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { connectDesktop, launchChrome } from './cdp.mjs';
import { shell, ui } from './ui-query.mjs';
import { createWebProject } from './web-project.mjs';

const { values: { url, shots, 'desktop-port': port, synth } } = parseArgs({ options: {
  url: { type: 'string', default: 'http://127.0.0.1:5173' }, shots: { type: 'string' },
  'desktop-port': { type: 'string' }, synth: { type: 'boolean' },
} });
const assets = mkdtempSync(join(tmpdir(), 'mako-colors-'));
const files = { name: '取色 ' + Date.now(), audio: join(assets, 'silence.wav'), lyrics: join(assets, 'sample.lrc') };
const wav = Buffer.alloc(44 + 5 * 22050 * 2);
wav.write('RIFF');
wav.writeUInt32LE(wav.length - 8, 4);
wav.write('WAVEfmt ', 8);
wav.writeUInt32LE(16, 16);
wav.writeUInt16LE(1, 20);
wav.writeUInt16LE(1, 22);
wav.writeUInt32LE(22050, 24);
wav.writeUInt32LE(44100, 28);
wav.writeUInt16LE(2, 32);
wav.writeUInt16LE(16, 34);
wav.write('data', 36);
wav.writeUInt32LE(wav.length - 44, 40);
writeFileSync(files.audio, wav);
writeFileSync(files.lyrics, '[00:00.20]<00:00.20>清<00:00.60>晨<00:01.40>\n[00:01.60]<00:01.60>雨<00:02.20>后<00:03.00>\n');
const browser = port ? await connectDesktop({ port }) : await launchChrome();
const page = await browser.openPage(url);
const read = expr => page.eval(expr);
const wait = (expr, label) => page.waitFor(expr, label, 10000);
const click = (selector, name = null, scope) => ui.click(page, selector, name, { scope, timeout: 4500 });
const button = name => click('button', name, '.color-picker-dialog');
const node = selector => `document.querySelector(${JSON.stringify(selector)})`;
const hex = node('.picker-body input[aria-label=HEX]');
const value = () => read(hex + '.value');
const type = async text => {
  await read(`${hex}.focus();${hex}.select()`);
  await page.send('Input.insertText', { text });
};
const key = async (key, windowsVirtualKeyCode, modifiers = 0) => {
  for (const type of ['keyDown', 'keyUp']) await page.send('Input.dispatchKeyEvent', {
    type, key, code: key === 'z' ? 'KeyZ' : key, windowsVirtualKeyCode, modifiers,
  });
};
const shot = async name => {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  writeFileSync(join(shots, [port ? 'electron' : 'web', synth ? 'synth' : 'md3', name].join('-') + '.png'), await page.screenshot());
};
const revision = String.raw`Number(document.querySelector('.status-bar')?.textContent.match(/修订 (\d+)/)?.[1])`;
const panel = synth ? '[data-quick="sung.fill"]' : '[data-property="sung.fill"]';
const open = async () => {
  await click(panel + ' .color-picker-trigger');
  await wait('!!' + hex, '已唱色');
};
const commands = [];
let reads = 0;
let restoreLegacy;
try {
  await page.send('DOM.enable');
  await page.send('Network.enable');
  browser.cdp.on(({ method, params }) => {
    if (method !== 'Network.requestWillBeSent' || params.request.method === 'OPTIONS') return;
    const path = new URL(params.request.url).pathname;
    if (/project-sessions\/[^/]+\/commands$/.test(path)) commands.push(params.request.postData);
    if (path.endsWith('/colors')) reads++;
  });
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1720, height: 1000, deviceScaleFactor: 1, mobile: false });
  if (port) await shell.requireProjectHome(page);
  await wait(shell.connected, '连接');
  if (synth) {
    await read("localStorage.setItem('mako.theme', JSON.stringify({skin:'synth', mode:'dark'}))");
    await page.send('Page.reload');
    await wait(`document.documentElement.dataset.skin === 'synth' && ${shell.connected}`, 'Synth');
  }
  await click('button', '应用设置');
  const prefs = "localStorage.getItem('mako.theme')";
  const originalPrefs = await read(prefs);
  await click('button', '自定义主题色');
  await wait('!!' + hex, '设置内取色');
  assert.equal(await read("!!document.querySelector('.picker-body .alpha, .picker-body [aria-label=\"A%\"], .picker-body .picker-pair .tonal')"), false);
  await type('#67231801');
  assert.equal(await read(prefs), originalPrefs);
  await key('Escape', 27);
  await wait('!' + hex + ' && !!' + node('.app-settings'), '取消时保留设置面板');
  assert.equal(await read(prefs), originalPrefs);
  await click('button', '自定义主题色');
  await type('#67231801');
  await button('应用');
  const stored = await read('JSON.parse(' + prefs + ')');
  assert.equal(stored.seeds[stored.skin], '#672318');
  await wait('!' + hex, '应用主题种子');
  await key('Escape', 27);
  await wait('!' + node('.app-settings'), '关闭设置');
  console.log('主题设置嵌套退出、RGB 限制与单次确认通过');
  await (port ? shell.newProject : createWebProject)(page, files);
  restoreLegacy = await shell.useLegacyPages(page);
  await shell.goto(page, 'appearance');
  await click('.appearance-targets .at.line-row');
  await wait(`document.querySelector('.appearance-inspector .ihead')?.dataset.path.includes('第 1 行')`, '选择行');
  if (synth) await click('.quick-groups .seg-btn', '填充');
  await open();
  const initial = await value();
  const rev = await read(revision);
  await button('应用');
  await wait('!' + hex, '无变化关闭');
  await open();
  await button('工程');
  await wait('!!' + node('.picker-swatches button'), '真实工程颜色');
  await click('.picker-swatches button');
  await button('恢复原色');
  assert.equal(await value(), initial);
  await button('取消');
  await wait('!' + hex, '取消色板');
  await open();
  await button('工程');
  await wait('!!' + node('.picker-swatches button'), '复用工程颜色');
  assert.equal(reads, 1);
  await button('工程');
  await button('吸管');
  await wait('!!' + node('.frame-sampler output'), '成片采样');
  console.log(await read(node('.frame-sampler [role=status]') + '.innerText'));
  await shot('frame');
  await key('Escape', 27);
  await wait('!' + node('.frame-sampler'), '退出吸管');
  assert.equal(await value(), initial);
  assert.equal(await read('document.activeElement.innerText.trim()'), '吸管');
  await type('#00ff0080');
  const candidate = node('.preview-panel img[alt*="试调已唱色"]');
  await wait(candidate + '?.naturalWidth > 0', '已唱色试调');
  await shot('trial');
  await button('吸管');
  await wait('!!' + node('.frame-sampler output'), '候选采样');
  assert.match(await read(node('.frame-sampler [role=status]') + '.innerText'), /试调已唱色.*#00ff0080/);
  await key('ArrowRight', 39);
  const picked = await read(node('.frame-sampler output') + '.value');
  await shot('sample');
  await key('Enter', 13);
  await wait('!' + node('.frame-sampler'), '确认采样');
  assert.equal(await value(), picked);
  await type('#00ff0080');
  assert.equal(await read(revision), rev);
  assert.equal(commands.length, 0);
  await button('应用');
  await wait(revision + ' === ' + (rev + 1), '应用颜色');
  await wait(node(panel + ' .color-input input') + '?.value === "#00ff0080"', '权威颜色');
  assert.equal(commands.length, 1);
  assert.match(commands[0], /styles.patch/);
  assert.equal(await read("JSON.parse(localStorage.getItem('mako.recentColors'))[0]"), '#00ff0080');
  await read('document.activeElement?.blur()');
  await key('z', 90, 2);
  await wait(revision + ' === ' + (rev + 2), '撤销');
  await wait(node(panel + ' .color-input input') + '?.value === ' + JSON.stringify(initial), '还原继承色');
  assert.ok(!await read('!!' + candidate));
  console.log('继承、工程色缓存、成片与候选采样、一次写入、一次撤销通过');
  await click('button', '工程设置');
  await click('.project-settings .color-input .color-picker-trigger');
  await type('#02304080');
  await button('应用');
  await wait(revision + ' === ' + (rev + 3), '更改底色');
  await click('button', '关闭工程设置');
  await shell.goto(page, 'lyrics');
  await shell.enterTiming(page);
  await ui.click(page, 'button', '演唱者', { scope: '.lyrics-toolbar', partial: true, timeout: 4500 });
  for (const name of ['甲', '乙']) {
    if (!await read(node('.performer-manager') + '.open')) await click('.performer-manager summary');
    await ui.fill(page, '新增演唱者名称', name, { timeout: 4500 });
    await click('button', '新演唱者的代表色');
    await type('#deba5580');
    await button('应用');
    await click('button', '添加', '.performer-add');
    await wait('!!' + node(`[aria-label="${name}的代表色"]`), '演唱者写入');
  }
  if (!await read(node('.performer-manager') + '.open')) await click('.performer-manager summary');
  await click('button', '甲的代表色');
  await button('演唱者');
  assert.deepEqual(await read("[...document.querySelectorAll('.picker-swatches button')].map(el=>el.ariaLabel)"), ['甲 #deba5580', '乙 #deba5580']);
  await button('工程');
  await wait('!!' + node('.picker-swatches button[aria-label*="#02304080"]'), '取到其他页面设置的底色');
  assert.equal(reads, 2);
  await shot('palette');
  await button('吸管');
  await wait('!!' + node('.frame-sampler output'), '歌词页按播放头渲染成片');
  assert.match(await read(node('.frame-sampler [role=status]') + '.innerText'), /重新渲染的成片静帧/);
  await key('Escape', 27);
  await wait('!' + node('.frame-sampler'), '取消静帧取色');
  await key('Escape', 27);
  await wait('!' + hex + ' && !!' + node('.performer-dialog'), '只退出取色器');
  assert.equal(await read(revision), rev + 5);
  await key('Escape', 27);
  await wait('!' + node('.performer-dialog'), '退出演唱者管理');
  await shell.closeProject(page);
  console.log('工程底色、跨页修订失效、同色双演唱者、静帧回退与嵌套取消通过');
} catch (error) {
  await shot('failure');
  console.error(await read("document.body.innerText.slice(-740).replaceAll('\\n',' ')"));
  throw error;
} finally {
  await restoreLegacy?.().catch(error => console.warn('恢复旧版设置失败', error));
  await browser.close();
  rmSync(assets, { recursive: true, force: true });
}
