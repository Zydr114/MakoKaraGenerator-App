// 独立桌面验收实例首页执行 pnpm --dir frontend run smoke:picture --desktop-port 9527
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { makeWav } from '../test/support/fixtures.ts';
import { connectDesktop } from './cdp.mjs';
import { shell, ui } from './ui-query.mjs';

const { values } = parseArgs({ options: { 'desktop-port': { type: 'string' }, screenshot: { type: 'string' } } });
const browser = await connectDesktop({ port: values['desktop-port'] });
const root = await mkdtemp(join(tmpdir(), 'mako-picture-'));
const name = '画面工作区验收 ' + Date.now();
let page;
const errors = [];
const revision = "Number(document.querySelector('.status-bar')?.textContent.match(/修订 (\\d+)/)?.[1])";
const selected = "document.querySelector('.picture-heading .as-line-name')?.textContent";
const inspector = { scope: '.picture-inspector' };
const y = () => ui.value(page, 'Y 偏移', { scope: '.picture-layout' });
const wait = (what, expression) => page.waitFor(expression, what, 20000);
const current = () => page.eval(revision);
const changed = (before, label) => wait(label, revision + ' === ' + (before + 1));
const size = (width, height) => page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });

async function dragLine() {
  const { x, y } = await page.eval(`(() => {
    const r = document.querySelector('.picture .canvas-overlay .overlay-line').getBoundingClientRect();
    return {x:r.x+r.width/2, y:r.y+r.height/2};
  })()`);
  const mouse = (type, dy) => page.send('Input.dispatchMouseEvent', {
    type, x, y: y + dy, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1,
  });
  await mouse('mousePressed', 0);
  await mouse('mouseMoved', -10);
  await mouse('mouseMoved', -28);
  await mouse('mouseReleased', -28);
}

