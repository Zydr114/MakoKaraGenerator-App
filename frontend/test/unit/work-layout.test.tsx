// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ObservableValue } from '../../src/client';
import { PreviewPanel, SharedPreviewProvider } from '../../src/editor/preview/PreviewPanel';
import type { EditorSession, EditorState } from '../../src/editor/session/editor-session';
import { revision } from '../../src/protocol';
import { SkinContext } from '../../src/editor/theme/SkinProvider';
import { SKIN_IDS, skinLayout, type SkinId } from '../../src/editor/theme/skin';
import { workspaceLayout, type SkinLayout } from '../../src/editor/theme/layout';
import { WorkLayout, type WorkLayoutProps } from '../../src/editor/workspace/WorkLayout';
import { TIMELINE_HEIGHT_KEY } from '../../src/editor/workspace/layout-prefs';
import { TimelineHeight } from '../../src/editor/timeline/timeline-size';
import { StatusBar } from '../../src/editor/workspace/StatusBar';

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
const height = async (value: number) => {
  Object.defineProperty(window, 'innerHeight', { configurable: true, value });
  await act(async () => { window.dispatchEvent(new Event('resize')); });
};

beforeEach(async () => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await width(1440);
  await height(900);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  localStorage.clear();
});

describe('工作区只消费布局声明', () => {
  it('合并页面与全局布局时，浮窗和固定栏都优先于联动快捷栏', () => {
    const workspace = { quickPanel: 'linked' } as const;
    for (const appearance of [{ floatingInspector: 'docked' }, { pinnableInspector: true }] as const) {
      expect(workspaceLayout({ workspace, pages: { appearance } }, 'appearance').quickPanel).toBe(false);
    }
    expect(workspaceLayout({ workspace }, 'appearance').quickPanel).toBe('linked');
  });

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

  it('编排工具栏可重复打开被收起的管理列表或样式检查器', async () => {
    await width(1080);
    const revealSideRef: NonNullable<WorkLayoutProps['revealSideRef']> = { current: null };
    await render('md3', undefined, { page: 'orchestration', revealSideRef });
    await act(async () => revealSideRef.current!('left'));
    expect(get('.work-side.left.overlay')).toBeTruthy();
    await act(async () => revealSideRef.current!('right'));
    await act(async () => revealSideRef.current!('right'));
    expect(get('.work-side.left').hidden).toBe(true);
    expect(get('.work-side.right.overlay')).toBeTruthy();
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

  it('沿用旧栏宽，侧栏只写当前风格和页面，时间轴独立迁移并跨风格复用', async () => {
    const old = '{"left":330,"right":360,"timeline":200}';
    localStorage.setItem('mako.layout.appearance', old);
    localStorage.setItem('mako.layout.synth.lyrics', '{"timeline":222}');
    localStorage.setItem('mako.layout.md3.lyrics', '{"timeline":270}');
    await render('synth', custom);
    expect(css('--left')).toBe('330px');
    expect(css('--right')).toBe('360px');
    await act(async () => { get('.splitter.col.right').dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); });
    await act(async () => { get('.splitter.row').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true })); });
    expect(JSON.parse(localStorage.getItem('mako.layout.synth.appearance')!)).toEqual({ left: 330, right: 410 });
    expect(localStorage.getItem(TIMELINE_HEIGHT_KEY)).toBe('230');
    expect(localStorage.getItem('mako.layout.appearance')).toBe(old);
    await render('md3');
    expect(css('--right')).toBe('360px');
    expect(get('.splitter.row').getAttribute('aria-valuenow')).toBe('230');
    await render('synth', custom);
    expect(css('--right')).toBe('410px');
  });

  it('同一窗口四页共用画布高度，卸载后仍保留手调值，复位后用响应式高度', async () => {
    const dock = <TimelineHeight.Consumer>{h => <div className="timeline-canvas">{h}</div>}</TimelineHeight.Consumer>;
    const actual = () => Number(get('.timeline-canvas').textContent);
    localStorage.setItem('mako.layout.lyrics', '{"timeline":260}');
    await render('md3', undefined, { page: 'orchestration', dock });
    expect(actual()).toBe(260);
    await act(async () => { get('.splitter.row').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', shiftKey: true, bubbles: true })); });
    await act(async () => root.render(null));
    for (const page of ['lyrics', 'picture', 'appearance', 'orchestration'] as const) {
      await render('fluent', undefined, { page, dock });
      expect(actual()).toBe(300);
      await height(640);
      expect(actual()).toBe(235);
      await height(900);
      expect(actual()).toBe(300);
    }
    await act(async () => { get('.splitter.row').dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); });
    await act(async () => root.render(null));
    await height(720);
    await render('md3', undefined, { page: 'lyrics', dock });
    expect(actual()).toBe(180);
    await height(900);
    expect(actual()).toBe(225);
  });

  it('所有主题四页共用紧凑高度，手调后换肤仍保留，双击只复位高度', async () => {
    const actual = () => get('.splitter.row').getAttribute('aria-valuenow');
    for (const id of SKIN_IDS) {
      for (const page of ['lyrics', 'picture', 'appearance', 'orchestration'] as const) {
        await render(id, undefined, { page });
        expect(actual()).toBe('225');
      }
    }
    expect(localStorage.getItem(TIMELINE_HEIGHT_KEY)).toBe('null');
    await act(async () => { get('.splitter.row').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true })); });
    await render('md3');
    expect(actual()).toBe('233');
    await render('adobe');
    expect(actual()).toBe('233');
    await act(async () => { get('.splitter.row').dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); });
    expect(actual()).toBe('225');
    await render('md3');
    expect(actual()).toBe('225');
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

