// @vitest-environment happy-dom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ObservableValue } from '../../src/client/observable';
import { NewProjectDialog } from '../../src/editor/home/NewProjectDialog';
import { ImportReportDialog } from '../../src/editor/lyrics/ImportReportDialog';
import { AddLyricsDialogs, ImportLyricsDialog } from '../../src/editor/lyrics/AddLyricsDialogs';
import type { EditorSession, EditorState } from '../../src/editor/session/editor-session';
import { revision, type LyricsImportPlan, type LyricsImportReport } from '../../src/protocol';

const assets = vi.hoisted(() => ({ upload: vi.fn(), lyricsImportPlan: vi.fn() }));
vi.mock('../../src/editor/connection', () => ({ client: { assets } }));
vi.mock('../../src/editor/ui/feedback', () => ({ toast: vi.fn() }));

function plan(assetId: string, multiple = true): LyricsImportPlan {
  return {
    assetId, fileName: assetId, byteLength: 12, isFormatAmbiguous: false, hadByteOrderMark: false, isEncodingAmbiguous: false,
    formatCandidates: [], encodingCandidates: [], protocolVersion: '1',
    sourceBranches: [
      { id: 'primary', name: '主歌词', role: 'primary', lineCount: 3 },
      ...(multiple ? [{ id: 'tr', name: '译文', role: 'translation', lineCount: 3 }] : []),
    ],
    selectedSourceBranchId: 'primary',
    report: { importerName: 'TTML', encodingName: 'utf-8', sourceFormat: '[ttml.project-v1]', timedTokenCount: 0, skippedLineCount: 0 } as LyricsImportReport,
    previewLines: [],
  };
}

function pending<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((accept) => { resolve = accept; });
  return { promise, resolve };
}

let root: Root;
let container: HTMLDivElement;
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

async function mount(lineCount = 42, duplicateName = false, dirtyIds?: ReadonlySet<string>, legacy = false) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  assets.upload.mockImplementation(async (file: File) => ({ assetId: file.name }));
  assets.lyricsImportPlan.mockImplementation(async ({ assetId, options }) => ({
    ...plan(assetId, assetId !== 'single.txt'),
    selectedSourceBranchId: options?.sourceBranchId ?? 'primary',
  }));
  const state = {
    branchId: 'primary', primaryBranchId: 'primary',
    summary: { projectRevision: revision('1'), projectSessionId: 'p1', isReadOnly: false },
    selection: { lineId: 'l2', tokenId: 't1' }, pendingCommands: 0, syncing: false, linesRevision: revision('1'),
    branches: [
      { id: 'primary', name: '主歌词', role: 'primary', lineCount },
      ...(duplicateName ? [{ id: 'imported', name: '主歌词', role: 'custom', lineCount: 6 }] : []),
    ],
  } as unknown as EditorState;
  const command = vi.fn();
  const session = { state, state$: new ObservableValue(state), projectSessionId: 'p1', command, waitForRefresh: vi.fn(),
    supportsCommand: (type: string) => !legacy || type !== 'lyrics.addBranch' };
  const onClose = vi.fn();
  const onImported = vi.fn();
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
  const render = async (current = session, open = true) => act(async () => {
    current.state$.set(current.state);
    // 外层列表为保持连打流畅，会复用旧修订且省略选区的行摘要。
    const { selection: _selection, ...summary } = current.state;
    const pane = { state: { ...summary, summary: { ...summary.summary, projectRevision: revision('0') } } };
    root.render(<ImportLyricsDialog {...pane} session={current as unknown as EditorSession} open={open} onClose={onClose} onImported={onImported} dirtyIds={dirtyIds} />);
  });
  await render();
  return { session, command, render, onClose, onImported };
}

