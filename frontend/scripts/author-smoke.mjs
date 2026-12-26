// W8 的一条真实 Chrome 主路径；运行前启动 pnpm dev:backend 和 pnpm dev。
// 运行时打包现有曲线变体，所有操作走 UI；成功时删除本次的草稿、组件和模板，失败时保留供复查。
// 控件按 ARIA 角色和名称找（scripts/ui-query.mjs），区域用样式库自己的类名限定。
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { launchChrome } from './cdp.mjs';
import { shell, ui } from './ui-query.mjs';
import { packSampleEffect, packVariantEffect, sampleEffectsDir } from './effect-packages.mjs';

const { values } = parseArgs({ options: { url: { type: 'string', default: 'http://localhost:5173' }, headed: { type: 'boolean' }, screenshot: { type: 'string' } } });
const samples = sampleEffectsDir();
if (!samples) {
  console.log('[skipped] 找不到 tests/Fixtures/ScriptEffectsV2，跳过作者冒烟。');
  process.exit(0);
}
const assets = mkdtempSync(join(tmpdir(), 'mako-author-smoke-'));
const packagePath = join(assets, 'WordEmphasisCurves.mkfx');
const inkPath = join(assets, 'CustomInk.mkfx');
writeFileSync(packagePath, packVariantEffect('WordEmphasisCurves'));
writeFileSync(inkPath, packSampleEffect('CustomInk'));
const original = readFileSync(join(samples, 'WordEmphasis', 'src', 'WordEmphasis.cs'), 'utf8');
const name = `冒烟作者-${Date.now().toString(36)}`;
const MAX_SEED = '18446744073709551615';
const errors = [];
let configurationId;
let materialId;
let templateId;
let page;
const browser = await launchChrome({ headed: values.headed });

const componentIds = `[...document.querySelectorAll('.component-list [data-configuration-id]')].map((i) => i.dataset.configurationId)`;
const templateName = `document.querySelector('.template-name')?.textContent`;
const detailTags = `[...document.querySelectorAll('.template-detail .phead .tag')].map((t) => t.textContent)`;
const sampleImg = `document.querySelector('.template-sample [data-status=ready] img')`;
/** 按 CSS 选择器点（真实鼠标）：ui.click 的角色参数也接受选择器，名称不限。 */
const clickAt = (selector, opts = {}) => ui.click(page, selector, null, opts);
const section = (label) => ui.click(page, 'button', label, { scope: '.library-sections' });

async function shot(suffix) {
  if (values.screenshot) await writeFile(values.screenshot.replace(/\.png$/i, '') + '-' + suffix + '.png', await page.screenshot());
}

/** 在自动滚动前核对实际可见性，免得脚本点得动、用户看不见。 */
async function visible(selector, count, label) {
  const result = await page.eval(`[...document.querySelectorAll(${JSON.stringify(selector)})].map(el => {
    const r = el.getBoundingClientRect();
    const ok = r.width > 0 && r.height > 0 && r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight
      && el.scrollWidth <= el.clientWidth + 1 && el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
    return { text: el.innerText, ok };
  })`);
  if (result.length !== count || result.some(({ ok }) => !ok)) throw new Error(`${label}被遮挡或截断：${JSON.stringify(result)}`);
}

/** 读取界面当前显示的帧，核对修订、时刻和已解码的 Blob。 */
async function sampleFrame(label, revision = undefined) {
  const img = await page.waitFor(`(async () => {
    const img = ${sampleImg};
    if (!img?.complete || !img.naturalWidth || !img.naturalHeight || !img.currentSrc.startsWith('blob:') || img.hasAttribute('data-stale')
        || img.dataset.revision !== ${JSON.stringify(revision)} || img.dataset.time !== '1500000') return null;
    const src = img.currentSrc;
    await img.decode();
    const bytes = await (await fetch(src)).arrayBuffer();
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    if (!img.isConnected || img.currentSrc !== src || ${sampleImg} !== img) return null;
    return { sha: img.dataset.sha, actual: [...hash].map(x => x.toString(16).padStart(2, '0')).join('') };
  })()`, label + '的 1.50 秒试样', 120_000);
  if (img.sha !== img.actual) throw new Error(label + '试样的实际内容与帧标识不符');
  await visible('.template-sample [data-status=ready] img', 1, label + '试样');
  return img.sha;
}