describe('画面页', () => {
  const picture = { page: 'picture', className: 'picture' } as const;

  it('所有风格的画面页使用独立通栏时间轴，中等宽度只收左栏，极窄时恢复双侧覆盖', async () => {
    for (const id of SKIN_IDS) {
      await render(id, undefined, picture);
      const adobe = id === 'adobe';
      expect(get('.picture .left.docked')).toBeTruthy();
      expect(get('.picture .right.docked')).toBeTruthy();
      const dock = get('.work-dock');
      expect(dock.querySelector('.timeline-canvas')).toBeTruthy();
      expect(get('.full-height-right, .joins')).toBeNull();
      expect(css('--left')).toBe(adobe ? '256px' : '280px');
      expect(css('--right')).toBe(adobe ? '328px' : '360px');
      await width(1024);
      expect(css('--left')).toBe('40px');
      expect(get('.right.docked')).toBeTruthy();
      expect(get('.full-height-right, .joins')).toBeNull();
      expect(get('.work-dock')).toBe(dock);
      await width(959);
      expect(get('.work-banner')).toBeTruthy();
      expect(get('.work-rail.right')).toBeTruthy();
      expect(get('.full-height-right, .joins')).toBeNull();
      expect(get('.work-dock')).toBe(dock);
      await width(1280);
    }
  });

  it('Adobe 的画面页保留用户栏宽，切回独立编排和外观时仍是全高检查器', async () => {
    localStorage.setItem('mako.layout.adobe.picture', '{"left":310,"right":390}');
    await render('adobe', undefined, picture);
    expect(css('--left')).toBe('310px');
    expect(css('--right')).toBe('390px');
    expect(get('.full-height-right, .joins')).toBeNull();
    for (const page of ['orchestration', 'appearance'] as const) {
      await render('adobe', undefined, { page });
      expect(get('.full-height-right .right.docked')).toBeTruthy();
    }
  });

  it('浮窗、取消固定和临时停靠都保留通栏时间轴，缩窗不修改偏好', async () => {
    await render('macos', undefined, picture);
    await act(async () => get('[aria-label="浮动检查器"]').click());
    expect(get('.right.floating')).toBeTruthy();
    expect(get('.full-height-right')).toBeNull();
    await width(1100);
    expect(get('.right.docked')).toBeTruthy();
    expect(get('.full-height-right')).toBeNull();
    await width(1440);
    expect(get('.right.floating')).toBeTruthy();
    await render('fluent', undefined, picture);
    await act(async () => get('[aria-label="取消固定检查器"]').click());
    expect(get('.right.overlay')).toBeTruthy();
    expect(get('.full-height-right')).toBeNull();
    await width(1100);
    expect(get('.right.docked')).toBeTruthy();
    expect(get('.full-height-right')).toBeNull();
    await width(1440);
    expect(get('.right.overlay')).toBeTruthy();
  });

  it('联动区按剩余高度收放，通栏时间轴与右栏内容保持挂载', async () => {
    await render('synth', undefined, picture);
    const input = get('.right input');
    const dock = get('.work-dock');
    const right = { ...props.right!, quickPanel: '快捷区' };
    const show = () => render('synth', undefined, { ...picture, right });
    Object.defineProperty(get('.work-side.left'), 'clientHeight', { configurable: true, value: 520 });
    await show();
    expect(get('.with-quick-panel .quick-strip')).toBeTruthy();
    expect(get('.full-height-right')).toBeNull();
    await height(800);
    expect(get('.with-quick-panel')).toBeNull();
    expect(get('.full-height-right')).toBeNull();
    expect(get('.right.docked input')).toBe(input);
    expect(get('.work-dock')).toBe(dock);
    Object.defineProperty(get('.work-side.left'), 'clientHeight', { value: 420 });
    await height(900);
    expect(get('.with-quick-panel')).toBeNull();
    expect(get('.full-height-right')).toBeNull();
    expect(get('.right.docked input')).toBe(input);
    expect(get('.work-dock')).toBe(dock);
  });

  it('短窗限制时间轴高度，调整其他分隔条不回写临时上限，复位只更新共享高度', async () => {
    const key = 'mako.layout.md3.picture';
    const old = '{"left":320,"timeline":420}';
    localStorage.setItem('mako.layout.md3.appearance', old);
    localStorage.setItem(TIMELINE_HEIGHT_KEY, '400');
    const current = () => get('.splitter.row').getAttribute('aria-valuenow');
    await height(640);
    await render('md3', undefined, picture);
    expect(current()).toBe('235');
    await act(async () => { get('.splitter.col.left').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })); });
    expect(JSON.parse(localStorage.getItem(key)!)).toEqual({ left: 288, right: 360 });
    expect(localStorage.getItem(TIMELINE_HEIGHT_KEY)).toBe('400');
    await height(900);
    expect(current()).toBe('400');
    await height(720);
    await act(async () => { get('.splitter.row').dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); });
    expect(current()).toBe('180');
    expect(localStorage.getItem(TIMELINE_HEIGHT_KEY)).toBe('null');
    expect(JSON.parse(localStorage.getItem(key)!)).toEqual({ left: 288, right: 360 });
    await render('md3');
    expect(current()).toBe('180');
    expect(localStorage.getItem('mako.layout.md3.appearance')).toBe(old);
  });

  it('共享预览仅在短窗将常规提示移到状态栏，保留原有画布和警告', async () => {
    const state = { summary: { projectRevision: revision('1') } } as EditorState;
    const session = { state$: new ObservableValue(state), supports: () => false } as unknown as EditorSession;
    const show = async (warning?: string) => act(async () => root.render(
      <SharedPreviewProvider active>
        <WorkLayout {...props} {...picture} status={<StatusBar state={state} />}
          center={<PreviewPanel session={session} audio={null} warning={warning} />} />
      </SharedPreviewProvider>,
    ));
    await show();
    const frame = get('.preview-frame');
    expect(get('.preview-panel .hint').textContent).toContain('静态预览');
    await height(800);
    expect(get('.status-preview').textContent).toContain('静态预览');
    expect(get('.preview-panel .hint')).toBeNull();
    await show('警告保留在预览旁');
    expect(get('.preview-panel .notice-warning').textContent).toContain('警告保留在预览旁');
    await show();
    await height(801);
    expect(get('.status-preview')).toBeNull();
    expect(get('.preview-panel .hint').textContent).toContain('静态预览');
    expect(get('.preview-frame')).toBe(frame);
  });
});

