// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PropertyOrigin } from '../../src/editor/appearance/PropertyOrigin';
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