const inUse = `document.querySelector('.draft-detail')?.dataset.authorSourceRevision`;
const shown = `document.querySelector('.draft-source')?.dataset.revision`;
const shortRevision = revision => revision.replace(/^sha256:/, '').slice(0, 12);

async function verifyAdoption(before, target) {
  await ui.wait(page, 'button', '采用源码与配置', { scope: '@dialog' });
  await page.waitFor(`document.querySelector('.draft-adoption-dialog:not([data-entering]) .draft-config')?.dataset.sourceRevision === ${JSON.stringify(target)}`, '采用候选与编译修订一致');
  const summary = await page.eval(`document.querySelector('.draft-adoption-dialog .ddesc').innerText`);
  if (![shortRevision(before), shortRevision(target), '编译通过', '组件库'].every(text => summary.includes(text))) throw new Error('采用对话框缺少在用、目标修订或保存范围');
  const fixed = '.draft-adoption-dialog :is(.dhead h2, .ddesc, .dfoot button)';
  await visible(fixed, 5, '采用对话框标题、修订、操作');
  await shot('adoption');
  // 两组曲线会溢出一屏。保留原 1440 宽度，再覆盖全高清与 150% 缩放。
  for (const [width, height, deviceScaleFactor] of [[1440, 1000, 1], [1280, 720, 1.5], [1920, 1080, 1]]) {
    await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor, mobile: false });
    await page.waitFor(`innerWidth === ${width} && innerHeight === ${height}`, '窗口尺寸');
    const body = `document.querySelector('.draft-adoption-dialog .dbody')`;
    const pos = await page.eval(`(() => { const r = ${body}.getBoundingClientRect(); return { x: r.left + 12, y: r.top + r.height / 2 }; })()`);
    await page.send('Input.dispatchMouseEvent', { type: 'mouseWheel', ...pos, deltaX: 0, deltaY: 2000 });
    await page.waitFor(`${body}.scrollTop + ${body}.clientHeight >= ${body}.scrollHeight - 1`, '配置滚到末尾', 5000);
    await visible(fixed, 5, width + ' 宽度下的采用操作');
    await visible('.draft-adoption-dialog [data-param=peakScale] .prm-lbl', 1, '最大放大比例');
    await shot('adoption-' + width);
  }
  passed('长配置滚到末尾后，修订、参数标签和三个操作按钮保持可见');
}

async function importComponent(path) {
  const before = await page.eval(componentIds);
  await ui.setFile(page, '导入效果包…', path);
  await ui.waitDialog(page, '导入效果包');
  await page.waitFor(`!!document.querySelector('[role=dialog] .import-choices')`, '效果包预检', 60_000);
  await ui.clickInDialog(page, '导入');
  await ui.waitDialogClosed(page, '导入效果包', { timeout: 60_000 });
  await page.waitFor(`${componentIds}.some((id) => !${JSON.stringify(before)}.includes(id))`, '导入组件');
  return page.eval(`${componentIds}.find((id) => !${JSON.stringify(before)}.includes(id))`);
}
const selectComponent = (id) => clickAt(`[role=row]:has([data-configuration-id="${id}"])`);
const selectTemplate = async (id, expected) => {
  await clickAt(`[role=row]:has([data-template-id="${id}"])`);
  await page.waitFor(`${templateName} === ${JSON.stringify(expected)}`, `选中 ${expected}`);
};

async function source(text) {
  await page.waitFor(`!!document.querySelector('.cm-content')`, '源码编辑器');
  // 源码页签列出包内全部可编辑文件，默认停在 manifest.json；先切到 C# 文件。
  await clickAt(`.source-file[data-path$=".cs"]`);
  await page.waitFor(`document.querySelector('.source-file[aria-current=true]')?.dataset.path?.endsWith('.cs')`, '切到 C# 文件');
  await page.eval(`document.querySelector('.cm-content').focus()`);
  for (const type of ['keyDown', 'keyUp']) await page.send('Input.dispatchKeyEvent', { type, key: 'a', code: 'KeyA', modifiers: 2, windowsVirtualKeyCode: 65 });
  await page.send('Input.insertText', { text });
  await ui.wait(page, 'button', '保存修订', { scope: '.srcbar' });
  await visible('.srcbar .source-shown', 1, '编辑修订和未保存状态');
  await ui.click(page, 'button', '保存并编译', { scope: '.srcbar' });
}