describe('可浮动检查器', () => {
  const floats: SkinLayout = { pages: { appearance: { floatingInspector: 'floating' } } };
  const press = async (selector: string) => act(async () => get(selector).click());
  const key = async (selector: string, key: string) => act(async () => {
    get(selector).dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  });

  it('macOS 在外观和编排默认浮动，两个页面独立记住停靠状态', async () => {
    await render('macos');
    expect(get('.right.floating')).toBeTruthy();
    await press('[aria-label="停靠检查器"]');
    await render('macos', undefined, { page: 'orchestration' });
    expect(get('.right.floating')).toBeTruthy();
    await render('macos', undefined, { page: 'library', dock: undefined });
    expect(get('.inspector-bar')).toBeNull();
    expect(get('.right.docked')).toBeTruthy();
    await render('macos');
    expect(get('.right.docked')).toBeTruthy();
    expect(get('[aria-label="浮动检查器"]')).toBeTruthy();
    for (const id of ['adobe', 'md3', 'fluent', 'synth'] as const) {
      await render(id);
      expect(get('.floating, .inspector-bar')).toBeNull();
    }
  });

  it('页面可以关闭风格默认的浮动能力，即使本机曾记住浮窗', async () => {
    const layout: SkinLayout = {
      workspace: { floatingInspector: 'floating' },
      pages: { appearance: { floatingInspector: false } },
    };
    localStorage.setItem('mako.layout.fluent.appearance', '{"inspector":{"floating":true}}');
    await render('fluent', layout);
    expect(get('.right.docked')).toBeTruthy();
    expect(get('.inspector-bar')).toBeNull();
    await render('fluent', layout, { page: 'orchestration' });
    expect(get('.right.floating')).toBeTruthy();
  });

  it('右栏释放网格列，收起、停靠、重新浮动和换肤都使用同一份编辑内容', async () => {
    await render('fluent', floats);
    const input = get('input') as HTMLInputElement;
    input.value = '未提交';
    const canvas = get('canvas');
    expect(get('.work.no-right .work-side.right.floating')).toBeTruthy();
    expect(get('.splitter.right, .work-rail.right, .fillet.r')).toBeNull();
    await press('[aria-label="收起检查器"]');
    expect(get('.floating.folded')).toBeTruthy();
    await press('[aria-label="停靠检查器"]');
    expect(get('.right.docked')).toBeTruthy();
    expect(get('.splitter.right')).toBeTruthy();
    expect(get('.inspector-resize, .folded')).toBeNull();
    await render('md3');
    expect(get('.inspector-bar, .floating')).toBeNull();
    await render('fluent', floats);
    expect(get('.right.docked')).toBeTruthy();
    await press('[aria-label="浮动检查器"]');
    expect(get('.floating')).toBeTruthy();
    expect(get('input')).toBe(input);
    expect(input.value).toBe('未提交');
    expect(get('canvas')).toBe(canvas);
  });

  it('小窗口沿用覆盖栏，回到宽屏时恢复浮动；固定宽度或没有检查器时不启用', async () => {
    await render('fluent', floats);
    await width(1279);
    expect(get('.right.overlay')).toBeTruthy();
    expect(get('.inspector-bar, .floating')).toBeNull();
    await width(1100);
    expect(get('.right.rail')).toBeTruthy();
    await width(1280);
    expect(get('.right.floating')).toBeTruthy();
    await render('fluent', floats, { right: { ...props.right!, width: 550 } });
    expect(get('.inspector-bar, .floating')).toBeNull();
    expect(css('--right')).toBe('550px');
    await render('fluent', floats, { right: undefined });
    expect(get('.work-side.right')).toBeNull();
  });

  it('拖动中不写偏好，Escape 或丢失捕获撤回，松手只保存实际移动', async () => {
    await render('fluent', { workspace: { floatingInspector: 'docked' } });
    Object.defineProperties(get('.work-center'), { clientWidth: { value: 1100 }, clientHeight: { value: 340 } });
    await press('[aria-label="浮动检查器"]');
    const title = get('.inspector-title');
    const storageKey = 'mako.layout.fluent.appearance';
    const saved = () => JSON.parse(localStorage.getItem(storageKey)!).inspector;
    const pointer = async (type: string, clientX: number) => act(async () => {
      title.dispatchEvent(new PointerEvent(type, { bubbles: true, button: 0, pointerId: 3, clientX }));
    });
    for (const end of ['escape', 'lostpointercapture', 'pointerup']) {
      await pointer('pointerdown', 800);
      await pointer('pointermove', 610);
      expect(get('.floating').style.right).toBe('202px');
      expect(saved().right).toBe(12);
      if (end === 'escape') await key('.inspector-title', 'Escape');
      else await pointer(end, 610);
      const right = end === 'pointerup' ? 202 : 12;
      expect(get('.floating').style.right).toBe(right + 'px');
      expect(saved()).toMatchObject({ right, height: 440 });
    }
    expect(get('.floating').style.height).toBe('274px');
    await key('.inspector-resize', 'ArrowLeft');
    expect(saved()).toMatchObject({ right: 202, width: 348, height: 440 });
  });

  it('标题和尺寸手柄接受键盘移动，Home 恢复默认，不将按键传到页面', async () => {
    await render('fluent', { workspace: { floatingInspector: 'docked' } });
    Object.defineProperties(get('.work-center'), { clientWidth: { value: 1100 }, clientHeight: { value: 620 } });
    await press('[aria-label="浮动检查器"]');
    const received: string[] = [];
    const handle = (e: KeyboardEvent) => { received.push(e.key); };
    window.addEventListener('keydown', handle);
    try {
      await key('.inspector-title', 'ArrowLeft');
      expect(get('.floating').style.right).toBe('20px');
      await key('.inspector-resize', 'ArrowDown');
      expect(get('.floating').style.height).toBe('448px');
      await key('.inspector-title', 'Home');
      expect(get('.floating').style.right).toBe('12px');
      expect(get('.floating').style.height).toBe('440px');
      for (const selector of ['.inspector-title', '.inspector-resize', '.splitter.col.left']) {
        await key(selector, 'Delete');
        await key(selector, ' ');
      }
      await key('.splitter.col.left', 'ArrowDown');
      expect(received).toEqual([]);
      await key('.inspector-resize', 's');
      expect(received).toEqual(['s']);
    } finally {
      window.removeEventListener('keydown', handle);
    }
  });
});

