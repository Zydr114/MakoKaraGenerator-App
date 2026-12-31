// 编辑器桌面冒烟（W1 设计 §6）：用隔离的 Electron 走一遍编辑器主链路。
// 新建（上传生成的 WAV＋LRC）→ 选元素改时间（逐字预览跟随）→ 撤销／重做 → 播放中按 J 打点 → 微调／清除
// → 整行平移、定位 → 时间轴波形读自后端（G11）、拖动边界（相邻元素单边移动）→ 注音、正文、行插入／复制／批量删除
// → 行内切分、合并、拆开、整来源重切 → 来源管理与翻译关联 → 粘贴追加、导入文件与导入报告
// → 工程设置（画布、帧率、背景色、输出时长、音频分析）
// → 保存 .mkgproj → 刷新后从“正在编辑”接回 → 关闭 → 从最近工程重开并核对时间。
//
// 前提：启动独立 Electron 测试实例，启用本机 CDP，使用隔离的工程目录并停在首页。
// 用法：node scripts/editor-smoke.mjs --desktop-port 9385 [--screenshot out.png]
// 不传 --desktop-port 时仅检查 Web 本地文件能力边界，无法完成工程冒烟。

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { connectDesktop, launchChrome } from './cdp.mjs';
import { shell, ui, uiJs } from './ui-query.mjs';

const { values } = parseArgs({
  options: {
    'desktop-port': { type: 'string' },
    url: { type: 'string', default: 'http://localhost:5173' },
    headed: { type: 'boolean' },
    screenshot: { type: 'string' },
  },
});
const ORIGIN = new URL(values.url).origin;

// ── 素材：12 秒 WAV（每秒一个渐弱的音，波形上能看出节奏）与四行 LRC ──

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
    const beat = t % 1;
    const envelope = Math.exp(-beat * 4) * Math.min(1, i / 500, (samples - i) / 500);
    buffer.writeInt16LE(Math.round(Math.sin(2 * Math.PI * 330 * t) * 12000 * envelope), 44 + i * 2);
  }
  return buffer;
}

const LRC = '[00:00.50]朝の光浴びて\n[00:03.00]青い空見上げ\n[00:06.00]Hello karaoke\n[00:09.00]你好，世界\n';

const assets = mkdtempSync(join(tmpdir(), 'mako-editor-smoke-'));
const wavPath = join(assets, '冒烟音频.wav');
const lrcPath = join(assets, '冒烟歌词.lrc');
// 再次导入用：第 2 行在第一个时间之前、没有时间标签（提示，跳过），第 4 行只有时间（提示，跳过），第 6 行时间倒序（警告）。
const importPath = join(assets, '冒烟导入.lrc');
writeFileSync(wavPath, makeWav());
writeFileSync(lrcPath, LRC);
writeFileSync(importPath, '[ti:冒烟导入]\n开头没有时间的一行\n[00:01.00]第一行\n[00:02.00]\n[00:05.00]第三行\n[00:03.00]倒序的一行\n');
const projectName = `冒烟 smoke-${Date.now()}`;

// ── 页面操作 ──

const checks = [];
function check(ok, label) {
  checks.push({ ok: !!ok, label });
  console.log(`${ok ? '✓' : '✗'} ${label}`);
  if (!ok) process.exitCode = 1;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const REVISION = `Number((document.querySelector('.status-bar')?.textContent.match(/修订 (\\d+)/) ?? [])[1])`;
const atRevision = (n) => `${REVISION} === ${n}`;
const revision = () => page.eval(REVISION);

// 行列表、文本单元、时间栏、行编辑区
const rowCount = `document.querySelectorAll('.line-list [role=row]').length`;
const lineTexts = `[...document.querySelectorAll('.line-list .ll-text')].map((n) => n.textContent)`;
const lineNotes = `[...document.querySelectorAll('.line-list .ll-sub')].map((n) => n.textContent)`;
const currentRow = `document.querySelector('.line-row[aria-selected=true]')`;
const currentStage = `[...document.querySelectorAll('.stage-line')].find(el => el.dataset.stageLine === ${currentRow}?.dataset.key)`;
const chipTexts = `[...(${currentStage}?.querySelectorAll('.stage-tok .st-base') ?? [])].map((n) => n.textContent)`;
const selectedChip = `${currentStage}?.querySelector('.stage-tok.is-sel .st-base')?.textContent`;
const lineTitle = `${currentRow}?.querySelector('.ll-n')?.textContent`;
const lineText = `(v => v === '（空行）' ? '' : v)(${currentRow}?.querySelector('.ll-text')?.textContent)`;
const timeInputs = `[...document.querySelectorAll('.stage-footer .tb-time input')]`;
const startTime = `(${timeInputs}[0]?.value ?? null)`;
const endTime = `(${timeInputs}[1]?.value ?? null)`;
const timebarStatus = `document.querySelector('.stage-footer .status-icon')?.getAttribute('aria-label')`;
const fills = `[...(${currentStage}?.querySelectorAll('.st-base') ?? [])].map(s => parseFloat(s.style.getPropertyValue('--wipe')))`;
const toastHas = (text) => `(document.querySelector('.toast-region .toast-text')?.textContent ?? '').includes(${JSON.stringify(text)})`;
const dialogOpen = `!!document.querySelector('[role=dialog], [role=alertdialog]')`;

async function selectToken(page, text) {
  if ((await page.eval(selectedChip)) !== text) await ui.click(page, '.stage-line.is-selected .st-base', text.trim());
  await page.waitFor(`${selectedChip} === ${JSON.stringify(text)} && document.querySelector('.stage-footer .sf-name')?.textContent === ${JSON.stringify(text)}`, `选中文本单元「${text}」`);
}

/** 时间栏填起止并回车提交。 */
async function setTimes(page, start, end) {
  await page.eval(uiJs(`const el = ${timeInputs}[0]; el.focus(); __ui.setValue(el, ${JSON.stringify(start)});`));
  await page.eval(uiJs(`const el = ${timeInputs}[1]; el.focus(); __ui.setValue(el, ${JSON.stringify(end)});`));
  await page.eval(uiJs(`__ui.key(${timeInputs}[1], 'Enter');`));
}

/** 点一行；等行编辑区换到这一行。 */
async function selectRow(page, number, text) {
  await ui.click(page, 'row', `${number} ${text}`.trim());
  await page.waitFor(`${lineTitle} === '${number}'`, `选中第 ${number} 行`);
}

async function editLine(page, number, text) {
  const before = await revision();
  await ui.click(page, '[role=radio]', '编辑', { scope: '.lyrics-toolbar' });
  await page.waitFor("document.activeElement?.matches('.lyrics-stage-shell.mode-edit')", '编辑模式接管舞台焦点');
  for (const type of ['keyDown', 'keyUp']) {
    await page.send('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', modifiers: 2, windowsVirtualKeyCode: 13 });
  }
  await ui.fill(page, '修改本行歌词正文', text);
  await key(page, 'keyDown', 'Enter', 'Enter', 13);
  await key(page, 'keyUp', 'Enter', 'Enter', 13);
  await page.waitFor(`${atRevision(before + 1)} && ${lineTexts}[${number - 1}] === ${JSON.stringify(text)}`, '正文更新', 10_000);
  await ui.click(page, '[role=radio]', '打轴', { scope: '.lyrics-toolbar' });
}

