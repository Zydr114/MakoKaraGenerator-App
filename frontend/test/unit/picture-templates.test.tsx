// @vitest-environment happy-dom
import { act, createRef, useState, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { ObservableValue, type MakoClient } from '../../src/client';
import type { TemplateSummary } from '../../src/protocol';
import { PictureTemplatePicker } from '../../src/editor/appearance/TemplatePicker';
import { templateFacts } from '../../src/editor/connection';
import { TemplateLibraryStore } from '../../src/editor/library/template-library-store';
import type { TemplateThumbnails } from '../../src/editor/library/template-thumbnails';
import { lineTarget, sampleKeyOf, targetsSignature } from '../../src/editor/model/appearance-targets';
import { useObservable } from '../../src/editor/ui/hooks';
import { BRANCHES, fakeSession, LINES } from '../support/appearance';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let host: HTMLDivElement;
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

const summaries: TemplateSummary[] = ['仅单字', '晴空', '珊瑚', '银白', '星光'].map((name, i) => ({
  templateId: String(i), templateRevision: 'v1', name, kind: i === 0 ? 'token' : 'line',
  properties: ['sung.fill'], hasEffectRecipes: false, hasPackages: false, hasPackageMaterials: false,
}));
type PickerProps = ComponentProps<typeof PictureTemplatePicker>;
type Request = Parameters<MakoClient['preview']['renderCandidateStill']>[1];

async function mount(options: Partial<PickerProps> = {}) {
  const { client, store, commands, session } = fakeSession();
  const requests: { input: Request; finish: () => void; fail: () => void }[] = [];
  client.preview.renderCandidateStill = (_session, input) =>
    new Promise((resolve, reject) => requests.push({
      input, finish: () => resolve({ blob: new Blob() } as never), fail: () => reject(new Error('试看失败')),
    }));
  store.setTargets([lineTarget(LINES[0]!)]);
  const library = new TemplateLibraryStore({ templates: {
    listAll: async (libraryId: string) => ({
      revision: 'r1', templates: libraryId === 'builtin' ? summaries.slice(0, 4) : summaries.slice(4),
    }),
  } } as unknown as MakoClient);
  await library.load();
  const thumbnails = { state$: new ObservableValue({ available: false }), request: vi.fn(), cancelQueued: vi.fn() } as unknown as TemplateThumbnails;
  vi.spyOn(templateFacts, 'targetKeys').mockImplementation((_id, _revision, summary) =>
    ({ status: 'ready', value: summary.kind === 'token' ? ['token'] : ['line', 'group'] }));
  const inputs = vi.spyOn(templateFacts, 'branchInputs').mockReturnValue({ status: 'ready', value: [] });
  const close = vi.fn();
  const end = vi.spyOn(store, 'endTrial');
  const apply = vi.spyOn(store, 'apply');
  const size = { width: 320, height: 180 };
  let timeUs = 1000;
  function Inspector() {
    const { trial, targets } = useObservable(store.state$);
    const [showing, setShowing] = useState(false);
    const target = targets[0]!;
    return <PictureTemplatePicker
      targetKind={sampleKeyOf(target)} targetSignature={targetsSignature(targets)} countText="第 1 句" targetPath="主歌词 / 第 1 句"
      nodeScope={target.kind === 'node' ? target.includeDescendants : undefined} onNodeScope={include => store.setIncludeDescendants(include)}
      branches={BRANCHES} library={library} thumbnails={thumbnails} busy={false} previewSize={size} canTrial
      trial={trial} showingTrial={showing} onShowTrial={setShowing}
      onTrial={(id, rev, summary, mapping) => store.trial(id, rev, summary, timeUs, options.previewSize ?? size, mapping)}
      onEndTrial={() => store.endTrial()} onApply={(...args) => store.apply(...args)} onClose={close}
      {...options} />;
  }
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  const update = async (changes: Partial<PickerProps>) => {
    Object.assign(options, changes);
    await act(async () => root.render(<Inspector />));
  };
  await update({});
  return { store, session, commands, requests, inputs, end, close, apply, update, seek: (time: number) => { timeUs = time; } };
}

function button(text: string) {
  return [...host.querySelectorAll('button')].find(el => el.textContent?.trim() === text);
}
async function click(text: string) {
  const el = button(text);
  expect(el, text).toBeDefined();
  await act(async () => el!.click());
}
const toggle = () => host.querySelector<HTMLButtonElement>('.picture-template-toggle')!;
const browse = () => act(async () => toggle().click());
async function pick(id: string) {
  const card = host.querySelector<HTMLButtonElement>(`[data-template-id="${id}"]`);
  expect(card, id).toBeTruthy();
  await act(async () => card!.click());
}

it('默认只显示已用模板名，效果入口能聚焦选择器，收起快捷卡不结束试看', async () => {
  const ref = createRef<{ open(): void }>();
  const { requests, end, commands } = await mount({ assignedName: '原有字幕', ref });
  expect(toggle().textContent).toContain('原有字幕');
  expect(toggle().getAttribute('aria-expanded')).toBe('false');
  expect(host.querySelector('.template-card')).toBeNull();
  expect(templateFacts.targetKeys).not.toHaveBeenCalled();
  await act(async () => ref.current!.open());
  expect(document.activeElement).toBe(toggle());
  expect(toggle().getAttribute('aria-expanded')).toBe('true');
  await pick('1');
  expect(host.querySelectorAll('.picture-template-quick .template-card')).toHaveLength(3);
  await browse();
  expect(host.querySelector('.template-card')).toBeNull();
  expect(toggle().textContent).toContain('未应用 · 晴空');
  await act(async () => requests[0]!.finish());
  expect(button('应用到 第 1 句')?.disabled).toBe(false);
  await browse();
  expect(host.querySelector('.template-card.selected')?.getAttribute('data-template-id')).toBe('1');
  expect(requests).toHaveLength(1);
  expect(end).not.toHaveBeenCalled();
  button('取消试看')!.focus();
  await click('取消试看');
  expect(document.activeElement).toBe(toggle());
  expect(toggle().textContent).toContain('原有字幕');
  expect(commands).toHaveLength(0);
});

it('展开三张适用卡片，可搜索两个库，选择、切换比较和取消均不写入工程', async () => {
  const { requests, commands, end, close, seek } = await mount();
  const cards = () => [...host.querySelectorAll('.template-card-name')].map(el => el.textContent);
  expect(toggle().textContent).toContain('选择模板');
  await browse();
  expect(cards()).toEqual(['晴空', '珊瑚', '银白']);
  await click('全部');
  expect(document.querySelector('[role=dialog]')).toBeNull();
  expect(cards()).toHaveLength(5);
  await pick('0');
  expect(requests).toHaveLength(0);
  const search = host.querySelector<HTMLInputElement>('.ptools input')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, '星光');
    search.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(cards()).toEqual(['星光']);
  host.querySelector<HTMLButtonElement>('[data-template-id="4"]')!.focus();
  await pick('4');
  expect(cards()).toHaveLength(0);
  expect(document.activeElement).toBe(toggle());
  expect(toggle().textContent).toContain('未应用 · 星光');
  expect(requests).toHaveLength(1);
  expect(requests[0]!.input).toMatchObject({ templateLibraryId: 'personal' });
  await act(async () => requests[0]!.finish());
  await click('当前');
  expect(end).not.toHaveBeenCalled();
  seek(2000);
  await click('试看');
  expect(requests[1]!.input.timeUs).toBe('2000');
  await click('取消试看');
  expect(requests[1]!.input.signal?.aborted).toBe(true);
  expect(end).toHaveBeenCalledOnce();
  expect(close).toHaveBeenCalledOnce();
  expect(button('应用到 第 1 句')).toBeUndefined();
  expect(commands).toHaveLength(0);
});

