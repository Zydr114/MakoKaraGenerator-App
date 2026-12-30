// 歌词页全链路桌面冒烟（Phase 0–4 重构版）：用隔离的 Electron 验证新动态滚动打轴画布、注音、词典与时间轴。
// 覆盖链路：
// 1. 多来源工程 TTML 新建：恢复主歌词（含「朝」两段注音 あ/さ）、中文翻译（跟随）、英文翻译（独立）
// 2. 动态滚动画布结构：左栏 LinePane + 全宽 LyricsStageCanvas（无旧 WordPreview 栏）、Ghost 伴随层
// 3. F2 原地注音浮窗：罗马音实时预览（hikari -> ひ・か・り）、Enter 非破坏提交、Shift+Enter 保留拉丁/拼音、撤销
// 4. 按需词典管理弹窗：点击日语自动注音弹出 NAIST-jdic 0.6.3b / BSD-3-Clause / ~14~16 MB 确认提示并支持取消
// 5. 全文快编：跨来源移动整行、切换标签、保存全部并留在原处，保留同分支时间戳与注音，一次撤销还原
// 6. 模式 M1 连打闭环：在未打轴新行上按 J / K / L 直接打轴不报 422、BackSpace 回退撤销
// 7. 底部时间轴：Q/W 保调变速与双击翻译行轨切换来源
// 8. 新建独立声部并分屏，已有的主歌词内联注音草稿可以继续编辑
//
// 前提：启动独立 Electron 测试实例，启用本机 CDP，使用隔离的工程目录并停在首页。
// 用法：node scripts/lyrics-smoke.mjs --desktop-port 9385 [--screenshot out.png]
// 不传 --desktop-port 时仅检查 Web 本地文件能力边界，无法完成工程冒烟。

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { makeWav, PROJECT_TTML } from './lyrics-fixture.mjs';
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

const assets = mkdtempSync(join(tmpdir(), 'mako-lyrics-smoke-'));
const wavPath = join(assets, '歌词冒烟.wav');
const ttmlPath = join(assets, '工程歌词.ttml');
writeFileSync(wavPath, makeWav());
writeFileSync(ttmlPath, PROJECT_TTML);
const projectName = `歌词重构冒烟 ${Date.now()}`;

const checks = [];
function check(ok, label) {
  checks.push({ ok: !!ok, label });
  console.log(`${ok ? '✓' : '✗'} ${label}`);
  if (!ok) process.exitCode = 1;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const REVISION = `Number((document.querySelector('.status-bar')?.textContent.match(/修订 (\\d+)/) ?? [])[1])`;
const atRevision = (n) => `${REVISION} === ${n}`;
const branchName = `document.querySelector('.srcpick-name')?.textContent`;
const lineTexts = `[...document.querySelectorAll('.line-list .ll-text')].map((n) => n.textContent)`;
const undo = (page) => ui.click(page, 'button', '撤销', { scope: '.app-bar' });

async function dispatchKey(page, key, opts = {}) {
  const modifiers = (opts.alt ? 1 : 0) | (opts.ctrl ? 2 : 0) | (opts.meta ? 4 : 0) | (opts.shift ? 8 : 0);
  await page.send('Input.dispatchKeyEvent', {
    type: 'keyDown',
    key,
    code: opts.code ?? (key.length === 1 ? `Key${key.toUpperCase()}` : key),
    modifiers,
    ...(opts.keyCode ? { windowsVirtualKeyCode: opts.keyCode } : {}),
    ...(opts.text ? { text: opts.text } : {}),
  });
  await page.send('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key,
    code: opts.code ?? (key.length === 1 ? `Key${key.toUpperCase()}` : key),
    modifiers,
    ...(opts.keyCode ? { windowsVirtualKeyCode: opts.keyCode } : {}),
  });
}

