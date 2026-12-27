// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { ObservableValue, type MakoClient } from '../../src/client';
import type { AudioController } from '../../src/editor/audio/audio-controller';
import { EstimateReviewButton } from '../../src/editor/export/EstimateReviewButton';
import { firstIncompleteTarget, RepairBar } from '../../src/editor/export/RepairBar';
import { ExportStore } from '../../src/editor/export/export-store';
import type { EditorSession, EditorState } from '../../src/editor/session/editor-session';
import { revision } from '../../src/protocol';
import { line } from '../support/appearance';

const cleanups: (() => void)[] = [];
afterEach(() => { cleanups.splice(0).forEach(c => c()); vi.unstubAllGlobals(); });

async function setup(fromLyrics = false) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const main = [{ ...line('a', ['云', '里', '星']), startUs: 0, endUs: 200 }];
  Object.assign(main[0]!.tokens[1]!, { startUs: 40, endUs: 80 });
  const other = [{ ...line('b', ['歌']), branchId: 'b' }];
  const state$ = new ObservableValue({
    summary: { projectRevision: revision('0') }, branchId: 'main', lines: main, linesByBranch: { main, b: other },
    selection: { lineId: 'a', tokenId: 'a-t0' }, pendingCommands: 0, syncing: false,
    branches: [{ id: 'main', name: '主歌词', role: 'primary', timingMode: 'independent' },
      { id: 'b', name: '和声', role: 'translation', timingMode: 'independent' }],
  } as unknown as EditorState);
  const selectBranch = vi.fn((branchId: string) => state$.update(s => ({ ...s, branchId, lines: s.linesByBranch[branchId]! })));
  const session = { state$, get state() { return state$.get(); }, get latestRevision() { return this.state.summary.projectRevision; },
    supports: () => false, supportsCommand: () => true, selectBranch };
  const audioState = new ObservableValue(false);
  const playRange = vi.fn();
  const audio = { state$: audioState, state: { status: 'ready', durationUs: 1_000_000 }, playRange,
    get playing() { return audioState.get(); } } as unknown as AudioController;
  const client = { exportCapabilities: async () => ({}), validationCapabilities: async () => ({}) } as unknown as MakoClient;
  const store = new ExportStore(client, session as unknown as EditorSession);
  store.setFormat('transparentProRes4444');
  store.setQuality('high');
  store.setIncludeAudio(false);
  const initial = store.timingReview().spots[0]!;
  const onSelect = vi.fn((selection: NonNullable<EditorState['selection']>) => state$.update(s => ({ ...s, selection })));
  const onEstimate = vi.fn(), onEditRange = vi.fn(), back = vi.fn();
  const host = document.createElement('div');
  const root = createRoot(host);
  cleanups.push(() => { act(() => root.unmount()); store.dispose(); });
  const render = () => root.render(<RepairBar task={{ store, initial, fromLyrics, dismiss: vi.fn(), back }} recording={false}
    onSelect={onSelect} session={session as unknown as EditorSession} audio={audio}
    onEstimate={onEstimate} onEditText={vi.fn()} onEditRange={onEditRange} play="P" strike="F" />);
  await act(async () => render());
  function reenter() {
    act(() => root.render(null));
    act(render);
  }
  const onFix = vi.fn();
  const showEntry = () => act(() => root.render(<EstimateReviewButton
    store={store} session={session as unknown as EditorSession} audio={audio} onFix={onFix} />));
  function press(name: string) {
    const btn = Array.from(host.querySelectorAll('button')).find(b => b.textContent === name);
    expect(btn, host.textContent ?? '').toBeTruthy();
    act(() => btn!.click());
  }
  return { host, main, other, state$, audioState, playRange, store, press, selectBranch, onSelect, onEstimate, onEditRange, back, reenter, showEntry, onFix };
}

