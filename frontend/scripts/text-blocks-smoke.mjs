// 在首页的独立 Electron 测试实例执行。自动新建临时示例工程，按需保存 1440×900 截图。
// node scripts/text-blocks-smoke.mjs --desktop-port 19431 --screenshots ../.local/text-blocks-smoke
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { connectDesktop } from './cdp.mjs';
import { shell, ui, uiJs } from './ui-query.mjs';

const { values } = parseArgs({ options: { 'desktop-port': { type: 'string' }, screenshots: { type: 'string' } } });
const browser = await connectDesktop({ port: values['desktop-port'] });
const assets = await mkdtemp(join(tmpdir(), 'mako-text-blocks-'));
const dialog = '歌曲信息与字幕';
const scope = '@dialog';
const tree = '.orchestration .structure-tree';
const inspector = '.orchestration .orch-insp';
const screenshotDir = values.screenshots;
const errors = [];
let page;

async function screenshot(name) {
  if (!screenshotDir || !page) return;
  await mkdir(screenshotDir, { recursive: true });
  await page.eval('document.fonts.ready.then(() => true)');
  await page.eval(`Promise.allSettled(document.getAnimations()
    .filter(a => a.effect?.getTiming().iterations !== Infinity && a.playState === 'running')
    .map(a => a.finished)).then(() => true)`);
  await writeFile(join(screenshotDir, name + '.png'), await page.screenshot());
}

function silence() {
  const rate = 22050;
  const bytes = 12 * rate * 2;
  const wav = Buffer.alloc(bytes + 44);
  wav.write('RIFF');
  wav.writeUInt32LE(36 + bytes, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(2 * rate, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(bytes, 40);
  return wav;
}

const blocksCount = `[...document.querySelectorAll('${tree} .node .role')].filter(e => e.textContent === '文本块').length`;
const treeRow = name => ui.click(page, '.node-name', name, { scope: tree, timeout: 10_000 });
async function history(key) {
  await page.eval('document.activeElement?.blur()');
  for (const type of ['keyDown', 'keyUp']) {
    await page.send('Input.dispatchKeyEvent', { type, key, code: 'Key' + key.toUpperCase(), windowsVirtualKeyCode: key.toUpperCase().charCodeAt(0), modifiers: 2 });
  }
}

async function doubleClickInk() {
  await page.waitFor("!!document.querySelector('.canvas-overlay .overlay-selected-ink')", '选中文本块墨迹', 15_000);
  const { x, y } = await page.eval(`(() => {
    const box = document.querySelector('.canvas-overlay .overlay-selected-ink').getBoundingClientRect();
    return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
  })()`);
  for (const clickCount of [1, 2]) for (const type of ['mousePressed', 'mouseReleased']) {
    await page.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount, buttons: type === 'mousePressed' ? 1 : 0 });
  }
}