it('快切时拒绝旧帧和失败帧，重试成功后仅应用最新模板一次', async () => {
  const { requests, commands, end, close, apply } = await mount();
  await browse();
  await pick('1');
  await pick('2');
  expect(requests[0]!.input.signal?.aborted).toBe(true);
  await act(async () => requests[0]!.finish());
  expect(button('应用到 第 1 句')?.disabled).toBe(true);
  await act(async () => requests[1]!.fail());
  expect(button('应用到 第 1 句')?.disabled).toBe(true);
  await click('重试');
  await act(async () => requests[2]!.finish());
  expect(button('应用到 第 1 句')?.disabled).toBe(false);
  await click('应用到 第 1 句');
  expect(apply).toHaveBeenCalledOnce();
  expect(commands).toEqual([expect.objectContaining({ type: 'presetApplications.apply', templateId: '2' })]);
  expect(end).toHaveBeenCalledTimes(2);
  expect(close).toHaveBeenCalledOnce();
});

it('修改节点范围会重新试看，换目标和切换布局参考都会清除旧候选', async () => {
  const { store, requests, commands, end } = await mount();
  await act(async () => store.setTargets([{ kind: 'node', nodeId: 'n', includeDescendants: true }]));
  await browse();
  await pick('2');
  await browse();
  expect(host.querySelector('[role=switch]')).toBeTruthy();
  await act(async () => store.setIncludeDescendants(false));
  expect(requests[1]!.input.targets).toEqual([expect.objectContaining({ nodeId: 'n', includeDescendants: false })]);
  await act(async () => store.setTargets([lineTarget(LINES[1]!)]));
  expect(requests[1]!.input.signal?.aborted).toBe(true);
  expect(host.querySelector('.template-card.selected')).toBeNull();
  expect(toggle().getAttribute('aria-expanded')).toBe('false');
  await browse();
  await pick('1');
  await act(async () => store.endTrial());
  expect(end).toHaveBeenCalledTimes(2);
  expect(host.querySelector('.template-card.selected')).toBeNull();
  expect(commands).toHaveLength(0);
});

