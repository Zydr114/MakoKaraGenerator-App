// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PropertyOrigin } from '../../src/editor/appearance/PropertyOrigin';
import { FillPreview, useTrialFrame, fillCandidate } from '../../src/editor/appearance/fill-preview';
import { lineTarget, tokenTarget } from '../../src/editor/model/appearance-targets';
import { fakeSession, LINES, resolvedResponse, STYLE } from '../support/appearance';

const cleanups: (() => void)[] = [];
beforeEach(() => vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true));
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  vi.unstubAllGlobals();
});

const line = lineTarget(LINES[0]!);
const token = tokenTarget(LINES[0]!, 'l1-t0');
const parent = 'lyrics.branches.main.lines.l1.styleOverride';
const direct = 'lyrics.branches.main.lines.l1.tokens.l1-t0.styleOverride';
async function inspector(path = parent, local = false) {
  const result = fakeSession({
    supports: f => f.endsWith('style.read'),
    projects: {
      style: async (projectSessionId, target, projectRevision) => ({
        projectSessionId, target, projectRevision, baseline: STYLE, staticHierarchy: STYLE,
        local: local ? [{ property: 'sung.fill', value: STYLE.sung.fill }, { property: 'opacity', value: 0.8 }] : [],
        resolution: 'staticHierarchy', hasPresetApplications: false, protocolVersion: '1',
      }),
      resolvedStyle: async (_, rev) => ({ ...resolvedResponse(STYLE, rev), sources: [{ property: 'sung.fill', sourcePath: path }] }),
    },
  });
  const { store } = result;
  const mount = document.createElement('div');
  document.body.append(mount);
  const root = createRoot(mount);
  cleanups.push(() => { act(() => root.unmount()); mount.remove(); store.dispose(); });
  async function show() {
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 0));
      const styles = store.state.styles!;
      root.render(<PropertyOrigin store={store} styles={styles} key={styles.key + styles.revision} path="sung.fill" />);
    });
  }
  async function click(name: string) {
    const button = Array.from(mount.querySelectorAll('button')).find(el => el.textContent === name);
    expect(button, mount.textContent ?? '').toBeTruthy();
    await act(async () => button!.click());
  }
  store.setTargets([token]);
  await show();
  return { ...result, mount, click, show };
}

it('单字直接显示有效颜色与本句来源，跳转不写入，换目标时试调作废', async () => {
  const { mount, click, show, commands, store } = await inspector();
  expect(mount.textContent).toContain('#ff0000');
  await click('试调已唱色');
  await click('樱粉');
  expect(mount.textContent).toContain('#ffb7c5');
  await click('跟随本句');
  expect(store.state.targets).toEqual([line]);
  await show();
  expect(mount.textContent).not.toContain('应用已唱色');
  expect(commands).toEqual([]);
});

it('取消不写入，多次选色只在应用时写入最后一个颜色', async () => {
  const { click, commands } = await inspector();
  await click('试调已唱色');
  await click('樱粉');
  await click('取消试调');
  expect(commands).toEqual([]);
  await click('试调已唱色');
  await click('樱粉');
  await click('金色');
  await click('应用已唱色');
  expect(commands).toEqual([{ type: 'styles.patch', targets: [token], changes: [
    { property: 'sung.fill', value: { kind: 'solid', color: { red: 255, green: 215, blue: 0, alpha: 255 } } },
  ] }]);
});

it('固定同色需要明确操作，恢复本句跟随只移除已唱填充', async () => {
  const inherited = await inspector();
  await inherited.store.patchStyles([{ property: 'sung.fill', value: STYLE.sung.fill }]);
  expect(inherited.commands).toEqual([]);
  await inherited.click('在此固定当前色');
  expect(inherited.commands).toEqual([{ type: 'styles.patch', targets: [token],
    changes: [{ property: 'sung.fill', value: STYLE.sung.fill }] }]);
  const own = await inspector(direct, true);
  expect(own.mount.textContent).toContain('本层单独设置');
  await own.click('恢复跟随本句');
  expect(own.commands).toEqual([{ type: 'styles.restore', targets: [token], properties: ['sung.fill'] }]);
});

