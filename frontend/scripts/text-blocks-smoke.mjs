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

// 等弹窗入场和结构树选中后的自动滚动完成首帧，避免截图或点击落在旧位置。
const nextPaint = () => page.eval('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))');

async function screenshot(name) {
  if (!screenshotDir || !page) return;
  await mkdir(screenshotDir, { recursive: true });
  await page.eval('document.fonts.ready.then(() => true)');
  await nextPaint();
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
async function treeRow(name) {
  await nextPaint();
  await ui.click(page, '.node-name', name, { scope: tree, timeout: 10_000 });
}
async function pressKey(key, windowsVirtualKeyCode, modifiers = 0) {
  for (const type of ['keyDown', 'keyUp']) {
    const code = key.length === 1 ? 'Key' + key.toUpperCase() : key;
    await page.send('Input.dispatchKeyEvent', { type, key, code, windowsVirtualKeyCode, modifiers });
  }
}
async function history(key) {
  await page.eval('document.activeElement?.blur()');
  await pressKey(key, key.toUpperCase().charCodeAt(0), 2);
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

let restoreLegacy;
try {
  browser.cdp.on(message => {
    if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.exception?.description ?? '页面异常');
  });
  page = await browser.openPage();
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  // 低帧率桌面上弹窗动画可能在按下和松开鼠标之间改变命中区域。
  await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await page.send('DOM.enable');
  await shell.requireProjectHome(page);
  restoreLegacy = await shell.useLegacyPages(page);
  const audio = join(assets, '示例.wav');
  const lyrics = join(assets, '示例.lrc');
  await writeFile(audio, silence());
  await writeFile(lyrics, '[00:05.00]第一行示例\n[00:08.00]第二行示例\n');
  const name = '字幕测试 ' + Date.now();
  await shell.newProject(page, { name, lyrics, audio });
  await shell.enterTiming(page);
  await page.waitFor("document.querySelectorAll('.line-list .ll-text').length === 2", '示例工程就绪');
  await shell.goto(page, 'orchestration');
  await ui.menu(page, '添加文字', '角标', { scope: '.orch-left' });
  await ui.waitDialog(page, dialog);
  await page.waitFor("document.activeElement === document.querySelector('.it-text')", '角标打开时即可输入文字', 5_000);
  const pieces = () => page.eval("Array.from(document.querySelectorAll('.it-text'), el => el.value)");
  assert.deepEqual(await pieces(), ['', ' / ', '']);
  await screenshot('corner-template');
  await page.send('Input.insertText', { text: '晚风电台' });
  await page.waitFor("document.querySelector('.tb-sample')?.textContent === '晚风电台 / '", '单边输入保留斜线', 5_000);
  await ui.clickInDialog(page, '保存更改');
  await ui.waitDialogClosed(page, dialog, { timeout: 15_000 });
  await page.waitFor(blocksCount + ' === 1', '只新增一个角标', 10_000);
  for (const axis of ['X', 'Y']) assert.equal(await ui.value(page, axis, { scope: inspector }), '2');
  await ui.click(page, 'button', '编辑内容、时间与外观…', { scope: inspector });
  await ui.waitDialog(page, dialog);
  assert.deepEqual(await pieces(), ['晚风电台', ' / ', '']);
  await ui.click(page, 'textbox', '第 1 行第 1 块后插入文字', { scope });
  await page.send('Input.imeSetComposition', { text: 'xian', selectionStart: 4, selectionEnd: 4 });
  assert.deepEqual(await pieces(), ['晚风电台', ' / ', ''], '输入法组字期间不新建块');
  await page.send('Input.insertText', { text: '现场' });
  await page.send('Input.insertText', { text: '版' });
  await pressKey('ArrowRight', 39);
  await pressKey('Backspace', 8);
  assert.deepEqual(await pieces(), ['晚风电台', '现场版', ' / ', '']);
  assert.equal(await page.eval("document.querySelector('.it-piece[data-marked=true] textarea')?.value"), '现场版');
  await screenshot('corner-selection');
  await pressKey('Backspace', 8);
  assert.deepEqual(await pieces(), ['晚风电台', ' / ', '']);
  console.log('✓ 块间中文组字、连续输入和两次退格删除');
  await ui.click(page, 'textbox', '第 1 行第 3 块文字', { scope });
  await page.send('Input.insertText', { text: '周末 LIVE' });
  await page.waitFor("document.querySelector('.tb-sample')?.innerText.includes('LIVE')", '没有歌曲信息时角标仍然可见');
  for (let i = 0; i < 4; i++) await pressKey('ArrowLeft', 37, 8);
  await ui.clickInDialog(page, '独立成块', { timeout: 5_000 });
  await ui.clickInDialog(page, '暖黄');
  await ui.click(page, '.tb-font-face button', '粗体', { scope, partial: true });
  await ui.click(page, '.tb-font-face button', '斜体', { scope, partial: true });
  assert.deepEqual(await pieces(), ['晚风电台', ' / ', '周末 ', 'LIVE']);
  await ui.clickInDialog(page, '撤销字幕编辑');
  await ui.clickInDialog(page, '重做字幕编辑');
  await screenshot('corner-style');
  await ui.click(page, '.seg-btn', '排版与时间', { scope });
  assert.equal(await ui.isSelected(page, 'button', '左上角', { scope }), true);
  await ui.clickInDialog(page, '右上角');
  assert.equal(await ui.isSelected(page, 'button', '右上角', { scope }), true);
  await ui.clickInDialog(page, '保存更改');
  await ui.waitDialogClosed(page, dialog, { timeout: 15_000 });
  await page.waitFor(blocksCount + ' === 1', '编辑角标不会重复创建');
  await ui.click(page, 'button', '编辑内容、时间与外观…', { scope: inspector });
  await ui.waitDialog(page, dialog);
  assert.deepEqual(await pieces(), ['晚风电台', ' / ', '周末 ', 'LIVE']);
  await ui.click(page, 'textbox', '第 1 行第 4 块文字', { scope });
  assert.equal(await ui.isSelected(page, 'button', '暖黄', { scope }), true);
  assert.equal(await ui.isSelected(page, '.tb-font-face button', '斜体', { scope, partial: true }), true);
  await ui.clickInDialog(page, '取消');
  await ui.waitDialogClosed(page, dialog);
  await history('z');
  await page.waitFor(uiJs(`return __ui.find('textbox','X',false,'${inspector}')?.value === '2'`), '撤销换角后恢复左上位置', 10_000);
  await history('z');
  await page.waitFor(blocksCount + ' === 0', '撤销新建角标', 10_000);
  console.log('✓ 空工程直接创建角标、局部拆分调色、草稿撤销重做、换角、保存重开');
  await ui.menu(page, '添加文字', '片头', { scope: '.orch-left' });
  await ui.waitDialog(page, dialog);
  await page.waitFor("document.activeElement?.matches('.it-text[placeholder=歌名]')", '片头默认聚焦歌名', 5_000);
  assert.deepEqual(await pieces(), ['', '演唱：', '', '专辑：', '', '作词：', '', '作曲：', '', '编曲：', '']);
  await page.send('Input.insertText', { text: '云海来信' });
  await ui.fill(page, '第 2 行第 2 块文字', '林汐', { scope });
  await ui.fill(page, '第 4 行第 2 块文字', '陈月', { scope });
  await page.waitFor("document.querySelector('.tb-sample')?.textContent === '云海来信演唱：林汐作词：陈月'", '跳过未填写的片头署名', 5_000);
  await screenshot('intro-template');
  await ui.clickInDialog(page, '保存更改');
  await ui.waitDialogClosed(page, dialog, { timeout: 15_000 });
  await page.waitFor(blocksCount + ' === 1', '直接添加一份片头', 10_000);
  await ui.click(page, 'button', '编辑内容、时间与外观…', { scope: inspector });
  await ui.waitDialog(page, dialog);
  assert.deepEqual(await pieces(), ['云海来信', '演唱：', '林汐', '作词：', '陈月']);
  await ui.clickInDialog(page, '取消');
  await ui.waitDialogClosed(page, dialog);
  await history('z');
  await page.waitFor(blocksCount + ' === 0', '一次撤销片头', 10_000);
  console.log('✓ 六行片头模板直接填写，保存重开仅保留填写的署名');
  await ui.menu(page, '添加文字', '歌曲信息与批量生成', { scope: '.orch-left' });
  await ui.waitDialog(page, dialog);
  assert.equal(await page.eval("document.querySelectorAll('.tb-preset input:checked').length"), 0);
  await ui.setChecked(page, 'checkbox', '片头信息', true, { scope });
  await ui.setChecked(page, 'checkbox', '常驻角标', true, { scope });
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
  assert.equal(await ui.value(page, '字幕名称', { scope }), '片头信息');
  await ui.click(page, '.seg-btn', '排版与时间', { scope });
  await ui.choose(page, '水平', '左对齐', { scope });
  await ui.fill(page, '行距', '18', { scope, enter: true });
  await screenshot('editor');
  await ui.clickInDialog(page, '第 2 行外观');
  await ui.clickInDialog(page, '第 2 行第 2 块字段 演唱');
  await ui.clickInDialog(page, '浅蓝');
  await ui.click(page, '.tb-overrides summary', '本层已设', { scope, partial: true });
  await ui.clickInDialog(page, '恢复填充', { timeout: 5_000 });
  await ui.fill(page, '字号', '56', { scope, enter: true });
  await page.eval('document.activeElement?.blur()');
  await screenshot('appearance');
  await ui.clickInDialog(page, '保存更改');
  await ui.waitDialogClosed(page, dialog, { timeout: 15_000 });
  await page.waitFor(uiJs(`return __ui.find('textbox','行距',false,'${inspector}')?.value === '18'`), '属性面板显示更新后的行距', 10_000);
  await ui.click(page, 'button', '编辑内容、时间与外观…', { scope: inspector });
  await ui.waitDialog(page, dialog);
  await ui.clickInDialog(page, '第 2 行外观');
  await ui.clickInDialog(page, '第 2 行第 2 块字段 演唱');
  assert.equal(await ui.value(page, '字号', { scope }), '56');
  await ui.clickInDialog(page, '取消');
  await ui.waitDialogClosed(page, dialog);
  console.log('✓ 双击画布调节对齐与行距，恢复字段片段的继承填充并修改字号，经属性面板重开后保留');

  await ui.click(page, 'button', '模板与效果…', { scope: inspector });
  await page.waitFor("document.querySelector('.target-objects .object-row[aria-selected=true] .tx')?.textContent === '片头信息'",
    '外观页直接选中独立字幕', 15_000);
  await ui.click(page, 'button', '换模板…', { scope: '.template-grp', timeout: 20_000 });
  await ui.waitDialog(page, '选择模板');
  await ui.click(page, '.template-card-name', '角标字幕', { scope, timeout: 20_000 });
  await ui.clickInDialog(page, '应用到 这个文本块', { timeout: 20_000 });
  await ui.waitDialogClosed(page, '选择模板', { timeout: 30_000 });
  await page.waitFor("document.querySelector('.target-objects .object-row[aria-selected=true] .asg')?.textContent.includes('角标字幕')",
    '字幕使用新模板', 15_000);
  await screenshot('template-applied');
  await shell.goto(page, 'orchestration');
  await treeRow('片头信息');
  await ui.click(page, 'button', '编辑内容、时间与外观…', { scope: inspector, timeout: 10_000 });
  await ui.waitDialog(page, dialog);
  assert.equal(await ui.value(page, '字号', { scope }), '32', '整块继承内置角标字幕模板字号');
  await ui.clickInDialog(page, '第 2 行外观');
  await ui.clickInDialog(page, '第 2 行第 2 块字段 演唱');
  assert.equal(await ui.value(page, '字号', { scope }), '56', '局部改动优先于新模板');
  await ui.clickInDialog(page, '取消');
  await ui.waitDialogClosed(page, dialog);
  console.log('✓ 编排页直达外观并换模板，重开字幕继承新字号，局部混排保留');

  await ui.click(page, 'button', '新建…');
  await ui.waitDialog(page, '新建');
  await ui.choose(page, '种类', '堆叠容器（Stack）', { scope });
  await ui.choose(page, '放在', '画布根层（不属于任何来源）', { scope });
  await ui.fill(page, '名称', '字幕组', { scope });
  await ui.clickInDialog(page, '新建');
  await ui.waitDialogClosed(page, '新建');
  await ui.click(page, 'button', '横向', { scope: inspector, timeout: 10_000 });
  await page.waitFor(uiJs(`return __ui.find('button','横向',false,'${inspector}')?.getAttribute('aria-checked') === 'true'`), '横向堆叠', 10_000);
  await ui.click(page, 'button', '纵向', { scope: inspector });
  await page.waitFor(uiJs(`return __ui.find('button','纵向',false,'${inspector}')?.getAttribute('aria-checked') === 'true'`), '纵向堆叠', 10_000);
  await ui.menu(page, '移入已有对象', '片头信息', { scope: inspector, timeout: 10_000 });
  await page.waitFor("document.querySelector('.stack-list')?.innerText.includes('片头信息')", '组内直接移入片头', 10_000);
  await treeRow('常驻角标');
  await ui.menu(page, '结构操作', '移到…');
  await ui.waitDialog(page, '移动“常驻角标”');
  await ui.choose(page, '移到', '字幕与独立节点 / 字幕组', { scope });
  await ui.clickInDialog(page, '移动');
  await ui.waitDialogClosed(page, '移动“常驻角标”', { timeout: 10_000 });
  await page.waitFor(`document.querySelector('${inspector}')?.innerText.includes('父级按顺序自动排列')`, '子节点位置由 Stack 控制', 10_000);
  await treeRow('字幕组');
  await ui.click(page, 'button', '上移常驻角标', { scope: inspector, timeout: 10_000 });
  await page.waitFor("document.querySelector('.stack-name')?.textContent === '常驻角标'", '面板内上移子项', 10_000);
  await ui.click(page, 'button', '下移常驻角标', { scope: inspector, timeout: 10_000 });
  await page.waitFor("document.querySelector('.stack-name')?.textContent === '片头信息'", '面板内下移子项', 10_000);
  console.log('✓ 创建 Stack、切换排列方向、移入两个字幕并调整顺序');
  await ui.click(page, 'button', '添加文字', { scope: inspector });
  await ui.waitDialog(page, dialog);
  await ui.fill(page, '第 1 行第 1 块文字', '制作名单', { scope });
  await ui.click(page, '.seg-btn', '排版与时间', { scope });
  assert.equal(await page.eval("document.querySelector('.tb-options').innerText.includes('位置由上级堆叠容器控制')"), true);
  await ui.clickInDialog(page, '保存更改');
  await ui.waitDialogClosed(page, dialog);
  await page.waitFor(blocksCount + ' === 3', '在堆叠中直接新增字幕');
  await treeRow('字幕组');
  await page.waitFor("document.querySelectorAll('.stack-name').length === 3", '三项属于同一组');
  await history('z');
  await page.waitFor(blocksCount + ' === 2', '撤销组内添加');
  await page.waitFor("document.querySelectorAll('.canvas-overlay .overlay-ink').length >= 2", '查看堆叠结果', 20_000);
  await screenshot('stack');
  console.log('✓ 在组内创建文字、检查父级定位并撤销');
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
  await restoreLegacy?.().catch(error => console.warn('恢复旧版设置失败', error));
  if (page) await page.send('Emulation.setEmulatedMedia', { features: [] }).catch(() => {});
  if (page) await page.send('Emulation.clearDeviceMetricsOverride').catch(() => {});
  await browser.close();
  await rm(assets, { recursive: true, force: true });
}