async function chooseFile(name: string, label = '选择歌词文件') {
  const input = document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
  const data = new DataTransfer();
  data.items.add(new File(['test'], name));
  await act(async () => {
    input.files = data.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

async function dropFiles(...names: string[]) {
  const data = new DataTransfer();
  for (const name of names) data.items.add(new File(['test'], name));
  const event = new Event('drop', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'dataTransfer', { value: data });
  await act(async () => { document.querySelector('.filebox')!.dispatchEvent(event); });
}

const field = (label: string) => [...document.querySelectorAll<HTMLElement>('.tf')].find((el) => el.querySelector('.lbl')?.textContent === label)!;
const submit = () => document.querySelector<HTMLButtonElement>('.import-dialog .dfoot button.filled')!;

async function choose(text: string, label = '导入到') {
  await act(async () => field(label).querySelector('button')!.click());
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((el) => el.textContent?.includes(text));
  expect(option, text).toBeDefined();
  await act(async () => option!.click());
}

describe('统一创建分支与草稿保护', () => {
  it('导入已有草稿的目标被阻止，改用和声后保留文件名，允许单独修改扫色', async () => {
    const { command } = await mount(0, false, new Set(['primary']));
    await chooseFile('single.txt');
    expect(submit().disabled).toBe(true);
    expect(document.querySelector('.errline')?.textContent).toContain('快编草稿');
    await choose('新建分支');
    await choose('和声', '分支用途');
    await choose('整行静态', '显示效果');
    await act(async () => submit().click());
    expect(command.mock.calls[0]?.[0].destination).toEqual({ kind: 'configuredBranch', name: 'single', language: null,
      role: 'custom', timingMode: 'independent', animationPolicy: 'Static' });
  });

  it('单独导入文件内的翻译轨沿用翻译预设', async () => {
    const { command } = await mount();
    await chooseFile('multi.ttml');
    await choose('译文', '导入哪个来源');
    await act(async () => submit().click());
    expect(command.mock.calls[0]?.[0].destination).toEqual({ kind: 'configuredBranch', name: '译文', language: null,
      role: 'translation', timingMode: 'followPrimary', animationPolicy: 'Static' });
  });

  it('旧后端保留单轨文件导入的原有角色参数', async () => {
    const { command } = await mount(5, false, undefined, true);
    await chooseFile('single.txt');
    await act(async () => submit().click());
    expect(command.mock.calls[0]?.[0].destination).toEqual({ kind: 'newBranch', name: 'single', role: 'translation' });
  });

  it('粘贴不能直接追加到有草稿的轨，可切换到新建独立声部', async () => {
    const { session, command } = await mount();
    await act(async () => root.render(<AddLyricsDialogs session={session as unknown as EditorSession} adding="paste" dirtyIds={new Set(['primary'])}
      setAdding={vi.fn()} onLink={vi.fn()} />));
    const input = field('歌词').querySelector('textarea')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, '和声歌词');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const append = () => document.querySelector<HTMLButtonElement>('.paste-dialog .dfoot .filled')!;
    expect(append().disabled).toBe(true);
    expect(document.querySelector('.errline')?.textContent).toContain('快编草稿');
    await choose('新建分支', '追加到');
    await choose('和声', '分支用途');
    command.mockResolvedValueOnce({ importResult: { selectedBranchId: 'new', lineCount: 1 } });
    await act(async () => append().click());
    expect(command.mock.calls[0]?.[0]).toEqual({ type: 'lyrics.appendText', text: '和声歌词',
      destination: { kind: 'configuredBranch', name: '和声', language: null,
        role: 'custom', timingMode: 'independent', animationPolicy: 'Karaoke' } });
  });
});

describe('导入歌词文件', () => {
  it('拖错文件或一次拖入多份时禁止提交，继续用原文件也不能沿用替换目标', async () => {
    const { command } = await mount();
    await chooseFile('first.ttml');
    await choose('替换「主歌词」');
    await dropFiles('click.wav');
    expect(submit().disabled).toBe(true);
    expect(document.querySelector('.filebox-error [role="alert"]')?.textContent).toContain('原文件未更换');
    await act(async () => submit().click());
    expect(command).not.toHaveBeenCalled();
    await act(async () => document.querySelector<HTMLButtonElement>('.filebox-error button')!.click());
    expect(submit().textContent).toBe('新增 1 条歌词轨');
    await choose('导入全部来源');
    await dropFiles('second.ttml', 'third.txt');
    expect(submit().disabled).toBe(true);
    expect(assets.upload).toHaveBeenCalledTimes(1);
    await dropFiles('next.ttml');
    expect(submit().textContent).toBe('新增 2 条歌词轨');
    await act(async () => submit().click());
    expect(command.mock.calls[0]?.[0]).toMatchObject({ assetId: 'next.ttml', destination: { kind: 'allSources' } });
  });

  it('文件自带时间时推荐保留原切分，换文件后清除手动拆分和估算', async () => {
    const { command } = await mount();
    await chooseFile('untouched.ttml');
    expect(field('拆分文本单元').querySelector('.select-value')?.textContent).toContain('不拆分（推荐）');
    expect(document.querySelector('.switch-btn')?.hasAttribute('data-disabled')).toBe(true);
    expect(document.querySelector('.switch')?.textContent).toContain('不拆分时保留原时间');
    await choose('混合', '拆分文本单元');
    expect(document.querySelector('.switch')?.textContent).toContain('按已有时段');
    expect(field('拆分文本单元').querySelector('.select-value')?.textContent).not.toContain('推荐');
    expect(document.querySelector('.file-check')?.textContent).toContain('重新拆分可能');
    await act(async () => document.querySelector<HTMLButtonElement>('.switch-btn')!.click());
    expect(document.querySelector('.switch-btn')?.hasAttribute('data-selected')).toBe(true);
    const plain = plan('single.txt', false);
    plain.report!.sourceFormat = '纯文本';
    plain.report!.importerId = 'text.plain';
    assets.lyricsImportPlan.mockResolvedValueOnce(plain);
    await chooseFile('single.txt');
    expect(field('拆分文本单元').querySelector('.select-value')?.textContent).toContain('混合（推荐）');
    expect(document.querySelector('.file-check')?.textContent).toContain('按词');
    expect(document.querySelector('.switch')?.textContent).toContain('纯文本没有可分配的时间');
    expect(document.querySelector('.switch-btn')?.hasAttribute('data-disabled')).toBe(true);
    await act(async () => document.querySelector<HTMLButtonElement>('.switch-btn')!.click());
    await act(async () => submit().click());
    expect(command.mock.calls[0]?.[0].options).toMatchObject({ splitRule: 'mixed', estimateSplitTimes: false });
  });

  it('新建工程返回第一步换文件，按新文件推荐并清除上份文件的估算', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('makoDesktopFiles', {
      suggestSaveLocation: async ({ defaultName }: { defaultName: string }) => ({ directory: '/data', filePath: `/data/${defaultName}.mkgproj` }),
    });
    assets.upload.mockImplementation(async (file: File) => ({ assetId: file.name }));
    assets.lyricsImportPlan.mockImplementation(async ({ assetId }) => {
      const result = plan(assetId, false);
      const plain = assetId === 'next.txt';
      result.report!.sourceFormat = plain ? '纯文本' : '普通 LRC';
      result.report!.importerId = plain ? 'text.plain' : 'lrc.plain';
      return result;
    });
    container = document.body.appendChild(document.createElement('div'));
    root = createRoot(container);
    const next = () => act(async () => document.querySelector<HTMLButtonElement>('.new-project-dialog .dfoot .filled')!.click());
    await act(async () => root.render(<NewProjectDialog open onClose={vi.fn()} onCreated={vi.fn()} />));
    const intro = document.querySelector('.new-project-dialog')?.textContent;
    expect(intro).toContain('拖入音频文件');
    expect(intro).toContain('拖入歌词文件');
    expect(document.querySelector('button[aria-label="选择音频"]')).not.toBeNull();
    expect(document.querySelector('button[aria-label="选择歌词"]')).not.toBeNull();
    await chooseFile('first.lrc', '选择歌词');
    await dropFiles('wrong.txt');
    expect(document.querySelector<HTMLButtonElement>('.new-project-dialog .dfoot .filled')!.disabled).toBe(true);
    expect(document.querySelector('.filebox-error button')?.textContent).toBe('暂不添加');
    await act(async () => document.querySelector<HTMLButtonElement>('.filebox-error button')!.click());
    await next();
    expect(field('拆分歌词元素').querySelector('.select-value')?.textContent).toContain('混合（推荐）');
    expect(document.querySelector('.switch')?.textContent).toContain('按已有时段');
    await act(async () => document.querySelector<HTMLButtonElement>('.switch-btn')!.click());
    expect(document.querySelector('.switch-btn')?.hasAttribute('data-selected')).toBe(true);
    await act(async () => [...document.querySelectorAll<HTMLButtonElement>('.dfoot button')].find((button) => button.textContent === '上一步')!.click());
    await chooseFile('next.txt', '选择歌词');
    await next();
    expect(document.querySelector('.switch-btn')?.hasAttribute('data-selected')).toBe(false);
    expect(document.querySelector('.switch-btn')?.hasAttribute('data-disabled')).toBe(true);
    expect(document.querySelector('.switch')?.textContent).toContain('纯文本没有可分配的时间');
    expect(intro).not.toContain('Schema');
  });

  it.each(['next.ttml', 'single.txt'])('选择全部来源后换成 %s，迟到的上份文件不能覆盖导入意图', async (name) => {
    const { command } = await mount();
    await chooseFile('first.ttml');
    await choose('导入全部来源');
    expect(field('导入到').querySelector('.select-value')?.textContent).toContain('导入全部来源');
    const stale = pending<LyricsImportPlan>();
    assets.lyricsImportPlan.mockReturnValueOnce(stale.promise);
    await chooseFile('slow.ttml');
    expect(submit().disabled).toBe(true);
    await chooseFile(name);
    await act(async () => stale.resolve(plan('slow.ttml')));
    expect(command).not.toHaveBeenCalled();
    expect(submit().disabled).toBe(false);
    expect(submit().textContent).toBe(name === 'next.ttml' ? '新增 2 条歌词轨' : '新增 1 条歌词轨');
    await act(async () => submit().click());
    expect(command.mock.calls[0]?.[0]).toMatchObject({
      type: 'lyrics.importAsset', assetId: name,
      destination: { kind: name === 'next.ttml' ? 'allSources' : 'configuredBranch' },
    });
  });

  it('报告区分新增多轨与单轨，重映射提示不误报丢失，保留真实诊断和估算数量', async () => {
    const { command, onImported } = await mount();
    await chooseFile('first.ttml');
    await choose('导入全部来源');
    const report = {
      ...plan('first.ttml').report, lineCount: 6, sourceLineCount: 6, offsetUs: '0', discardedFeatures: ['音高'],
      tokenCount: 30, timedTokenCount: 20, estimatedTokenCount: 3, missingTokenCount: 10,
      issues: [
        { kind: 'discardedFeature', severity: 'info', sourceLineNumber: 0, message: '内部关联同步重映射。' },
        { kind: 'discardedFeature', severity: 'warning', sourceLineNumber: 0, message: '音高未保留。' },
      ],
    };
    command.mockResolvedValueOnce({ importResult: { lineCount: 6, report } });
    await act(async () => submit().click());
    const imported = onImported.mock.calls[0]![0];
    await act(async () => root.render(<ImportReportDialog imported={imported} open onClose={vi.fn()} />));
    expect(document.querySelector('.report-dialog')?.textContent).toContain('已新增 2 条歌词轨');
    expect(document.querySelector('.report-metrics')?.textContent).toContain('估算 3 个');
    expect(document.querySelector('.issue-info')?.textContent).toContain('内部关联同步重映射');
    expect(document.querySelector('.issue-info')?.textContent).not.toContain('丢弃');
    expect(document.querySelector('.issue-warning')?.textContent).toContain('音高未保留');
    expect(document.querySelector('.report-meta')?.textContent).toContain('丢弃的内容音高');
  });

  it('弹窗独立读取实时选区和修订，外层行摘要不重绘也能感知等待中的命令', async () => {
    const { session, command } = await mount();
    await chooseFile('single.txt');
    await act(async () => session.state$.set({ ...session.state, pendingCommands: 1 }));
    expect(submit().disabled).toBe(true);
    await act(async () => session.state$.set(session.state));
    expect(submit().disabled).toBe(false);
    await act(async () => submit().click());
    expect(command).toHaveBeenCalledTimes(1);
    expect(command.mock.calls[0]?.[1].guard(revision('1'))).toBe(true);
  });

  it('空轨直接填入，已有内容的轨默认新增，替换必须显式选择并显示行数', async () => {
    const { session, command, render } = await mount(0);
    await chooseFile('first.ttml');
    expect(submit().textContent).toBe('填入「主歌词」');
    await act(async () => submit().click());
    expect(command.mock.calls[0]?.[0].destination).toEqual({ kind: 'existing', branchId: 'primary' });
    await render(session, false);
    session.state = { ...session.state, branches: [{ ...session.state.branches![0]!, lineCount: 42 }] };
    await render();
    await chooseFile('first.ttml');
    expect(submit().textContent).toBe('新增 1 条歌词轨');
    await choose('替换「主歌词」');
    expect(submit().textContent).toBe('替换「主歌词」的 42 行');
    await chooseFile('next.ttml');
    expect(submit().textContent).toBe('新增 1 条歌词轨');
  });

  it('同名目标在候选、按钮、后果提示和导入报告中始终指向同一轨', async () => {
    const { command, onImported } = await mount(42, true);
    await chooseFile('single.txt');
    await choose('替换第 2 轨「主歌词」（自定义，6 行）');
    expect(submit().textContent).toBe('替换第 2 轨「主歌词」的 6 行');
    expect(document.querySelector('.import-replace')?.textContent).toContain('第 2 轨「主歌词」现有的 6 行会被替换');
    command.mockResolvedValueOnce({ importResult: { lineCount: 3, report: {} } });
    await act(async () => submit().click());
    expect(command.mock.calls[0]?.[0].destination).toEqual({ kind: 'existing', branchId: 'imported' });
    expect(onImported.mock.calls[0]?.[0].outcome).toContain('已替换第 2 轨「主歌词」原有的 6 行');
  });

  it('换来源后重新识别，原替换许可失效。切到全部来源时跳过空轨且不发送 sourceBranchId', async () => {
    const { command } = await mount();
    await chooseFile('first.ttml');
    await choose('替换「主歌词」');
    await choose('译文', '导入哪个来源');
    expect(submit().textContent).toBe('新增 1 条歌词轨');
    await choose('替换「主歌词」');
    const next = plan('first.ttml');
    next.sourceBranches[1]!.lineCount = 0;
    assets.lyricsImportPlan.mockResolvedValueOnce(next);
    await choose('导入全部来源');
    expect(submit().textContent).toBe('新增 1 条歌词轨');
    await act(async () => submit().click());
    const request = command.mock.calls[0]?.[0];
    expect(request.destination.kind).toBe('allSources');
    expect(request.options).not.toHaveProperty('sourceBranchId');
    expect(assets.upload).toHaveBeenCalledTimes(1);
  });

  it('改格式后找不到原来源时，禁止提交并允许明确重选', async () => {
    const { command } = await mount();
    await chooseFile('first.ttml');
    await choose('译文', '导入哪个来源');
    assets.lyricsImportPlan.mockResolvedValueOnce({
      ...plan('first.ttml', false),
      preparationError: { code: 'lyricsImportFailed', protocolVersion: '1', message: '指定来源不在解析文档中。', failureCode: 'SourceBranchNotFound' },
    });
    await choose('纯文本', '格式');
    expect(submit().disabled).toBe(true);
    await choose('使用默认来源', '导入哪个来源');
    expect(submit().disabled).toBe(false);
    expect(command).not.toHaveBeenCalled();
  });

  it('识别 A → B → A 期间不能拿首次 A 的结果提交', async () => {
    const { command } = await mount();
    await chooseFile('first.ttml');
    const old = pending<LyricsImportPlan>();
    const latest = pending<LyricsImportPlan>();
    assets.lyricsImportPlan.mockReturnValueOnce(old.promise).mockReturnValueOnce(latest.promise);
    await choose('UTF-8', '编码');
    await choose('自动识别', '编码');
    expect(submit().disabled).toBe(true);
    await act(async () => old.resolve(plan('first.ttml')));
    expect(submit().disabled).toBe(true);
    await act(async () => latest.resolve(plan('first.ttml')));
    expect(submit().disabled).toBe(false);
    expect(command).not.toHaveBeenCalled();
  });

  it('错误资源、取消和重新打开都不能泄漏先前的规划', async () => {
    const { session, render, command } = await mount();
    assets.lyricsImportPlan.mockResolvedValueOnce(plan('other.ttml'));
    await chooseFile('current.ttml');
    expect(submit().disabled).toBe(true);
    const stale = pending<{ assetId: string }>();
    assets.upload.mockReturnValueOnce(stale.promise);
    await chooseFile('slow.ttml');
    await render(session, false);
    await render();
    await act(async () => stale.resolve({ assetId: 'slow.ttml' }));
    expect(submit().disabled).toBe(true);
    expect(assets.lyricsImportPlan).toHaveBeenCalledTimes(1);
    expect(command).not.toHaveBeenCalled();
  });

  it.each(['selection', 'revision', 'branch', 'readOnly', 'targetRemoved', 'targetGrew'])('工程状态变化（%s）后不能默认切到首条轨', async (change) => {
    const { session, render, command } = await mount();
    await chooseFile('first.ttml');
    await choose('替换「主歌词」');
    const { summary, branches } = session.state;
    const updated: Partial<EditorState> = change === 'selection' ? { selection: { lineId: 'l2', tokenId: 't2' } }
      : change === 'revision' ? { summary: { ...summary, projectRevision: revision('2') } }
      : change === 'branch' ? { branchId: 'tr' }
      : change === 'readOnly' ? { summary: { ...summary, isReadOnly: true } }
      : { branches: change === 'targetRemoved' ? [] : [{ ...branches![0]!, lineCount: 99 }] };
    session.state = { ...session.state, ...updated };
    // 尚未渲染新状态时，提交也须检查真实会话。
    await act(async () => submit().click());
    expect(command).not.toHaveBeenCalled();
    await render();
    expect(submit().disabled).toBe(true);
    if (change === 'revision') {
      const refresh = [...document.querySelectorAll('button')].find((el) => el.textContent === '重新核对')!;
      await act(async () => refresh.click());
      expect(submit().textContent).toBe('新增 1 条歌词轨');
      expect(submit().disabled).toBe(false);
    }
  });

  it('连点只提交一次，排队后再核对修订。切工程后不会关闭新弹窗或显示旧报告', async () => {
    const { session, command, render, onClose, onImported } = await mount();
    const response = pending<unknown>();
    command.mockReturnValue(response.promise);
    await chooseFile('first.ttml');
    await act(async () => { submit().click(); submit().click(); });
    expect(command).toHaveBeenCalledTimes(1);
    const guard = command.mock.calls[0]?.[1].guard;
    expect(guard(revision('1'))).toBe(true);
    expect(guard(revision('2'))).toBe(false);
    await render({ ...session, projectSessionId: 'p2', state: { ...session.state, summary: { ...session.state.summary, projectSessionId: 'p2' } } });
    expect(guard(revision('1'))).toBe(false);
    await act(async () => response.resolve({ importResult: { report: {}, lineCount: 3 } }));
    expect(submit().disabled).toBe(true);
    expect(onClose).not.toHaveBeenCalled();
    expect(onImported).not.toHaveBeenCalled();
  });
});