it('从待补进入只定位当前来源第一句有部分时间的歌词，保留真实轨序与句号，不自动估算', async () => {
  const { state$, main, other, host, onEstimate, back, press } = await setup(true);
  const state = state$.get();
  const lines = [
    { ...other[0]!, status: 'missing' as const },
    { ...main[0]!, branchId: 'b', status: 'imported' as const },
  ];
  const local = { ...state, branchId: 'b', lines, linesByBranch: { main, b: lines } };
  expect(firstIncompleteTarget(local, { needsWordTimes: true })).toMatchObject({
    selection: { lineId: 'a', tokenId: 'a-t0' },
    initial: { branchId: 'b', branchIndex: 1, lineId: 'a', lineNumber: 2, tokenId: 'a-t0', reason: 'time' },
  });
  expect(firstIncompleteTarget(local, { needsWordTimes: false })).toBeUndefined();
  expect(firstIncompleteTarget(local, { needsWordTimes: true, openId: 'a' })).toBeUndefined();
  expect(onEstimate).not.toHaveBeenCalled();
  expect(host.textContent).not.toContain('返回导出');
  press('去导出检查');
  expect(back).toHaveBeenCalledOnce();
});

it('按用户要求逐字回听，遍历结束有反馈，修订改变后不再指向原位置', async () => {
  const { main, state$, press, host, onSelect, playRange, audioState, store, reenter } = await setup();
  const token = (i: number) => ({ branchId: 'main', lineId: 'a', tokenId: 'a-t' + i });
  const advance = (n: number) => {
    const r = revision(String(n));
    const lines = [{ ...main[0]!, tokens: main[0]!.tokens.map((t, i) => ({ ...t, startUs: 40 * i, endUs: 40 * (i + 1) })) }];
    state$.update(s => ({ ...s, summary: { ...s.summary, projectRevision: r }, lines, linesByBranch: { main: lines } }));
    return r;
  };
  const estimated = (n: number, ids: number[]) => {
    const r = advance(n);
    state$.update(s => ({ ...s, estimates: { revision: r, targets: ids.map(token) } }));
  };
  act(() => estimated(2, [0, 2]));
  expect(host.textContent).toContain('按字数估算了 2 处');
  expect(onSelect).not.toHaveBeenCalled();
  expect(playRange).not.toHaveBeenCalled();
  press('试听「云」 1/2');
  expect(playRange).toHaveBeenCalledExactlyOnceWith(0, 300_040);
  act(() => audioState.set(true));
  expect(host.textContent).not.toContain('试听');
  act(() => audioState.set(false));
  press('返回导出');
  reenter();
  expect(store.estimateCursor).toEqual({ target: token(2), index: 1, finished: false });
  expect(playRange).toHaveBeenCalledTimes(1);
  press('试听「星」 2/2');
  expect(onSelect).toHaveBeenLastCalledWith({ lineId: 'a', tokenId: 'a-t2' });
  reenter();
  expect(host.textContent).toContain('已逐个定位 2 处估算');
  expect(host.textContent).toContain('重新试听「云」 1/2');
  act(() => { advance(3); });
  expect(host.textContent).not.toContain('估算');
  expect(store.estimateCursor).toBeUndefined();
  act(() => estimated(4, [2]));
  expect(host.textContent).toContain('试听「星」 1/1');
});

it('歌词侧栏沿用核对进度，播放中、其他轨仍有缺口、改选来源或旧修订时不能误跳', async () => {
  const { main, state$, audioState, playRange, store, press, showEntry, onFix, host } = await setup(true);
  const targets = [0, 2].map(i => ({ branchId: 'main', lineId: 'a', tokenId: 'a-t' + i }));
  const lines = [{ ...main[0]!, tokens: main[0]!.tokens.map((t, i) => ({ ...t, startUs: 40 * i, endUs: 40 * (i + 1) })) }];
  const r = revision('2');
  act(() => state$.update(s => ({ ...s, summary: { ...s.summary, projectRevision: r }, estimates: { revision: r, targets },
    lines, linesByBranch: { ...s.linesByBranch, main: lines } })));
  showEntry();
  expect(host.querySelector('button')).toBeNull();
  act(() => state$.update(s => ({ ...s, linesByBranch: { main: lines }, estimates: { revision: r, targets } })));
  expect(host.textContent).toContain('逐个核对估算');
  act(() => store.visitEstimate(0));
  act(() => audioState.set(true));
  press('继续核对估算 · 2/2');
  expect(onFix).not.toHaveBeenCalled();
  act(() => audioState.set(false));
  press('继续核对估算 · 2/2');
  expect(onFix).toHaveBeenCalledExactlyOnceWith({ kind: 'estimates', revision: r });
  expect(playRange).not.toHaveBeenCalled();
  expect(store.estimateCursor?.index).toBe(1);
  act(() => state$.update(s => ({ ...s, branchId: 'b' })));
  expect(host.querySelector('button')).toBeNull();
  act(() => state$.update(s => ({ ...s, branchId: 'main', pendingCommands: 1 })));
  expect(host.querySelector('button')).toBeNull();
  act(() => state$.update(s => ({ ...s, pendingCommands: 0 })));
  expect(host.textContent).toContain('继续核对估算 · 2/2');
  act(() => state$.update(s => ({ ...s, summary: { ...s.summary, projectRevision: revision('3') } })));
  expect(host.querySelector('button')).toBeNull();
});