/** 顶栏的撤销、重做（工程设置弹窗、提示条里也有“撤销”）。 */
const undo = (page) => ui.click(page, 'button', '撤销', { scope: '.app-bar' });
const redo = (page) => ui.click(page, 'button', '重做', { scope: '.app-bar' });

async function key(page, type, keyName, code, keyCode) {
  await page.send('Input.dispatchKeyEvent', { type, key: keyName, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode });
}

async function escape(page) {
  await key(page, 'keyDown', 'Escape', 'Escape', 27);
  await key(page, 'keyUp', 'Escape', 'Escape', 27);
}

/** 来源选择菜单里的来源名称（打开看一眼再关上）。 */
async function branchNames(page) {
  await ui.click(page, 'button', '歌词来源：', { partial: true });
  await ui.wait(page, 'menuitem', '主歌词', { scope: '@menu' });
  const names = await page.eval(uiJs(`return [...document.querySelectorAll('[role=menu] [role=menuitemradio]')].map((el) => __ui.names(el).at(-1));`));
  await escape(page);
  await page.waitFor(`!document.querySelector('[role=menu]')`, '来源菜单关闭');
  return names;
}

const playheadText = `(document.querySelector('.transport-time-cur')?.textContent ?? '')`;

// “全曲”视口从 0 开始，主时间轴上的每个像素对应总时长 12 秒除以宽度。
const timeline = `document.querySelector('.timeline-stage-base')`;
const playheadUs = `Math.round(Number(${playheadText}.split(':').at(-1)) * 1e6)`;
const xAt = (rect, us) => rect.left + (us * rect.width) / 12_000_000;
async function seek(page, us) {
  await ui.click(page, 'button', '全曲');
  const rect = await page.eval(`${timeline}.getBoundingClientRect().toJSON()`);
  const point = { x: xAt(rect, us), y: rect.top + 11, button: 'left', clickCount: 1 };
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, buttons: 1 });
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point });
  await page.waitFor(`Math.abs(${playheadUs} - ${us}) <= ${Math.ceil(12_000_000 / rect.width) + 1000}`, `定位至 ${us} 微秒`);
}

/** 中间截图：等对话框、侧边面板的动画结束再截。 */
async function snapshot(page, suffix) {
  if (!values.screenshot) return;
  await sleep(700);
  await writeFile(values.screenshot.replace(/\.png$/, `-${suffix}.png`), await page.screenshot());
}

const browser = values['desktop-port']
  ? await connectDesktop({ port: values['desktop-port'] })
  : await launchChrome({ headed: values.headed });
