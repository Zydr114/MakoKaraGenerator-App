// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppearanceParameterFields } from '../../src/editor/appearance/AppearanceParameterFields';
import { BasicStyleTab } from '../../src/editor/appearance/BasicStyleTab';
import { QuickStylePanel } from '../../src/editor/appearance/QuickStylePanel';
import { QuickDial } from '../../src/editor/appearance/QuickDial';
import { lineTarget, tokenTarget } from '../../src/editor/model/appearance-targets';
import { ParameterFields } from '../../src/editor/library/ParameterFields';
import { SkinContext } from '../../src/editor/theme/SkinProvider';
import { skinLayout } from '../../src/editor/theme/skin';
import type { InspectorLayout } from '../../src/editor/theme/layout';
import type { EffectPackageSchema } from '../../src/protocol';
import { fakeSession, LINES, resolvedResponse, STYLE } from '../support/appearance';

const pkg: EffectPackageSchema = {
  structureValid: true, files: [],
  exports: [{ id: 'fill', name: '填充', kind: 'material', bindingKinds: [], parameterIds: ['size'], declaration: {} }],
  parameters: [{ id: 'size', label: '大小', type: 'integer', defaultValueJson: '2', options: [] }],
};
const custom: InspectorLayout = {
  commonGroupOrder: ['position', 'text', 'position'],
  parameterRows: { appearance: 'inline', library: 'stacked' },
};

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

async function render(content: ReactNode, inspector: InspectorLayout = {}) {
  await act(async () => root.render(<SkinContext value={{ id: 'md3', layout: { inspector } }}>{content}</SkinContext>));
}