describe('下置快捷面板', () => {
  const layout: SkinLayout = { workspace: { quickPanel: 'bottom' } };
  const right = { ...props.right!, quickPanel: <span className="quick-field">常用参数</span> };

  it('按可用高度和断点退让，详细模式按主题记忆，保留编辑内容和预览', async () => {
    await render('md3');
    const left = get('.work-side.left');
    Object.defineProperty(left, 'clientHeight', { configurable: true, value: 520 });
    const input = get('input') as HTMLInputElement;
    const canvas = get('canvas');
    input.value = '草稿';
    await render('synth', layout, { right });
    expect(get('.with-quick-panel.no-right .bottom .quick-field')).toBeTruthy();
    expect(get('.joins, .fillet, .splitter.right')).toBeNull();
    const toggle = () => act(async () => get('.quick-bar button').click());
    await toggle();
    expect(get('.right.docked .quick-bar')).toBeTruthy();
    expect(get('.splitter.right')).toBeTruthy();
    expect(get('input')).toBe(input);
    expect(input.value).toBe('草稿');
    await render('md3', {}, { right });
    expect(get('.quick-bar, .quick-field')).toBeNull();
    await render('synth', layout, { right });
    expect(get('.right.docked')).toBeTruthy();
    await toggle();
    await width(1279);
    expect(get('.right.overlay')).toBeTruthy();
    expect(get('.quick-bar')).toBeNull();
    Object.defineProperty(left, 'clientHeight', { configurable: true, value: 250 });
    await width(1440);
    expect(get('.right.docked')).toBeTruthy();
    expect(get('.quick-bar')).toBeNull();
    expect(JSON.parse(localStorage.getItem('mako.layout.synth.appearance')!).showQuickPanel).toBe(true);
    Object.defineProperty(left, 'clientHeight', { value: 500 });
    await width(1279);
    await width(1440);
    expect(get('.right.bottom')).toBeTruthy();
    expect(get('canvas')).toBe(canvas);
    expect(get('input')).toBe(input);
  });

  it('页面没有提供快捷内容或右栏有独立尺寸时，沿用原布局', async () => {
    await render('synth', layout);
    expect(get('.quick-bar')).toBeNull();
    expect(get('.right.docked')).toBeTruthy();
    await render('synth', layout, { right: { ...right, width: 520 } });
    expect(get('.quick-bar')).toBeNull();
    expect(css('--right')).toBe('520px');
  });
});

