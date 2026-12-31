// 歌词页全链路桌面冒烟。在隔离的 Electron 中验证全文快编、分支、打轴、词典与时间轴。
// 覆盖链路：
// 1. 多来源工程 TTML 新建：恢复主歌词（含「朝」两段注音 あ/さ）、中文翻译（跟随）、英文翻译（独立）
// 2. 动态滚动画布结构：左栏 LinePane + 全宽 LyricsStageCanvas（无旧 WordPreview 栏）、Ghost 伴随层
// 3. F2 原地注音浮窗：罗马音实时预览（hikari -> ひ・か・り）、Enter 非破坏提交、Shift+Enter 保留拉丁/拼音、撤销
// 4. 按需词典管理弹窗：点击日语自动注音弹出 NAIST-jdic 0.6.3b / BSD-3-Clause / ~14~16 MB 确认提示并支持取消
// 5. 全文快编：定位播放行、展开时间戳、分屏编辑、切换标签、保存全部并留在原处，保留同分支时间戳与注音，一次撤销还原
// 6. 模式 M1 连打闭环：在未打轴新行上按 J / K / L 直接打轴不报 422、BackSpace 回退撤销
// 7. 底部时间轴：Q/W 保调变速与双击翻译行轨切换来源
// 8. 和声创建、分栏编辑、注音错误拦截、保存并开始打轴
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

// 小样本全部在视口内，读取实际渲染的行，输入只走键盘与粘贴事件。
const editor = (side = '全文') => `document.querySelector('.cm-content[aria-label="${side}歌词编辑器"]')`;
const textOf = side => `[...(${editor(side)}?.querySelectorAll('.cm-line') ?? [])].map(el => el.querySelector('.cm-placeholder') ? '' : el.textContent).join('\\n')`;
const singleText = textOf(), leftText = textOf('左栏'), rightText = textOf('右栏');
const draftCount = `document.querySelector('.qe-tabs')?.querySelectorAll('.qe-unsaved').length`;
const quickMode = page => ui.click(page, '[role=radio]', '全文快编', { scope: '.lyrics-toolbar' });
const switchTab = (page, name, side) => ui.click(page, 'tab', name, {
  scope: side ? `.qe-pane[data-side="${side}"] .qe-tabs` : '.qe-tabs',
});
const resize = (page, width, height) => page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });

// 选择「全曲」后，8 秒夹具的时间与主波形画布的横坐标线性对应。
async function seek(page, us) {
  const rect = await page.eval(`document.querySelector('.timeline-stage-base').getBoundingClientRect().toJSON()`);
  const x = rect.left + us * rect.width / 8_000_000;
  const y = rect.top + 11;
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  const tolerance = Math.ceil(8_000_000 / rect.width) + 1000;
  await page.waitFor(
    `Math.abs(Number(document.querySelector('.transport-time-cur').textContent.split(':').at(-1)) * 1000000 - ${us}) <= ${tolerance}`,
    `时间轴定位到 ${us / 1_000_000} 秒`, 5_000,
  );
}

// 读取真实的浏览器选区，在隐藏时间戳时用光标前缀区分行首、标记、基字和读音。
const cursorAt = (lineIndex, prefix) => `(() => {
  const pane = ${editor()};
  const line = pane?.querySelectorAll('.cm-line')[${lineIndex}];
  const selection = window.getSelection();
  if (!line || document.activeElement !== pane || !selection?.isCollapsed || !line.contains(selection.anchorNode)) return false;
  const range = document.createRange();
  range.selectNodeContents(line);
  range.setEnd(selection.anchorNode, selection.anchorOffset);
  return range.toString() === ${JSON.stringify(prefix)};
})()`;
const playing = `${editor()}?.querySelector('.qe-playing-line')?.textContent`;

async function focusEditor(page, side) {
  await page.waitFor(`!!${editor(side)}`, `${side ?? '全文'}编辑器挂载`);
  await page.eval(`${editor(side)}.focus()`);
  await page.waitFor(`document.activeElement === ${editor(side)}`, 'CodeMirror 获得键盘焦点');
}

