// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { clipTarget, lineTarget, targetKey } from '../../src/editor/model/appearance-targets';
import { usePictureOrchestration } from '../../src/editor/orchestration/OrchestrationPanels';
import { ORCHESTRATION_READ, OrchestrationStore } from '../../src/editor/orchestration/orchestration-store';
import { PictureLyrics } from '../../src/editor/picture/PictureLyrics';
import { PictureSelection } from '../../src/editor/picture/picture-selection';
import type { EditorSession } from '../../src/editor/session/editor-session';
import { useObservable } from '../../src/editor/ui/hooks';
import { fakeSession, LINES } from '../support/appearance';
import { emptySong } from '../support/empty-song';

const get = (selector: string) => document.querySelector<HTMLElement>(selector)!;
const item = (id: string) => get(`[role=menuitem][data-key="${id}"]`);
const click = (el: HTMLElement) => act(async () => el.click());
const menu = (el: HTMLElement) => act(async () => {
  el.dispatchEvent(new MouseEvent('contextmenu', { button: 2, bubbles: true, cancelable: true }));
});
const key = (el: HTMLElement, key: string) => act(async () => {
  el.dispatchEvent(new KeyboardEvent('keydown', { key, shiftKey: key === 'F10', bubbles: true, cancelable: true }));
});
const clean: (() => void)[] = [];
afterEach(() => {
  for (const dispose of clean.splice(0)) dispose();
  vi.unstubAllGlobals();
});

async function mount(readOnly = false) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const lines = LINES.map((l,i) => ({ ...l, startUs: i * 1000000, endUs: (i + 1) * 1000000 }));
  const fake = fakeSession({ lines, readOnly, supports: feature => feature === ORCHESTRATION_READ, projects: {
    orchestration: async (projectSessionId, projectRevision) => ({
      ...emptySong(), projectSessionId, projectRevision, protocolVersion: '1', nodes: [],
      programs: [{ id: 'p', branchId: 'main', rootContainerId: 'root', defaultContainerId: 'root', paragraphs: null,
        clips: [{ id: 'clip/a', name: '副歌', lineIds: ['l1'], containerId: 'root' }] }],
    }),
  } });
  const session = Object.assign(fake.session, { linesOf: () => lines }) as unknown as EditorSession;
  const store = new OrchestrationStore(fake.client, session);
  const selection = new PictureSelection(session, fake.store, store);
  const stop = selection.connect();
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  function View() {
    useObservable(selection.state$);
    const parts = usePictureOrchestration({
      session, store, audio: null, onOpenBlockAppearance: vi.fn(), onUndo: vi.fn(), onRedo: vi.fn(), onSave: vi.fn(),
    }, {
      applications: undefined, selectedClipIds: [],
      onSelectNode: vi.fn(), onSelectClips: vi.fn(), onSelectClipLines: vi.fn(), onSelectBranch: vi.fn(),
      onClearLines: vi.fn(), onSelectLeadInStyle: vi.fn(), onSelectLeadIn: vi.fn(),
    });
    return <>
      <PictureLyrics session={session} store={store} parts={parts} selection={selection} audio={null}>
        <div className="atree">
          {lines.map(l => <button key={l.id} data-target-key={targetKey(lineTarget(l))} id={l.id}>{l.text}</button>)}
          <button id="clip" data-target-key={targetKey(clipTarget('main','clip/a'))}>副歌</button>
        </div>
      </PictureLyrics>
      {parts.dialogs}
    </>;
  }
  clean.push(() => { act(() => root.unmount()); host.remove(); stop(); store.dispose(); fake.store.dispose(); });
  await act(async () => root.render(<View />));
  await act(async () => selection.lines(['l2', 'l3']));
  return { selection, store, fake };
}

it('右键已选行保留多选，打开建段对话框预填原范围', async () => {
  const { selection } = await mount();
  await menu(get('#l3'));
  expect(item('remove').textContent).toContain('删除选中的 2 句');
  await click(item('new'));
  expect(selection.targets).toHaveLength(2);
  expect([...document.querySelectorAll<HTMLInputElement>('.clip-range input')].map(input => input.value)).toEqual(['2','3']);
});

it('Shift+F10 指向选区外一行，Esc 恢复焦点。空白处不沿用删除目标', async () => {
  const { selection } = await mount();
  const original = selection.focus;
  await key(get('#l4'), 'F10');
  expect(item('remove').textContent).toContain('删除第 4 句');
  await key(item('new'), 'Escape');
  expect(get('[role=menu]')).toBeNull();
  await vi.waitFor(() => expect(document.activeElement === get('#l4')).toBe(true));
  expect(selection.focus).toBe(original);
  await menu(get('.atree'));
  expect(item('remove')).toBeNull();
  await click(item('new'));
  expect([...document.querySelectorAll<HTMLInputElement>('.clip-range input')].map(input => input.value)).toEqual(['','']);
  expect(get('.new-clip-block')).toBeNull();
});

it('点击段名菜单可选中成员，片段入口可以跳回整段', async () => {
  const { selection } = await mount();
  await menu(get('#clip'));
  expect(item('delete').textContent).toContain('删除片段，保留歌词');
  await click(item('selectLines'));
  expect(selection.targets).toEqual([lineTarget(LINES[0]!)]);
  await click(get('.picture-lyric-tools button'));
  await click(item('jump:clip/a'));
  expect(selection.targets).toEqual([clipTarget('main','clip/a')]);
});

it('只读禁用建段和删除，选区改变时关闭旧菜单', async () => {
  const { selection, fake } = await mount(true);
  await click(get('[aria-label="更多歌词操作"]'));
  expect(item('new').getAttribute('aria-disabled')).toBe('true');
  expect(item('remove').getAttribute('aria-disabled')).toBe('true');
  await act(async () => selection.lines(['l4']));
  expect(get('[role=menu]')).toBeNull();
  expect(fake.commands).toHaveLength(0);
});

it('非连续选区不会默默补入隐藏歌词', async () => {
  const { selection } = await mount();
  await act(async () => selection.lines(['l2', 'l4']));
  await menu(get('#l2'));
  expect(item('layout').textContent).toContain('应用前需要确认连续范围');
  await click(item('new'));
  expect(get('.layout-alert').textContent).toContain('已选 2 句');
  expect([...document.querySelectorAll<HTMLInputElement>('.clip-range input')].map(input => input.value)).toEqual(['','']);
});

it('非连续歌词从菜单应用布局也要确认扩展范围，不直接提交', async () => {
  const { selection, store, fake } = await mount();
  await act(async () => selection.lines(['l2', 'l4']));
  await menu(get('#l4'));
  await click(item('layout'));
  expect(store.state.layoutTarget?.selectedIds).toEqual(['l2', 'l4']);
  expect(fake.commands).toEqual([]);
});
