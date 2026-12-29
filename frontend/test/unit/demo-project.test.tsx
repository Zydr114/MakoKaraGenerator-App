// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Home } from '../../src/editor/home/Home';

const { openDemoProject } = vi.hoisted(() => ({ openDemoProject: vi.fn() }));
vi.mock('../../src/editor/home/demo-project', () => ({ openDemoProject }));
vi.mock('../../src/editor/connection', () => ({ client: {
  clientState: async () => ({ sessions: [] }),
  recentProjects: { list: async () => ({ entries: [] }) },
} }));

let host: HTMLDivElement;
let root: Root;
const enter = vi.fn();
const button = (name: string) => [...document.querySelectorAll('button')].find(b => b.textContent?.trim() === name)!;
const click = (name: string) => act(async () => button(name).click());
const home = (ready = true) => act(async () => {
  root.render(<Home ready={ready} current={null} onEnter={enter} onResume={vi.fn()} />);
});

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

it('断开后端时保留离线四拍练习。示例选择取消不创建工程', async () => {
  await home(false);
  expect(button('示例工程…').disabled).toBe(true);
  expect(button('试做一句').disabled).toBe(false);
  await home();
  await click('示例工程…');
  const info = document.querySelector('[role=dialog]')?.textContent;
  expect(info).toContain('《雪为何色》');
  expect(info).toContain('静音');
  expect(info).toContain('演唱：Kotoha');
  expect(info).toContain('注音');
  expect(info).not.toMatch(/ttml/i);
  expect(info).toContain('浏览器中仅供试编');
  await click('取消');
  expect(openDemoProject).not.toHaveBeenCalled();
  expect(enter).not.toHaveBeenCalled();
});

it.each([
  ['经典双行', 'classic', 'orchestration'],
  ['动感歌词', 'neon', 'appearance'],
  ['字幕包装', 'credits', 'orchestration'],
])('%s 仅在创建副本成功后进入对应的工作区', async (name, kind, page) => {
  vi.stubGlobal('makoDesktopFiles', {});
  await home();
  await click('示例工程…');
  expect(document.querySelector('[role=dialog]')?.textContent).toContain('首次保存时选择位置');
  const option = [...document.querySelectorAll<HTMLElement>('.radio-btn')].find(el => el.textContent?.includes(name));
  await act(async () => option!.click());
  const session = { projectSessionId: 'copy' };
  openDemoProject.mockRejectedValueOnce(new Error('示例创建失败')).mockResolvedValueOnce(session);
  await click('打开副本');
  expect(document.querySelector('[role=alert]')?.textContent).toContain('示例创建失败');
  expect(enter).not.toHaveBeenCalled();
  await click('打开副本');
  expect(openDemoProject).toHaveBeenCalledWith(expect.anything(), kind, expect.any(Function));
  expect(enter).toHaveBeenCalledWith(session, page);
});