it('旧修订的试调按钮、来源跳转和恢复操作不能污染新选区', async () => {
  const { store, commands, click } = await inspector();
  await click('试调已唱色');
  await click('樱粉');
  store.setTargets([lineTarget(LINES[1]!)]);
  await click('应用已唱色');
  await click('跟随本句');
  expect(commands).toEqual([]);
  expect(store.state.targets).toEqual([lineTarget(LINES[1]!)]);
});

function lineSession() {
  const result = fakeSession({
    supports: f => f.endsWith('style.read'),
    projects: {
      style: async (projectSessionId, target, projectRevision) => ({
        projectSessionId, target, projectRevision, baseline: STYLE, staticHierarchy: STYLE,
        local: [], resolution: 'staticHierarchy', hasPresetApplications: false, protocolVersion: '1',
      }),
      resolvedStyle: async (_, rev, query) => {
        const word = 'tokenId' in query && query.tokenId ? query.tokenId : null;
        return {
          ...resolvedResponse(STYLE, rev),
          context: { contextKind: 'container', branchId: 'main', lineId: 'l1', tokenId: word,
            containerId: 'c', nodeId: 'c', clipId: null, textNodeId: 'n', nodePath: ['c', 'n'] },
          sources: [{ property: 'sung.fill', sourcePath: word === 'l1-t0' ? direct : parent }],
        };
      },
    },
  });
  cleanups.push(() => result.store.dispose());
  result.store.setTargets([line]);
  return result;
}

it('句子上的独立字提示按来源判断，即使颜色相同也只移除指定字的已唱色，保留选句', async () => {
  const { store, commands } = lineSession();
  await vi.waitFor(() => expect(store.canPatchStyles).toBe(true));
  const styles = store.state.styles!;
  const data = await store.lineWordFills(styles, new AbortController().signal);
  expect(data?.entries.map(w => w.text)).toEqual(['朝', 'の']);
  expect(data?.unverified).toBe(0);
  const [own, other] = data!.entries;
  expect(await store.restoreWordFill(styles, other!.resolved)).toBe(false);
  expect(await store.restoreWordFill(styles, { ...own!.resolved, projectSessionId: 'other' })).toBe(false);
  expect(await store.restoreWordFill(styles, { ...own!.resolved, sources: [
    { property: 'sung.fill', sourcePath: 'presetApplications.a1.snapshot.style' },
  ] })).toBe(false);
  expect(await store.restoreWordFill(styles, own!.resolved)).toBe(true);
  expect(await store.restoreWordFill(styles, own!.resolved)).toBe(false);
  expect(commands).toEqual([{ type: 'styles.restore', targets: [token], properties: ['sung.fill'] }]);
  expect(store.state.targets).toEqual([line]);
});

it('点名的字无法核对时标出缺失。换句或取消后不发布先前结果', async () => {
  const { store, client, commands } = lineSession();
  await vi.waitFor(() => expect(store.canPatchStyles).toBe(true));
  const read = vi.spyOn(client.projects, 'resolvedStyle').mockRejectedValueOnce(new Error('不可用'));
  const styles = store.state.styles!;
  expect((await store.lineWordFills(styles, new AbortController().signal))?.unverified).toBe(1);
  const controller = new AbortController();
  controller.abort();
  expect(await store.lineWordFills(styles, controller.signal)).toBeUndefined();
  expect(read).toHaveBeenCalledTimes(2);
  const pending = store.lineWordFills(styles, new AbortController().signal);
  store.setTargets([lineTarget(LINES[1]!)]);
  expect(await pending).toBeUndefined();
  expect(commands).toEqual([]);
});