it('调整位置或画面尺寸后保留选择，等待最新修订和尺寸的候选帧', async () => {
  const { session, requests, update } = await mount({
    initialChoice: { libraryId: 'personal', templateId: '4', templateRevision: 'v1' },
  });
  await act(async () => requests[0]!.finish());
  expect(button('应用到 第 1 句')?.disabled).toBe(false);
  await act(async () => session.state$.set({ ...session.state, summary: { ...session.state.summary, projectRevision: '1' } }));
  expect(requests[1]!.input).toMatchObject({ expectedProjectRevision: '1', templateId: '4' });
  expect(button('应用到 第 1 句')?.disabled).toBe(true);
  await update({ previewSize: { width: 256, height: 144 } });
  expect(requests[1]!.input.signal?.aborted).toBe(true);
  expect(requests[2]!.input.size).toEqual({ width: 256, height: 144 });
  await act(async () => requests[2]!.finish());
  expect(button('应用到 第 1 句')?.disabled).toBe(false);
});

it('样式库返回时锁定副本版本，重新点选并补齐来源后才试看', async () => {
  const { inputs, requests, update, commands } = await mount();
  inputs.mockReturnValue({ status: 'ready', value: ['主歌词'] });
  await update({ initialChoice: { libraryId: 'personal', templateId: '4', templateRevision: '已过期' }, branches: [] });
  expect(host.textContent).toContain('副本已变化');
  await browse();
  await click('全部');
  await pick('4');
  expect(host.textContent).toContain('选好来源后');
  expect(requests).toHaveLength(0);
  await update({ branches: BRANCHES });
  expect(requests[0]!.input.branchInputs).toEqual({ 主歌词: 'main' });
  expect(commands).toHaveLength(0);
});

it('无法试看时仍单独判断是否可应用，保留只读保护', async () => {
  const { requests, commands, update } = await mount({ canTrial: false, applyBlocked: '工程只读' });
  await browse();
  await pick('3');
  expect(host.textContent).toContain('工程只读');
  expect(button('应用到 第 1 句')?.disabled).toBe(true);
  await update({ applyBlocked: undefined });
  expect(host.textContent).toContain('可直接应用');
  await click('应用到 第 1 句');
  expect(requests).toHaveLength(0);
  expect(commands).toHaveLength(1);
});