let page;
const errors = [];
try {
  browser.cdp.on((message) => {
    if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.exception?.description ?? 'exception');
    if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') {
      errors.push(message.params.args.map((a) => a.value ?? a.description).join(' '));
    }
  });

  page = await browser.openPage(`${ORIGIN}/`, { width: 1440, height: 900 });
  await page.send('DOM.enable');
  await shell.requireProjectHome(page);
  check(true, '编辑器页面经 bootstrap 路由连上 Server');

  // 1. 新建
  await shell.startNewProject(page, { audio: wavPath, lyrics: lrcPath, name: projectName });
  await page.waitFor(`document.querySelector('.new-project-dialog').innerText.includes('冒烟音频.wav') && document.querySelector('.new-project-dialog').innerText.includes('冒烟歌词.lrc')`, '文件已选择');
  await page.waitFor(uiJs(`return __ui.find('textbox', '保存位置', false, '@dialog')?.value.endsWith(${JSON.stringify(projectName + '.mkgproj')});`), '生成工程存档位置');
  const archive = await ui.value(page, '保存位置', { scope: '@dialog' });
  await shell.finishNewProject(page);
  await shell.enterTiming(page);
  await page.waitFor(`${rowCount} === 4 && ${chipTexts}.length > 0`, '工作区显示 4 行', 120_000);
  check(true, '上传中文文件名的 WAV 与 LRC，新建工程并进入工作区（4 行）');
  check((await revision()) === 0, '新建后修订 0');
  const chips = await page.eval(chipTexts);
  check(chips.join('') === '朝の光浴びて' && chips.length === 6, `第一行按“混合”规则逐字拆成 6 个元素（${chips.join('|')}）`);

  // 逐字预览：播放头在 0 秒，第一句（0.5 秒起）尚未开始
  check(await page.eval(`${playheadUs} === 0 && ${fills}.every(v => v === 0)`), '逐字预览：播放头在第一句之前，整句尚未填充');

  // 2. 选第一个元素并输入时间
  await selectToken(page, '朝');
  await setTimes(page, '0:00.600', '0:00.900');
  await page.waitFor(atRevision(1), '命令后修订 1');
  check((await page.eval(startTime)) === '0:00.600' && (await page.eval(endTime)) === '0:00.900', '回车提交 setTimeRange：读模型刷新后元素时间为 0.600–0.900');
  await seek(page, 750_000);
  await page.waitFor(`Math.abs(${fills}[0] - 50) < 5`, '逐字预览跟随编辑', 10_000);
  check(true, '逐字预览跟随编辑：「朝」0.600–0.900，在 0.750 秒填充约一半');
  await snapshot(page, 'preview');

  // 3. 撤销／重做
  await undo(page);
  await page.waitFor(atRevision(2), '撤销后修订 2');
  check((await page.eval(startTime)) === '', '撤销后元素回到未打轴');
  await redo(page);
  await page.waitFor(atRevision(3), '重做后修订 3');
  check((await page.eval(startTime)) === '0:00.600', '重做后元素时间恢复');

  // 4. 播放中打点：第 2 行（3.0–6.0 秒）的前两个元素，按住 J 记起点、松开记终点
  await selectRow(page, 2, '青い空見上げ');
  await page.waitFor(`${lineText} === '青い空見上げ'`, '第 2 行正文');
  await page.waitFor(`document.querySelector('.transport .play') && !document.querySelector('.transport .play').disabled`, '音频就绪', 60_000);
  check(true, '工程音频经鉴权读取后可以播放');
  await selectToken(page, '青');
  await seek(page, 3_100_000);
  await page.eval(`document.activeElement?.blur()`);
  const revisionBefore = await revision();
  await key(page, 'keyDown', ' ', 'Space', 32);
  await key(page, 'keyUp', ' ', 'Space', 32);
  await page.waitFor(`${playheadText} >= '0:03.200'`, '播放到 3.2 秒', 20_000);
  for (let i = 0; i < 2; i++) {
    await key(page, 'keyDown', 'j', 'KeyJ', 74);
    await sleep(360);
    await key(page, 'keyUp', 'j', 'KeyJ', 74);
    await sleep(100);
  }
  await key(page, 'keyDown', ' ', 'Space', 32);
  await key(page, 'keyUp', ' ', 'Space', 32);
  await page.waitFor(`${atRevision(revisionBefore + 4)} && !document.querySelector('.status-bar')?.textContent.includes('同步中')`, '四条打点命令完成', 20_000);
  await snapshot(page, 'stamped');
  const stampedFills = await page.eval(fills);
  check(
    (await page.eval(chipTexts)).join('') === '青い空見上げ' && stampedFills[0] === 100 && stampedFills[1] === 100 && stampedFills[2] === 0,
    `暂停后逐字预览：当前行「青い空見上げ」，已打点的两个元素填满、未打轴的「空」未填（${stampedFills.join(' ')}）`,
  );
  const untimed = await page.eval(`[...${currentStage}.querySelectorAll('.stage-tok')].map(c => c.classList.contains('is-untimed'))`);
  check(untimed[0] === false && untimed[1] === false && untimed[2] === true, `播放中打点两次：前两个元素有了时间、第三个未打轴（${untimed.slice(0, 3).join(' ')}）`);
  check((await page.eval(selectedChip)) === '空', '每次松开 J 自动前进：打完两个元素后选中第三个「空」');
  await selectToken(page, '青');
  const stampStart = await page.eval(startTime);
  const stampStatus = await page.eval(timebarStatus);
  check(stampStart >= '0:03.200' && stampStart < '0:04.500' && stampStatus === '已修改', `打点时间来自按键当时的播放头（「青」起点 ${stampStart}，${stampStatus}）`);

  // 5. 按帧微调与清除
  const beforeNudge = await revision();
  await ui.click(page, 'button', '晚一帧', { scope: '.stage-footer' });
  await page.waitFor(atRevision(beforeNudge + 1), '微调完成');
  check((await page.eval(startTime)) !== stampStart, `按帧微调：起点 ${stampStart} → ${await page.eval(startTime)}`);
  check(
    await page.eval(`![...document.querySelectorAll('.sf-timing button')].some(b => b.textContent.trim() === '应用') && [...document.querySelectorAll('.sf-timing input')].every(i => i.scrollWidth <= i.clientWidth)`),
    '精调后完整显示原始端点，没有因舍入出现未提交的改动',
  );
  for (const expected of ['暂停', '播放']) {
    await key(page, 'keyDown', ' ', 'Space', 32);
    await key(page, 'keyUp', ' ', 'Space', 32);
    await page.waitFor(`!!document.querySelector('.transport .play[aria-label="${expected}"]')`, '精调后空格切换播放状态');
  }
  check((await revision()) === beforeNudge + 1, '空格只切换播放状态，不重复刚才的微调');
  await selectToken(page, 'い');
  await ui.click(page, 'button', '清除词元时间', { scope: '.stage-footer' });
  await page.waitFor(atRevision(beforeNudge + 2), '清除完成');
  check((await page.eval(startTime)) === '', '清除元素时间后回到未打轴');

  // 6. 整行平移与时间轴拖动：第 1 行
  await selectRow(page, 1, '朝の光浴びて');
  const beforeShift = await revision();
  await ui.menu(page, '时间工具', '整行平移…');
  await ui.fill(page, '偏移量', '-100', { scope: '@dialog' });
  await ui.clickInDialog(page, '平移');
  await page.waitFor(`${atRevision(beforeShift + 1)} && !${dialogOpen}`, '平移完成');
  await selectToken(page, '朝');
  check(
    await page.eval(`${currentRow}.querySelector('.ll-time')?.textContent === '0:00.400' && ${startTime} === '0:00.500' && ${endTime} === '0:00.800'`),
    '整行平移 −100 毫秒：行起点 0.4，已定时元素一起移动至 0.5–0.8',
  );
  await seek(page, 400_000);
  check((await page.eval(chipTexts)).join('') === '朝の光浴びて', '时间轴定位到第 1 行起点 0:00.400，逐字预览显示该行');

  const geometry = await page.eval(`${timeline}.getBoundingClientRect().toJSON()`);
  const tokenLaneY = geometry.bottom - 17;
  async function dragTimeline(fromUs, toUs, whilePressed) {
    const steps = 6;
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: xAt(geometry, fromUs), y: tokenLaneY });
    await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: xAt(geometry, fromUs), y: tokenLaneY, button: 'left', clickCount: 1 });
    await whilePressed?.();
    for (let i = 1; i <= steps; i++) {
      const us = fromUs + ((toUs - fromUs) * i) / steps;
      await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: xAt(geometry, us), y: tokenLaneY, button: 'left', buttons: 1 });
    }
    await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: xAt(geometry, toUs), y: tokenLaneY, button: 'left', clickCount: 1 });
  }

  // 波形来自后端（G11）：画布标明来源；全曲视口下，振幅 ≥ 0.25 的位置只出现在每秒开头，能数出 12 拍。
  await page.waitFor(`${timeline}?.dataset.waveform === 'backend' && Number(${timeline}.dataset.waveformChunks) >= 1`, '后端波形', 10_000);
  const beats = await page.eval(`(async () => {
    // “全曲”改了视口，下一帧才重画：等两帧再读像素。
    for (let i = 0; i < 2; i++) await new Promise((r) => requestAnimationFrame(r));
    const canvas = ${timeline};
    const ratio = canvas.width / canvas.getBoundingClientRect().width;
    const ctx = canvas.getContext('2d');
    // 主声学区从 22px 标尺下方开始。取中线上方的波形和空白背景，避开上下歌词轨。
    const stageHeight = canvas.getBoundingClientRect().height - 22;
    const row = (fraction) => ctx.getImageData(0, Math.round((22 + stageHeight * fraction) * ratio), canvas.width, 1).data;
    const probe = row(0.42);
    const background = row(0.26);
    let runs = 0;
    let inRun = false;
    for (let x = 0; x < canvas.width; x++) {
      const differs = [0, 1, 2].some((k) => Math.abs(probe[x * 4 + k] - background[x * 4 + k]) > 8);
      if (differs && !inRun) runs++;
      inRun = differs;
    }
    return runs;
  })()`);
  check(beats === 12, `时间轴波形读自后端（G11，按块懒加载）：全曲视口里数出 ${beats} 拍（应为 12）`);

  // 「朝」现在 0.5–0.8：把终点拖到 1.1 秒（30 fps 下正好在帧上）。
  const beforeDrag = await revision();
  await dragTimeline(800_000, 1_100_000);
  await page.waitFor(atRevision(beforeDrag + 1), '拖动终点提交');
  await selectToken(page, '朝');
  await page.waitFor(`${endTime} === '0:01.100'`, '「朝」终点 1.1', 10_000).catch(() => undefined);
  check((await page.eval(endTime)) === '0:01.100', `拖动元素终点：「朝」0.5–${await page.eval(endTime)}`);

  // 共用边界优先抓取当前选中侧。先验证「の」不会向左越过「朝」，再拉开「朝」的右边缘。
  await selectToken(page, 'の');
  await dragTimeline(1_100_000, 1_000_000, async () => {
    // 在旧的「朝」终点按下，此时新提交的「の」起点到达，松手不应再按旧命中写入。
    await setTimes(page, '0:01.100', '0:01.400');
    await page.waitFor(`${atRevision(beforeDrag + 2)} && !/同步中|命令进行中/.test(document.querySelector('.status-bar')?.textContent)`, '「の」设时间并读回');
  });
  await page.waitFor(toastHas('未应用拖动'), '拖动期间共用边界变化的反馈', 5000);
  check((await revision()) === beforeDrag + 2, '拖动期间歌词刷新，不按旧边界写入或增加撤销历史');
  await snapshot(page, 'stale-drag');
  await dragTimeline(1_100_000, 1_000_000);
  await page.waitFor(`${atRevision(beforeDrag + 2)} && ${startTime} === '0:01.100'`, '「の」起点受左邻居约束');
  await selectToken(page, '朝');
  await dragTimeline(1_100_000, 1_000_000);
  await page.waitFor(`${atRevision(beforeDrag + 3)} && ${endTime} === '0:01.000'`, '拉开「朝」和「の」');
  await selectToken(page, 'の');
  await page.waitFor(`${startTime} === '0:01.100'`, '「の」仍为 1.100');
  check(true, '共用边界只移动选中的一侧，阻止越界且不影响相邻元素');
  await undo(page);
  await page.waitFor(atRevision(beforeDrag + 4), '撤销拖动');
  await selectToken(page, '朝');
  await page.waitFor(`${endTime} === '0:01.100'`, '「朝」恢复 1.100');
  check(true, '一次撤销还原共用边界');
  const savedAsaStart = await page.eval(startTime);

  // 6b. 注音、正文、行操作（S3a）
  let before = await revision();
  await key(page, 'keyDown', 'F2', 'F2', 113);
  await key(page, 'keyUp', 'F2', 'F2', 113);
  await page.waitFor(`!!document.querySelector('.rip-input')`, '原地注音浮窗');
  await page.eval(uiJs(`const el = document.querySelector('.rip-input'); el.focus(); __ui.setValue(el, 'あさ');`));
  await key(page, 'keyDown', 'Enter', 'Enter', 13);
  await key(page, 'keyUp', 'Enter', 'Enter', 13);
  await page.waitFor(`[...document.querySelectorAll('.stage-tok.is-sel .st-rseg')].map(s => s.textContent).join('') === 'あさ'`, '注音显示在「朝」上方', 10_000);
  check((await revision()) === before + 1, 'F2 注音：「朝」上方显示「あさ」');

  // 有分拍注音时底栏优先显示注音拍。撤销本步后再验证仍可选中词元与读回原时间。
  await undo(page);
  await page.waitFor(`${atRevision(before + 2)} && ${startTime} === ${JSON.stringify(savedAsaStart)} && ${endTime} === '0:01.100'`, '撤销注音后回到原词元');

  await selectRow(page, 4, '你好，世界');
  before = await revision();
  await editLine(page, 4, '你好，新世界');
  check((await page.eval(chipTexts)).join('') === '你好，新世界', '正文：Enter 提交 setLineText 后行列表与逐字画布一致');
  await undo(page);
  await page.waitFor(`${atRevision(before + 2)} && ${lineText} === '你好，世界'`, '撤销正文', 10_000);
  check(true, '撤销正文修改');

  await ui.click(page, 'row', '4 你好，世界', { right: true });
  await ui.click(page, 'menuitem', '在下方插入', { scope: '@menu' });
  await page.waitFor(`${lineTexts}.length === 5`, '插入后 5 行', 10_000);
  await page.waitFor(`${lineText} === '' && ${lineTitle} === '5'`, '选中新插入的空行', 10_000);
  check(true, '行操作菜单“在下方插入”：新空行出现在第 5 行并被选中（feedback.selection）');
  // 右键第 1 行：选中它并在指针处弹出行操作菜单
  await ui.click(page, 'row', '1 朝の光浴びて', { right: true });
  await ui.click(page, 'menuitem', '复制本行', { scope: '@menu' });
  await page.waitFor(`${lineTexts}.length === 6`, '复制后 6 行', 10_000);
  check(JSON.stringify((await page.eval(lineTexts)).slice(0, 2)) === JSON.stringify(['朝の光浴びて', '朝の光浴びて']), '右键菜单“复制本行”：副本紧接原行');

  // 打开多选，勾选副本和空行，批量删除（一次 project.applyEdits，确认框，一条历史）
  before = await revision();
  await ui.click(page, 'button', '多选');
  await ui.click(page, 'row', '2 朝の光浴びて');
  await ui.click(page, 'row', '6');
  await page.waitFor(`document.querySelector('.bulk-count')?.textContent === '已选 2 行'`, '多选 2 行');
  await ui.click(page, 'button', '删除', { scope: '.bulk-bar' });
  await ui.waitDialog(page, '删除 2 行？');
  await ui.clickInDialog(page, '删除');
  await page.waitFor(`${atRevision(before + 1)} && ${rowCount} === 4`, '批量删除完成', 20_000);
  check(
    JSON.stringify(await page.eval(lineTexts)) === JSON.stringify(['朝の光浴びて', '青い空見上げ', 'Hello karaoke', '你好，世界']),
    '多选勾选两行后批量删除：确认后一次删除（一条历史），回到原来 4 行',
  );
  await ui.click(page, 'button', '多选');
  await page.waitFor(`!document.querySelector('.bulk-bar')`, '关闭多选');
  await undo(page);
  await page.waitFor(`${atRevision(before + 2)} && ${rowCount} === 6`, '撤销批量删除', 10_000);
  await redo(page);
  await page.waitFor(`${atRevision(before + 3)} && ${rowCount} === 4`, '重做批量删除', 10_000);
  check(true, '批量删除一次撤销两行都回来，重做再次删除');

  // 6c. 文本单元结构（S3c）：第 3 行「Hello karaoke」
  await selectRow(page, 3, 'Hello karaoke');
  await ui.click(page, '[role=radio]', '编辑', { scope: '.lyrics-toolbar' });
  const groups = (parts) => `JSON.stringify(${chipTexts}) === ${JSON.stringify(JSON.stringify(parts))}`;
  const originalGroups = groups(['Hello', ' ', 'karaoke']);
  const newGroups = groups(['Hel', 'lo ', 'karaoke']);
  await page.waitFor(`${originalGroups} && !!${currentStage}?.querySelector('[data-cut="5"][aria-pressed=true]')`, '行内显示现有切点');
  before = await revision();
  await ui.click(page, '.cut-gap[data-cut="5"]', null);
  await ui.click(page, '.cut-gap[data-cut="3"]', null);
  await page.waitFor(`${atRevision(before)} && ${originalGroups} && !!document.querySelector('.cut-apply')`, '草稿不写工程');
  await ui.click(page, 'button', '应用', { scope: '.cut-actions' });
  await page.waitFor(`${atRevision(before + 1)} && ${newGroups} && !document.querySelector('.cut-actions')`, '按字缝切分完成', 10_000);
  await undo(page);
  await page.waitFor(`${atRevision(before + 2)} && ${originalGroups}`, '一次撤销恢复原分组', 10_000);
  await redo(page);
  await page.waitFor(`${atRevision(before + 3)} && ${newGroups}`, '重做恢复新分组', 10_000);
  check(true, '编辑页直接取消和增加切点，段数相同也能应用，一次撤销恢复原分组');

  before = await revision();
  const [first, second] = await page.eval(`[...${currentStage}.querySelectorAll('.st-base')].slice(0, 2).map(el => {
    const rect = el.querySelector('.cut-unit').getBoundingClientRect();
    return { x: rect.left + 3, y: rect.top + rect.height / 2 };
  })`);
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...first, button: 'left', buttons: 1, clickCount: 1 });
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...second, button: 'left', buttons: 1 });
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...second, button: 'left', clickCount: 1 });
  await ui.click(page, '.stage-tok .st-base', 'Hel', { right: true });
  await ui.click(page, 'menuitem', '合并词元', { scope: '@menu' });
  await page.waitFor(`${atRevision(before + 1)} && ${chipTexts}.length === 2`, '合并完成', 10_000);
  await ui.click(page, '[role=radio]', '打轴', { scope: '.lyrics-toolbar' });
  await page.waitFor(`${selectedChip} === 'Hello '`, '合并后选中合并结果', 10_000);
  check(true, '拖选合并「Hel」和「lo 」，选中合并后的单元');

  await setTimes(page, '0:06.200', '0:06.800');
  await page.waitFor(atRevision(before + 2), '给 Hello 打上时间', 10_000);
  await ui.click(page, '[role=radio]', '编辑', { scope: '.lyrics-toolbar' });
  await ui.click(page, '.stage-tok .st-base', 'Hello', { right: true });
  await ui.click(page, 'menuitem', '拆开词元', { scope: '@menu' });
  await page.waitFor(`${chipTexts}.length === 3`, '拆开完成', 10_000);
  await ui.click(page, '[role=radio]', '打轴', { scope: '.lyrics-toolbar' });
  const splitChips = await page.eval(chipTexts);
  // 合并结果是「Hello 」（含尾随空格，6 个文本元素），对半拆成「Hel」「lo 」。
  check(splitChips[0] === 'Hel' && splitChips[1] === 'lo ', `拆开已打轴的单元：按文本元素数对半（${splitChips.join('|')}）`);

  // 当前舞台没有拖动排序入口。lyrics.reorderToken 的顺序与时间槽策略由
  // test/integration/lyrics-structure.test.ts 的真实后端用例覆盖。

  // 整个来源按“逐字”重切，一次撤销整体还原
  const chipsBefore = (await page.eval(chipTexts)).length;
  before = await revision();
  const resplitCount = (await page.eval(lineTexts)).length;
  await ui.menu(page, '来源操作', `按规则重切 · 主歌词 ${resplitCount} 句…`);
  await ui.waitDialog(page, '按规则重切 · 主歌词');
  await ui.choose(page, '拆分规则', '逐字：英文也逐字母', { scope: '@dialog' });
  await ui.clickInDialog(page, `重切「主歌词」的 ${resplitCount} 句`);
  await page.waitFor(`!${dialogOpen} && ${toastHas('已重切')}`, '整来源重切完成', 20_000);
  await page.waitFor(atRevision(before + 1), '整来源一条历史', 10_000);
  const perLetter = (await page.eval(chipTexts)).length;
  await undo(page);
  await page.waitFor(`${atRevision(before + 2)} && ${chipTexts}.length === ${chipsBefore}`, '撤销整来源重切', 10_000);
  check(perLetter > chipsBefore, `按规则重切整个来源（逐字）：第 3 行 ${chipsBefore} → ${perLetter} 个单元，一次撤销整体还原`);
  await selectRow(page, 1, '朝の光浴びて');
  await selectToken(page, '朝');

  // 6d. 中央分支面板、翻译预设、修改设置与关联。
  const branchRows = `[...document.querySelectorAll('button.branch-grid-row')]`;
  const inDialog = { scope: '@dialog' };
  const manage = async () => {
    await ui.click(page, 'button', '管理分支', { partial: true });
    await ui.waitDialog(page, '管理分支');
  };
  before = await revision();
  await ui.click(page, 'button', '新建分支');
  await ui.waitDialog(page, '新建歌词分支');
  await ui.click(page, '.seg-btn', '翻译', inDialog);
  await ui.fill(page, '分支名称', '中文', inDialog);
  await ui.fill(page, '语言（选填）', 'zh-Hans', inDialog);
  await ui.clickInDialog(page, '创建并切换');
  await ui.waitDialogClosed(page, '新建歌词分支');
  await page.waitFor(`${atRevision(before + 1)} && document.querySelector('.lp-empty')?.textContent.includes('「中文」还没有歌词')`, '切到新翻译分支', 10_000);
  check(true, '一次创建翻译分支并选中');
  await manage();
  await ui.clickInDialog(page, '编辑分支：中文');
  await ui.waitDialog(page, '编辑分支');
  await ui.fill(page, '分支名称', '中文翻译', inDialog);
  await ui.clickInDialog(page, '保存设置');
  await ui.waitDialog(page, '管理分支');
  await page.waitFor(
    `${branchRows}.some(r => ['中文翻译', 'zh-Hans', '翻译', '跟随主歌词', '整行静态'].every(s => r.textContent.includes(s)))`,
    '列表读回已保存的分支设置', 10_000,
  );
  check((await revision()) === before + 2, '改名后列表显示角色、语言、时间和扫色策略');
  check(await page.eval(`(() => {
    const headers = [...document.querySelectorAll('.branch-grid-head > span')];
    return headers.length === 8 && ${branchRows}.every(row =>
      headers.every((header, i) => Math.abs(header.getBoundingClientRect().left - row.children[i].getBoundingClientRect().left) < 1));
  })()`), '管理分支列表各列与表头对齐');
  check(!await ui.exists(page, 'button', '删除分支：主歌词', inDialog), '列表不提供主歌词删除按钮');
  await snapshot(page, 'sources');
  await ui.clickInDialog(page, '编辑分支：主歌词');
  await ui.waitDialog(page, '编辑分支');
  check(
    !await ui.exists(page, 'button', '删除分支', inDialog)
      && await ui.read(page, 'select', '角色', 'return __ui.disabled(el);', inDialog)
      && await page.eval(`document.querySelector('.branch-dialog').textContent.includes('主歌词不能删除')`),
    '主歌词受保护，无法删除或更改角色',
  );
  await ui.clickInDialog(page, '关闭编辑分支');
  await ui.waitDialogClosed(page, '编辑分支');

  // 在翻译来源里建两行，再按顺序自动配对
  await ui.click(page, 'button', '新建一行', { scope: '.lp-empty' });
  await page.waitFor(`${lineText} === '' && ${rowCount} === 1`, '新建第一行', 10_000);
  await editLine(page, 1, '沐浴着晨光');
  await ui.click(page, 'row', '1 沐浴着晨光', { right: true });
  await ui.click(page, 'menuitem', '在下方插入', { scope: '@menu' });
  await page.waitFor(`${lineText} === '' && ${rowCount} === 2`, '插入第二行', 10_000);
  await editLine(page, 2, '仰望蓝天');
  before = await revision();
  await manage();
  await ui.clickInDialog(page, '编辑分支：中文翻译');
  await ui.clickInDialog(page, '关联主歌词…');
  await ui.waitDialog(page, '关联主歌词：中文翻译');
  await ui.click(page, 'button', '按顺序自动配对', { scope: '@dialog' });
  await page.waitFor(`document.querySelectorAll('.link-row.changed').length === 2`, '自动配对后两行有修改');
  await snapshot(page, 'link');
  await ui.clickInDialog(page, '应用 2 处修改');
  await page.waitFor(`!${dialogOpen} && ${toastHas('已修改 2 行关联')}`, '应用关联', 20_000);
  await page.waitFor(`${atRevision(before + 1)} && ${lineNotes}.every((t) => t.includes('跟随 第'))`, '关联刷新', 10_000);
  const notes = await page.eval(lineNotes);
  check(
    notes[0].includes('跟随 第 1 行') && notes[0].includes('主歌词 1：朝の光浴びて') && notes[1].includes('跟随 第 2 行'),
    `按顺序自动配对：两处关联一次提交（一条历史），行列表显示“跟随 第 N 行”和关联的主歌词（${notes[0]}）`,
  );
  const companion = `${currentStage}?.querySelector('.stage-ghost .sg-text')?.textContent`;
  await page.waitFor(`${companion} === '青い空見上げ'`, '翻译行显示关联的主歌词');
  check(true, '翻译行显示它关联的主歌词');

  await ui.menu(page, '歌词来源：', '主歌词', { partial: true });
  await page.waitFor(`${lineTexts}[0] === '朝の光浴びて'`, '切回主歌词', 10_000);
  await selectRow(page, 1, '朝の光浴びて');
  await seek(page, 400_000);
  await page.waitFor(`${companion} === '沐浴着晨光' && ${lineNotes}[0]?.includes('沐浴着晨光')`, '主歌词下显示翻译', 10_000);
  check(true, '行列表和逐字画布都显示主歌词关联的翻译');
  await snapshot(page, 'translations');

  // 删除翻译来源（确认），撤销后来源和关联都回来
  before = await revision();
  await manage();
  await ui.clickInDialog(page, '删除分支：中文翻译');
  await ui.waitDialog(page, '删除分支「中文翻译」？');
  await ui.clickInDialog(page, '删除');
  await page.waitFor(`${atRevision(before + 1)} && ${branchRows}.length === 1`, '删除翻译分支', 10_000);
  await ui.clickInDialog(page, '关闭管理分支');
  await page.waitFor(`!${dialogOpen} && !${companion} && !${lineNotes}[0].includes('沐浴着晨光')`, '翻译从各处消失', 10_000);
  await undo(page);
  await page.waitFor(`${atRevision(before + 2)} && ${companion} === '沐浴着晨光' && ${lineNotes}[0].includes('沐浴着晨光')`, '撤销删除来源', 10_000);
  check(true, '删除翻译来源（先确认），翻译从行列表和预览消失；撤销后来源和关联恢复');

  // 6e. 添加歌词（S3d）：粘贴到新翻译来源、追加到现有来源末尾、导入文件为新来源（导入报告）、导入替换现有来源
  before = await revision();
  await ui.menu(page, '添加歌词', '粘贴文本…');
  await ui.waitDialog(page, '粘贴歌词');
  await ui.fill(page, '歌词', 'Bathing in morning light\n\n  \nLooking up at the blue sky\n', { scope: '@dialog' });
  await page.waitFor(`document.querySelector('[role=dialog] .paste-text')?.textContent.includes('将追加 2 行，空行跳过')`, '粘贴行数预览');
  await ui.choose(page, '追加到', '新建分支', inDialog);
  await ui.choose(page, '分支用途', '翻译', inDialog);
  await ui.fill(page, '分支名称', 'English', inDialog);
  await snapshot(page, 'paste');
  await ui.clickInDialog(page, '追加 2 行');
  await ui.waitDialogClosed(page, '粘贴歌词');
  await page.waitFor(
    `${atRevision(before + 1)} && ${lineTexts}.join('|') === 'Bathing in morning light|Looking up at the blue sky' && ${lineText} === 'Bathing in morning light'`,
    '切到新翻译来源并选中第一行',
    10_000,
  );
  const afterPaste = await branchNames(page);
  check(afterPaste.length === 3 && afterPaste.includes('English'), `粘贴文本到新翻译来源（appendText configuredBranch）：跳过空白行，切到新来源并选中新加入的第一行（来源：${afterPaste.join('、')}）`);
  await ui.menu(page, '添加歌词', '粘贴文本…');
  await ui.waitDialog(page, '粘贴歌词');
  await ui.fill(page, '歌词', 'Walking the road with you', { scope: '@dialog' });
  await ui.clickInDialog(page, '追加 1 行');
  await page.waitFor(`${atRevision(before + 2)} && ${lineTexts}.length === 3 && ${lineText} === 'Walking the road with you'`, '追加到现有来源末尾', 10_000);
  check(true, '粘贴文本追加到当前来源末尾（appendText existing），选中新加入的第一行');

  const lyricsCheckState = `document.querySelector('[role=dialog] .file-check [data-check="lyrics"]')?.dataset.state`;
  await ui.menu(page, '添加歌词', '导入文件…');
  await ui.waitDialog(page, '导入歌词文件');
  await ui.setFile(page, '选择歌词文件', importPath);
  await page.waitFor(`['ok', 'warn'].includes(${lyricsCheckState})`, '识别结果', 30_000);
  await page.waitFor(uiJs(`return __ui.find('select', '导入到', false, '@dialog')?.textContent.trim() === '新建分支';`), '有歌词时默认安全新增');
  await page.waitFor(uiJs(`return __ui.find('textbox', '分支名称', false, '@dialog')?.value === '冒烟导入';`), '新来源名称默认用文件名');
  await ui.choose(page, '拆分文本单元', '不拆分：保持文件原有粒度', { scope: '@dialog' });
  await snapshot(page, 'import');
  await ui.clickInDialog(page, '新增 1 条歌词轨');
  await ui.waitDialog(page, '导入报告', { timeout: 20_000 });
  await page.waitFor(`${atRevision(before + 3)} && ${lineTexts}.includes('倒序的一行')`, '切到导入的新来源', 10_000);
  const facts = await page.eval(`document.querySelector('.report-metrics')?.textContent ?? ''`);
  check(facts.includes('普通 LRC') && facts.includes('歌词行数3 行') && facts.includes('源文件 7 行 · 跳过 2'), `导入文件为新来源（importAsset configuredBranch），报告显示格式与行数（${facts.slice(0, 60)}…）`);
  const issueItems = `[...document.querySelectorAll('.report-dialog .issue-item')]`;
  await page.waitFor(
    `${issueItems}.some((i) => i.textContent.includes('第 2 行') && i.classList.contains('issue-info')) && ${issueItems}.some((i) => i.textContent.includes('第 6 行') && i.classList.contains('issue-warning'))`,
    '问题清单',
  );
  await page.waitFor(
    `document.querySelector('.source-line.focused')?.dataset.line === ${issueItems}.find((i) => i.classList.contains('located')).textContent.match(/第 (\\d+) 行/)[1]`,
    '默认定位到第一条有行号的问题',
  );
  await ui.click(page, '.report-dialog .issue-item', '第 6 行', { partial: true });
  await page.waitFor(`document.querySelector('.source-line.focused')?.textContent.includes('倒序的一行') && document.querySelector('.source-line.focused')?.dataset.line === '6'`, '定位到源文件第 6 行');
  check(true, '导入报告的问题清单按源文件行号定位：点“第 6 行”的警告，源文件对照高亮第 6 行');
  await snapshot(page, 'report');
  await ui.clickInDialog(page, '完成');
  await ui.waitDialogClosed(page, '导入报告');
  check((await branchNames(page)).length === 4, '导入后共 4 个来源');
  await ui.menu(page, '添加歌词', '查看上次导入报告');
  await ui.waitDialog(page, '导入报告');
  await ui.clickInDialog(page, '完成');
  await ui.waitDialogClosed(page, '导入报告');

  await ui.menu(page, '添加歌词', '导入文件…');
  await ui.waitDialog(page, '导入歌词文件');
  await ui.setFile(page, '选择歌词文件', importPath);
  await page.waitFor(`['ok', 'warn'].includes(${lyricsCheckState})`, '识别结果', 30_000);
  await ui.choose(page, '导入到', '替换「冒烟导入」', { scope: '@dialog' });
  await page.waitFor(`document.querySelector('.import-replace')?.textContent.includes('「冒烟导入」现有的 3 行会被替换')`, '替换现有来源的说明');
  // 普通 LRC 本身逐字切分；“按词”把连续的中日文合成一个单元，三行都会被重切。
  await ui.choose(page, '拆分文本单元', '按词：连续中日文算一个元素', { scope: '@dialog' });
  await ui.clickInDialog(page, '替换「冒烟导入」的 3 行');
  await ui.waitDialog(page, '导入报告', { timeout: 20_000 });
  await page.waitFor(`${atRevision(before + 4)} && ${lineTexts}.length === 3`, '替换现有来源', 10_000);
  const replacedFacts = await page.eval(`document.querySelector('.report-meta')?.textContent ?? ''`);
  check(replacedFacts.includes('重新切分3 行'), `导入文件替换现有来源（importAsset existing），按所选规则重新切分并在报告中说明（${replacedFacts.match(/重新切分[^文]*/)?.[0] ?? '无'}）`);
  await ui.clickInDialog(page, '完成');
  await ui.waitDialogClosed(page, '导入报告');
  for (let i = 1; i <= 4; i++) {
    await undo(page);
    await page.waitFor(atRevision(before + 4 + i), `撤销第 ${i} 步添加歌词`, 10_000);
  }
  await page.waitFor(`${lineTexts}[0] === '朝の光浴びて'`, '撤销后回到主歌词', 10_000);
  check((await branchNames(page)).length === 2, '四次添加歌词各一条历史，逐步撤销后新来源消失，回到主歌词');

  // 6f. 工程设置：画布、帧率、背景色、输出时长、音频分析各一条历史；输出时长“未确定”有明确显示；逐步撤销
  // 下拉框显示的是选项文字，撤销用弹窗标题栏里的按钮
  const settingsOpen = `!!document.querySelector('.project-settings:not([data-exiting])')`;
  const inSettings = { scope: '.project-settings' };
  const selectShown = (label) => uiJs(`return __ui.find('select', ${JSON.stringify(label)}, false, '.project-settings')?.textContent.trim();`);
  const colorShown = uiJs(`return __ui.find('textbox', '底色', false, '.project-settings')?.value;`);
  const durationText = `(document.querySelector('.project-settings .duration-value')?.textContent ?? '')`;
  const analysisText = `(document.querySelector('.project-settings .analysis-status')?.textContent ?? '')`;
  before = await revision();
  await ui.click(page, 'button', '工程设置');
  await page.waitFor(settingsOpen, '工程设置弹窗打开');
  await page.waitFor(`${selectShown('尺寸')} === '1920 × 1080' && ${selectShown('帧率')} === '30 fps'`, '显示当前画布与帧率', 10_000);
  const initialDuration = await page.eval(durationText);
  check(initialDuration === '未确定' && (await page.eval(`!!document.querySelector('.duration-value.undetermined')`)), '新工程的输出时长显示“未确定”，并提示导出前必须确定');
  await ui.choose(page, '尺寸', '1280 × 720', inSettings);
  await page.waitFor(`${atRevision(before + 1)} && ${selectShown('尺寸')} === '1280 × 720'`, '改画布尺寸', 10_000);
  await ui.choose(page, '帧率', '25 fps', inSettings);
  await page.waitFor(`${atRevision(before + 2)} && ${selectShown('帧率')} === '25 fps'`, '改帧率', 10_000);
  await ui.fill(page, '底色', '#102030', { ...inSettings, enter: true });
  await page.waitFor(`${atRevision(before + 3)} && ${colorShown} === '#102030' && document.querySelector('.project-settings .color-picker-trigger')?.style.getPropertyValue('--picker-color').trim() === '#102030'`, '改背景色', 10_000);
  const noticeText = await page.eval(`document.querySelector('.status-bar .notice')?.textContent ?? ''`);
  check(!noticeText.includes('没有变化'), `画布尺寸、帧率、背景色各一条历史（composition.setCanvasSize／setFrameRate／setBackgroundColor），弹窗显示新值，没有重复发出的空命令（提示：${noticeText || '无'}）`);
  await ui.click(page, 'button', '按音频时长', inSettings);
  await page.waitFor(`${atRevision(before + 4)} && ${durationText} === '0:12.000'`, '按音频时长', 10_000);
  await ui.fill(page, '自定义时长', '10.5', { ...inSettings, enter: true });
  await page.waitFor(`${atRevision(before + 5)} && ${durationText} === '0:10.500'`, '自定义输出时长', 10_000);
  await ui.click(page, 'button', '设为未确定', inSettings);
  await page.waitFor(`${atRevision(before + 6)} && ${durationText} === '未确定'`, '设为未确定', 10_000);
  check(true, '输出时长：按音频时长（0:12.000）→ 自定义 10.5 秒 → 设为未确定，各一条历史');
  await ui.click(page, 'button', '分析并采用', inSettings);
  await page.waitFor(`${atRevision(before + 7)} && ${analysisText}.startsWith('已采用')`, '分析并采用', 90_000);
  check(true, `音频分析：建任务、等成功、audio.analysis.apply 采用（${await page.eval(analysisText)}）`);
  await snapshot(page, 'settings');
  await ui.click(page, 'button', '清除', inSettings);
  await page.waitFor(`${atRevision(before + 8)} && ${analysisText} === '未分析'`, '清除音频分析', 10_000);
  for (let i = 1; i <= 8; i++) {
    await ui.click(page, 'button', '撤销', inSettings);
    await page.waitFor(atRevision(before + 8 + i), `撤销第 ${i} 步设置`, 10_000);
  }
  await page.waitFor(
    `${selectShown('尺寸')} === '1920 × 1080' && ${selectShown('帧率')} === '30 fps' && ${colorShown} !== '#102030' && ${durationText} === '未确定' && ${analysisText} === '未分析'`,
    '撤销后设置回到原值',
    10_000,
  );
  check(true, '清除音频分析；八步设置在弹窗里逐步撤销后，画布、帧率、背景色、输出时长和音频分析都回到原值');
  await ui.click(page, 'button', '关闭工程设置');
  await page.waitFor(`!document.querySelector('.project-settings')`, '关闭工程设置');

  // 桌面宿主会拦截未保存工程的刷新，先保存到新建时生成的独立存档。
  await ui.click(page, 'button', '保存工程');
  await page.waitFor(`document.querySelector('.project-state')?.textContent === '已保存'`, '保存完成', 60_000);
  check(true, `保存为 ${projectName}.mkgproj（job 成功终态）`);

  // 6g. 从系统或用户选择的模式切换到相反模式，独立验证主题色变化，并在刷新后恢复原偏好。
  const themeFacts = `({ mode: document.documentElement.dataset.mode, primary: getComputedStyle(document.documentElement).getPropertyValue('--primary').trim() })`;
  const original = await page.eval(themeFacts);
  const targetMode = original.mode === 'dark' ? 'light' : 'dark';
  const modePicker = '.app-settings [aria-label="主题模式"]';
  await ui.click(page, 'button', '应用设置');
  await ui.wait(page, 'textbox', '当前', { scope: '.app-settings' });
  const originalSeed = await ui.value(page, '当前', { scope: '.app-settings' });
  const originalMode = await page.eval(`document.querySelector('${modePicker} [aria-checked=true]').textContent`);
  const newSeed = originalSeed.toUpperCase() === '#7A5AF8' ? '#E8622C' : '#7A5AF8';
  await ui.click(page, 'button', targetMode === 'dark' ? '深色' : '浅色', { scope: modePicker });
  await page.waitFor(`${themeFacts}.mode === ${JSON.stringify(targetMode)}`, '切换主题模式');
  const beforeSeed = await page.eval(themeFacts);
  await ui.fill(page, '当前', newSeed, { enter: true, scope: '.app-settings' });
  await page.waitFor(`${themeFacts}.primary !== ${JSON.stringify(beforeSeed.primary)}`, '新主题色生效', 10_000);
  const changed = await page.eval(themeFacts);
  check(true, `应用设置：切换主题模式，主题色改为 ${newSeed}，主色 ${beforeSeed.primary} → ${changed.primary}`);
  await snapshot(page, 'theme');
  await escape(page);
  await page.waitFor(`!document.querySelector('.app-settings')`, '关闭应用设置');

  // 7. 刷新同一桌面页面，经 resume 接回会话，保留修订与主题。
  const revisionBeforeReload = await revision();
  await page.send('Page.reload', { ignoreCache: true });
  await page.waitFor(`document.readyState === 'complete' && !!document.querySelector('.home') && ${shell.connected}`, '刷新后回到首页并重新连接');
  const reloaded = await page.eval(themeFacts);
  check(
    reloaded.mode === targetMode && reloaded.primary === changed.primary,
    `刷新后主题偏好还在（${reloaded.mode}，主色 ${reloaded.primary}）`,
  );
  await ui.click(page, 'button', '应用设置');
  await ui.fill(page, '当前', originalSeed, { enter: true, scope: '.app-settings' });
  await ui.click(page, 'button', originalMode, { scope: modePicker });
  await page.waitFor(`${themeFacts}.mode === ${JSON.stringify(original.mode)} && ${themeFacts}.primary === ${JSON.stringify(original.primary)}`, '恢复原主题');
  await escape(page);
  await page.waitFor(`!document.querySelector('.app-settings')`, '关闭应用设置');
  const sessionRow = `[...document.querySelectorAll('.home .session-row')].find((c) => c.querySelector('.session-name')?.textContent.includes(${JSON.stringify(projectName)}))`;
  await page.waitFor(`!!(${sessionRow})`, '首页“正在编辑”列出已打开的工程', 30_000);
  const sessionScope = `.session-row[data-session-id="${await page.eval(`(${sessionRow}).dataset.sessionId`)}"]`;
  await ui.click(page, 'button', '接回', { scope: sessionScope });
  await shell.enterTiming(page);
  await page.waitFor(`${atRevision(revisionBeforeReload)} && ${rowCount} === 4 && ${chipTexts}.length > 0`, '接回工程', 60_000);
  check(true, `刷新页面后从首页接回同一工程（修订 ${revisionBeforeReload}），不重新打开`);
  await selectToken(page, '朝');

  // 8. 关闭，在首页按工程名与存档位置选中刚保存的工程并双击重开。
  await shell.closeProject(page);
  await page.waitFor(`!!document.querySelector('.home')`, '回到首页', 60_000);
  check(true, '关闭工程回到首页');
  await shell.selectRecent(page, projectName, archive);
  await ui.click(page, '.home-row-main[aria-pressed=true]', projectName, { partial: true, double: true });
  await shell.enterTiming(page);
  await page.waitFor(`${rowCount} === 4 && ${chipTexts}.length > 0`, '重开后显示 4 行', 120_000);
  await selectToken(page, '朝');
  check(
    (await page.eval(startTime)) === savedAsaStart && (await page.eval(endTime)) === '0:01.100' && (await page.eval(`document.querySelector('.project-state')?.textContent`)) === '已保存',
    `从最近工程重开：时间与保存状态一致（「朝」${savedAsaStart}–0:01.100）`,
  );

  if (values.screenshot) {
    await writeFile(values.screenshot, await page.screenshot());
    console.log(`  截图已保存：${values.screenshot}`);
  }
  await shell.closeProject(page);
  check(errors.length === 0, `页面没有未处理异常${errors.length ? `：${errors.join(' | ')}` : ''}`);
  console.log(`\n${checks.filter((c) => c.ok).length}/${checks.length} 项通过`);
} catch (error) {
  console.error(`✗ ${error instanceof Error ? error.message : error}`);
  process.exitCode = 1;
  if (page) {
    const failure = join(tmpdir(), 'mako-editor-smoke-failure.png');
    await writeFile(failure, await page.screenshot()).catch(() => undefined);
    console.error(`  失败时的页面：${failure}`);
    const text = await page.eval(`document.body.innerText`).catch(() => '');
    console.error(`  页面文字：${String(text).slice(0, 600).replace(/\n+/g, ' ⏎ ')}`);
  }
  for (const message of errors) console.error(`  页面异常：${message}`);
} finally {
  await browser.close();
  rmSync(assets, { recursive: true, force: true });
}