describe('联动快捷面板与常驻右栏', () => {
  const right = { ...props.right!, quickPanel: <input className="quick-field" /> };

  it('忽略旧版隐藏偏好，保留可调栏宽，快捷面板和右栏同时可用', async () => {
    const key = 'mako.layout.synth.appearance';
    localStorage.setItem(key, '{"showInspector":false,"showQuickPanel":false,"right":390}');
    await render('md3');
    Object.defineProperty(get('.work-side.left'), 'clientHeight', { value: 420 });
    const input = get('input') as HTMLInputElement;
    input.value = '草稿';
    await render('synth', undefined, { right });
    expect(get('.with-quick-panel .quick-strip .quick-field')).toBeTruthy();
    expect(get('.quick-toggle, .quick-bar, .work-rail.right')).toBeNull();
    expect(get('.right.docked').hidden).toBe(false);
    expect(get('.right.docked input')).toBe(input);
    expect(css('--right')).toBe('390px');
    await act(async () => { get('.splitter.col.right').dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); });
    expect(css('--right')).toBe('368px');
    expect(JSON.parse(localStorage.getItem(key)!)).toEqual({ left: 268, right: 368 });
    await render('synth');
    expect(get('.quick-strip')).toBeNull();
    expect(get('.right.docked input')).toBe(input);
    expect(input.value).toBe('草稿');
  });

  it('由布局声明决定联动，缩窄窗口只收左栏，快捷区因高度不足退让时右栏也不卸载', async () => {
    const linked: SkinLayout = { workspace: { quickPanel: 'linked' } };
    await width(1279);
    await render('fluent', linked);
    const canvas = get('canvas');
    const details = get('.right.docked');
    const rail = get('.work-rail.left');
    Object.defineProperty(rail, 'clientHeight', { configurable: true, value: 340 });
    await render('fluent', linked, { right });
    expect(get('.quick-strip')).toBeTruthy();
    expect(get('.work-rail.right, .quick-toggle')).toBeNull();
    await width(1024);
    await act(async () => rail.click());
    expect(get('.work-side.left.overlay')).toBeTruthy();
    expect(get('.right.docked')).toBe(details);
    await width(1280);
    expect(get('.work-rail.left, .quick-strip')).toBeNull();
    expect(get('.right.docked')).toBe(details);
    expect(get('canvas')).toBe(canvas);
    await width(1080);
    await render('md3');
    expect(get('.right.rail[hidden]')).toBe(details);
  });
});

