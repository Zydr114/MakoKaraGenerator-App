// @vitest-environment happy-dom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Home } from '../../src/editor/home/Home';

vi.mock('../../src/editor/connection', () => ({ client: {
  state$: { get: () => ({ clientId: 'fixture' }) },
  clientState: async () => ({ sessions: [] }),
  recentProjects: { list: async () => ({ entries: [], currentApplicationVersion: '0.127.0' }) },
} }));
const directories = { current: '/app/MakoKaraGenerator.Data', previous: '/data/makokara-generator', overlap: false };
let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
  localStorage.clear();
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  container.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function home(key = 'initial') {
  await act(async () => {
    root.render(<Home key={key} ready current={null} onEnter={vi.fn()} onResume={vi.fn()} />);
  });
}

async function click(label: string) {
  const button = [...document.querySelectorAll('button')].find(element =>
    (element.getAttribute('aria-label') ?? element.textContent?.trim()) === label);
  expect(button, label).toBeDefined();
  await act(async () => { button!.click(); });
}

describe('0.127.0 升级说明', () => {
  it('第一次只显示提示，主动查看才解析路径，定位不删除，关闭后可重访', async () => {
    const dataDirectories = vi.fn().mockResolvedValue(directories);
    const revealInFolder = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const openExternal = vi.fn();
    vi.stubGlobal('makoDesktopFiles', { dataDirectories, revealInFolder });
    vi.stubGlobal('makoDesktopMarket', { openExternal });
    await home();
    expect(dataDirectories).not.toHaveBeenCalled();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(container.textContent).toContain('旧工程和个人模板库无法直接沿用');
    await click('查看旧数据位置');
    const guide = document.querySelector('.upgrade-guide')!;
    expect(guide.textContent).toContain(directories.previous);
    expect(guide.textContent).toContain(directories.current);
    expect(guide.textContent).toContain('建议直接手动删除');
    expect(guide.textContent).toContain('备份可用');
    expect(guide.textContent).toContain('SDK 2.10.x');
    expect(guide.textContent).toContain('新版只支持 Schema 43');
    expect(guide.textContent).toContain('Schema 42 及更早的工程');
    expect(revealInFolder).not.toHaveBeenCalled();
    await click('定位旧版目录');
    expect(guide.textContent).toContain('未找到这个目录');
    await click('定位当前目录');
    expect(guide.textContent).not.toContain('未找到这个目录');
    expect(revealInFolder.mock.calls).toEqual([[{ displayPath: directories.previous }], [{ displayPath: directories.current }]]);
    await click('下载 0.126.0');
    expect(openExternal).toHaveBeenCalledWith('https://github.com/Zydr114/MakoKaraGenerator-App/releases/tag/v0.126.0');
    await click('知道了');
    await home('again');
    expect(container.textContent).not.toContain('查看旧数据位置');
    await click('升级说明');
    expect(dataDirectories).toHaveBeenCalledTimes(2);
  });

  it('共用数据根时不建议删除，无法访问本地存储时仍可关闭横幅', async () => {
    vi.stubGlobal('makoDesktopFiles', { dataDirectories: async () => ({ ...directories, current: directories.previous, overlap: true }) });
    vi.stubGlobal('localStorage', {
      getItem() { throw new Error('disabled'); }, setItem() { throw new Error('disabled'); },
    });
    await home();
    await click('关闭升级提示');
    await click('升级说明');
    const text = document.querySelector('.upgrade-guide')!.textContent;
    expect(text).toContain('当前目录与旧版目录重叠');
    expect(text).not.toContain('建议直接手动删除');
  });

  it('旧工程可以直接查看升级说明，桌面查询失败时显示两端默认路径', async () => {
    vi.stubGlobal('makoDesktopFiles', {
      dataDirectories: vi.fn().mockRejectedValue(new Error('unavailable')),
      pickOpenProject: async () => ({
        displayPath: '/test.mkgproj',
        peek: { exists: true, compatibility: 'tooOld', projectSchemaVersion: 38, requiredProjectSchemaVersion: 43 },
      }),
    });
    await home();
    await click('打开工程…');
    expect(document.body.textContent).toContain('TTML（整个工程）');
    await click('升级说明');
    const guide = document.querySelector('.upgrade-guide')!;
    expect(guide.querySelector('details')?.open).toBe(true);
    expect(guide.textContent).not.toContain('建议直接手动删除');
    expect(guide.textContent).toContain('%LOCALAPPDATA%\\makokara-generator');
    expect(guide.textContent).toContain('~/.local/share/makokara-generator');
    expect(guide.textContent).toContain('$XDG_DATA_HOME/makokara-generator');
    expect(guide.textContent).toContain('%MAKO_RUNTIME_HOME%\\makokara-generator');
  });

  it('浏览器模式不提示清理本机桌面目录', async () => {
    await home();
    expect(container.textContent).not.toContain('查看旧数据位置');
    expect(container.textContent).not.toContain('升级说明');
  });
});