it('逐处修复不自动移动，支持同句、跨轨、撤销重现和清零，返回不丢选项', async () => {
  const { host, main, state$, store, press, onSelect, back, onEstimate, selectBranch } = await setup();
  expect(host.textContent).toContain('剩 2 句 · 3 处');
  press('下一处');
  expect(onSelect).toHaveBeenCalledWith({ lineId: 'a', tokenId: 'a-t2' });
  press('按字数估算本句 2 处');
  expect(onEstimate).toHaveBeenCalledTimes(1);
  act(() => state$.update(s => ({ ...s, lines: [], linesByBranch: { ...s.linesByBranch, main: [] } })));
  expect(host.textContent).toContain('剩 1 句 · 1 处');
  expect(onSelect).toHaveBeenCalledTimes(1);
  press('下一处');
  expect(selectBranch).toHaveBeenLastCalledWith('b');
  expect(onSelect).toHaveBeenLastCalledWith({ lineId: 'b' });
  expect(host.textContent).toContain('缺整句时间');
  expect(host.querySelector<HTMLButtonElement>('.repair-next')?.disabled).toBe(true);
  press('下一处');
  expect(onSelect).toHaveBeenCalledTimes(2);
  expect(onEstimate).toHaveBeenCalledTimes(1);
  act(() => state$.update(s => ({ ...s, lines: [], linesByBranch: { main: [], b: [] } })));
  expect(host.textContent).toContain('歌词问题已处理完');
  act(() => state$.update(s => ({ ...s, linesByBranch: { main, b: [] } })));
  expect(host.textContent).toContain('剩 1 句 · 2 处');
  expect(onSelect).toHaveBeenCalledTimes(2);
  press('返回导出');
  expect(back).toHaveBeenCalledTimes(1);
  expect(store.state).toMatchObject({ format: 'transparentProRes4444', quality: 'high', includeAudio: false });
});

it('播放时不重算，刷新中与读取失败时不显示完成，不用旧范围估算', async () => {
  const { audioState, state$, store, host, onEstimate } = await setup();
  act(() => audioState.set(true));
  const check = vi.spyOn(store, 'timingReview');
  act(() => state$.update(s => ({ ...s, syncing: true })));
  expect(check).not.toHaveBeenCalled();
  expect(host.textContent).not.toContain('下一处');
  act(() => audioState.set(false));
  expect(host.textContent).toContain('核对最新歌词');
  act(() => state$.update(s => ({ ...s, syncing: false, refreshFailed: true })));
  expect(host.textContent).toContain('重新核对');
  expect(host.textContent).not.toContain('已处理完');
  expect(onEstimate).not.toHaveBeenCalled();
});

it('撤销删除后即使选中了某个字，也能显式选择填写整句时间，换目标或只读时不执行', async () => {
  const { host, state$, press, onEditRange, onEstimate } = await setup();
  press('下一处');
  press('下一处');
  act(() => state$.update(s => ({ ...s, selection: { lineId: 'b', tokenId: 'b-t0' } })));
  expect(host.textContent).toContain('和声 第 1 句 · 缺整句时间');
  expect(host.textContent).not.toContain('听到时');
  press('填写本句起止');
  expect(onEditRange).toHaveBeenCalledExactlyOnceWith('b');
  expect(onEstimate).not.toHaveBeenCalled();
  act(() => state$.update(s => ({ ...s, selection: { lineId: 'other' } })));
  expect(host.textContent).not.toContain('填写本句起止');
  press('回到这处');
  act(() => state$.update(s => ({ ...s, summary: { ...s.summary, isReadOnly: true } })));
  expect(host.textContent).not.toContain('填写本句起止');
  expect(onEditRange).toHaveBeenCalledOnce();
});
