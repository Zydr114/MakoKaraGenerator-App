// 独立桌面验收。pnpm --dir frontend run smoke:timeline --desktop-port 9565 [--all-skins]
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { parseArgs } from 'node:util';
import { makeWav, PROJECT_TTML } from './lyrics-fixture.mjs';
import { connectDesktop } from './cdp.mjs';
import { shell, ui } from './ui-query.mjs';

const { values } = parseArgs({ options: {
  'desktop-port': { type: 'string' }, 'all-skins': { type: 'boolean' }, screenshot: { type: 'string' },
} });
const browser = await connectDesktop({ port: values['desktop-port'] });
const dir = await mkdtemp(join(tmpdir(), 'mako-timeline-'));
const page = await browser.openPage();
const errors = [];
const size = (width, height) => page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
const wait = (test, text) => page.waitFor(test, text, 18000);
const title = "document.querySelector('.timeline-current-name')?.textContent";
const position = "document.querySelector('.transport-time-cur')?.textContent";
const revision = "document.querySelector('.status-bar')?.textContent.match(/修订 (\\d+)/)?.[1]";
const rows = '.timeline-branch-row[data-track-id="textBlock"]';
const shot = async name => {
  if (values.screenshot) await writeFile(values.screenshot.replace(/\.png$/, '-' + name + '.png'), await page.screenshot());
};
async function toggleLayer(name, expectedRows) {
  await ui.menu(page, '内容轨与声学图层', name);
  await wait("document.querySelectorAll('.timeline-branch-row').length === " + expectedRows, '切换' + name + '可见性');
  if (await page.eval("!!document.querySelector('[role=menu]')")) await key('Escape', 27);
  await wait("!document.querySelector('[role=menu]')", '关闭图层');
}
async function expectHeight(target) {
  await wait(`Math.abs(document.querySelector('.timeline-canvas').getBoundingClientRect().height - ${target}) <= 1`, '时间轴高度 ' + target);
}
async function key(key, windowsVirtualKeyCode) {
  for (const type of ['keyDown', 'keyUp']) await page.send('Input.dispatchKeyEvent', { type, key, code: key, windowsVirtualKeyCode });
}
async function settings(skin, picture) {
  await ui.click(page, 'button', '应用设置', { scope: '.app-bar' });
  if (skin) await ui.click(page, '.skin-choice:has(.skin-sample[data-preview="' + skin + '"])', null, { scope: '.app-settings' });
  if (picture !== undefined) await ui.setChecked(page, 'switch', '启用实验性画面页面', picture, { scope: '.app-settings' });
  await key('Escape', 27);
  await wait("!document.querySelector('.app-settings')", '关闭设置');
}
async function go(name) {
  await shell.goto(page, name);
  await wait(name === 'lyrics' ? "!!document.querySelector('.lyrics-stage-shell')" :
    "!!document.querySelector('." + name + " .timeline-stage-base')", '进入 ' + name);
}
async function point(selector, ratio, offsetY) {
  return page.eval(`(() => {
    const el = document.querySelector('${selector}');
    el.scrollIntoView({ block: 'nearest', behavior: 'instant' });
    const r = el.getBoundingClientRect();
    return {x:r.left + r.width * ${ratio},y:r.top + ${offsetY ?? 'r.height/2'}};
  })()`);
}
async function hit(selector, ratio, count = 1, offsetY) {
  const { x, y } = await point(selector, ratio, offsetY);
  for (let n = 1; n <= count; n++) for (const type of ['mouseMoved','mousePressed','mouseReleased']) {
    await page.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: n });
  }
}
const layout = `(() => {
  const rect = sel => document.querySelector(sel).getBoundingClientRect();
  const wave = rect('.timeline-stage-base'), bar = rect('.timeline-toolbar'), area = rect('.timeline-canvas');
  const refs = [...document.querySelectorAll('.timeline-branch-row')];
  const aligned = [...document.querySelectorAll('.timeline-branch-canvas,.timeline-minimap-canvas')].every(el => {
    const r = el.getBoundingClientRect();
    return Math.abs(wave.left-r.left)<1 && Math.abs(wave.right-r.right)<1;
  });
  return { height:area.height, bar:bar.height, stage:wave.height, aligned,
    fits:area.bottom <= innerHeight + 1 && rect('.timeline-reference').bottom <= area.bottom + 1,
    current:${title}, reference:refs.map(r => r.dataset.trackId), span:document.querySelector('.timeline-span').textContent,
    position:${position} };
})()`;
try {
  browser.cdp.on(event => {
    if (event.sessionId === page.sessionId && event.method === 'Runtime.exceptionThrown')
      errors.push(event.params.exceptionDetails.exception?.description ?? '页面异常');
  });
  await page.send('DOM.enable');
  await shell.requireProjectHome(page);
  await size(1440, 900);
  const audio = join(dir, '多轨.wav'), lyrics = join(dir, '多轨.ttml');
  await writeFile(audio, makeWav());
  await writeFile(lyrics, PROJECT_TTML);
  await shell.newProject(page, { name: '时间轴验收 ' + Date.now(), audio, lyrics });
  await shell.enterTiming(page);
  await wait(title + " === '主歌词'", '初始主歌词');
  const original = await page.eval("({skin:document.documentElement.dataset.skin, picture:!!document.querySelector('[data-page=picture]')})");
  await settings('md3', true);
  await go('orchestration');
  for (const [i, name] of ['海岸电台','晚风现场','灯塔广播'].entries()) {
    await ui.menu(page, '添加文字', '角标', { scope: '.orch-left' });
    await ui.waitDialog(page, '歌曲信息与字幕');
    await wait("document.activeElement === document.querySelector('.it-text')", '角标输入框');
    await page.send('Input.insertText', { text: name });
    await ui.clickInDialog(page, '保存更改');
    await ui.waitDialogClosed(page, '歌曲信息与字幕', { timeout: 15000 });
    await wait(`document.querySelectorAll('${rows}').length === ${i+1}`, '全片角标分行');
  }
  await ui.click(page, 'button', '全曲');
  await hit('.timeline-stage-base', .4, 1, 8);
  await wait(position + ".startsWith('0:03')", '播放头定位');
  const before = await page.eval(revision);
  assert.ok(before);
  await go('appearance');
  await hit(rows + '[data-lane-index="1"] .timeline-branch-canvas', .4);
  await wait("!!document.querySelector('.target-objects .object-row[aria-selected=true]')", '外观检查器切换到文本块');
  assert.equal(await page.eval(title), '主歌词');
  const objectId = "document.querySelector('.target-objects .object-row[aria-selected=true]')?.dataset.targetKey";
  const firstTarget = await page.eval(objectId);
  assert.match(firstTarget, /^node:/);
  await go('lyrics');
  await hit(rows + '[data-lane-index="0"] .timeline-branch-canvas', .4);
  await wait(`!!document.querySelector('${rows}[data-lane-index="0"] .timeline-reference-key[aria-pressed=true]')`, '歌词页选中另一个角标');
  await go('appearance');
  await wait(`${objectId}?.startsWith('node:') && ${objectId} !== ${JSON.stringify(firstTarget)}`, '外观检查器跟随歌词页选中的角标');
  const targetId = (await page.eval(objectId)).slice('node:'.length);
  await ui.click(page, 'button', '放大', { scope: '.timeline-toolbar' });
  await wait("document.querySelector('.timeline-span')?.textContent === '5.3s'", '放大时间轴');
  await go('picture');
  await go('orchestration');
  await wait(`document.querySelector('.structure-tree .tree-row[aria-selected=true] .node')?.dataset.nodeId === ${JSON.stringify(targetId)}`,
    '通过画面页后编排检查器仍指向同一角标');
  assert.equal((await page.eval(layout)).span, '5.3s');
  await go('appearance');
  assert.equal(await page.eval(objectId), 'node:' + targetId);
  await ui.click(page, 'button', '全曲');
  await hit(rows + ' .timeline-branch-name', .5);
  await wait(title + " === '文本块'", '点轨名切换');
  const pos = await page.eval(position);
  const skins = values['all-skins'] ? ['md3', 'fluent', 'macos', 'adobe', 'synth', 'pop'] : ['md3'];
  for (const skin of skins) {
    await size(1440, 900);
    if (skin !== 'md3') await settings(skin);
    await wait(`document.documentElement.dataset.skin === '${skin}'`, skin);
    for (const [w,h,target] of [[1440,900,225],[1280,720,180],[1024,640,160]]) {
      await size(w,h);
      let baseline;
      let lyricsWidth;
      for (const name of ['lyrics','picture','orchestration','appearance']) {
        await go(name);
        await expectHeight(target);
        await wait('(' + layout + ').aligned', name + ' 参考轨和波形共用坐标');
        if (name === 'lyrics') lyricsWidth = await page.eval("document.querySelector('.timeline-canvas').clientWidth");
        if (name === 'picture') {
          const width = await page.eval("document.querySelector('.timeline-canvas').clientWidth");
          assert.equal(width, lyricsWidth, skin + ' 画面与歌词页的波形都应横跨工作区');
        }
        const result = await page.eval(layout);
        assert.equal(result.current, '文本块');
        assert.equal(result.reference.length, 3);
        assert(!result.reference.includes('textBlock'));
        assert(result.fits, JSON.stringify(result));
        assert.equal(result.position, pos);
        if (baseline) assert.deepEqual(result, baseline);
        else baseline = result;
      }
      console.log(skin, w, h, '四页画布', baseline.height, '工具栏', baseline.bar, '窗口', baseline.span);
      if (skin === 'md3' && values.screenshot) {
        await page.waitFor("!document.querySelector('.preview-overlay')", '预览首帧', 4000).catch(() => {});
        await shot('text-' + h);
      }
    }
  }
  // 压到最小高度，三个重叠的角标仍能在同一时刻独立点选。
  const splitter = '[role="separator"][aria-label="调整时间轴高度"]';
  await page.eval(`document.querySelector('${splitter}').focus()`);
  await key('Home', 36);
  await expectHeight(150);
  assert.equal(await page.eval("!!document.querySelector('.timeline-page-control')"), false);
  await hit('.timeline-stage-base', .4, 1, 30);
  await wait(`${objectId} === ${JSON.stringify('node:' + targetId)}`, '点击上沿的第一个角标');
  await hit('.timeline-stage-base', .4, 1, 45);
  await wait(`${objectId} === ${JSON.stringify(firstTarget)}`, '点击上沿的第二个角标');
  await hit('.timeline-stage-base', .4, 1, 80);
  await wait(`${objectId}?.startsWith('node:') && !${JSON.stringify(['node:' + targetId, firstTarget])}.includes(${objectId})`, '点击下沿的第三个角标');
  const thirdTarget = await page.eval(objectId);
  await go('lyrics');
  assert.equal(await page.eval(title), '文本块');
  await ui.click(page, 'button', '切换到主歌词');
  await wait(title + " === '主歌词'", '恢复歌词轨');
  // 8 秒全曲，最短画布的两句共用底部逐字带，注音就在上一条带。
  for (const [seconds, y, label] of [[.8, 80, 'の'], [2.7, 80, '声'], [.4, 65, '注音']]) {
    const pos = await point('.timeline-stage-base', seconds / 8, y);
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...pos });
    await wait(`document.querySelector('.timeline-stage-base')?.title.includes('${label}')`, '悬停命中' + label);
  }
  await go('appearance');
  await hit(rows + '[data-lane-index="2"] .timeline-branch-canvas', .5, 2);
  await wait(`${title} === '文本块' && ${objectId} === ${JSON.stringify(thirdTarget)}`, '双击第三个重叠块切轨并选中');
  await hit(splitter, .5, 2);
  await size(1440, 900);
  await expectHeight(225);
  await toggleLayer('英文', 2);
  await page.eval(`document.querySelector('${splitter}').focus()`);
  // 超过短窗上限，验证临时缩窗不会回写较小的偏好。
  await key('ArrowUp', 38);
  await key('ArrowUp', 38);
  await expectHeight(241);
  await go('lyrics');
  await expectHeight(241);
  assert.equal((await page.eval(layout)).reference.length, 2);
  await size(1024, 640);
  await expectHeight(235);
  await go('orchestration');
  await size(1440, 900);
  await expectHeight(241);
  await hit(splitter, .5, 2);
  await expectHeight(225);
  await toggleLayer('英文', 3);
  await go('appearance');
  await expectHeight(225);
  console.log('参考轨显隐、手调高度、缩窗上限和双击复位跨页通过');
  await ui.click(page, 'button', '切换到中文');
  await wait(title + " === '中文'", '跟随译文叠在波形上');
  await shot('follow');
  assert.equal(await page.eval(revision), before);
  assert.deepEqual(errors, []);
  await size(1440, 900);
  await settings(original.skin, original.picture);
  await shell.closeProject(page);
  console.log('多来源、重叠角标、只选中、切轨和同屏分行通过，工程修订保持不变');
} catch (error) {
  await shot('failure');
  console.error(await page.eval(layout).catch(() => '画布不可用'), errors);
  throw error;
} finally {
  await page.send('Emulation.clearDeviceMetricsOverride').catch(() => {});
  await browser.close();
  await rm(dir, { recursive: true, force: true });
}
