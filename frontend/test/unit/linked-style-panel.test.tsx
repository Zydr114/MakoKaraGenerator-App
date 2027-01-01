// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppearancePage } from '../../src/editor/appearance/AppearancePage';
import { groupsForTarget, linkedStyleGroups } from '../../src/editor/appearance/appearance-style';
import { fonts } from '../../src/editor/connection';
import { TemplateLibraryStore } from '../../src/editor/library/template-library-store';
import { TemplateThumbnails } from '../../src/editor/library/template-thumbnails';
import { lineTarget, PROJECT_TARGET, tokenTarget } from '../../src/editor/model/appearance-targets';
import { DEFAULT_GLOW, DEFAULT_HIGHLIGHT, DEFAULT_SHADOW, DEFAULT_STROKE, gradientFrom } from '../../src/editor/model/template-groups';
import { OrchestrationStore } from '../../src/editor/orchestration/orchestration-store';
import type { EditorSession } from '../../src/editor/session/editor-session';
import { SkinContext } from '../../src/editor/theme/SkinProvider';
import { SKIN_IDS, skinLayout, type SkinId } from '../../src/editor/theme/skin';
import { buildOrchestration } from '../../src/editor/model/orchestration';
import { createBlock } from '../../src/editor/text-blocks/draft';
import { emptySong } from '../support/empty-song';
import { revision, type StyleChange } from '../../src/protocol';
import { fakeSession, LINES, resolvedResponse, STYLE } from '../support/appearance';

let host: HTMLDivElement;
let root: Root;
const cleanups: (() => void)[] = [];
const get = (query: string) => host.querySelector<HTMLElement>(query)!;
const keys = () => [...host.querySelectorAll<HTMLButtonElement>('.quick-groups button[role="radio"]')];
const pick = async (label: string) => act(async () => keys().find(key => key.textContent === label)!.click());
const quick = () => [...host.querySelectorAll<HTMLElement>('[data-quick]')].map(n => n.dataset.quick);
const typeInto = async (input: HTMLInputElement, value: string) => {
  await act(async () => {
    input.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => input.blur());
};

const enter = (path: string, value: string, selector = '.quick-dial input') =>
  typeInto(host.querySelector<HTMLInputElement>('[data-quick="' + path + '"] ' + selector)!, value);
const propertyInput = (path: string, selector = 'input') =>
  host.querySelector<HTMLInputElement>('[data-property="' + path + '"] ' + selector)!;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600);
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  cleanups.splice(0).forEach(dispose => dispose());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function mount(style = STYLE, local: StyleChange[] = [], secondLine = style) {
  const { client, session, store, commands } = fakeSession({
    supports: feature => feature.endsWith('style.read'),
    projects: {
      resolvedStyle: async (_, rev, query) => resolvedResponse('lineId' in query && query.lineId === LINES[1]!.id ? secondLine : style, rev),
      style: async (projectSessionId, target, projectRevision) => ({
        projectSessionId, target, projectRevision, staticHierarchy: style, baseline: STYLE, local,
        hasPresetApplications: false, resolution: 'staticHierarchy', protocolVersion: '1',
      }),
    },
  });
  const editor = session as unknown as EditorSession;
  const orchestration = new OrchestrationStore(client, editor);
  const library = new TemplateLibraryStore(client);
  const thumbnails = new TemplateThumbnails(client);
  vi.spyOn(library, 'load').mockResolvedValue(undefined);
  cleanups.push(() => store.dispose(), () => orchestration.dispose());
  const switchSkin = (id: SkinId, layout = skinLayout(id)) => act(async () => root.render(<SkinContext value={{ id, layout }}>
    <AppearancePage session={editor} store={store} orchestration={orchestration} library={library}
      thumbnails={thumbnails} audio={null} returnTrial={null} onReturnTrialDone={vi.fn()}
      onUndo={vi.fn()} onRedo={vi.fn()} onSave={vi.fn()} onEditCopy={vi.fn()} />
  </SkinContext>));
  // 使用另一皮肤的 ID 验证联动完全取决于布局声明。
  await switchSkin('md3', skinLayout('synth'));
  return { store, commands, orchestration, session, switchSkin };
}