async function fillEditor(page, text, side) {
  await focusEditor(page, side);
  await dispatchKey(page, 'a', { ctrl: true, keyCode: 65 });
  await page.eval(`(() => {
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', ${JSON.stringify(text)});
    ${editor(side)}.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }));
  })()`);
  await page.waitFor(`${textOf(side)} === ${JSON.stringify(text)}`, '粘贴内容与草稿一致', 5000);
}

async function lastLine(page, side) {
  await focusEditor(page, side);
  await dispatchKey(page, 'End', { ctrl: true, keyCode: 35 });
}

async function chooseFont(page, name) {
  await ui.click(page, 'button', '编辑器字体，', { partial: true, scope: '.qe-font' });
  await ui.fill(page, '编辑器字体', name, { scope: '.font-popover', enter: true });
  await page.waitFor(`!document.querySelector('.font-popover')`, '编辑器字体已选定');
}

async function chooseTheme(page, label) {
  const picker = '.app-settings [aria-label="主题模式"]';
  await ui.click(page, 'button', '应用设置', { scope: '.app-bar' });
  await page.waitFor(`!!document.querySelector('${picker} [aria-checked=true]')`, '应用主题设置');
  const previous = await page.eval(`document.querySelector('${picker} [aria-checked=true]').textContent`);
  await ui.click(page, 'button', label, { scope: picker });
  await dispatchKey(page, 'Escape', { keyCode: 27 });
  await page.waitFor(`!document.querySelector('.app-settings')`, '主题切换');
  return previous;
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
  if (values['desktop-port']) await resize(page, 1440, 900);
  await page.send('DOM.enable');
  await shell.requireProjectHome(page);
  const rev = async () => page.eval(REVISION);

  // 1. 用工程 TTML 新建：恢复三个来源与注音片段
  await shell.startNewProject(page, { audio: wavPath, lyrics: ttmlPath, name: projectName });
  await shell.finishNewProject(page);
  await page.waitFor(`document.querySelector('.project-name')?.textContent === ${JSON.stringify(projectName)}`, '进入工程', 60_000);
  await page.waitFor(`${singleText} === '{朝|あさ}の光\\n風声\\n未打轴行'`, '首次打开工程默认进入全文快编', 30_000);
  check(await page.eval(`(() => {
    const pane = ${editor()};
    const color = cls => getComputedStyle(pane.querySelector(cls)).color;
    return !document.querySelector('.lyrics-stage-shell') &&
      color('.qe-ruby-base') !== color('.qe-ruby-reading') && !!pane.querySelector('.qe-ruby-delimiter');
  })()`), '全文快编按春日向语法区分基字、读音与分隔符');
  check(await page.eval(`[...document.querySelectorAll('.lyrics-toolbar .seg-btn')].map(b => b.textContent.trim()).join('|') === '全文快编|编辑|打轴'`),
    '模式按全文快编、编辑、打轴的工作顺序排列');
  check(await page.eval(`${lineTexts}.length === 3 && ['.line-list', '.timeline-stage-base', '.timeline-minimap-canvas']
    .every(selector => document.querySelector(selector)?.getBoundingClientRect().height > 0)`),
    '初次进入快编时歌词行、波形编辑器和全曲概览均已展开');
  await snapshot(page, 'default');
  const initialFont = await page.eval(`document.querySelector('.qe-font .select-value').textContent`);
  const font = initialFont === 'LXGW WenKai' ? 'Noto Sans CJK SC' : 'LXGW WenKai';
  const hasFont = `getComputedStyle(${editor()}).fontFamily.includes(${JSON.stringify(font)})`;
  await chooseFont(page, font);
  await page.waitFor(hasFont, '本机字体应用到歌词编辑器', 5000);
  check((await rev()) === 0, '编辑器字体设置独立于工程修订');

  // 使用 Chromium 的组合输入协议模拟候选确认。每次提交后单独撤销，避免两次快速输入被历史栈合并。
  const initialText = await page.eval(singleText);
  for (const [candidate, text] of [['hesheng', '和声'], ['かな', '仮名']]) {
    await lastLine(page);
    await page.send('Input.imeSetComposition', { text: candidate, selectionStart: candidate.length, selectionEnd: candidate.length });
    await page.waitFor(`!!document.querySelector('.qe-composing') && ${singleText}.endsWith('${candidate}')`, '组合输入候选中', 5000);
    await dispatchKey(page, 'Enter', { ctrl: true, keyCode: 229 });
    await page.send('Input.insertText', { text });
    await page.waitFor(`!document.querySelector('.qe-composing') && ${singleText} === ${JSON.stringify(initialText + text)}`, '确认候选未误换行', 5000);
    await dispatchKey(page, 'z', { ctrl: true, keyCode: 90 });
    await page.waitFor(`${singleText} === ${JSON.stringify(initialText)} && ${draftCount} === 0`, '本地撤销输入', 5000);
  }
  check((await rev()) === 0, '中日文组合输入的确认与撤销没有触发工程保存');
  await ui.setChecked(page, 'switch', '分屏', true);
  await shell.goto(page, 'library');
  await page.waitFor(`!document.querySelector('.quick-edit')`, '切到样式库');
  await shell.goto(page, 'lyrics');
  await page.waitFor(`${leftText} === ${JSON.stringify(initialText)} && ${rightText} === 'Morning\\nWind'`, '同一会话恢复分屏');
  await ui.setChecked(page, 'switch', '分屏', false);
  check(await page.eval(`${singleText} === ${JSON.stringify(initialText)}`), '从样式库返回时保留快编分屏与活动分支');
  await shell.enterTiming(page);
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
  for (const [direction, label] of [['ArrowLeft', '编辑'], ['ArrowRight', '打轴']]) {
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

  // 5. 切回快编时定位到正在唱的基字，随后拖动播放头只更新高亮。
  await ui.click(page, 'button', '全曲');
  await seek(page, 1_200_000);
  await quickMode(page);
  const atRubyBase = cursorAt(0, '{朝|あさ}の{');
  await page.waitFor(`${playing} === '{朝|あさ}の{光|ひかり}' && ${atRubyBase}`, '光标落在「光」的基字前');
  check((await rev()) === before, '从打轴切入快编时，高亮播放行且光标定位到注音基字，不改动工程');
  await snapshot(page, 'playing');
  await seek(page, 2_400_000);
  await page.waitFor(`${playing} === '風声' && ${editor()}.querySelectorAll('.qe-playing-line').length === 1`, '播放头移动到第二行');
  await focusEditor(page);
  check(await page.eval(atRubyBase), '播放行随播放头变化，保留原有编辑光标');
  await seek(page, 4_000_000);
  await page.waitFor(`!${editor()}.querySelector('.qe-playing-line')`, '播放头超出已打轴区间时清除高亮');
  await seek(page, 1_200_000);
  await page.waitFor(`${singleText}.includes('{光|ひかり}')`, '快编读回舞台上修改的读音');
  check(await page.eval(hasFont), '打轴后返回快编仍记得编辑器字体');
  await chooseFont(page, initialFont === '默认字体' ? '' : initialFont);
  const original = await page.eval(singleText);
  const draft = original.replace('風声', '風声と空');
  const remaining = draft.split('\n').slice(0, 2).join('\n');
  before = await rev();
  check(await page.eval(`!${editor()}.querySelector('.qe-timestamp') && ${draftCount} === 0`), '默认隐藏时间戳，主歌词没有草稿');
  await ui.setChecked(page, 'switch', '展开时间戳', true);
  const times = `[...${editor()}.querySelectorAll('.qe-timestamp')].map(tag => tag.textContent).join('')`;
  await page.waitFor(`${times} === '[00:00:20][00:00:60][00:01:00][00:01:60][00:01:60][00:02:20][00:03:20]'`, '按百分秒显示逐字起点及行尾');
  check(await page.eval(`${playing} === '{朝|[00:00:20]あさ}[00:00:60]の{光|[00:01:00]ひかり}[00:01:60]'
    && ${singleText}.endsWith('\\n未打轴行') && ${draftCount} === 0`), '时间戳显示在读音和逐字位置，未计时的行不添加标记');
  await snapshot(page, 'timestamps');
  await ui.setChecked(page, 'switch', '展开时间戳', false);
  check(await page.eval(`${singleText} === ${JSON.stringify(original)} && ${draftCount} === 0 && ${atRevision(before)}`),
    '展开再关闭时间戳不产生草稿或工程修订');
  await fillEditor(page, draft);
  await ui.setChecked(page, 'switch', '展开时间戳', true);
  await page.waitFor(`${times}.includes('[00:01:00]')`, '编辑后未改动的首行仍有时间戳');
  await ui.setChecked(page, 'switch', '展开时间戳', false);
  check(await page.eval(`${singleText} === ${JSON.stringify(draft)} && ${draftCount} === 1 && ${atRevision(before)}`),
    '切换时间戳保留尚未保存的歌词和注音');
  await ui.setChecked(page, 'switch', '分屏', true);
  await page.waitFor(`${leftText} === ${JSON.stringify(draft)} && ${rightText} === 'Morning\\nWind'`, '分屏优先显示另一独立计时分支');
  check(await page.eval(`${editor('左栏')}.getBoundingClientRect().right <= ${editor('右栏')}.getBoundingClientRect().left
    && document.querySelectorAll('.quick-edit .cm-content').length === 2`), '分屏左右并排，仅挂载两个可见编辑器');
  check(await page.eval(`![...document.querySelectorAll('.quick-edit button')].some(button =>
    /(?:复制|移)至[左右]栏|撤销跨栏操作/.test(button.textContent + button.getAttribute('aria-label')))`), '分屏不提供跨栏复制、移动或撤销按钮');
  await fillEditor(page, remaining, '左栏');
  const english = 'Morning\nWind\nHarmony';
  await fillEditor(page, english + '\n{朝|あさ', '右栏');
  await page.waitFor(`!!${editor('右栏')}.querySelector('.qe-ruby-error')`, '右栏未闭合标记有错误提示');
  await focusEditor(page, '左栏');
  await dispatchKey(page, 'Enter', { ctrl: true, keyCode: 13 });
  await page.waitFor(`document.activeElement === ${editor('右栏')} && ${draftCount} === 2`, '保存前定位另一分支的错误', 5000);
  check((await rev()) === before, '一个分支的注音格式有误时，全部草稿均不提交');
  await fillEditor(page, english, '右栏');
  await switchTab(page, '中文', 'right');
  await page.waitFor(`${rightText} === '晨光\\n风声' && ${leftText} === ${JSON.stringify(remaining)}`, '只替换右栏的分支');
  await switchTab(page, '英文', 'right');
  await page.waitFor(`${rightText} === ${JSON.stringify(english)} && ${draftCount} === 2`, '换回后显示两个草稿');
  check((await rev()) === before, '分栏编辑与标签切换只更新本地草稿');
  await snapshot(page, 'split');
  await focusEditor(page, '左栏');
  await ui.setChecked(page, 'switch', '分屏', false);
  await ui.click(page, '.seg-btn', '编辑', { scope: '.lyrics-toolbar' });
  await ui.waitDialog(page, '离开全文快编？');
  await ui.clickInDialog(page, '继续编辑');
  await ui.waitDialogClosed(page, '离开全文快编？');
  await snapshot(page, 'quick-edit');
  await ui.setChecked(page, 'switch', '展开时间戳', true);
  await page.waitFor(`${times}.includes('[00:01:00]')`, '在展开时间戳的状态下保存');
  await focusEditor(page);
  await dispatchKey(page, 'Enter', { ctrl: true, keyCode: 13 });
  await page.waitFor(`${atRevision(before + 1)} && ${draftCount} === 0`, 'Ctrl+Enter 一次保存全部', 10_000);
  await ui.setChecked(page, 'switch', '展开时间戳', false);
  check(await page.eval(`${singleText} === ${JSON.stringify(remaining)} && ${draftCount} === 0`), '展开时保存全部仍仅写入歌词和注音');
  await switchTab(page, '英文');
  await page.waitFor(`${singleText} === ${JSON.stringify(english)}`, '保存后英文分支也已更新');
  await switchTab(page, '主歌词');
  await shell.enterTiming(page);
  check(await page.eval(`${branchName} === '主歌词' && ${lineTexts}[1] === '風声と空' && ${lineTexts}.length === 2
    && document.querySelector('.line-list .ll-time')?.textContent === '0:00.200'`), '保存全部后未修改行保留原时间');
  await undo(page);
  await page.waitFor(`${atRevision(before + 2)} && ${lineTexts}.length === 3`, '一次撤销跨分支修改', 10_000);
  await quickMode(page);
  await switchTab(page, '英文');
  await page.waitFor(`${singleText} === 'Morning\\nWind'`, '英文分支恢复原文');
  await switchTab(page, '主歌词');
  check(await page.eval(`${singleText} === ${JSON.stringify(original)}`), '一次撤销恢复两个分支的文本与读音');
  await shell.enterTiming(page);
  check(await page.eval(`[...document.querySelectorAll('.stage-line')[0].querySelectorAll('.st-rseg')].map(el => el.textContent).join('') === 'あさひかり'`),
    '跨分支快编后回到打轴，原行注音完整');

  // 6. 模式 M1 无行时间直接盲打（选中未打轴的第 3 行，按 J -> K -> L）
  await ui.click(page, 'row', '3 未打轴行');
  await page.waitFor(`document.querySelector('.stage-line.is-selected .slg-num')?.textContent === '03'`, '选中第 3 行（未打轴）');
  // 点时间轴标尺将播放头移至 4.0s
  await ui.click(page, 'button', '全曲');
  await ui.click(page, '.stage-tok.kind-content .st-base', '未');
  await seek(page, 4_000_000);

  before = await rev();
  await dispatchKey(page, 'j', { code: 'KeyJ' });
  await page.waitFor(atRevision(before + 1), 'J 连打第 1 拍（自动初始化行时间不报 422）', 10_000);
  await seek(page, 4_400_000);
  await dispatchKey(page, 'k', { code: 'KeyK' });
  await page.waitFor(atRevision(before + 2), 'K 交替连打第 2 拍', 10_000);
  await seek(page, 4_800_000);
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
  await seek(page, 4_400_000);
  await dispatchKey(page, 'k', { code: 'KeyK' });
  await page.waitFor(atRevision(before + 6), '重新录入第二拍', 5_000);
  await seek(page, 4_800_000);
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
  // 8. 新建和声时保留主唱草稿，只分配一条工程历史。
  await seek(page, 2_400_000);
  await quickMode(page);
  await page.waitFor(`${playing} === '风声' && ${cursorAt(1, '')}`, '中文跟随翻译定位到第二行行首');
  check(await page.eval(`${draftCount} === 0`), '跟随分支按主歌词时间高亮，缺少逐字时间时光标定位到行首');
  await ui.click(page, 'button', '开始打轴');
  await ui.waitDialog(page, '选择要打轴的分支');
  check(await page.eval(`document.querySelector('[role=dialog]')?.textContent.includes('当前分支跟随主歌词')`), '跟随分支提示选择独立计时的分支');
  await ui.clickInDialog(page, '返回快编');
  await ui.waitDialogClosed(page, '选择要打轴的分支');
  await switchTab(page, '主歌词');
  await page.waitFor(`${singleText}.includes('{光|ひかり}')`, '主歌词与注音读回');
  const originalText = await page.eval(singleText);
  const chorus = originalText.split('\n').slice(0, 2).join('\n');
  const extra = '{空|そら}へ';
  const unsaved = originalText + '\n' + extra;
  before = await rev();
  await fillEditor(page, unsaved);
  await ui.click(page, 'button', '新建分支');
  await ui.waitDialog(page, '新建歌词分支');
  const preset = (label) => ui.isSelected(page, '.seg-btn', label, { scope: '@dialog' });
  const setting = (label) => ui.read(page, 'select', label, 'return el.textContent.trim();', { scope: '@dialog' });
  check(await preset('声部') && await setting('时间策略') === '独立计时' && await setting('显示效果') === '逐字扫色',
    '默认声部预设使用独立计时和逐字扫色');
  await ui.click(page, '.seg-btn', '翻译', { scope: '@dialog' });
  check(await setting('时间策略') === '跟随主歌词' && await setting('显示效果') === '整行静态', '翻译预设跟随主歌词且静态显示');
  await ui.click(page, '.seg-btn', '和声', { scope: '@dialog' });
  check(await setting('时间策略') === '独立计时' && await setting('显示效果') === '逐字扫色', '和声预设独立计时并逐字扫色');
  await ui.choose(page, '时间策略', '跟随主歌词', { scope: '@dialog' });
  await ui.choose(page, '显示效果', '整行静态', { scope: '@dialog' });
  check(await setting('时间策略') === '跟随主歌词' && await setting('显示效果') === '整行静态' && (await rev()) === before,
    '新建前可以覆盖两项预设，未提交时不写工程');
  await ui.choose(page, '时间策略', '独立计时', { scope: '@dialog' });
  await ui.choose(page, '显示效果', '逐字扫色', { scope: '@dialog' });
  await snapshot(page, 'create-harmony');
  await ui.clickInDialog(page, '创建并分屏');
  await ui.waitDialogClosed(page, '新建歌词分支');
  await page.waitFor(`${atRevision(before + 1)} && ${editor('右栏')} === document.activeElement
    && ${leftText} === ${JSON.stringify(unsaved)} && ${rightText} === ''`, '原稿在左，新建分支获焦', 10_000);
  check(true, '创建和声只增加一次修订，原主歌词草稿仍在');
  const harmony = chorus + '\n' + extra;
  await fillEditor(page, harmony, '右栏');
  check(await page.eval(`${leftText} === ${JSON.stringify(unsaved)} && ${draftCount} === 2`), '填写和声时左栏草稿不变');
  await fillEditor(page, originalText, '左栏');
  check(await page.eval(`${rightText} === ${JSON.stringify(harmony)} && ${draftCount} === 1 && ${atRevision(before + 1)}`),
    '左栏恢复原文后仅保留和声草稿，未增加工程修订');
  await focusEditor(page, '右栏');
  await ui.setChecked(page, 'switch', '只看正文', true);
  await page.waitFor(`${rightText}.endsWith('空へ') && ${editor('右栏')}.getAttribute('aria-readonly') === 'true'`, '只读视图显示无注音正文');
  await ui.setChecked(page, 'switch', '只看正文', false);
  await page.waitFor(`${rightText} === ${JSON.stringify(harmony)}`, '回到原标记草稿');
  await snapshot(page, 'harmony');
  const currentMode = await page.eval('document.documentElement.dataset.mode');
  const previousTheme = await chooseTheme(page, currentMode === 'dark' ? '浅色' : '深色');
  await page.waitFor(`document.documentElement.dataset.mode !== ${JSON.stringify(currentMode)}`, '改变明暗配色');
  for (const [width, height] of [[1280, 720], [840, 720]]) {
    await resize(page, width, height);
    // 刚创建的和声仍只有草稿，空态不渲染行列表，检查歌词行面板本身。
    await page.waitFor(`['.work-side.left', '.timeline-stage-base', '.timeline-minimap-canvas'].every(selector =>
      document.querySelector(selector)?.getBoundingClientRect().height > 0)`, `${width}×${height} 缩窗不折叠歌词行和波形`);
    await snapshot(page, `harmony-${width}`);
    await page.waitFor(`(() => {
      const panels = [...document.querySelectorAll('.quick-edit .cm-editor')].map(el => el.getBoundingClientRect());
      return panels.length === 2 && panels.every(r => r.width > 200 && r.height > 60 && r.left >= 0 && r.right <= innerWidth + 1
        && r.top > 0 && r.bottom <= innerHeight + 1) && (panels[0].right <= panels[1].left || panels[0].bottom <= panels[1].top);
    })()`, `${width}×${height} 两个编辑器完整可见且不相互覆盖`, 5000);
  }
  await ui.menu(page, '更多快编工具', '收起歌词行');
  await page.waitFor(`document.querySelector('.work-side.left')?.offsetHeight === 0`, '窄窗允许手动收起歌词行');
  await ui.menu(page, '更多快编工具', '展开歌词行');
  await page.waitFor(`document.querySelector('.work-side.left')?.offsetHeight > 0`, '窄窗允许手动展开歌词行');
  await resize(page, 1440, 900);
  await page.waitFor(`!!${editor('右栏')}`, '恢复左右分栏');
  await chooseTheme(page, previousTheme);
  await page.waitFor(`document.documentElement.dataset.mode === ${JSON.stringify(currentMode)}`, '恢复明暗配色');
  await lastLine(page, '右栏');
  await dispatchKey(page, 'Home', { keyCode: 36 });
  await dispatchKey(page, 'ArrowRight', { keyCode: 39 });
  await dispatchKey(page, 'F2', { keyCode: 113 });
  await ui.fill(page, '读音', 'そ・ら', { scope: '.qe-ruby-dialog' });
  await ui.clickInDialog(page, '应用');
  await page.waitFor(`${rightText}.includes('{空|そ・ら}') && !!${editor('右栏')}.querySelector('.qe-ruby-separator')`, 'F2 精修读音与分拍');
  const edited = await page.eval(rightText);
  await ui.click(page, 'button', '自动注音');
  await ui.waitDialog(page, '自动注音');
  await ui.click(page, '.seg-btn', '当前分支', { scope: '@dialog' });
  await page.waitFor(`document.querySelector('.draft-ruby-summary')?.textContent.includes('保留 3 处')`, '预览标明保留手工注音', 10_000);
  check(await page.eval(`document.querySelector('.draft-ruby').textContent.includes('「和声」') && ${atRevision(before + 1)}`), '自动注音预览指向和声草稿，未确认时不写工程');
  await snapshot(page, 'draft-ruby');
  await ui.clickInDialog(page, '取消');
  await ui.waitDialogClosed(page, '自动注音');
  await fillEditor(page, edited + '{星|ほし', '右栏');
  await page.waitFor(`!!${editor('右栏')}.querySelector('.qe-ruby-error')`, '缺少右括号有行内诊断');
  await snapshot(page, 'error');
  await focusEditor(page, '右栏');
  await dispatchKey(page, 'Enter', { ctrl: true, keyCode: 13 });
  await page.waitFor(`!!document.querySelector('.qe-ruby-error') && ${draftCount} === 1`, '错误仍待处理');
  check((await rev()) === before + 1 && await page.eval(`${rightText}.endsWith('{星|ほし')`), '未闭合标记拦截保存并保留草稿');
  await fillEditor(page, edited, '右栏');
  await ui.click(page, 'button', '保存全部并开始打轴');
  await page.waitFor(`${atRevision(before + 2)} && ${branchName} === '和声' && ${lineTexts}.length === 3
    && document.querySelector('.timeline-current-name')?.textContent === '和声'
    && document.activeElement === document.querySelector('.lyrics-stage-shell.mode-timing')`, '单次保存后和声画布接管焦点', 10_000);
  check(await page.eval(`[...document.querySelectorAll('.stage-line')[2].querySelectorAll('.st-rseg')].map(s => s.textContent).join('') === 'そら'`),
    '打轴画布保留和声注音');
  await snapshot(page, 'handoff');
  await ui.menu(page, '歌词来源：', '主歌词', { partial: true });
  await page.waitFor(`${lineTexts}.length === 3 && document.querySelector('.line-list .ll-time')?.textContent === '0:00.200'`, '主歌词未改动行保留原时间');
  await undo(page);
  await page.waitFor(atRevision(before + 3), '撤销和声文本');
  await undo(page);
  await page.waitFor(atRevision(before + 4), '一次撤销创建和声');
  await quickMode(page);
  await page.waitFor(`!!${editor()} && ${singleText} === ${JSON.stringify(originalText)}`, '和声撤销后自动恢复单栏');
  check(!await ui.exists(page, 'tab', '和声'), '创建及配置和声只需一次撤销');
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