async function snapshot(page, suffix) {
  if (!values.screenshot) return;
  await sleep(400);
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
    if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') errors.push(message.params.args.map((a) => a.value ?? a.description).join(' '));
  });

  page = await browser.openPage(`${ORIGIN}/`, { width: 1440, height: 900 });
  // connectDesktop 复用真实窗口，openPage 的尺寸选项只在浏览器模式下生效。
  if (values['desktop-port']) await page.send('Emulation.setDeviceMetricsOverride', {
    width: 1440, height: 900, deviceScaleFactor: 1, mobile: false,
  });
  await page.send('DOM.enable');
  await shell.requireProjectHome(page);
  const rev = async () => page.eval(REVISION);

  // 1. 用工程 TTML 新建：恢复三个来源与注音片段
  await shell.startNewProject(page, { audio: wavPath, lyrics: ttmlPath, name: projectName });
  await shell.finishNewProject(page);
  await page.waitFor(`document.querySelector('.project-name')?.textContent === ${JSON.stringify(projectName)}`, '进入工程', 60_000);
  await page.waitFor(`${lineTexts}.length === 3`, '新工程有三行主歌词', 30_000);

  // 2. 验证新动态滚动画布布局（合并中右栏，无旧 .word-preview，带 Ghost 伴随层）
  await page.waitFor(`!!document.querySelector('.lyrics-stage-shell') && !!document.querySelector('.lyrics-toolbar')`, '动态打轴画布与工具栏挂载', 10_000);
  check(
    await page.eval(`!document.querySelector('.word-preview') && document.querySelectorAll('.stage-line').length === 3`),
    '三区宏观布局：保留左栏 + 全宽动态滚动画布（已移除旧 WordPreview），3 行均在画布渲染',
  );
  check(
    await page.eval(`[...document.querySelectorAll('.stage-ghost')].some((g) => g.textContent.includes('晨光'))`),
    'Ghost 伴随预览层：同屏展示中文翻译伴随行「晨光」',
  );
  await snapshot(page, 'stage');

  await page.eval(`document.querySelector('.lyrics-toolbar .seg-btn[aria-checked="true"]').focus()`);
  for (const [direction, label] of [['ArrowRight', '编辑'], ['ArrowLeft', '打轴']]) {
    await dispatchKey(page, direction);
    await page.waitFor(`document.activeElement?.textContent === '${label}'`, `方向键移到「${label}」`, 5000);
    await dispatchKey(page, 'Enter', { code: 'Enter', keyCode: 13 });
    await page.waitFor(`document.activeElement?.matches('.lyrics-toolbar .seg-btn[aria-checked="true"]')`, '回车选择并保留键盘焦点', 5000);
  }
  check(await rev() === 0 && await ui.exists(page, 'button', '播放', { scope: '.transport' }),
    '键盘切换歌词模式不打拍、不播放，方向键可在模式间往返');

  // 鼠标切换后直接微调或开拍，不能让单选按钮吃掉第一次按键。再次点击同一模式也一样。
  for (const [label, mode] of [['编辑', 'edit'], ['编辑', 'edit'], ['打轴', 'timing']]) {
    await ui.click(page, '.seg-btn', label, { scope: '.lyrics-toolbar' });
    await page.waitFor(`document.activeElement === document.querySelector('.lyrics-stage-shell.mode-${mode}')`, `鼠标选择「${label}」后焦点回到舞台`);
  }
  check(true, '鼠标切换或重选歌词模式后可直接使用舞台按键');

  // 3. F2 原地悬浮注音框：罗马音实时预览 + Enter 采纳 + Shift+Enter 保留拉丁/拼音
  await ui.click(page, '.stage-tok.kind-content .st-base', '光');
  await page.waitFor(`document.querySelector('.stage-tok.is-sel .st-base')?.textContent === '光'`, '选中词元「光」');
  await dispatchKey(page, 'F2', { code: 'F2' });
  await page.waitFor(`!!document.querySelector('.ruby-inline-popover')`, '按 F2 弹出原地注音浮窗', 10_000);

  await page.eval(uiJs(`const el = document.querySelector('.rip-input'); el.focus(); __ui.setValue(el, 'hikari');`));
  await page.waitFor(`document.querySelector('.rip-preview-kana')?.textContent?.includes('ひ・か・り')`, '罗马音实时预览 -> ひ・か・り', 5_000);
  check(true, 'F2 原地注音浮窗：输入 hikari 实时预览为 → ひ・か・り');

  let before = await rev();
  await dispatchKey(page, 'Enter', { code: 'Enter' });
  await page.waitFor(`${atRevision(before + 1)} && !document.querySelector('.ruby-inline-popover')
    && document.querySelectorAll('.stage-tok.is-sel .st-rseg').length === 3`, '关闭浮窗并读回三拍注音', 10_000);
  check(
    await page.eval(`[...document.querySelectorAll('.stage-tok.is-sel .st-rseg')].map((s) => s.textContent).join('・') === 'ひ・か・り'`),
    'Enter 提交非破坏性多拍注音（ひ・か・り）并立刻呈现在画布上层',
  );
  const centersMatch = await page.eval(`(() => {
    const token = document.querySelector('.stage-tok.is-sel');
    const centers = selector => [...token.querySelectorAll(selector)].map(el => {
      const rect = el.getBoundingClientRect();
      return rect.width ? rect.left + rect.width / 2 : NaN;
    });
    const ruby = centers('.st-rseg'), dots = centers('.st-dot');
    return ruby.length === 3 && dots.length === 3 && ruby.every((x, i) => Math.abs(x - dots[i]) < 1);
  })()`);
  check(centersMatch, '每个拍点正对自己的读音');
  await page.eval(`document.querySelectorAll('.stage-tok.is-sel .st-dot')[1].click()`);
  await page.waitFor(`document.querySelector('.stage-tok.is-sel .st-rseg.is-sel')?.textContent === 'か'`, '第二个拍点定位第二个读音');
  check(await rev() === before + 1, '点第二拍只定位「か」，不改动工程');
  await snapshot(page, 'ruby-beats');

  // 再开 F2 用 Shift+Enter 保留原文/拼音
  await dispatchKey(page, 'F2', { code: 'F2' });
  await page.waitFor(`!!document.querySelector('.ruby-inline-popover')`, '再次打开注音浮窗');
  await page.eval(uiJs(`const el = document.querySelector('.rip-input'); el.focus(); __ui.setValue(el, 'guang');`));
  before = await rev();
  await dispatchKey(page, 'Enter', { code: 'Enter', shift: true });
  await page.waitFor(`${atRevision(before + 1)} && !document.querySelector('.ruby-inline-popover')
    && document.querySelector('.stage-tok.is-sel')?.textContent.includes('guang')`, 'Shift+Enter 原样提交并读回', 10_000);
  check(
    await page.eval(`[...document.querySelectorAll('.stage-tok.is-sel .st-rseg')].map((s) => s.textContent).join('') === 'guang'`),
    'Shift+Enter 原样保留拉丁字母/拼音（guang）',
  );
  await undo(page);
  await page.waitFor(atRevision(before + 2), '撤销原样提交', 10_000);

  // 4. 首次点击日语自动注音 -> 弹出 NAIST-jdic 按需下载确认弹窗
  before = await rev();
  await ui.click(page, 'button', '切分与注音', { scope: '.lyrics-toolbar' });
  await ui.click(page, 'button', '第 1 句', { scope: '.pp-dialog' });
  await ui.click(page, 'button', '仅注音', { scope: '.pp-dialog' });
  await page.waitFor(`document.querySelector('.pp-dialog')?.textContent.includes('缺少日语词典 NAIST-jdic')`, '只预览当前句且缺少日语词典');
  await ui.click(page, 'button', '准备词典…', { scope: '.pp-dialog' });
  await ui.waitDialog(page, '发音词典管理');
  const dictText = await page.waitFor(`document.querySelector('.dict-manager-dialog')?.textContent.includes('14~16 MB') && document.querySelector('.dict-manager-dialog').textContent`, '词典信息加载');
  check(
    dictText.includes('NAIST-jdic 0.6.3b') && dictText.includes('BSD-3-Clause') && dictText.includes('14~16 MB'),
    '首次自动注音弹出词典按需下载提示（含 NAIST-jdic 0.6.3b、BSD-3-Clause 与预估体积）',
  );
  await snapshot(page, 'dict-dialog');
  await ui.clickInDialog(page, '暂不下载');
  await ui.waitDialogClosed(page, '发音词典管理');
  check((await rev()) === before, '暂不下载词典时歌词与修订保持不变');

  // 5. 编辑主歌词第 2 行，把第 3 行移到英文末尾，跨标签保存并一次撤销。
  await ui.click(page, 'button', '全文快编', { scope: '.lyrics-toolbar' });
  const ta = `document.querySelector('.quick-edit .qe-gutter + textarea')`;
  await ui.fill(page, '全文歌词编辑器', '朝の光\n風声と空\n未打轴行');
  await page.waitFor(`document.querySelector('.qe-stats')?.textContent.includes('修改 1')`, 'LCS Diff 预览显示修改 1 行', 5_000);
  before = await rev();
  await page.eval(`${ta}.setSelectionRange(9, 13)`);
  await ui.menu(page, '移动整行到', '英文');
  await ui.click(page, 'tab', '英文');
  await page.waitFor(`${ta}.value === 'Morning\\nWind\\n未打轴行' && ${branchName} === '英文'`, '工程与标签切到英文，末尾可继续编辑');
  await ui.fill(page, '全文歌词编辑器', 'Morning\nWind\nHarmony');
  await ui.click(page, 'tab', '主歌词');
  check(await page.eval(`${ta}.value === '朝の光\\n風声と空' && document.querySelectorAll('.qe-unsaved').length === 2 && ${atRevision(before)}`),
    '来回切换来源保留两个草稿，保存前工程不变');
  await ui.setChecked(page, 'switch', '分屏', true);
  const left = `document.querySelector('[aria-label="左栏歌词编辑器"]')`;
  const right = `document.querySelector('[aria-label="右栏歌词编辑器"]')`;
  check(await page.eval(`${left}.value === '朝の光\\n風声と空' && ${right}.value === 'Morning\\nWind\\nHarmony'
    && ${left}.getBoundingClientRect().right <= ${right}.getBoundingClientRect().left`), '分屏左右并排，优先对照独立计时来源');
  await ui.menu(page, '右栏来源：英文', '中文');
  await page.waitFor(`${right}.value === '晨光\\n风声' && ${left}.value === '朝の光\\n風声と空'`, '仅替换右边的来源');
  await ui.click(page, 'tab', '英文');
  await ui.fill(page, '左栏歌词编辑器', '朝の光\n風声と空\n和声');
  await page.eval(`${left}.setSelectionRange(9, 11)`);
  await ui.click(page, 'button', '移至右栏');
  await page.waitFor(`${right}.value.endsWith('Harmony\\n和声') && ${left}.value === '朝の光\\n風声と空'`, '选中整行从左移到右');
  await snapshot(page, 'split');
  await ui.setChecked(page, 'switch', '分屏', false);
  await ui.click(page, '.seg-btn', '打轴', { scope: '.lyrics-toolbar' });
  await ui.waitDialog(page, '离开全文快编？');
  await ui.clickInDialog(page, '继续编辑');
  await snapshot(page, 'quick-edit');
  await ui.click(page, 'button', '保存全部 (2)', { scope: '.quick-edit' });
  await page.waitFor(`${atRevision(before + 1)} && !!${ta} && !document.querySelector('.qe-unsaved')`, '全文快编保存并留在原标签', 10_000);
  check(await page.eval(`${branchName} === '主歌词' && ${lineTexts}[1] === '風声と空' && ${lineTexts}.length === 2
    && document.querySelector('.line-list .ll-time')?.textContent === '0:00.200'`), '保存全部保留当前标签和未修改行的时间戳');
  await ui.click(page, 'tab', '英文');
  await page.waitFor(`${lineTexts}[2] === 'Harmony' && ${lineTexts}[3] === '和声'`, '保存后英文来源也已更新');
  await undo(page);
  await page.waitFor(`${atRevision(before + 2)} && ${ta}.value === 'Morning\\nWind'`, '一次撤销英文改动', 10_000);
  await ui.click(page, 'tab', '主歌词');
  check(await page.eval(`${ta}.value === '朝の光\\n風声\\n未打轴行'`), '一次撤销恢复两个来源的文本');
  await ui.click(page, '.seg-btn', '打轴', { scope: '.lyrics-toolbar' });
  await page.waitFor(`!!document.querySelector('.lyrics-stage-shell')`, '手动切回打轴');
  check(await page.eval(`[...document.querySelectorAll('.stage-line')[0].querySelectorAll('.st-rseg')].map(el => el.textContent).join('') === 'あさひかり'`),
    '跨分支快编后回到打轴，原行注音完整');

  // 6. 模式 M1 无行时间直接盲打（选中未打轴的第 3 行，按 J -> K -> L）
  await ui.click(page, 'row', '3 未打轴行');
  await page.waitFor(`document.querySelector('.stage-line.is-selected .slg-num')?.textContent === '03'`, '选中第 3 行（未打轴）');
  // 点时间轴标尺将播放头移至 4.0s
  await ui.click(page, 'button', '全曲');
  // 时间轴第一块画布是概览图。点击主画布的标尺，并核对播放头确实到了目标时间。
  const geometry = await page.eval(`document.querySelector('.timeline-stage-base').getBoundingClientRect().toJSON()`);
  const xAt = (us) => geometry.left + (us * geometry.width) / 8_000_000;
  const clickAt = async (x, y) => {
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
    await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  };
  const seek = async (us) => {
    await clickAt(xAt(us), geometry.top + 11);
    const tolerance = Math.ceil(8_000_000 / geometry.width) + 1000;
    await page.waitFor(
      `Math.abs(Number(document.querySelector('.transport-time-cur').textContent.split(':').at(-1)) * 1000000 - ${us}) <= ${tolerance}`,
      `时间轴定位到 ${us / 1_000_000} 秒`, 5_000,
    );
  };
  await ui.click(page, '.stage-tok.kind-content .st-base', '未');
  await seek(4_000_000);

  before = await rev();
  await dispatchKey(page, 'j', { code: 'KeyJ' });
  await page.waitFor(atRevision(before + 1), 'J 连打第 1 拍（自动初始化行时间不报 422）', 10_000);
  await seek(4_400_000);
  await dispatchKey(page, 'k', { code: 'KeyK' });
  await page.waitFor(atRevision(before + 2), 'K 交替连打第 2 拍', 10_000);
  await seek(4_800_000);
  await dispatchKey(page, 'l', { code: 'KeyL' });
  await page.waitFor(atRevision(before + 3), 'L 显式收尾第 2 拍', 10_000);
  check(
    await page.eval(`!document.querySelectorAll('.stage-line')[2].classList.contains('is-untimed')
      && document.querySelectorAll('.line-list .ll-time')[2].textContent === '0:04.000'
      && [...document.querySelectorAll('.stage-line')[2].querySelectorAll('.stage-tok.kind-content')]
        .map((token) => token.classList.contains('is-untimed') ? '缺' : '有').join('') === '有有缺缺'`),
    '未打轴行从 4 秒开始，J/K/L 连打只写入前两拍',
  );

  await snapshot(page, 'two-beats');

  // 收尾与开拍各撤销一个命令。回听点在上一拍之前，舞台突出待补打的字。
  await dispatchKey(page, 'Backspace', { code: 'Backspace' });
  await page.waitFor(`${atRevision(before + 5)}
    && document.querySelector('.stage-line.is-selected .stage-tok:not(.is-untimed) .st-base')?.textContent === '未'
    && document.querySelector('.stage-line.is-selected .stage-tok.is-sel.is-untimed .st-base')?.textContent === '打'
    && document.body.innerText.includes('回听后补打「打」')
    && Number(document.querySelector('.transport-time-cur').textContent.split(':').at(-1)) < 4`, '撤回整拍并回到回听点', 5_000);
  await snapshot(page, 'undo-beat');
  await seek(4_400_000);
  await dispatchKey(page, 'k', { code: 'KeyK' });
  await page.waitFor(atRevision(before + 6), '重新录入第二拍', 5_000);
  await seek(4_800_000);
  await dispatchKey(page, 'l', { code: 'KeyL' });
  await page.waitFor(`${atRevision(before + 7)}
    && document.querySelectorAll('.stage-line')[2].querySelectorAll('.stage-tok.kind-content:not(.is-untimed)').length === 2`,
    '补打后重新收尾并读回两个拍点', 5_000);
  check(await page.eval(`document.querySelectorAll('.stage-line')[2].querySelectorAll('.stage-tok.kind-content:not(.is-untimed)').length === 2`),
    '收尾后 Backspace 撤回整拍并定位回听，补打后仍只有两拍');

  // 7. 保调变速（Q/W）与时间轴分支切换
  await dispatchKey(page, 'q', { code: 'KeyQ' });
  const rate = `document.querySelector('.transport-rate .select-value')?.textContent`;
  await page.waitFor(`${rate} === '0.9×'`, '减速到 0.9×', 5_000);
  check(
    await page.eval(`document.querySelector('.transport-pitch-button')?.getAttribute('aria-pressed') === 'true'`),
    '保调变速：按 Q 从 1.0× 步进减速至 0.9×',
  );
  await dispatchKey(page, 'w', { code: 'KeyW' });

  await page.waitFor(`${rate} === '1.0×'`, '恢复原速', 5_000);
  const chinese = await page.eval(`[...document.querySelectorAll('.timeline-branch-row')]
    .find((row) => row.querySelector('.timeline-branch-name')?.textContent === '中文')
    ?.querySelector('.timeline-branch-canvas')?.getBoundingClientRect().toJSON()`);
  if (!chinese) throw new Error('找不到中文翻译参考轨。');
  const doubleClickAt = async (x, y) => {
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    for (const clickCount of [1, 2]) {
      await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount });
      await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount });
    }
  };
  await doubleClickAt(chinese.left + chinese.width * 2.4 / 8, chinese.top + chinese.height / 2);
  await page.waitFor(`${branchName} === '中文'`, '双击翻译行轨切换到中文来源', 10_000);
  check(await page.eval(`${lineTexts}.join('|') === '晨光|风声' && ${atRevision(before + 7)}`), '底部时间轴双击中文参考轨后显示对应翻译，工程修订不变');

  if (values.screenshot) {
    await writeFile(values.screenshot, await page.screenshot());
    console.log(`  截图已保存：${values.screenshot}`);
  }
  await ui.click(page, '.seg-btn', '全文快编', { scope: '.lyrics-toolbar' });
  await ui.click(page, 'tab', '主歌词');
  await ui.setChecked(page, 'switch', '内联注音', true);
  const originalText = await ui.value(page, '全文歌词编辑器');
  const extra = '{空|そら}へ';
  await ui.fill(page, '全文歌词编辑器', originalText + '\n' + extra);
  await ui.click(page, 'button', '新建声部');
  await ui.fill(page, '声部名称', '和声');
  await ui.clickInDialog(page, '新建并分屏');
  await ui.wait(page, 'button', '右栏来源：和声');
  check(await ui.value(page, '左栏歌词编辑器') === originalText + '\n' + extra, '新建声部与原来源同屏，保留内联注音草稿');
  await page.eval(`${left}.setSelectionRange(${originalText.length + 1}, ${originalText.length + 1})`);
  await ui.click(page, 'button', '移至右栏');
  await page.waitFor(`${right}.value === '${extra}' && document.querySelectorAll('.qe-unsaved').length === 1`, '正文和注音一起移至新声部');
  await ui.click(page, 'button', '保存全部 (1)');
  await page.waitFor(`!document.querySelector('.qe-unsaved') && ${right}.value === '${extra}'`, '新声部保存后保留内联读音');
  check(await ui.value(page, '左栏歌词编辑器') === originalText && await ui.isSelected(page, 'switch', '分屏'),
    '只改动右栏时保存也保持分屏，主歌词未被覆盖');
  await shell.closeProject(page);
  check(errors.length === 0, `页面没有未处理异常${errors.length ? `：${errors.join(' | ')}` : ''}`);
  console.log(`\n${checks.filter((c) => c.ok).length}/${checks.length} 项通过`);
} catch (error) {
  console.error(`✗ ${error instanceof Error ? error.message : error}`);
  process.exitCode = 1;
  if (page) {
    const failure = values.screenshot?.replace(/\.png$/, '-failure.png') ?? join(tmpdir(), 'mako-lyrics-smoke-failure.png');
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
