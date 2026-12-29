// 歌词页全链路桌面冒烟（Phase 0–4 重构版）：用隔离的 Electron 验证新动态滚动打轴画布、注音、词典与时间轴。
// 覆盖链路：
// 1. 多来源工程 TTML 新建：恢复主歌词（含「朝」两段注音 あ/さ）、中文翻译（跟随）、英文翻译（独立）
// 2. 动态滚动画布结构：左栏 LinePane + 全宽 LyricsStageCanvas（无旧 WordPreview 栏）、Ghost 伴随层
// 3. F2 原地注音浮窗：罗马音实时预览（hikari -> ひ・か・り）、Enter 非破坏提交、Shift+Enter 保留拉丁/拼音、撤销
// 4. 按需词典管理弹窗：点击日语自动注音弹出 NAIST-jdic 0.6.3b / BSD-3-Clause / ~14~16 MB 确认提示并支持取消
// 5. 全文快编（LCS Diff）：修改一行并应用，保留其他行时间戳与注音，一次撤销还原
// 6. 模式 M1 连打闭环：在未打轴新行上按 J / K / L 直接打轴不报 422、BackSpace 回退撤销
// 7. 底部时间轴：Q/W 保调变速与双击翻译行轨切换来源
//
// 前提：启动独立 Electron 测试实例，启用本机 CDP，使用隔离的工程目录并停在首页。
// 用法：node scripts/lyrics-smoke.mjs --desktop-port 9385 [--screenshot out.png]
// 不传 --desktop-port 时仅检查 Web 本地文件能力边界，无法完成工程冒烟。

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { resolveBackendRepo } from './backend-launcher.mjs';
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

function makeWav(seconds = 8, sampleRate = 22050) {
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
    buffer.writeInt16LE(Math.round(Math.sin(2 * Math.PI * 330 * t) * 10000 * Math.exp(-(t % 1) * 4)), 44 + i * 2);
  }
  return buffer;
}