describe('常驻快捷面板与详细参数', () => {
  const layout: SkinLayout = { workspace: { quickPanel: 'persistent' } };
  const right = { ...props.right!, quickPanel: <input className="quick-field" /> };
  const toggle = async () => act(async () => get('.quick-toggle').click());
  const show = async () => render('fluent', layout, { right });
  const key = 'mako.layout.fluent.appearance';

  it('两区共用同一画布，开合右栏保留草稿、滚动位置和独立偏好', async () => {
    localStorage.setItem(key, '{"showQuickPanel":true,"right":390}');
    await render('md3');
    Object.defineProperty(get('.work-side.left'), 'clientHeight', { value: 520 });
    const canvas = get('canvas');
    const input = get('input') as HTMLInputElement;
    input.value = '详细参数草稿';
    await show();
    const field = get('.quick-strip .quick-field');
    const details = get('.work-side.right.docked');
    const button = get('.quick-toggle');
    expect(field).toBeTruthy();
    expect(get('.joins, .fillet')).toBeNull();
    expect(css('--right')).toBe('390px');
    expect(button.getAttribute('aria-controls')).toBe(details.id);
    expect(button.getAttribute('aria-expanded')).toBe('true');
    details.scrollTop = 68;
    await toggle();
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(details.hidden).toBe(true);
    expect(get('.no-right .quick-field')).toBe(field);
    expect(get('.splitter.right, .work-rail.right')).toBeNull();
    expect(JSON.parse(localStorage.getItem(key)!)).toMatchObject({ showInspector: false, right: 390 });
    await toggle();
    expect(get('.splitter.right')).toBeTruthy();
    expect(get('.right.docked')).toBe(details);
    expect(details.hidden).toBe(false);
    expect(details.scrollTop).toBe(68);
    expect(get('.right input')).toBe(input);
    expect(input.value).toBe('详细参数草稿');
    expect(get('.quick-field')).toBe(field);
    expect(get('canvas')).toBe(canvas);
    expect(JSON.parse(localStorage.getItem(key)!)).toMatchObject({ showInspector: true });
  });

  it('缺少快捷内容或高度不足时保留右栏入口，恢复后重新应用宽屏偏好', async () => {
    localStorage.setItem(key, '{"showInspector":false}');
    await render('md3');
    const left = get('.work-side.left');
    Object.defineProperty(left, 'clientHeight', { configurable: true, value: 339 });
    await show();
    expect(get('.quick-strip')).toBeNull();
    expect(get('.right.docked')).toBeTruthy();
    await render('fluent', layout);
    Object.defineProperty(left, 'clientHeight', { value: 340 });
    await show();
    expect(get('.no-right .quick-toggle')).toBeTruthy();
    await render('fluent', layout);
    expect(get('.quick-strip')).toBeNull();
    expect(get('.right.docked')).toBeTruthy();
    await render('fluent', layout, { right: { ...right, width: 500 } });
    expect(get('.quick-strip')).toBeNull();
    expect(css('--right')).toBe('500px');
    await show();
    expect(get('.no-right .quick-toggle')).toBeTruthy();
  });

  it('窄屏开关联动右侧覆盖栏，与左栏互斥且不记入宽屏偏好', async () => {
    await width(1080);
    await render('md3');
    Object.defineProperty(get('.work-rail.left'), 'clientHeight', { value: 420 });
    Object.defineProperty(get('.work-side.left'), 'clientHeight', { value: 420 });
    await show();
    const field = get('.quick-field');
    expect(get('.quick-toggle').getAttribute('aria-expanded')).toBe('false');
    await toggle();
    expect(get('.right.overlay')).toBeTruthy();
    expect(get('.work-rail.right').getAttribute('aria-expanded')).toBe('true');
    await act(async () => get('.work-rail.left').click());
    expect(get('.left.overlay')).toBeTruthy();
    expect(get('.quick-toggle').getAttribute('aria-expanded')).toBe('false');
    await toggle();
    expect(get('.left.overlay')).toBeNull();
    expect(get('.right.overlay')).toBeTruthy();
    await toggle();
    expect(get('.right.overlay')).toBeNull();
    await width(1440);
    expect(get('.right.docked')).toBeTruthy();
    expect(get('.quick-field')).toBe(field);
    expect(localStorage.getItem(key)).toBeNull();
  });
});