it('有时间的句子只能为未被本层覆盖的属性请求同一修订的只读帧', async () => {
  const { store, session, commands } = lineSession();
  await vi.waitFor(() => expect(store.canPatchStyles).toBe(true));
  const styles = store.state.styles!;
  const pink = { red: 255, green: 183, blue: 197, alpha: 255 };
  expect(fillCandidate(store, styles, 'sung.fill', pink)).toMatch('不支持');
  vi.spyOn(store, 'canTrial', 'get').mockReturnValue(true);
  expect(fillCandidate(store, styles, 'sung.fill', pink)).toMatch('时间');
  const timed = [{ ...LINES[0]!, startUs: 2500000, endUs: 4000000 }];
  session.state$.update(s => ({ ...s, lines: timed, linesByBranch: { main: timed } }));
  const plan = fillCandidate(store, styles, 'sung.fill', pink);
  expect(plan).toMatchObject({ target: line, timeUs: 3700000, session: 's1', definition: {
    kind: 'line', properties: ['sung.fill'], style: { sung: { fill: { kind: 'solid', color: pink } } },
  } });
  expect(styles.resolved?.style.sung.fill).toEqual(STYLE.sung.fill);
  expect(fillCandidate(store, styles, 'unsung.fill', pink)).toMatchObject({ timeUs: 2800000 });
  store.setTargets([token]);
  expect(typeof fillCandidate(store, styles, 'sung.fill', pink)).toBe('string');
  expect(commands).toEqual([]);
  const own = await inspector(direct, true);
  vi.spyOn(own.store, 'canTrial', 'get').mockReturnValue(true);
  expect(fillCandidate(own.store, own.store.state.styles!, 'sung.fill', pink)).toMatch('盖住');
});

it('试调只发布最后一帧，播放和关闭释放画布，迟到的响应不会创建 URL', async () => {
  const { store, session, client, commands } = lineSession();
  await vi.waitFor(() => expect(store.canPatchStyles).toBe(true));
  const timed = [{ ...LINES[0]!, startUs: 2500000, endUs: 4000000 }];
  session.state$.update(s => ({ ...s, lines: timed, linesByBranch: { main: timed } }));
  vi.spyOn(store, 'canTrial', 'get').mockReturnValue(true);
  const styles = store.state.styles!;
  const requests: { signal: AbortSignal; finish: () => void }[] = [];
  client.preview.renderCandidateStill = (_session, input) =>
    new Promise(resolve => requests.push({ signal: input.signal!, finish: () => resolve({ blob: new Blob() } as never) }));
  const size = { width: 320, height: 180 };
  const publish = vi.fn();
  const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:test');
  const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  function Edit({ value }: { value: string }) {
    return <span>{useTrialFrame(store, styles, 'sung.fill', value, '#000000')}</span>;
  }
  const root = createRoot(document.createElement('div'));
  const render = (value: string, playing = false) => act(() => root.render(
    <FillPreview value={{ publish, playing, active: undefined, size }}><Edit value={value} /></FillPreview>,
  ));
  vi.useFakeTimers();
  try {
    await render('#ff0000');
    await act(() => { vi.advanceTimersByTime(240); });
    await render('#00ff00');
    await act(() => { vi.advanceTimersByTime(240); });
    expect(requests[0]!.signal.aborted).toBe(true);
    await act(async () => requests[1]!.finish());
    await act(async () => requests[0]!.finish());
    expect(create).toHaveBeenCalledTimes(1);
    expect(publish.mock.calls.at(-1)?.[0].replacement.title).toContain('#00ff00');
    await render('#00ff00', true);
    expect(revoke).toHaveBeenCalledWith('blob:test');
    expect(publish.mock.calls.at(-1)?.[0].replacement).toBeUndefined();
    expect(commands).toEqual([]);
  } finally {
    act(() => root.unmount());
    vi.useRealTimers();
    vi.restoreAllMocks();
  }
  expect(publish.mock.calls.at(-1)?.[0]).toBeUndefined();
});
