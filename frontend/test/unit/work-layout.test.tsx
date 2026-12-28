// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SkinContext } from '../../src/editor/theme/SkinProvider';
import { skinLayout, type SkinId } from '../../src/editor/theme/skin';
import type { SkinLayout } from '../../src/editor/theme/layout';
import { WorkLayout, type WorkLayoutProps } from '../../src/editor/workspace/WorkLayout';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const props: WorkLayoutProps = {
  page: 'appearance', className: 'appearance', stage: 'center',
  left: { label: '目标', content: '左栏' },
  center: <canvas />,
  right: { label: '检查器', content: <input /> },
  dock: <div className="timeline-canvas" />, timeline: true, status: null,
};
const custom: SkinLayout = {
  workspace: { dock: 'separate', leftWidth: 280 },
  pages: { appearance: { dock: 'beforeRight', rightWidth: 410 } },
};

let root: Root;
let container: HTMLDivElement;
const get = (query: string) => container.querySelector<HTMLElement>(query)!;
const css = (name: string) => get('.work').style.getPropertyValue(name);
const render = async (id: SkinId, layout = skinLayout(id), changes: Partial<WorkLayoutProps> = {}) => {
  await act(async () => root.render(
    <SkinContext value={{ id, layout }}><WorkLayout {...props} {...changes} /></SkinContext>,
  ));
};
const width = async (value: number) => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value });
  await act(async () => { window.dispatchEvent(new Event('resize')); });
};

beforeEach(async () => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await width(1440);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  localStorage.clear();
});

describe('工作区只消费布局声明', () => {
  it('按页覆盖通用声明，切换时保留同一个画布、焦点与输入草稿', async () => {
    await render('md3');
    expect(get('.work-center.joins')).toBeTruthy();
    const canvas = get('canvas');
    const input = get('input') as HTMLInputElement;
    input.focus();
    input.value = '未提交';
    await render('adobe');
    expect(get('.joins, .fillet')).toBeNull();
    await render('fluent', custom);
    expect(get('.work.full-height-right')).toBeTruthy();
    expect(css('--left')).toBe('280px');
    expect(css('--right')).toBe('410px');
    expect(get('canvas')).toBe(canvas);
    expect(get('input')).toBe(input);
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe('未提交');
    await width(1279);
    expect(get('.work.full-height-right')).toBeNull();
    expect(get('.right.overlay')).toBeTruthy();
    await width(1199);
    expect(get('.right.rail[hidden]')).toBeTruthy();
    await width(1440);
    expect(get('.work.full-height-right')).toBeTruthy();
    expect(get('input')).toBe(input);
    await render('fluent', custom, { page: 'orchestration' });
    expect(get('.full-height-right, .fillet')).toBeNull();
    expect(css('--right')).toBe('340px');
  });

  it('窄屏左右栏互斥，打开和关闭不卸载检查器', async () => {
    await width(1080);
    await render('md3');
    const input = get('input');
    await act(async () => get('.work-rail.right').click());
    expect(get('.work-side.right.overlay').getAttribute('aria-label')).toBe('检查器');
    await act(async () => get('.work-rail.left').click());
    expect(get('.work-side.right').hidden).toBe(true);
    expect(get('.work-side.left.overlay')).toBeTruthy();
    await act(async () => get('.work-rail.left').click());
    expect(get('.work-side.overlay')).toBeNull();
    expect(get('input')).toBe(input);
  });

  it('沿用旧尺寸，键盘调整与双击重置只写当前风格和页面', async () => {
    const old = '{"left":330,"right":360,"timeline":200}';
    localStorage.setItem('mako.layout.appearance', old);
    await render('synth', custom);
    expect(css('--left')).toBe('330px');
    expect(css('--right')).toBe('360px');
    await act(async () => { get('.splitter.col.right').dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); });
    await act(async () => { get('.splitter.row').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true })); });
    expect(JSON.parse(localStorage.getItem('mako.layout.synth.appearance')!)).toEqual({ left: 330, right: 410, timeline: 208 });
    expect(localStorage.getItem('mako.layout.appearance')).toBe(old);
    await render('md3');
    expect(css('--right')).toBe('360px');
    expect(get('.splitter.row').getAttribute('aria-valuenow')).toBe('200');
    await render('synth', custom);
    expect(css('--right')).toBe('410px');
  });

  it('无右栏、无底栏和临时定宽仍服从页面约束', async () => {
    await render('synth', custom, { right: undefined });
    expect(get('.work.no-right')).toBeTruthy();
    expect(get('.full-height-right, .splitter.right')).toBeNull();
    await render('synth', custom, { dock: undefined, right: { ...props.right!, width: 620 } });
    expect(css('--right')).toBe('620px');
    expect(get('.full-height-right, .splitter.right, .work-dock')).toBeNull();
  });
});
