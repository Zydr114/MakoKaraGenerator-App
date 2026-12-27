// @vitest-environment happy-dom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Home } from '../../src/editor/home/Home';

const client = vi.hoisted(() => ({
  clientState: vi.fn(), recentProjects: { list: vi.fn() }, projects: { create: vi.fn() },
}));
vi.mock('../../src/editor/connection', () => ({ client }));

let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  client.clientState.mockResolvedValue({ sessions: [] });
  client.recentProjects.list.mockResolvedValue({ entries: [] });
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

async function home(ready: boolean) {
  await act(async () => {
    root.render(<Home ready={ready} current={null} onEnter={vi.fn()} onResume={vi.fn()} />);
  });
}

function button(label: string) {
  const element = [...container.querySelectorAll('button')].find(item =>
    (item.getAttribute('aria-label') ?? item.textContent?.trim()) === label);
  expect(element, label).toBeDefined();
  return element!;
}

async function click(label: string) {
  await act(async () => { button(label).click(); });
}

async function press(key: string, options: KeyboardEventInit = {}, target = document.activeElement!) {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key, ...options });
  await act(async () => { target.dispatchEvent(event); });
  return event.defaultPrevented;
}

describe('首页试做一句', () => {
  it('离线无桌面桥可点击打拍、纠错、退出重来，不创建工程或写存储', async () => {
    const setItem = vi.fn();
    vi.stubGlobal('localStorage', { getItem: () => null, setItem });
    await home(false);
    expect(container.textContent).toContain('尚未连接');
    expect(container.textContent).toContain('需要桌面应用');
    expect(container.textContent).not.toContain('拖入');
    expect(button('新建工程').disabled).toBe(true);
    expect(button('打开工程…').disabled).toBe(true);
    await click('试做一句');
    expect(button('撤回一拍').disabled).toBe(true);
    await click('打「星」');
    await click('打「落」');
    await click('撤回一拍');
    expect(document.activeElement).toBe(button('打「落」'));
    await click('打「落」');
    await click('打「指」');
    await click('打「尖」');
    await click('收尾');
    expect(button('回放这一句').disabled).toBe(false);
    await click('撤回一拍');
    expect(document.activeElement).toBe(button('打「尖」'));
    await click('重新练习');
    expect(document.activeElement).toBe(button('打「星」'));
    await click('打「星」');
    await click('退出练习');
    expect(document.activeElement).toBe(button('试做一句'));
    expect(container.querySelector('[data-recorded]')).toBeNull();
    expect(client.clientState).not.toHaveBeenCalled();
    expect(client.recentProjects.list).not.toHaveBeenCalled();
    expect(client.projects.create).not.toHaveBeenCalled();
    expect(setItem).not.toHaveBeenCalled();
  });

  it('跟随改键，仅焦点在练习区时响应，不误接组合输入、长按和搜索框按键', async () => {
    const keymapOverrides = { strikeBeat: ['KeyD', 'f'], closeBeat: ['s'], undoBeat: ['v'] };
    vi.stubGlobal('localStorage', { getItem: () => JSON.stringify({ keymapOverrides }) });
    await home(true);
    expect(button('从备份恢复…').disabled).toBe(false);
    await click('试做一句');
    expect(container.textContent).toContain('D 或 F');
    expect(container.textContent).toContain('V 撤回一拍');
    expect(await press('j')).toBe(false);
    expect(await press('s')).toBe(false);
    expect(await press('f', { isComposing: true })).toBe(false);
    expect(await press('f', { repeat: true })).toBe(false);
    expect(await press('f', { ctrlKey: true })).toBe(false);
    expect(await press('f', {}, container.querySelector('input')!)).toBe(false);
    expect(document.activeElement).toBe(button('打「星」'));
    expect(await press('d', { code: 'KeyD' })).toBe(true);
    expect(await press('v')).toBe(true);
    expect(document.activeElement).toBe(button('打「星」'));
    for (let i = 0; i < 4; i++) expect(await press('f')).toBe(true);
    expect(container.textContent).toContain('按 S。');
    expect(await press('s')).toBe(true);
    expect(document.activeElement).toBe(button('回放这一句'));
    expect(await press('Escape')).toBe(true);
    expect(document.activeElement).toBe(button('试做一句'));
  });

  it('按实测击键间隔逐字扫色，停止和退出时释放帧回调', async () => {
    await home(false);
    await click('试做一句');
    vi.useFakeTimers({ toFake: ['performance', 'requestAnimationFrame', 'cancelAnimationFrame'] });
    for (const [key, duration] of [['j', 0], ['k', 320], ['j', 640], ['k', 160], ['l', 320]] as const) {
      vi.advanceTimersByTime(duration);
      expect(await press(key)).toBe(true);
    }
    const beats = [...container.querySelectorAll<HTMLElement>('.practice-beat')];
    const progress = () => beats.map(beat => beat.style.getPropertyValue('--wipe'));
    await click('回放这一句');
    expect(button('撤回一拍').disabled).toBe(true);
    await act(async () => { vi.advanceTimersByTime(160); });
    expect(progress()).toEqual(['50%', '0%', '0%', '0%']);
    await act(async () => { vi.advanceTimersByTime(320); });
    expect(progress()).toEqual(['100%', '25%', '0%', '0%']);
    await click('停止回放');
    expect(progress()).toEqual(['', '', '', '']);
    await click('回放这一句');
    await act(async () => { vi.advanceTimersByTime(1440); });
    expect(button('回放这一句').disabled).toBe(false);
    await click('回放这一句');
    await click('退出练习');
    await act(async () => { vi.advanceTimersByTime(300); });
    expect(progress()).toEqual(['', '', '', '']);
    expect(container.querySelector('[data-playing]')).toBeNull();
  });

  it('有最近工程时直接显示详情，不占用已有入口', async () => {
    vi.stubGlobal('makoDesktopFiles', {});
    client.recentProjects.list.mockResolvedValue({ entries: [{
      entryId: 'recent', name: '测试工程', displayPath: '/demo.mkgproj', lastOpenedAtUtc: '2026-01-01T00:00:00Z',
      peek: { exists: true, compatibility: 'compatible', storageKind: 'archive' },
    }] });
    await home(true);
    expect(container.querySelector('aside')?.textContent).toContain('测试工程');
    expect(container.textContent).not.toContain('试做一句');
    for (const name of ['打开', '只读', '打开工程…', '更多打开方式', '新建工程']) {
      expect(button(name).disabled).toBe(false);
    }
  });

  it('重连时不打断练习，主动选择会话后仍可接回', async () => {
    await home(false);
    await click('试做一句');
    await click('打「星」');
    client.clientState.mockResolvedValue({ sessions: [{
      projectSessionId: 'session', name: '已有会话', lyricsLineCount: 2, projectRevision: '1', isDirty: true,
    }] });
    await home(true);
    expect(button('打「落」').disabled).toBe(false);
    await act(async () => { container.querySelector<HTMLButtonElement>('.session-main')!.click(); });
    expect(container.querySelector('aside')?.textContent).toContain('已有会话');
    expect(container.textContent).not.toContain('试做一句');
    expect(button('接回').disabled).toBe(false);
  });
});