try {
  page = await browser.openPage();
  browser.cdp.on(event => {
    if (event.sessionId === page.sessionId && event.method === 'Runtime.exceptionThrown') {
      errors.push(event.params.exceptionDetails.exception?.description ?? '页面异常');
    }
  });
  await page.send('DOM.enable');
  await shell.requireProjectHome(page);
  await size(1440, 900);
  const audio = join(root, '画面.wav');
  const lyrics = join(root, '画面.lrc');
  await writeFile(audio, makeWav(12, 22050, 330));
  await writeFile(lyrics, '[00:00.50]把晚风装进口袋\n[00:03.00]沿着海岸去散步\n[00:06.00]远方的灯渐渐亮起\n[00:09.00]让星光落在肩头\n');
  await shell.newProject(page, { name, audio, lyrics });
  await shell.enterTiming(page);
  await wait('导入歌词', "document.querySelectorAll('.line-list [role=row]').length === 4");
  const originallyEnabled = await ui.exists(page, 'button', '外观', { scope: '.app-bar' });
  if (originallyEnabled) await shell.setLegacyInterface(page, false);
  const legacyEntries = '.app-bar [data-page=appearance], .app-bar [data-page=orchestration], .lt-links [aria-label*="外观页"], .lt-links [aria-label*="编排页"]';
  assert.equal(await page.eval(`document.querySelectorAll('${legacyEntries}').length`), 0);
  assert(await ui.exists(page, 'button', '画面', { scope: '.app-bar' }));
  assert.equal(await page.eval("!!document.querySelector('.app-bar [data-page=picture] .tag')"), false);
  await ui.click(page, '.lt-links [aria-label^="在画面页"]', null);
  await ui.click(page, '.picture .atree .line-row', null);
  await ui.click(page, 'button', '定位本句');
  await wait('只选中第一句，可拖动', "!!document.querySelector('.canvas-overlay .overlay-line')");
  assert.equal(await page.eval(selected), '把晚风装进口袋');
  await wait('位置和样式在同一个检查器', `document.querySelector('.picture-scroll .line-transform') &&
    document.querySelector('.picture-scroll [data-property="typography.fontSizePx"]') &&
    !!document.querySelector('.picture-scroll .picture-fills')`);
  assert.equal(await page.eval("!!document.querySelector('.picture-inspector [role=tablist], .picture-template-quick')"), false);
  const browserHeader = { scope: '.picture-browser > header' };
  await ui.click(page, 'button', '画面结构', browserHeader);
  await wait('结构可见', "document.querySelector('.structure-tree')?.getBoundingClientRect().height > 0");
  await ui.click(page, 'button', '歌词分配', { scope: '.picture-browser' });
  await wait('分配可见', "document.querySelector('.picture-assignment')?.getBoundingClientRect().height > 0");
  await ui.click(page, 'button', '歌词', browserHeader);
  assert.equal(await page.eval(selected), '把晚风装进口袋');
  await ui.click(page, 'button', '前奏提示', { scope: '.picture .canvasbar' });
  await ui.click(page, 'menuitem', '管理前奏', { partial: true });
  await wait('直接管理前奏', "document.querySelector('.picture-assignment .lead-in-list')?.getBoundingClientRect().height > 0");
  await ui.click(page, 'button', '歌词', browserHeader);
  assert.equal(await page.eval(selected), '把晚风装进口袋');
  const initial = await current();
  await dragLine();
  await changed(initial, '拖动只写一次本句偏移');
  await wait('偏移已读回', "document.querySelectorAll('.picture-layout input')[1]?.value < 0");
  const dragged = await y();
  console.log('已拖动本句，Y 偏移为 ' + dragged + '%');

  await ui.click(page, '.picture-inspector .template-grp .template-pick', null);
  const cards = '.template-picker [data-library=builtin] .template-card:not(.blocked)';
  await wait('独立模板面板显示内置模板', `document.querySelectorAll('${cards}').length >= 3`);
  const ids = await page.eval(`[...document.querySelectorAll('${cards}')].map(card => card.dataset.templateId)`);
  const classic = 'builtin:line-classic';
  assert(ids.includes(classic));
  for (const id of [...ids.filter(id => id !== classic).slice(0, 2), classic]) {
    const card = cards + '[data-template-id="' + id + '"]';
    await ui.click(page, card, null);
    await wait('选中候选', `document.querySelector('${card}')?.getAttribute('aria-pressed') === 'true'`);
    assert.equal(await page.eval("document.querySelectorAll('.template-picker [role=dialog]').length"), 1);
  }
  await wait('独立面板显示试看帧', "!!document.querySelector('.template-picker .picker-trial img')");
  await ui.click(page, 'button', '在画面中试看');
  await wait('回到画面保留候选和位置', `!document.querySelector('.template-picker') &&
    !!document.querySelector('.picture-template-candidate') && !!document.querySelector('.picture-layout input') &&
    !!document.querySelector('.picture .preview-panel img')`);
  assert.equal(await y(), dragged);
  assert.equal(await current(), initial + 1);
  assert.equal(await page.eval("document.querySelectorAll('.picture .canvas-overlay').length"), 0);
  assert.equal(await page.eval("!!document.querySelector('.picture .preview-panel img')"), true);
  assert(await ui.exists(page, 'button', '应用到 1 行'));
  await ui.fill(page, 'Y 偏移', '-4', { enter: true, scope: '.picture-layout' });
  await changed(initial + 1, '候选中的位置修改');
  await wait('微调反馈避开预览', `document.querySelector('.toast-region .toast')?.getBoundingClientRect().top >
    document.querySelector('.preview-frame').getBoundingClientRect().bottom`);
  assert.equal(await y(), '-4');
  await wait('位置修改后重新生成候选帧', "!!document.querySelector('.picture .preview-panel img')");
  assert.equal(await page.eval(selected), '把晚风装进口袋');
  await ui.click(page, 'button', '应用到 1 行');
  await changed(initial + 2, '应用模板');
  await wait('同一句显示已应用模板', "document.querySelector('.picture-inspector .template-grp.assigned .application-name')?.innerText.includes('经典整行')");
  assert.equal(await y(), '-4');
  await ui.click(page, 'button', '只播第 1 句');
  await wait('播放中隐藏命中框', "!document.querySelector('.canvas-overlay') && document.querySelector('.preview-title')?.innerText.includes('暂停第 1 句')");
  await wait('回放后恢复选区', "!!document.querySelector('.canvas-overlay .overlay-line')");
  if (values.screenshot) await writeFile(values.screenshot, await page.screenshot());
  console.log('已连续切换三套模板、调整位置、应用和回放');

  await shell.setLegacyInterface(page, true);
  for (const pageId of ['orchestration', 'appearance', 'picture']) {
    await shell.goto(page, pageId);
    await wait('切换到 ' + pageId, `!!document.querySelector('.${pageId} .timeline-stage-base')`);
    assert.equal(await page.eval("document.querySelectorAll('.preview-panel').length"), 1);
    assert.equal(await page.eval("document.querySelectorAll('.timeline-stage-base').length"), 1);
  }
  await shell.goto(page, '导出视频');
  await ui.click(page, 'button', '返回编辑');
  await wait('导出返回原画面', selected + " === '把晚风装进口袋'");
  for (const [index, expected] of ['-4', dragged, '0'].entries()) {
    await ui.click(page, 'button', '撤销', { scope: '.app-bar' });
    await changed(initial + 3 + index, '单独撤销模板或位置');
    await wait('撤销后显示原偏移', "document.querySelectorAll('.picture-layout input')[1]?.value === " + JSON.stringify(expected));
    assert.equal(await page.eval(selected), '把晚风装进口袋');
  }
  await wait('本层已无分配', "!!document.querySelector('.picture-inspector .template-grp:not(.assigned) .template-pick')");
  const beforePicker = await current();
  for (const apply of [false, true]) {
    await ui.click(page, '.picture-inspector .template-grp .template-pick', null);
    await ui.click(page, cards + '[data-template-id="' + classic + '"]', null);
    await wait('面板候选就绪', "!!document.querySelector('.template-picker .picker-trial img')");
    await ui.clickInDialog(page, apply ? '应用到 1 行' : '取消');
    await wait('选择器关闭，不留画布候选', "!document.querySelector('.template-picker, .picture-template-candidate')");
    assert.equal(await page.eval(selected), '把晚风装进口袋');
    if (!apply) assert.equal(await current(), beforePicker);
  }
  await changed(beforePicker, '面板直接应用只写一次');
  await ui.click(page, 'button', '撤销', { scope: '.app-bar' });
  await changed(beforePicker + 1, '撤销面板直接应用');
  await wait('撤销后恢复选择入口', "!!document.querySelector('.picture-inspector .template-grp:not(.assigned) .template-pick')");
  console.log('独立面板取消、直接应用及撤销通过');
  // 从零片段开始，验证树、时间轴、检查器共享同一组成员，菜单不会偷换目标。
  const lyric = '.picture .atree .line-row';
  const segment = '.picture .atree .clip-row';
  const beforeClip = await current();
  await ui.click(page, lyric, '沿着海岸去散步', { partial: true, right: true });
  await ui.click(page, 'menuitem', '新建歌词片段…');
  await ui.waitDialog(page, '新建片段', { partial: true });
  assert.equal(await ui.value(page, '起句'), '2');
  assert.equal(await ui.value(page, '止句'), '2');
  await ui.fill(page, '止句', '3');
  await ui.fill(page, '名称', '副歌 A', { scope: '@dialog' });
  await ui.click(page, 'button', '创建片段', { scope: '@dialog' });
  await changed(beforeClip, '创建歌词片段');
  await wait('整段选中', `document.querySelector('${segment}[aria-selected=true]')?.innerText.includes('副歌 A') &&
    document.querySelector('.picture-heading')?.innerText.includes('整段')`);
  await ui.click(page, lyric, '远方的灯', { partial: true });
  await wait('第三句仍可独立编辑', selected + " === '远方的灯渐渐亮起' && document.querySelector('.picture-heading')?.innerText.includes('只改本句')");
  await ui.click(page, segment + ' .car', null);
  await wait('收起不丢失目标', `document.querySelector('${segment}')?.innerText.includes('已选第 3 句')`);
  assert.equal(await page.eval(selected), '远方的灯渐渐亮起');
  await ui.click(page, segment + ' .car', null);
  await ui.click(page, 'button', '查看布局', inspector);
  await wait('直接进入对应结构', "document.querySelector('.structure-tree [aria-selected=true]')?.getBoundingClientRect().height > 0");
  await ui.click(page, '.structure-tree [aria-selected=true]', null, { right: true });
  await ui.wait(page, 'menuitem', '上移', { enabled: false });
  for (const type of ['keyDown', 'keyUp']) {
    await page.send('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  }
  await ui.click(page, 'button', '歌词', browserHeader);
  await ui.click(page, segment, null, { right: true });
  await ui.click(page, 'menuitem', '删除片段，保留歌词');
  await changed(beforeClip + 1, '解散歌词片段');
  await wait('四句歌词仍在', `!document.querySelector('${segment}') && document.querySelectorAll('${lyric}').length === 4`);
  await ui.click(page, 'button', '撤销', { scope: '.app-bar' });
  await wait('撤销恢复片段', `document.querySelector('${segment}')?.innerText.includes('副歌 A')`);
  await ui.click(page, lyric, '把晚风', { partial: true });
  console.log('右键建段、检查器作用范围、折叠、结构跳转、解散与撤销通过');
  for (const [width, height] of [[1280, 720], [1200, 720], [1024, 640]]) {
    await size(width, height);
    await wait('短窗画布可见', "document.querySelector('.preview-frame')?.getBoundingClientRect().height > 150");
    assert(await ui.exists(page, 'button', '画面', { scope: '.app-bar' }));
    assert(await page.eval(`document.querySelector('.app-bar').scrollWidth <= innerWidth &&
      document.querySelector('.picture-inspector').getBoundingClientRect().bottom <= innerHeight &&
      document.querySelector('.picture-scroll').scrollWidth <= document.querySelector('.picture-scroll').clientWidth &&
      document.querySelector('.picture-scroll').clientHeight >= 100 &&
      document.querySelector('.status-bar').getBoundingClientRect().bottom <= innerHeight`));
  }
  for (const pageId of ['appearance', 'orchestration']) {
    if (pageId === 'orchestration') await shell.setLegacyInterface(page, true);
    await shell.goto(page, pageId);
    await wait('打开旧版 ' + pageId, `!!document.querySelector('.${pageId} .timeline-stage-base')`);
    await shell.setLegacyInterface(page, false);
    await wait('关闭旧版后回到画面', "!!document.querySelector('.picture .timeline-stage-base')");
    assert.equal(await page.eval(`document.querySelectorAll('${legacyEntries}').length`), 0);
  }
  await size(1440, 900);
  await shell.goto(page, 'lyrics');
  await shell.enterTiming(page);
  await ui.click(page, '.line-list .ll-text', '让星光落在肩头', { partial: true, right: true });
  await ui.wait(page, 'menuitem', '添加前奏提示…');
  assert.equal(await page.eval("!!document.querySelector('[data-key=goOrchestration], [data-key=goAppearance]')"), false);
  await ui.click(page, 'menuitem', '添加前奏提示…');
  await wait('从歌词直达画面添加前奏', "!!document.querySelector('.picture') && document.querySelector('[role=dialog]')?.innerText.includes('让星光落在肩头')");
  await ui.clickInDialog(page, '取消');
  if (originallyEnabled) await shell.setLegacyInterface(page, true);
  assert.deepEqual(errors, []);
  console.log('旧页面、导出返回、单预览、独立撤销和短窗口检查通过');
  assert.equal(await page.eval("document.querySelector('.app-bar .project-name')?.textContent"), name);
  await shell.closeProject(page);
} catch (error) {
  if (page && values.screenshot) await writeFile(values.screenshot + '.failure.png', await page.screenshot());
  throw error;
} finally {
  if (page) await page.send('Emulation.clearDeviceMetricsOverride').catch(() => {});
  await browser.close();
  await rm(root, { recursive: true, force: true });
}