describe('联动外观面板', () => {
  it.each(['project', 'branch', 'line', 'token', 'node', 'clip', 'textBlock'] as const)('%s 的全部合法属性各出现一次', kind => {
    const paths = linkedStyleGroups(kind).flatMap(g => g.properties);
    expect(paths.toSorted()).toEqual(groupsForTarget(kind).flatMap(g => g.properties).toSorted());
    expect(new Set(paths).size).toBe(paths.length);
  });

  it('基础样式草稿跨主题和快捷分组切换保留，改正后只提交一次', async () => {
    const { commands, switchSkin } = await mount();
    const path = 'typography.fontSizePx';
    await switchSkin('md3');
    await typeInto(propertyInput(path), '-5');
    for (const id of SKIN_IDS) {
      await switchSkin(id);
      expect(propertyInput(path).value).toBe('-5');
      expect(propertyInput(path).getAttribute('aria-invalid')).toBe('true');
    }
    await switchSkin('synth');
    for (const width of [1440, 1199, 1440]) {
      vi.stubGlobal('innerWidth', width);
      await act(async () => { window.dispatchEvent(new Event('resize')); });
      expect(propertyInput(path).value).toBe('-5');
    }
    await pick('填充');
    expect(propertyInput(path)).toBeNull();
    await switchSkin('md3');
    expect(propertyInput(path).value).toBe('-5');
    expect(commands).toEqual([]);
    await typeInto(propertyInput(path), '72');
    await switchSkin('synth');
    await pick('文字');
    expect(propertyInput(path).value).toBe('48');
    expect(commands).toEqual([{ type: 'styles.patch', targets: [PROJECT_TARGET], changes: [{ property: path, value: 72 }] }]);
  });

  it('Agent 更改相同目标时保留输入并禁止失焦覆盖，确认后只提交一次', async () => {
    const style = structuredClone(STYLE);
    const { session, commands, switchSkin } = await mount(style);
    await switchSkin('md3');
    const field = () => propertyInput('typography.fontSizePx');
    await act(async () => {
      field().focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field(), '72');
      field().dispatchEvent(new Event('input', { bubbles: true }));
    });
    const refresh = (projectRevision: string) => act(async () => {
      session.state$.set({ ...session.state, summary: { ...session.state.summary, projectRevision } });
    });
    await refresh('1');
    expect(field().value).toBe('72');
    expect(field().getAttribute('aria-invalid')).not.toBe('true');
    style.typography.fontSizePx = 64;
    await refresh('2');
    expect(field().value).toBe('72');
    expect(field().getAttribute('aria-invalid')).toBe('true');
    await act(async () => field().blur());
    expect(commands).toEqual([]);
    await act(async () => {
      field().focus();
      field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      field().blur();
    });
    expect(commands).toEqual([{ type: 'styles.patch', targets: [PROJECT_TARGET], changes: [{ property: 'typography.fontSizePx', value: 72 }] }]);
  });

  it('目标变化、撤销和 Esc 清理待修正的输入，切回主题不会复活旧值', async () => {
    const { store, session, commands, switchSkin } = await mount();
    const path = 'typography.fontSizePx';
    await typeInto(propertyInput(path), '-5');
    await act(async () => store.setTargets([lineTarget(LINES[0]!)]));
    expect(propertyInput(path).value).toBe('48');
    await act(async () => store.setTargets([PROJECT_TARGET]));
    await switchSkin('md3');
    expect(propertyInput(path).value).toBe('48');
    await typeInto(propertyInput(path), '0');
    await act(async () => { await session.undo(); });
    expect(propertyInput(path).value).toBe('48');
    await typeInto(propertyInput(path), '-1');
    await act(async () => { propertyInput(path).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    await switchSkin('synth');
    expect(propertyInput(path).value).toBe('48');
    expect(commands).toEqual([{ type: 'history.undo' }]);
  });

  it('相同标签的描边宽度按属性和层隔离，切回联动布局仍保留错误原文', async () => {
    const style = structuredClone(STYLE);
    style.unsung.strokes = [DEFAULT_STROKE, { ...DEFAULT_STROKE, widthPx: 8 }];
    style.sung.strokes = { kind: 'set', value: [{ ...DEFAULT_STROKE, widthPx: 6 }] };
    const { switchSkin, commands } = await mount(style);
    const width = (side: string, i: number) => propertyInput(side + '.strokes', '[data-layer="' + i + '"] .stroke-layer-shape input');
    await pick('描边');
    await typeInto(width('unsung', 0), '-5');
    await switchSkin('md3');
    await switchSkin('synth');
    expect(width('unsung', 0).value).toBe('-5');
    expect(width('unsung', 1).value).toBe('8');
    expect(width('sung', 0).value).toBe('6');
    expect(commands).toEqual([]);
  });

  it('多选统一设置跨主题保留候选值及输入原文，取消后两者一并清除', async () => {
    const other = structuredClone(STYLE);
    other.typography.fontSizePx = 32;
    const { store, commands, switchSkin } = await mount(STYLE, [], other);
    await act(async () => store.setTargets(LINES.slice(0, 2).map(lineTarget)));
    const path = 'typography.fontSizePx';
    const click = (label: string) => act(async () =>
      [...host.querySelectorAll<HTMLButtonElement>('[data-property="' + path + '"] button')].find(b => b.textContent?.includes(label))!.click());
    await click('统一设置');
    await typeInto(propertyInput(path), '60');
    await switchSkin('md3');
    expect(propertyInput(path).value).toBe('60');
    await typeInto(propertyInput(path), '-4');
    await switchSkin('synth');
    expect(propertyInput(path).value).toBe('-4');
    await click('取消');
    await switchSkin('md3');
    await click('统一设置');
    expect(propertyInput(path).value).toBe('48');
    expect(commands).toEqual([]);
  });

  it('无来源的根字幕、堆叠内字幕均可选择模板，按单个节点编辑静态样式', async () => {
    const { store, commands, orchestration } = await mount();
    const caption = { ...createBlock('corner', 1080), id: 'corner' };
    const { placement, referenceRect } = caption;
    const model = buildOrchestration({
      ...emptySong(), projectSessionId: 's1', projectRevision: revision('0'), protocolVersion: '1', programs: [],
      nodes: [caption, { id: 'stack', placement, referenceRect,
        layout: { kind: 'Stack', safeArea: { left: 0, top: 0, right: 1, bottom: 1 }, maxWidthRatio: 1, slotIds: [] } },
      { ...createBlock('intro', 1080), parentId: 'stack', id: 'title' }],
    });
    await act(async () => orchestration.state$.set({ status: 'ready', branchId: 'main', model }));
    for (const nodeId of ['corner', 'title']) {
      await act(async () => get('[data-target-key="node:' + nodeId + '"]').click());
      expect(store.state.targets).toEqual([{ kind: 'node', nodeId, includeDescendants: false }]);
      expect(get('.template-actions .btn.filled[aria-haspopup="dialog"]').textContent).toContain('选择模板');
      expect(keys().map(key => key.textContent)).toEqual(['文字', '填充', '描边', '阴影', '辉光']);
      expect(quick()).not.toContain('scale');
      await pick('填充');
      expect(quick()).toEqual(['unsung.fill', 'opacity']);
      await pick('文字');
    }
    await enter('typography.fontSizePx', '60');
    expect(commands).toEqual([{ type: 'styles.patch', targets: [{ kind: 'node', nodeId: 'title' }],
      changes: [{ property: 'typography.fontSizePx', value: 60 }] }]);
  });

  it('七个按键互斥联动，切换不写入工程，位置保留在右栏，材质页也能返回基础样式', async () => {
    const style = structuredClone(STYLE);
    style.unsung.glow = DEFAULT_GLOW;
    style.unsung.shadow = DEFAULT_SHADOW;
    style.unsung.strokes = [DEFAULT_STROKE];
    style.wipe.highlight = DEFAULT_HIGHLIGHT;
    const { commands } = await mount(style);
    const inspector = get('.appearance-inspector');
    expect(get('.quick-toggle')).toBeNull();
    expect(get('.quick-groups[role="radiogroup"]').getAttribute('aria-label')).toBe('参数选择');
    expect(keys().map(key => key.textContent)).toEqual(['文字', '填充', '描边', '阴影', '辉光', '扫字', '注音']);
    expect(quick()).toEqual(['typography.fontFamilyName', 'typography.isBold', 'typography.isItalic',
      'typography.fontSizePx', 'scale', 'typography.fontWeight', 'typography.letterSpacingPx']);
    for (const path of ['horizontalAlignment', 'verticalCenterRatio']) expect(get('[data-property="' + path + '"]')).toBeTruthy();
    for (const group of linkedStyleGroups('project')) {
      const label = group.id === 'wipe' ? '扫字' : group.label;
      await pick(label);
      expect(keys().filter(key => key.getAttribute('aria-checked') === 'true').map(key => key.textContent)).toEqual([label]);
      expect(get('.appearance-inspector')).toBe(inspector);
      expect(host.querySelectorAll('.basic-group')).toHaveLength(1);
      expect(get('.basic-group').getAttribute('aria-label')).toBe(group.label);
      expect(quick().length).toBeGreaterThan(0);
      for (const node of host.querySelectorAll<HTMLElement>('[data-property], [data-quick]')) {
        expect(group.properties).toContain(node.dataset.property ?? node.dataset.quick);
      }
    }
    const material = [...host.querySelectorAll<HTMLElement>('[role=tab]')].find(t => t.textContent === '材质参数')!;
    await act(async () => material.click());
    expect(get('.linked-style')).toBeNull();
    expect(quick()).toEqual([]);
    expect(keys().every(key => key.getAttribute('aria-checked') === 'false')).toBe(true);
    await pick('填充');
    expect(get('.basic-group').getAttribute('aria-label')).toBe('填充');
    expect(commands).toEqual([]);
  });

  it('分类键的方向键和播放空格都不会改变歌词选区或冒泡到页面', async () => {
    const { store, commands } = await mount();
    const target = lineTarget(LINES[0]!);
    await act(async () => store.setTargets([target]));
    const received: string[] = [];
    const listener = (event: KeyboardEvent) => received.push(event.key);
    window.addEventListener('keydown', listener);
    try {
      await act(async () => {
        for (const key of ['ArrowUp', 'ArrowDown', ' ']) {
          keys()[0]!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
        }
      });
    } finally {
      window.removeEventListener('keydown', listener);
    }
    expect(received).toEqual([]);
    expect(store.state.targets).toEqual([target]);
    expect(commands).toEqual([]);
  });

  it('文字组可从弹层选字体、独立切换粗斜体并输入负字距', async () => {
    const saved = fonts.state;
    fonts.state$.set({ status: 'ready', families: ['Arial', 'Noto Sans CJK JP'] });
    cleanups.push(() => fonts.state$.set(saved));
    const { commands } = await mount();
    await act(async () => get('.quick-font .field.select').click());
    await act(async () => document.querySelector<HTMLInputElement>('.font-popover input')!.focus());
    await act(async () => document.querySelector<HTMLElement>('.font-popover [data-family="Arial"]')!.click());
    expect(document.querySelector('.font-popover')).toBeNull();
    await act(async () => get('[data-quick="typography.isBold"] button').click());
    await act(async () => get('[data-quick="typography.isItalic"] button').click());
    await enter('typography.letterSpacingPx', '-1.5');
    expect(commands).toEqual([
      { property: 'typography.fontFamilyName', value: 'Arial' },
      { property: 'typography.isBold', value: true },
      { property: 'typography.isItalic', value: true },
      { property: 'typography.letterSpacingPx', value: -1.5 },
    ].map(change => ({ type: 'styles.patch', targets: [PROJECT_TARGET], changes: [change] })));
  });

  it('样式缩放按百分数输入，文本单元文字组只显示字体与字号，切回恢复全部文字属性', async () => {
    const { store, commands } = await mount();
    expect(host.querySelector<HTMLInputElement>('[data-property="scale"] input')?.value).toBe('100');
    await enter('scale', '123.5');
    expect(commands).toEqual([{ type: 'styles.patch', targets: [PROJECT_TARGET], changes: [{ property: 'scale', value: 1.235 }] }]);
    await act(async () => store.setTargets([tokenTarget(LINES[0]!, 'l1-t0')]));
    expect(keys().map(key => key.textContent)).toContain('文字');
    expect(quick()).toEqual(['typography.fontFamilyName', 'typography.fontSizePx']);
    const saved = fonts.state;
    await act(async () => fonts.state$.set({ status: 'ready', families: ['Arial'] }));
    cleanups.push(() => fonts.state$.set(saved));
    await act(async () => get('.quick-font .field.select').click());
    await act(async () => document.querySelector<HTMLInputElement>('.font-popover input')!.focus());
    await act(async () => document.querySelector<HTMLElement>('.font-popover [data-family="Arial"]')!.click());
    await enter('typography.fontSizePx', '96');
    expect(commands.slice(1)).toEqual([
      { property: 'typography.fontFamilyName', value: 'Arial' },
      { property: 'typography.fontSizePx', value: 96 },
    ].map(change => ({ type: 'styles.patch', targets: [tokenTarget(LINES[0]!, 'l1-t0')], changes: [change] })));
    await act(async () => store.setTargets([lineTarget(LINES[0]!)]));
    expect(get('.basic-group').getAttribute('aria-label')).toBe('文字');
    expect(quick()).toContain('typography.letterSpacingPx');
  });

  it('仅编辑第一层描边宽度，保留其余层和材质', async () => {
    const style = structuredClone(STYLE);
    style.unsung.strokes = [DEFAULT_STROKE, { ...DEFAULT_STROKE, widthPx: 8 }];
    const { commands } = await mount(style);
    await pick('描边');
    expect(get('.quick-style .select-value').textContent).toBe('圆角');
    await enter('unsung.strokes', '2.25');
    expect(commands).toEqual([{ type: 'styles.patch', targets: [PROJECT_TARGET], changes: [{
      property: 'unsung.strokes', value: [{ ...DEFAULT_STROKE, widthPx: 2.25 }, style.unsung.strokes[1]],
    }] }]);
  });

  it('阴影的角度、扩张和各组纯色按各自的属性提交，不覆盖效果和已唱跟随设置', async () => {
    const style = structuredClone(STYLE);
    style.unsung.shadow = DEFAULT_SHADOW;
    style.unsung.glow = DEFAULT_GLOW;
    style.wipe.highlight = DEFAULT_HIGHLIGHT;
    const { commands } = await mount(style);
    await pick('阴影');
    expect(quick()).toEqual(['unsung.shadow.color', 'unsung.shadow.opacity', 'unsung.shadow.angleDegrees',
      'unsung.shadow.distancePx', 'unsung.shadow.blurRadiusPx', 'unsung.shadow.spreadPx']);
    await enter('unsung.shadow.angleDegrees', '315');
    await enter('unsung.shadow.spreadPx', '2.5');
    await enter('unsung.shadow.color', '#12345680', '.color-input input');
    await pick('辉光');
    await enter('unsung.glow.color', '#12345680', '.color-input input');
    await pick('扫字');
    await enter('wipe.highlight.color', '#12345680', '.color-input input');
    const color = { red: 18, green: 52, blue: 86, alpha: 128 };
    expect(commands).toEqual([
      { property: 'unsung.shadow.angleDegrees', value: 315 },
      { property: 'unsung.shadow.spreadPx', value: 2.5 },
      { property: 'unsung.shadow.color', value: color },
      { property: 'unsung.glow.color', value: color },
      { property: 'wipe.highlight.color', value: color },
    ].map(change => ({ type: 'styles.patch', targets: [PROJECT_TARGET], changes: [change] })));
  });

  it('阴影渐变、辉光与高亮颜色表达式不被快捷改色覆盖', async () => {
    const style = structuredClone(STYLE);
    style.unsung.shadow = { ...DEFAULT_SHADOW, gradient: gradientFrom(DEFAULT_SHADOW.color).gradient };
    style.unsung.glow = { ...DEFAULT_GLOW, colorExpression: 'performer.color' };
    style.wipe.highlight = { ...DEFAULT_HIGHLIGHT, colorExpression: 'performer.color' };
    const { commands } = await mount(style);
    for (const label of ['阴影', '辉光', '扫字']) {
      await pick(label);
      expect(get('.quick-style .color-input')).toBeNull();
      expect(get('.quick-style').textContent).toContain(label === '阴影' ? '渐变' : '表达式');
      expect(get('.quick-dial')).toBeTruthy();
    }
    expect(commands).toEqual([]);
  });

  it('重置本组只恢复组内已覆写项，关闭的辉光须显式开启', async () => {
    const { commands } = await mount(STYLE, [
      { property: 'scale', value: 1 }, { property: 'opacity', value: 1 },
    ]);
    await act(async () => get('.linked-style .basic-toolbar button.btn').click());
    expect(commands).toEqual([{ type: 'styles.restore', targets: [PROJECT_TARGET], properties: ['scale'] }]);
    await pick('辉光');
    expect(get('.quick-dial')).toBeNull();
    await act(async () => get('[data-quick="unsung.glow"] button').click());
    expect(commands[1]).toEqual({ type: 'styles.patch', targets: [PROJECT_TARGET], changes: [{ property: 'unsung.glow', value: DEFAULT_GLOW }] });
  });
});
