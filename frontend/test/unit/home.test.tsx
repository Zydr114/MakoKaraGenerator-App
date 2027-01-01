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

describe('工程首页', () => {
  it('接管后只打开一次工程选择器，用户取消时停在首页', async () => {
    const pickOpenProject = vi.fn().mockResolvedValue(null);
    vi.stubGlobal('makoDesktopFiles', { pickOpenProject });
    const connection = { get: () => ({ clientId: 'test' }) };
    Object.assign(client, { state$: connection });
    const onEnter = vi.fn(), onRequestHandled = vi.fn();
    const show = () => act(async () => {
      root.render(<Home ready current={null} requestedAction="open" onRequestHandled={onRequestHandled}
        onEnter={onEnter} onResume={vi.fn()} />);
    });
    await show();
    await show();
    expect(onRequestHandled).toHaveBeenCalledTimes(1);
    expect(pickOpenProject).toHaveBeenCalledTimes(1);
    expect(onEnter).not.toHaveBeenCalled();
  });

  it('离线时不显示试做或示例，不访问服务端或本机文件', async () => {
    await home(false);
    expect(container.textContent).toContain('尚未连接');
    expect(container.textContent).toContain('需要桌面应用');
    expect(container.textContent).not.toMatch(/试做一句|打轴练习|示例工程|拖入/);
    for (const name of ['打开工程…', '更多打开方式', '新建工程']) {
      expect(button(name).disabled).toBe(true);
    }
    expect(client.clientState).not.toHaveBeenCalled();
    expect(client.recentProjects.list).not.toHaveBeenCalled();
    expect(client.projects.create).not.toHaveBeenCalled();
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

  it('重连后可以选择并接回已有会话', async () => {
    await home(false);
    client.clientState.mockResolvedValue({ sessions: [{
      projectSessionId: 'session', name: '已有会话', lyricsLineCount: 2, projectRevision: '1', isDirty: true,
    }] });
    await home(true);
    await act(async () => { container.querySelector<HTMLButtonElement>('.session-main')!.click(); });
    expect(container.querySelector('aside')?.textContent).toContain('已有会话');
    expect(container.textContent).not.toContain('试做一句');
    expect(button('接回').disabled).toBe(false);
  });
});
