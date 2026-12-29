// 真实 React Aria 事件。启动 pnpm run dev 后运行，可选 --shots <目录>。
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { launchChrome } from './cdp.mjs';

const { values: { url, shots } } = parseArgs({ options: {
  url: { type: 'string', default: 'http://127.0.0.1:5173' }, shots: { type: 'string' },
} });
if (shots) mkdirSync(shots, { recursive: true });
const browser = await launchChrome();
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
try {
  const page = await browser.openPage();
  const run = expr => page.eval(expr);
  const node = selector => `document.querySelector(${JSON.stringify(selector)})`;
  const body = '.picker-body';
  const trigger = '.color-picker-trigger';
  const external = '.color-input input';
  const field = label => `${body} input[aria-label="${label}"]`;
  const value = label => run(node(field(label)) + '.value');
  const key = async (key, code) => {
    for (const type of ['keyDown', 'keyUp']) await page.send('Input.dispatchKeyEvent', { type, key, code: key, windowsVirtualKeyCode: code });
  };
  async function point(sel, x = .5, y = .5) {
    return run(`(() => {const el=${node(sel)}; el.scrollIntoView({block:'nearest'}); const b=el.getBoundingClientRect();return {x:b.x+b.width*${x},y:b.y+b.height*${y}}})()`);
  }
  const mouse = (type, p) => page.send('Input.dispatchMouseEvent', { type, ...p, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
  async function click(sel) {
    const p = sel ? await point(sel) : { x: 2, y: 2 };
    await mouse('mousePressed', p);
    await mouse('mouseReleased', p);
    await sleep(30);
  }
  async function drag(sel, x, y) {
    const start = await point(sel);
    const end = await point(sel, x, y);
    await mouse('mousePressed', start);
    await mouse('mouseMoved', end);
    await mouse('mouseReleased', end);
    await sleep(40);
  }
  const type = async (label, text) => {
    const sel = label ? field(label) : external;
    await run(`${node(sel)}.focus();${node(sel)}.select()`);
    if (text) await page.send('Input.insertText', { text });
    else await key('Backspace', 8);
  };
  const open = async () => {
    await click(trigger);
    await page.waitFor('!!' + node(body), '取色器', 2500);
    await sleep(200);
  };
  const closed = async expected => {
    await page.waitFor('!' + node(body), '关闭', 2500);
    assert.equal(await run(node(external) + '.value'), expected);
  };
  const gallery = async (skin, mode) => {
    await page.navigate(`${url}/ui-gallery.html?skin=${skin}&mode=${mode}`);
    await page.waitFor('!!' + node(trigger), '控件样张', 5000);
    await run(node(trigger) + ".scrollIntoView({block:'center'})");
  };
  await gallery('md3', 'light');
  await type(null, '00f');
  await key('Enter', 13);
  await open();
  await click('[aria-label="切换 RGB / HSV"]');
  for (const channel of ['S%', 'V%']) {
    await type(channel, '0');
    assert.equal(await value('H°'), '240');
    await type(channel, '100');
    assert.equal(await value('HEX'), '#0000ff');
    await type(channel, '0');
    await type('H°', '120');
    await drag('.alpha .react-aria-SliderTrack', .5, .5);
    assert.equal(await value('A%'), '50');
    await type(channel, '100');
    assert.equal(await value('HEX'), '#00ff0080');
    await click('[aria-label="恢复原色"]');
  }
  await drag('.color-picker-area', 1.2, 1.3);
  assert.equal(await value('V%'), '0');
  await drag('.hue .react-aria-SliderTrack', 1 / 3, .5);
  await drag('.alpha .react-aria-SliderTrack', .5, .5);
  await drag('.color-picker-area', 1.1, -.1);
  assert.equal(await value('HEX'), '#00ff0080');
  await drag('.hue .react-aria-SliderTrack', 1.2, .5);
  await drag('.alpha .react-aria-SliderTrack', .5, .5);
  assert.equal(await value('H°'), '360');
  await type('V%', '1');
  assert.equal(await value('V%'), '1');
  assert.equal(await run(node('.hue .color-picker-slider-thumb') + '.style.left'), '100%');
  await type('HEX', '#12345680');
  const alpha = await value('A%');
  await type('A%', '0');
  await type('A%', alpha);
  await click('[aria-label="切换 RGB / HSV"]');
  assert.equal(await value('HEX'), '#12345680');
  for (const text of ['#', '#F', '#12', 'xyz']) {
    await type('HEX', text);
    assert.equal(await value('HEX'), text);
    assert.ok(await run(node('.picker-actions .filled') + '.disabled'));
  }
  await click(null);
  await closed('#0000ff');
  await type(null, '#1');
  await open();
  await click('[aria-label="恢复原色"]');
  await click('.picker-actions .filled');
  await closed('#0000ff');
  await type(null, '#1');
  await open();
  assert.equal(await value('HEX'), '#1');
  await type('HEX', '#12345680');
  await click('.picker-actions .filled');
  await closed('#12345680');
  await open();
  await type('R', '');
  assert.ok(await run(node('.picker-actions .filled') + '.disabled'));
  await type('R', '255');
  await key('ArrowDown', 40);
  assert.equal(await value('R'), '254');
  await key('Escape', 27);
  await closed('#12345680');
  await open();
  await type('HEX', 'fa0');
  await click(null);
  await closed('#ffaa00');
  await open();
  await page.send('Emulation.setTouchEmulationEnabled', { enabled: true });
  for (const [type, x] of [['touchStart', .5], ['touchMove', .9], ['touchCancel']]) {
    await page.send('Input.dispatchTouchEvent', { type, touchPoints: x ? [await point('.color-picker-area', x, .8)] : [] });
  }
  await page.send('Emulation.setTouchEmulationEnabled', { enabled: false });
  await key('Escape', 27);
  await closed('#ffaa00');
  await page.waitFor(`document.activeElement === ${node(trigger)}`, '焦点回色块', 2000);
  await key('Enter', 13);
  await page.waitFor('!!' + node(body), '键盘打开', 2000);
  await type('HEX', '#0000ff');
  await key('Enter', 13);
  await closed('#0000ff');
  console.log('C1–C8、触摸取消与键盘确认通过');
  for (const skin of ['md3', 'macos', 'fluent', 'adobe', 'synth', 'pop']) for (const mode of ['light', 'dark']) {
    await page.send('Emulation.setDeviceMetricsOverride', { width: 510, height: 628, mobile: false, deviceScaleFactor: mode === 'dark' ? 2 : 1 });
    await gallery(skin, mode);
    assert.equal(await run('document.documentElement.dataset.skin'), skin);
    assert.equal(await run('document.documentElement.dataset.mode'), mode);
    await run("document.body.style.zoom='1.1'");
    await open();
    await run(node('.picker-actions .filled') + ".scrollIntoView({block:'nearest'})");
    const pos = await point('.picker-actions .filled');
    assert.ok(pos.x < 510 && pos.y < 628 && pos.y > 0);
    if (shots && skin === 'synth') writeFileSync(join(shots, 'edge-' + mode + '.png'), await page.screenshot());
    await key('Escape', 27);
    await closed('#019bfe');
    await run(`document.body.style.zoom = ''; ${node(trigger)}.scrollIntoView({block:'start'}); window.scrollBy(0,-36)`);
    await open();
    const bounds = await run(node(body) + '.getBoundingClientRect().toJSON()');
    assert.ok(bounds.y > 0 && bounds.bottom <= 628 && bounds.left > 0 && bounds.right <= 510, JSON.stringify(bounds));
    if (shots) writeFileSync(join(shots, skin + '-' + mode + '.png'), await page.screenshot());
    await key('Escape', 27);
    await closed('#019bfe');
  }
  console.log('各套皮肤深浅色与边缘滚动通过');
} finally {
  await browser.close();
}