/** 模板里“从效果组件选…”：在对话框里按组件 ID 选，再点提交。 */
async function pickComponent(id, submit) {
  await ui.click(page, 'button', '从效果组件选…');
  await ui.waitDialog(page, '从效果组件选');
  await ui.click(page, 'select', '效果组件', { scope: '@dialog' });
  await clickAt(`[role=option][data-key="${id}"]`);
  await page.waitFor(`!!document.querySelector('[role=dialog] .component-pick-detail[data-component-id="${id}"]')`, '选中组件');
  await ui.clickInDialog(page, submit);
  await ui.waitDialogClosed(page, '从效果组件选');
}

async function chooseGpuDevice() {
  await ui.click(page, 'button', '（渲染设备）', { partial: true, scope: '.app-bar' });
  await page.waitFor(`!!document.querySelector('.render-device-menu')`, '设备菜单');
  await ui.click(page, 'menuitem', 'GPU', { scope: '.render-device-menu' });
  await page.waitFor(`!document.querySelector('.render-device-menu')`, '设备菜单关闭');
}

function passed(message) {
  console.log(`✓ ${message}`);
}

try {
  browser.cdp.on((message) => {
    if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.exception?.description ?? 'exception');
  });
  page = await browser.openPage(`${new URL(values.url).origin}/`, { width: 1920, height: 1080 });
  await page.send('DOM.enable');
  await page.waitFor(shell.connected, '连接 Server');
  await chooseGpuDevice();
  await shell.goto(page, 'library');
  await section('效果组件');
  await page.waitFor(`!!document.querySelector('.component-list')`, '读取组件库', 30_000);
  configurationId = await importComponent(packagePath);
  await selectComponent(configurationId);
  await page.waitFor(`document.querySelector('.component-detail')?.dataset.configurationId === ${JSON.stringify(configurationId)}`, '组件详情');
  await ui.click(page, 'button', '编辑', { scope: '.component-detail' });
  await page.waitFor(`!!document.querySelector('.draft-config')`, '作者草稿', 60_000);
  await ui.fill(page, '名称', name, { scope: '.draft-config', enter: true });
  await ui.fill(page, null, '3', { scope: '.draft-config [data-param=peakScale]', enter: true });
  await ui.fill(page, '随机种子', MAX_SEED, { scope: '.draft-config', enter: true });
  await page.waitFor(`document.querySelector('.draft-detail .template-name')?.textContent === ${JSON.stringify(name)}
    && !document.querySelector('.draft-config[data-pending]')`, '草稿名称、倍率和种子提交');
  await ui.choose(page, '类型', '贝塞尔', { scope: '.draft-config [data-param=shape]' });
  await page.waitFor(`document.querySelector('.draft-config [data-param=shape] .curve-field')?.dataset.curveKind === 'cubicBezier' && !document.querySelector('.draft-config[data-pending]')`, '曲线和配置提交');
  const before = await page.eval(inUse);
  await sampleFrame('原修订', before);
  await shot('draft');
  passed('导入曲线包→编辑草稿，比例 3、最大种子、贝塞尔曲线与试样');

  await ui.click(page, 'tab', '源码');
  const incorrect = original.replace('source.Parameters.GetNumber', 'sourc.Parameters.GetNumber');
  await source(incorrect);
  await page.waitFor(`document.querySelector('.source-compile')?.dataset.outcome === 'failed'`, '错误编译', 120_000);
  await ui.wait(page, 'button', 'CS0103', { partial: true, scope: '.source-compile' });
  const lines = incorrect.split('\n');
  const line = lines.findIndex(text => text.includes('sourc.Parameters.GetNumber'));
  const location = await ui.read(page, 'button', 'CS0103', "return el.querySelector('.compile-location')?.textContent;", { partial: true, scope: '.source-compile' });
  if (!location?.endsWith(`WordEmphasis.cs:${line + 1}:${lines[line].indexOf('sourc.') + 1}`)) throw new Error('诊断位置不正确：' + location);
  await ui.click(page, 'button', 'CS0103', { partial: true, scope: '.source-compile' });
  await page.waitFor(`document.activeElement?.classList.contains('cm-content')
    && document.getSelection()?.focusNode?.parentElement?.closest('.cm-line')?.textContent.includes('sourc.Parameters.GetNumber')
    && !!document.querySelector('.cm-lintRange-error')`, '光标跳到诊断行并显示错误标记');
  await visible('.source-revision.shown .source-revision-name b', 1, '正在查看的修订号');
  await visible('.source-revision.shown .source-revision-actions button', 3, '修订操作');
  await visible('.compile-row .compile-location', 1, '诊断位置');
  await shot('diagnostic');
  await source(`${original}\n// ${name}\n`);
  await page.waitFor(`document.querySelector('.source-compile')?.dataset.outcome === 'passed' && !document.querySelector('.source-compile[data-stale]')`, '修正后编译', 120_000);
  const target = await page.eval(shown);
  if (!before || !target || target === before || (await page.eval(inUse)) !== before) throw new Error('保存并编译后应保留原在用修订');
  await ui.click(page, 'button', '采用修订', { partial: true, scope: '.source-compile' });
  await ui.waitDialog(page, '采用修订并配置', { partial: true });
  await verifyAdoption(before, target);
  await ui.clickInDialog(page, '采用源码与配置');
  await ui.waitDialogClosed(page, '采用修订并配置', { partial: true });
  await page.waitFor(`${inUse} === ${JSON.stringify(target)}`, '只采用刚编译的修订');
  await sampleFrame('采用的修订', target);
  passed('保存错误源码→CS0103 行列和编辑器诊断→修正后编译通过并采用修订');

  await ui.click(page, 'tab', '验证');
  await ui.click(page, 'button', '开始验证');
  await page.waitFor(`!!document.querySelector('.draft-validation:not([data-stale]) .validation-result[data-outcome]')`, '作者验证', 180_000);
  const report = await page.eval(`document.querySelector('.validation-report').innerText.replace(/\\s+/g, ' ')`);
  if (!report.includes('修订 ' + shortRevision(target)) || !report.includes('通过 · 普通 150 帧、透明 150 帧 · 设备 GPU')
      || !await page.eval(`!!document.querySelector('.validation-result[data-outcome=passed]')`)) throw new Error('验证修订、设备或两路帧数不符：' + report);
  await visible('.validation-result .vsum > span, .validation-outcome', 5, '验证报告');
  await shot('validation');
  passed(`作者验证：${report}`);
  await ui.click(page, 'button', '保存到组件库', { scope: '.draft-detail' });
  await page.waitFor(`document.querySelector('.draft-detail')?.dataset.saveState === 'saved'`, '组件已保存', 60_000);
  await ui.click(page, 'button', '关闭草稿', { scope: '.draft-detail' });
  await page.waitFor(`!document.querySelector('.draft-detail')`, '关闭草稿');
  await page.waitFor(`document.querySelector('.component-detail')?.dataset.configurationId === ${JSON.stringify(configurationId)}
    && document.querySelector('.component-detail .template-name')?.textContent === ${JSON.stringify(name)}
    && document.querySelector('.component-detail .facts')?.textContent.includes(${JSON.stringify(shortRevision(target))})`, '回到已保存的来源组件和采用的修订');
  await sampleFrame('回库的组件');
  await shot('library');
  materialId = await importComponent(inkPath);

  await section('模板');
  await selectTemplate('builtin:line-classic', '经典整行');
  await ui.click(page, 'button', '复制并编辑');
  await ui.waitDialog(page, '复制到我的模板');
  await ui.fill(page, '名称', name, { scope: '@dialog' });
  await ui.clickInDialog(page, '复制');
  await ui.waitDialogClosed(page, '复制到我的模板', { timeout: 30_000 });
  await page.waitFor(`${templateName} === ${JSON.stringify(name)} && !!document.querySelector('.template-tabs')`, '模板副本', 30_000);
  templateId = await page.eval(`[...document.querySelectorAll('.library-list [data-template-id]')].find((i) => i.textContent.includes(${JSON.stringify(name)})).dataset.templateId`);
  await ui.click(page, 'tab', '效果');
  await pickComponent(configurationId, '加入效果');
  await ui.click(page, 'tab', '材质');
  await ui.click(page, 'button', '未唱填充', { scope: '.slot-buttons' });
  await pickComponent(materialId, '使用材质');
  await page.waitFor(`document.querySelector('.slot-material')?.dataset.kind === 'package'`, '未唱填充已用组件材质');
  await ui.click(page, 'tab', '高级');
  await page.waitFor(`document.querySelector('.template-json')?.textContent.includes(${JSON.stringify(configurationId)})`, '模板含组件配方');
  const definition = await page.eval(`JSON.parse(document.querySelector('.template-json').textContent)`);
  const recipe = definition.effectRecipes.find((r) => r.configurationId === configurationId);
  const params = recipe && JSON.parse(recipe.parametersJson);
  if (recipe?.revision !== target || recipe.fixedSeed !== MAX_SEED || params?.peakScale !== 3 || params.shape?.kind !== 'cubicBezier') throw new Error('模板没有保留采用的修订、组件参数或种子');
  if (definition.style.unsung.fill.packageId !== 'makokara.v2.custom-ink') throw new Error('未唱填充没有采用 CustomInk 材质');
  await ui.click(page, 'button', '保存', { scope: '.template-actions' });
  await page.waitFor(`${detailTags}[0] === '我的模板' && !${detailTags}.includes('未保存')`, '保存模板', 30_000);
  await selectTemplate('builtin:line-classic', '经典整行');
  await selectTemplate(templateId, name);
  await ui.click(page, 'tab', '高级');
  await page.waitFor(`document.querySelector('.template-json')?.textContent.includes(${JSON.stringify(configurationId)})`, '保存后重读');
  const reread = await page.eval(`JSON.parse(document.querySelector('.template-json').textContent)`);
  if (!isDeepStrictEqual([reread.effectRecipes, reread.style.unsung.fill], [definition.effectRecipes, definition.style.unsung.fill])) throw new Error('保存重读改变了效果或材质');
  const sha = await sampleFrame('模板');
  passed('模板分别从效果和材质组件选择，保存重读保留曲线、最大种子与 CustomInk 未唱填充');
  if (values.screenshot) await writeFile(values.screenshot, await page.screenshot());

  await section('效果组件');
  for (const id of [configurationId, materialId]) {
    await selectComponent(id);
    await page.waitFor(`document.querySelector('.component-detail')?.dataset.configurationId === ${JSON.stringify(id)}`, '选中本次组件');
    await ui.menu(page, '组件操作', '删除…');
    await ui.clickInDialog(page, '删除');
    await page.waitFor(`!document.querySelector('.component-list [data-configuration-id="${id}"]')`, '删除本次组件');
  }
  configurationId = materialId = undefined;
  await section('模板');
  await selectTemplate(templateId, name);
  await ui.click(page, 'tab', '效果');
  await page.waitFor(`document.querySelector('.effects-tab')?.textContent.includes('来自效果组件（已删除）')`, '已删除来源提示');
  if ((await sampleFrame('删除来源后的模板')) !== sha) throw new Error('删除组件后模板帧与删除前不同');
  passed('删除来源组件后模板照常出相同试样，并标出组件已删除');
  await ui.menu(page, '模板操作', '删除…');
  await ui.clickInDialog(page, '删除');
  await page.waitFor(`!document.querySelector('.library-list [data-template-id="${templateId}"]')`, '删除本次模板');
  templateId = undefined;
  if (errors.length) throw new Error(errors.join(' | '));
  passed('清理本次组件与模板，页面没有未处理异常');
} catch (error) {
  process.exitCode = 1;
  console.error(`✗ ${error instanceof Error ? error.message : error}`);
  if (page) {
    const failure = join(tmpdir(), 'mako-author-smoke-failure.png');
    await writeFile(failure, await page.screenshot()).catch(() => undefined);
    console.error(`失败截图：${failure}`);
    console.error((await page.eval('document.body.innerText').catch(() => '')).slice(-2000));
  }
  console.error(`本次名称 ${name}；保留组件 ${configurationId ?? '无'}、材质 ${materialId ?? '无'}、模板 ${templateId ?? '无'} 供复查。`);
} finally {
  await browser.close();
  rmSync(assets, { recursive: true, force: true });
}