const LYRICS_SCHEMA = /CurrentSchemaVersion\s*=\s*(\d+);/.exec(
  readFileSync(join(resolveBackendRepo(), 'src/MakoKaraGenerator.Core/Lyrics/LyricsDocument.cs'), 'utf8'),
)?.[1];
if (!LYRICS_SCHEMA) throw new Error('读不到后端歌词 schema 版本（LyricsDocument.CurrentSchemaVersion）。');
const TRANSLATION_ID = 'translation-1ae2eeb00b374e00a36a579eab6635d9';
const ENGLISH_ID = 'translation-2b7d0c1e9f8a4b3c8d6e5f4a3b2c1d0e';
const PROJECT_TTML = [
  '<?xml version="1.0" encoding="utf-8"?>',
  `<tt xmlns:tts="http://www.w3.org/ns/ttml#styling" xmlns:itunes="http://music.apple.com/lyric-ttml-internal" xmlns:mkg="urn:makokara:ttml" mkg:profile="ttml.project" mkg:version="1" mkg:timing-profile="ttml2-media" mkg:primary-branch-id="primary" mkg:lyrics-schema="${LYRICS_SCHEMA}" xmlns="http://www.w3.org/ns/ttml">`,
  '<head><metadata format="ttml.project" /></head><body>',
  '<div mkg:branch-id="primary" mkg:branch-name="主歌词" mkg:branch-role="Primary" mkg:timing-mode="Independent">',
  '<p begin="0.2s" end="1.6s" mkg:line-id="line-0001" mkg:line-text="朝の光" mkg:timing-status="Imported" mkg:start-us="200000" mkg:end-us="1600000" itunes:key="line-0001">',
  '<span mkg:token-id="token-0001" mkg:timing-status="Imported" mkg:start-us="200000" mkg:end-us="600000"><span tts:ruby="container" mkg:ruby-id="ruby-0001" mkg:base-token-id="token-0001" mkg:scale="0.5" mkg:gap="2" mkg:alignment="Center">',
  '<span tts:ruby="base" begin="0s" end="0.4s">朝</span><span tts:ruby="textContainer">',
  '<span tts:ruby="text" mkg:segment-id="ruby-0001-segment-1" mkg:timing-status="Missing">あ</span><span tts:ruby="text" mkg:segment-id="ruby-0001-segment-2" mkg:timing-status="Missing">さ</span>',
  '</span></span></span>',
  '<span begin="0.4s" end="0.8s" mkg:token-id="token-0002" mkg:timing-status="Imported" mkg:start-us="600000" mkg:end-us="1000000">の</span>',
  '<span begin="0.8s" end="1.4s" mkg:token-id="token-0003" mkg:timing-status="Imported" mkg:start-us="1000000" mkg:end-us="1600000">光</span></p>',
  '<p begin="1.6s" end="3.2s" mkg:line-id="line-0002" mkg:line-text="風声" mkg:timing-status="Imported" mkg:start-us="1600000" mkg:end-us="3200000" itunes:key="line-0002">',
  '<span begin="0s" end="0.6s" mkg:token-id="token-0004" mkg:timing-status="Imported" mkg:start-us="1600000" mkg:end-us="2200000">風</span>',
  '<span begin="0.6s" end="1.6s" mkg:token-id="token-0005" mkg:timing-status="Imported" mkg:start-us="2200000" mkg:end-us="3200000">声</span></p>',
  '<p mkg:line-id="line-0003" mkg:line-text="未打轴行" mkg:timing-status="Missing" itunes:key="line-0003">',
  '<span mkg:token-id="token-0006" mkg:timing-status="Missing">未</span>',
  '<span mkg:token-id="token-0007" mkg:timing-status="Missing">打</span>',
  '<span mkg:token-id="token-0008" mkg:timing-status="Missing">轴</span>',
  '<span mkg:token-id="token-0009" mkg:timing-status="Missing">行</span></p>',
  '</div>',
  `<div mkg:branch-id="${TRANSLATION_ID}" mkg:branch-name="中文" mkg:branch-role="Translation" mkg:timing-mode="FollowPrimary">`,
  '<p mkg:line-id="line-1000" mkg:line-text="晨光" mkg:primary-line-id="line-0001" mkg:timing-status="Missing" itunes:key="line-1000"><span mkg:token-id="token-1000" mkg:timing-status="Missing">晨</span><span mkg:token-id="token-1001" mkg:timing-status="Missing">光</span></p>',
  '<p mkg:line-id="line-1001" mkg:line-text="风声" mkg:primary-line-id="line-0002" mkg:timing-status="Missing" itunes:key="line-1001"><span mkg:token-id="token-1002" mkg:timing-status="Missing">风</span><span mkg:token-id="token-1003" mkg:timing-status="Missing">声</span></p>',
  '</div>',
  `<div mkg:branch-id="${ENGLISH_ID}" mkg:branch-name="英文" mkg:branch-role="Translation" mkg:timing-mode="Independent">`,
  '<p begin="0.3s" end="1.5s" mkg:line-id="line-2000" mkg:line-text="Morning" mkg:primary-line-id="line-0001" mkg:timing-status="Imported" mkg:start-us="300000" mkg:end-us="1500000" itunes:key="line-2000"><span mkg:token-id="token-2000" mkg:timing-status="Missing">Morning</span></p>',
  '<p begin="1.7s" end="3s" mkg:line-id="line-2001" mkg:line-text="Wind" mkg:primary-line-id="line-0002" mkg:timing-status="Imported" mkg:start-us="1700000" mkg:end-us="3000000" itunes:key="line-2001"><span mkg:token-id="token-2001" mkg:timing-status="Missing">Wind</span></p>',
  '</div></body></tt>',
].join('');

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
    await dispatchKey(page, ' ', { code: 'Space', keyCode: 32 });
    await page.waitFor(`document.activeElement?.matches('.lyrics-toolbar .seg-btn[aria-checked="true"]')`, '空格选择并保留键盘焦点', 5000);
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
  await page.waitFor(`${atRevision(before + 1)} && !document.querySelector('.ruby-inline-popover')`, '提交注音并关闭浮窗', 10_000);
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
  await page.waitFor(`${atRevision(before + 1)} && !document.querySelector('.ruby-inline-popover')`, 'Shift+Enter 原样提交', 10_000);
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

  // 5. 全文快编（LCS Diff）：修改第 2 行正文并应用，保留第 1 行时间戳与注音
  await ui.click(page, 'button', '全文快编', { scope: '.lyrics-toolbar' });
  await page.waitFor(`!!document.querySelector('.quick-edit .qe-textarea')`, '切换到全文快编模式', 10_000);
  await page.eval(uiJs(`const ta = document.querySelector('.qe-textarea'); ta.focus(); __ui.setValue(ta, '朝の光\\n風声と空\\n未打轴行');`));
  await page.waitFor(`document.querySelector('.qe-stats')?.textContent.includes('修改 1')`, 'LCS Diff 预览显示修改 1 行', 5_000);
  before = await rev();
  await ui.click(page, 'button', '应用并返回打轴', { scope: '.quick-edit' });
  await page.waitFor(`${atRevision(before + 1)} && !!document.querySelector('.lyrics-stage-shell')`, '全文快编提交并返回画布', 10_000);
  check(
    await page.eval(`${lineTexts}[1] === '風声と空' && document.querySelector('.line-list .ll-time')?.textContent === '0:00.200'
      && [...document.querySelectorAll('.stage-line')[0].querySelectorAll('.st-rseg')].map(el => el.textContent).join('') === 'あさひかり'`),
    '全文快编：第 2 行正文已更新，第 1 行注音与时间戳无损保留',
  );
  await undo(page);
  await page.waitFor(`${atRevision(before + 2)} && ${lineTexts}[1] === '風声'`, '一次撤销全文快编', 10_000);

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
  await page.waitFor(atRevision(before + 7), '补打后重新收尾', 5_000);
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