try {
  browser.cdp.on(message => {
    if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.exception?.description ?? '页面异常');
  });
  page = await browser.openPage();
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await page.send('DOM.enable');
  await shell.requireProjectHome(page);
  const audio = join(assets, '示例.wav');
  const lyrics = join(assets, '示例.lrc');
  await writeFile(audio, silence());
  await writeFile(lyrics, '[00:05.00]第一行示例\n[00:08.00]第二行示例\n');
  const name = '字幕测试 ' + Date.now();
  await shell.newProject(page, { name, lyrics, audio });
  await page.waitFor("document.querySelectorAll('.line-list .ll-text').length === 2", '示例工程就绪');
  await shell.goto(page, 'orchestration');
  await ui.click(page, 'button', dialog);
  await ui.waitDialog(page, dialog);
  for (const [name, value] of [['歌名', '云海来信'], ['演唱', '林汐'], ['作词', '陈月'], ['作曲', '沈星野']]) {
    await ui.fill(page, name, value, { scope });
  }
  await ui.clickInDialog(page, '添加字段');
  await ui.fill(page, '字段名称', '混音', { scope });
  await ui.fill(page, '混音的值', '青禾', { scope });
  await page.eval('document.activeElement?.blur()');
  await page.waitFor("document.querySelector('.tb-generation')?.innerText.includes('暂按音频时长预览')", '提示使用临时音频时长');
  await screenshot('song-info');
  await ui.clickInDialog(page, '生成并保存');
  await ui.waitDialogClosed(page, dialog, { timeout: 15_000 });
  await page.waitFor(blocksCount + ' === 2', '创建片头和角标');
  await history('z');
  await page.waitFor(blocksCount + ' === 0', '一条历史撤销两个文本块', 10_000);
  await history('y');
  await page.waitFor(blocksCount + ' === 2', '重做恢复两个文本块', 10_000);
  console.log('✓ 填写歌曲与自定义字段，一键生成、撤销和重做片头与角标');
  await treeRow('片头信息');
  await page.waitFor("document.querySelectorAll('.canvas-overlay .overlay-ink').length >= 2", '片头与角标同时可见', 20_000);
  assert.equal(await page.eval(`document.querySelectorAll('${tree} .tree-section').length`), 2, '只保留主歌词和独立节点两节');
  await ui.click(page, 'button', '显示框');
  await page.waitFor("!document.querySelector('.canvas-overlay .overlay-ink, .toast-region .toast')", '隐藏辅助框和提示', 10_000);
  await screenshot('intro');
  await ui.click(page, 'button', '显示框');
  await doubleClickInk();
  await ui.waitDialog(page, dialog, { timeout: 10_000 });
  assert.equal(await ui.value(page, '文本块名称', { scope }), '片头信息');
  await ui.choose(page, '水平', '左对齐', { scope });
  await ui.fill(page, '行距', '18', { scope, enter: true });
  await screenshot('editor');
  await ui.clickInDialog(page, '第 2 行外观');
  await ui.clickInDialog(page, '片段 2外观');
  await ui.click(page, 'select', '样式库', { scope });
  await ui.click(page, 'option', '内置 ·', { partial: true, timeout: 10_000 });
  await ui.clickInDialog(page, '套用', { timeout: 10_000 });
  const restore = () => ui.click(page, '.tb-overrides summary', '本层已设', { scope, partial: true });
  await restore();
  await ui.clickInDialog(page, '恢复填充', { timeout: 5_000 });
  await restore();
  await ui.fill(page, '字号', '56', { scope, enter: true });
  await page.eval('document.activeElement?.blur()');
  await screenshot('appearance');
  await ui.clickInDialog(page, '保存更改');
  await ui.waitDialogClosed(page, dialog, { timeout: 15_000 });
  await page.waitFor(uiJs(`return __ui.find('textbox','行距',false,'${inspector}')?.value === '18'`), '属性面板显示更新后的行距', 10_000);
  await ui.click(page, 'button', '编辑内容、时间与外观…', { scope: inspector });
  await ui.waitDialog(page, dialog);
  await ui.clickInDialog(page, '第 2 行外观');
  await ui.clickInDialog(page, '片段 2外观');
  assert.equal(await ui.value(page, '字号', { scope }), '56');
  await ui.clickInDialog(page, '取消');
  await ui.waitDialogClosed(page, dialog);
  console.log('✓ 双击画布调节对齐与行距，给字段片段套用样式库并修改字号，经属性面板重开后保留');

  await ui.click(page, 'button', '新建…');
  await ui.waitDialog(page, '新建');
  await ui.choose(page, '种类', '堆叠容器（Stack）', { scope });
  await ui.choose(page, '放在', '画布根层（不属于任何来源）', { scope });
  await ui.fill(page, '名称', '字幕组', { scope });
  await ui.clickInDialog(page, '新建');
  await ui.waitDialogClosed(page, '新建');
  await ui.wait(page, 'button', '横向', { scope: inspector });
  await ui.click(page, 'button', '横向', { scope: inspector });
  await page.waitFor(uiJs(`return __ui.find('button','横向',false,'${inspector}')?.getAttribute('aria-checked') === 'true'`), '横向堆叠', 10_000);
  await ui.click(page, 'button', '纵向', { scope: inspector });
  await page.waitFor(uiJs(`return __ui.find('button','纵向',false,'${inspector}')?.getAttribute('aria-checked') === 'true'`), '纵向堆叠', 10_000);
  for (const name of ['片头信息', '常驻角标']) {
    await treeRow(name);
    await ui.menu(page, '结构操作', '移到…');
    await ui.waitDialog(page, '移动“' + name + '”');
    await ui.choose(page, '移到', '字幕与独立节点 / 字幕组', { scope });
    await ui.clickInDialog(page, '移动');
    await ui.waitDialogClosed(page, '移动“' + name + '”', { timeout: 10_000 });
    await page.waitFor(`document.querySelector('${inspector}')?.innerText.includes('父级按顺序自动排列')`, '子节点位置由 Stack 控制', 10_000);
  }
  await treeRow('字幕组');
  await page.waitFor("document.querySelectorAll('.canvas-overlay .overlay-ink').length >= 2", '查看堆叠结果', 20_000);
  await screenshot('stack');
  console.log('✓ 创建 Stack、切换排列方向并移入两个文本块');
  await treeRow('常驻角标');
  const cornerEndsAt = time => page.waitFor(
    `document.querySelector('${inspector}')?.innerText.includes('全片 · 0:00.000 – ${time}')`,
    '角标终点 ' + time, 10_000);
  await cornerEndsAt('0:12.000');
  await ui.click(page, 'button', '工程设置');
  await ui.waitDialog(page, '工程设置');
  await page.waitFor("document.querySelector('.duration-value')?.textContent === '未确定'", '预览不写入输出时长');
  await ui.fill(page, '自定义时长', '0:10.000', { scope, enter: true });
  await page.waitFor("document.querySelector('.duration-value')?.textContent === '0:10.000'", '修改输出时长', 10_000);
  await ui.clickInDialog(page, '关闭工程设置');
  await ui.waitDialogClosed(page, '工程设置');
  await cornerEndsAt('0:10.000');
  console.log('✓ 角标预览临时用 12 秒音频，不修改工程，指定输出时长后随即切换到 10 秒');
  assert.deepEqual(errors, []);
  assert.equal(await page.eval("document.querySelector('.app-bar .project-name')?.textContent"), name, '仅关闭测试工程');
  await shell.closeProject(page);
} catch (error) {
  await screenshot('failure').catch(() => {});
  if (page) console.error((await page.eval("document.body.innerText.slice(-1800)").catch(() => '')), errors);
  throw error;
} finally {
  if (page) await page.send('Emulation.clearDeviceMetricsOverride').catch(() => {});
  await browser.close();
  await rm(assets, { recursive: true, force: true });
}