async function type(input: HTMLInputElement, text: string) {
  await act(async () => {
    input.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

describe('主题检查器排布', () => {
  it('旋钮读数支持精确输入，回车和失焦不重复提交，Esc 与非法草稿不写入', async () => {
    const onCommit = vi.fn();
    const dial = (value: number, disabled = false) => <QuickDial label="字号" value={value} suffix="px"
      travel={[1, 144]} greaterThan={0} onCommit={onCommit} disabled={disabled} />;
    await render(dial(72));
    const input = container.querySelector<HTMLInputElement>('.quick-dial input')!;
    const key = async (key: string) => act(async () => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    });
    expect(input.closest('[role=slider]')).toBeNull();
    expect(input.value).toBe('72');
    await type(input, '0');
    await key('Enter');
    expect(input.getAttribute('aria-invalid')).toBe('true');
    await key('Escape');
    expect(input.value).toBe('72');
    await type(input, '175.25');
    expect(onCommit).not.toHaveBeenCalled();
    await key('Enter');
    await act(async () => input.blur());
    expect(onCommit.mock.calls).toEqual([[175.25]]);
    await render(dial(175.25));
    expect(container.querySelector('[role=slider]')?.getAttribute('aria-valuemax')).toBe('175.25');
    await type(input, '64');
    await act(async () => input.blur());
    expect(onCommit.mock.calls).toEqual([[175.25], [64]]);
    await render(dial(64, true));
    expect(input.disabled).toBe(true);
  });

  it('常规滑块允许从越界草稿调回，机架保留越界和高精度输入原文', async () => {
    const schema = { ...pkg, parameters: [{ ...pkg.parameters[0]!, type: 'number' as const, minimumJson: '0', maximumJson: '1' }] };
    const onChange = vi.fn();
    for (const raw of ['2', '0.12345']) {
      const content = <ParameterFields pkg={schema} exportId="fill" parametersJson={`{"size":${raw}}`} issues={[]} disabled={false} onChange={onChange} />;
      await render(content);
      expect(container.querySelector('.slider-field')).toBeTruthy();
      const input = container.querySelector<HTMLInputElement>('.param-number input')!;
      expect(input.value).toBe(raw);
      await render(content, { parameterControls: 'rack' });
      expect(container.querySelector('.slider-field')).toBeNull();
      expect(container.querySelector('.param-number input')).toBe(input);
      expect(input.value).toBe(raw);
    }
    expect(onChange).not.toHaveBeenCalled();
  });

  it('参数机架按类型显示旋钮、推子和原文输入，时长以微秒提交，切换布局不丢草稿', async () => {
    const parameters: EffectPackageSchema['parameters'] = [
      { id: 'count', label: '数量', type: 'integer', defaultValueJson: '2', minimumJson: '1', maximumJson: '8', options: [] },
      { id: 'delay', label: '延迟', type: 'duration', defaultValueJson: '1200', minimumJson: '0', maximumJson: '5000', options: [] },
      { id: 'gain', label: '强度', type: 'number', defaultValueJson: '0.5', minimumJson: '0', maximumJson: '1', options: [] },
      { id: 'offset', label: '偏移', type: 'integer', defaultValueJson: '0', minimumJson: '0', options: [] },
      { id: 'seed', label: '种子', type: 'integer', defaultValueJson: '9007199254740993', minimumJson: '0',
        maximumJson: '9223372036854775807', options: [] },
      { id: 'decimal', label: '精确值', type: 'number', defaultValueJson: '0.10000000000000001', minimumJson: '0', maximumJson: '1', options: [] },
    ];
    const schema = { ...pkg, parameters, exports: [{ ...pkg.exports[0]!, parameterIds: parameters.map(p => p.id) }] };
    const onChange = vi.fn();
    const content = <ParameterFields pkg={schema} exportId="fill" parametersJson="{}" issues={[]} disabled={false} onChange={onChange} />;
    const field = (id: string) => container.querySelector<HTMLInputElement>(`[data-param="${id}"] .param-number input`)!;
    const rack = { parameterControls: 'rack' } as const;
    await render(content, rack);
    expect(container.querySelectorAll('.param-dial [role=slider]')).toHaveLength(2);
    expect(container.querySelectorAll('.slider-field')).toHaveLength(1);
    expect(container.querySelector('[data-param="gain"] .slider-field')).toBeTruthy();
    expect(field('seed').value).toBe('9007199254740993');
    expect(field('decimal').value).toBe('0.10000000000000001');
    expect(field('delay').value).toBe('1.2');
    const dial = container.querySelector('[data-param="delay"] .dial-field')!;
    expect(dial.getAttribute('aria-valuetext')).toBe('1.2 ms');
    await act(async () => { dial.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true })); });
    expect(onChange).toHaveBeenCalledExactlyOnceWith('{"delay":1201}');
    for (const id of ['delay', 'count']) {
      const input = field(id);
      await type(input, '-');
      await render(content);
      expect(container.querySelector('.dial-field')).toBeNull();
      await render(content, rack);
      expect(field(id)).toBe(input);
      expect(document.activeElement).toBe(input);
      expect(input.value).toBe('-');
    }
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('快捷面板复用样式命令，保护混合值、复杂填充和文本单元的编辑范围', async () => {
    const { store, commands } = fakeSession({ supports: f => f.endsWith('style.read'), projects: {
      resolvedStyle: async (_, rev, query) => {
        const response = resolvedResponse(structuredClone(STYLE), rev);
        if ('lineId' in query && query.lineId === 'l2') response.definition.opacity = 0.5;
        response.definition.sung.fill = { kind: 'expression', expression: 'test' };
        return response;
      },
      style: async (projectSessionId, target, projectRevision) => ({
        projectSessionId, target, projectRevision, baseline: STYLE, staticHierarchy: STYLE, local: [],
        resolution: 'staticHierarchy', hasPresetApplications: false, protocolVersion: '1',
      }),
    } });
    const show = async () => {
      await vi.waitFor(() => expect(store.state.styles?.status).toBe('ready'));
      await render(<QuickStylePanel store={store} />);
    };
    try {
      await show();
      expect(container.querySelectorAll('[data-quick]')).toHaveLength(7);
      expect(container.querySelector('[data-quick="sung.fill"] input')).toBeNull();
      expect(container.querySelector('[data-quick="sung.fill"]')?.textContent).toContain('表达式');
      expect(container.querySelector('[data-quick="unsung.fill"] input')).toBeTruthy();
      store.setTargets(LINES.slice(0, 2).map(lineTarget));
      await show();
      expect(container.querySelector('[data-quick="opacity"]')?.textContent).toContain('混合值');
      expect(container.querySelector('[data-quick="opacity"] [role=slider]')).toBeNull();
      const token = tokenTarget(LINES[0]!, 'l1-t0');
      store.setTargets([token]);
      await show();
      expect([...container.querySelectorAll<HTMLElement>('[data-quick]')].map(item => item.dataset.quick))
        .toEqual(['typography.fontFamilyName', 'typography.fontSizePx', 'sung.fill', 'unsung.fill', 'opacity']);
      const dial = container.querySelector('[role=slider]')!;
      expect(dial.getAttribute('aria-label')).toBe('透明度');
      await act(async () => { dial.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })); });
      expect(commands).toEqual([{ type: 'styles.patch', targets: [token], changes: [{ property: 'opacity', value: 0.99 }] }]);
    } finally {
      store.dispose();
    }
  });

  it('按声明调整常用分组，缺省项保持原顺序，重复项、展开状态和编辑草稿互不干扰', async () => {
    const { store, commands } = fakeSession({ supports: f => f.endsWith('style.read'), projects: {
      resolvedStyle: async (_, rev) => resolvedResponse(STYLE, rev),
      style: async (projectSessionId, target, projectRevision) => ({
        projectSessionId, target, projectRevision, staticHierarchy: STYLE, baseline: STYLE, local: [],
        hasPresetApplications: false, resolution: 'staticHierarchy', protocolVersion: '1',
      }),
    } });
    try {
      await vi.waitFor(() => expect(store.state.styles?.status).toBe('ready'));
      const content = <BasicStyleTab store={store} onOpenMaterial={() => {}} />;
      const titles = () => [...container.querySelectorAll('.basic-group-title')].map(node => node.textContent);
      const field = () => container.querySelector<HTMLInputElement>('[data-property="typography.fontSizePx"] input')!;
      await render(content);
      expect(titles()).toEqual(['填充', '文字', '描边', '注音', '位置与整体']);
      const input = field();
      expect(input.hasAttribute('data-scrub')).toBe(false);
      await render(content, skinLayout('adobe').inspector);
      expect(input.hasAttribute('data-scrub')).toBe(true);
      await type(input, '-');
      await render(content, custom);
      expect(titles()).toEqual(['位置与整体', '文字', '填充', '描边', '注音']);
      expect(field()).toBe(input);
      expect(input.value).toBe('-');
      await render(content, skinLayout('adobe').inspector);
      expect(titles()).toEqual(['文字', '位置与整体', '填充', '描边', '注音']);
      expect(container.querySelector('[data-groups="table"] .basic-property')).toBeTruthy();
      expect(container.querySelector('.paired-switches')).toBeNull();
      expect(input.hasAttribute('data-scrub')).toBe(false);
      await render(content, { groupStyle: 'cards' });
      expect(container.querySelectorAll('[data-groups="cards"] .group-symbol')).toHaveLength(5);
      expect(field()).toBe(input);
      expect(input.value).toBe('-');
      expect(container.querySelector('.basic-category-toggle')?.getAttribute('aria-expanded')).toBe('false');
      expect(commands).toEqual([]);
    } finally {
      store.dispose();
    }
  });

  it('外观和样式库的参数排布可分别切换，原文、焦点与校验保留，提交只发生一次', async () => {
    const props = { pkg, exportId: 'fill', parametersJson: '{}', disabled: false };
    const onCommit = vi.fn(async () => true);
    const onChange = vi.fn();
    const content = <>
      <AppearanceParameterFields {...props} onCommit={onCommit} />
      <ParameterFields {...props} issues={[]} onChange={onChange} />
    </>;
    const rows = () => [...container.querySelectorAll<HTMLElement>('.param-fields')].map(el => el.dataset.rows);
    const field = () => container.querySelector<HTMLInputElement>('[data-param="size"] input')!;
    const label = () => getComputedStyle(container.querySelector('.prm-lbl')!);
    const css = document.head.appendChild(document.createElement('style'));
    css.textContent = readFileSync('src/editor/theme/layout/parameters.css', 'utf8');
    try {
      await render(content);
      expect(rows()).toEqual(['stacked', 'inline']);
      expect(label().whiteSpace).toBe('normal');
      const input = field();
      await render(content, skinLayout('adobe').inspector);
      expect(rows()).toEqual(['inline', 'inline']);
      expect(container.querySelectorAll('input[data-scrub]')).toHaveLength(2);
      await type(input, '3.5');
      await render(content, custom);
      expect(rows()).toEqual(['inline', 'stacked']);
      expect(label().whiteSpace).toBe('nowrap');
      expect(field()).toBe(input);
      expect(document.activeElement).toBe(input);
      expect(input.value).toBe('3.5');
      expect(container.textContent).toContain('请输入整数');
      expect(onCommit).not.toHaveBeenCalled();
      await type(input, '9007199254740993');
      await render(content, { parameterRows: { library: 'stacked' } });
      expect(rows()).toEqual(['stacked', 'stacked']);
      await act(async () => {
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        input.blur();
      });
      expect(onCommit).toHaveBeenCalledExactlyOnceWith('{"size":9007199254740993}', { id: 'size', raw: '9007199254740993' });
      expect(onChange).not.toHaveBeenCalled();
    } finally {
      css.remove();
    }
  });
});
