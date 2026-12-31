// @vitest-environment happy-dom
import { act, createRef, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ObjectBrowser } from '../../src/editor/picture/ObjectBrowser';
import { WorkLayout } from '../../src/editor/workspace/WorkLayout';

let host: HTMLElement;
let root: Root;
const get = (selector: string) => document.querySelector<HTMLElement>(selector)!;
const click = (selector: string) => act(async () => get(selector).click());
const tabs = '.picture-browser > header .seg-btn';
const current = () => get('.picture-browser > div:not([hidden])').textContent;
const rail = '.work-rail.left';

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

async function mount(initialView: ComponentProps<typeof ObjectBrowser>['initialView'], width: number) {
  vi.stubGlobal('innerWidth', width);
  const revealSideRef = createRef<(side: 'left' | 'right') => void>();
  const content = <ObjectBrowser initialView={initialView} revealSideRef={revealSideRef}
    lyrics={<><input placeholder="搜索行" /><div role="treeitem">第一句</div></>}
    structure={<button>画面结构</button>} assignment={<button>歌词分配</button>} />;
  await act(async () => root.render(<WorkLayout page="picture" className="picture" stage="center" revealSideRef={revealSideRef}
    left={{ label: '画面对象', content }} right={{ label: '画面属性', content: '右栏' }} center={null} status={null} />));
}

describe('画面对象浏览', () => {
  it('歌词和画面结构同时可见，分配从结构进入，往返保留搜索', async () => {
    await mount('lyrics', 1440);
    expect(current()).toBe('第一句');
    const search = get('input') as HTMLInputElement;
    search.value = '第一';
    expect([...host.querySelectorAll(tabs)].map(el => el.textContent)).toEqual(['歌词', '画面结构']);
    await click(tabs + ':last-child');
    expect(current()).toContain('画面结构');
    await click('.picture-browser > div:not([hidden]) > button:last-child');
    expect(current()).toContain('歌词分配');
    await click('.picture-browser > div:not([hidden]) > button:first-child');
    expect(current()).toContain('画面结构');
    await click(tabs + ':first-child');
    expect(current()).toBe('第一句');
    expect(get('input')).toBe(search);
    expect(search.value).toBe('第一');
  });

  it.each(['structure', 'assignment'] as const)('显式进入 %s 在窄屏可见，连续操作后 Esc 收起并返回窄条', async view => {
    await mount(view, 1024);
    expect(get(rail).getAttribute('aria-expanded')).toBe('true');
    expect(current()).toContain(view === 'structure' ? '画面结构' : '歌词分配');
    const button = get('.picture-browser > div:not([hidden]) button');
    await act(async () => button.click());
    expect(get('.work-side.left.overlay')).toBeTruthy();
    await act(async () => { button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(get(rail).getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(get(rail));
  });

  it('窄屏首次进入不遮住画布，搜索与连选保持展开，普通选择收起歌词', async () => {
    await mount('lyrics', 900);
    expect(get(rail).getAttribute('aria-expanded')).toBe('false');
    await click(rail);
    await click('input');
    for (const mod of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }]) {
      await act(async () => { get('[role="treeitem"]').dispatchEvent(new MouseEvent('click', { bubbles: true, ...mod })); });
      expect(get(rail).getAttribute('aria-expanded')).toBe('true');
    }
    await click('[role="treeitem"]');
    expect(get(rail).getAttribute('aria-expanded')).toBe('false');
  });
});
