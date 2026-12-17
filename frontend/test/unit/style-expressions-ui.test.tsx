// @vitest-environment happy-dom

import { EditorView } from '@codemirror/view';
import { act, useState, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MakoClient } from '../../src/client';
import { AppearancePage } from '../../src/editor/appearance/AppearancePage';
import { BasicStyleTab } from '../../src/editor/appearance/BasicStyleTab';
import { expressionSwatches } from '../../src/editor/appearance/appearance-style';
import { ExpressionColorField, ExpressionFieldsProvider, ExpressionStopsField } from '../../src/editor/library/ExpressionFields';
import { ExpressionPreview, useExpressionPreview } from '../../src/editor/library/ExpressionPreview';
import StyleExpressionEditor from '../../src/editor/library/StyleExpressionEditor';
import { TemplateLibraryStore } from '../../src/editor/library/template-library-store';
import { TemplateThumbnails } from '../../src/editor/library/template-thumbnails';
import { lineTarget } from '../../src/editor/model/appearance-targets';
import { DEFAULT_EXPRESSION_SCENARIOS as scenarios } from '../../src/editor/model/style-expressions';
import { DEFAULT_GLOW, DEFAULT_HIGHLIGHT, DEFAULT_SHADOW, gradientFrom } from '../../src/editor/model/template-groups';
import { OrchestrationStore } from '../../src/editor/orchestration/orchestration-store';
import type { EditorSession } from '../../src/editor/session/editor-session';
import { useObservable } from '../../src/editor/ui/hooks';
import type { CanonicalStyle, PerformerDto, StyleColor, StyleExpressionEvaluateResponse, StyleGradient } from '../../src/protocol';
import { fakeSession, LINES, resolvedResponse, STYLE } from '../support/appearance';

const base = { red: 18, green: 52, blue: 86, alpha: 255 };
const accent = { red: 171, green: 205, blue: 239, alpha: 128 };
const stops = [{ offset: 0, color: base }, { offset: 1, color: accent }];
type Evaluate = MakoClient['styleExpressions']['evaluate'];

let mounted: { root: Root; container: HTMLDivElement } | undefined;
const cleanups: (() => void)[] = [];
afterEach(async () => {
  if (mounted) {
    const { root, container } = mounted;
    await act(async () => root.unmount());
    container.remove();
    mounted = undefined;
  }
  cleanups.splice(0).forEach(dispose => dispose());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function mount() {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  mounted = { root, container };
  return { container, render: (element: ReactElement) => act(async () => root.render(element)) };
}

function button(parent: ParentNode, name: string): HTMLButtonElement {
  const result = [...parent.querySelectorAll('button')].find(el => (el.getAttribute('aria-label') ?? el.textContent?.trim()) === name);
  expect(result, name).toBeDefined();
  return result!;
}

async function click(element: HTMLElement) {
  await act(async () => element.click());
}

async function choose(parent: ParentNode, current: string, next: string) {
  const trigger = [...parent.querySelectorAll('button')].find(el => el.querySelector('.select-value')?.textContent === current);
  expect(trigger, current).toBeDefined();
  await click(trigger!);
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(el => el.textContent?.trim() === next);
  expect(option, next).toBeDefined();
  await click(option!);
}

function editor(parent: ParentNode): EditorView {
  const content = parent.querySelector<HTMLElement>('[aria-label="样式表达式"]');
  expect(content).not.toBeNull();
  return EditorView.findFromDOM(content!)!;
}

async function edit(view: EditorView, source: string) {
  await act(async () => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: source } }));
}

async function tick(ms: number) {
  await act(async () => vi.advanceTimersByTimeAsync(ms));
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(accept => { resolve = accept; });
  return { promise, resolve };
}

function colorResponse(color: StyleColor): StyleExpressionEvaluateResponse {
  return { valid: true, usesPerformer: true, diagnostics: [], results: scenarios.map(() => ({
    valid: true, color, foldedToSolid: false, diagnostics: [],
  })) };
}

const stopsResponse: StyleExpressionEvaluateResponse = {
  valid: true, usesPerformer: true, diagnostics: [], results: scenarios.map(({ colors }) =>
    colors.length < 2
      ? { valid: true, color: base, foldedToSolid: true, diagnostics: [] }
      : { valid: true, stops, foldedToSolid: false, diagnostics: [] }),
};

function clientFor(evaluate: Evaluate): MakoClient {
  return { styleExpressions: { evaluate } } as MakoClient;
}

function painted(background: string) {
  const element = document.createElement('i');
  element.style.background = background;
  return element.style.background;
}

describe('B-5b 表达式控件', () => {
  it('单色在固定、演唱者与 fx 之间切换并提交对应的值', async () => {
    vi.useFakeTimers();
    const client = clientFor(vi.fn<Evaluate>().mockResolvedValue(colorResponse(accent)));
    const onColor = vi.fn();
    const onExpression = vi.fn();
    function Field() {
      const [color, setColor] = useState(base);
      const [expression, setExpression] = useState<string>();
      return <ExpressionFieldsProvider client={client}>
        <ExpressionColorField label="测试颜色" color={color} expression={expression} disabled={false}
          onColor={next => { onColor(next); setColor(next); setExpression(undefined); }}
          onExpression={next => { onExpression(next); setExpression(next); }} />
      </ExpressionFieldsProvider>;
    }
    const { container, render } = mount();
    await render(<Field />);

    await choose(container, '固定颜色', '跟随演唱者');
    expect(onExpression.mock.calls).toEqual([['performer.color ?? #123456FF']]);
    expect(onColor).not.toHaveBeenCalled();
    await choose(container, '跟随演唱者', '固定颜色');
    expect(onColor.mock.calls).toEqual([[base]]);

    const fx = button(container, '测试颜色表达式编辑器');
    await click(fx);
    expect(fx.getAttribute('aria-expanded')).toBe('true');
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    expect(document.querySelector('.ddesc')?.textContent).not.toContain('预览会按无标注、单人和合唱情境求值。');
    const view = editor(document.body);
    expect(view.state.doc.toString()).toBe('#123456');
    const custom = 'hueShift(#123456, 30)';
    await edit(view, custom);
    await tick(60);
    await click(button(document.body, '应用并关闭'));
    expect(onExpression.mock.calls).toEqual([['performer.color ?? #123456FF'], [custom]]);
    await choose(container, '表达式', '固定颜色');
    expect(onColor.mock.calls).toEqual([[base], [base]]);
    expect(fx.getAttribute('aria-expanded')).toBe('false');
  });

  it('手动、硬边、柔和与 fx 切换时保持色标和表达式互斥', async () => {
    vi.useFakeTimers();
    const client = clientFor(vi.fn<Evaluate>().mockResolvedValue(stopsResponse));
    const gradient: StyleGradient = { ...gradientFrom(base).gradient, stops };
    const onChange = vi.fn();
    function Field() {
      const [value, setValue] = useState(gradient);
      return <ExpressionFieldsProvider client={client}>
        <ExpressionStopsField gradient={value} disabled={false} onChange={next => { onChange(next); setValue(next); }}>
          <span>手动色标控件</span>
        </ExpressionStopsField>
      </ExpressionFieldsProvider>;
    }
    const { container, render } = mount();
    await render(<Field />);
    expect(container.textContent).toContain('手动色标控件');

    await choose(container, '手动色标', '演唱者硬边');
    expect(onChange).toHaveBeenLastCalledWith({ ...gradient, stops: [], stopsExpression: 'hardStops(performer.colors ?? [#123456FF])' });
    expect(container.textContent).not.toContain('手动色标控件');
    await choose(container, '演唱者硬边', '演唱者柔和');
    expect(onChange).toHaveBeenLastCalledWith({ ...gradient, stops: [], stopsExpression: 'softStops(performer.colors ?? [#123456FF])' });
    await tick(60);
    await choose(container, '演唱者柔和', '手动色标');
    expect(onChange).toHaveBeenLastCalledWith({ ...gradient, stops, stopsExpression: null });

    await click(button(container, '渐变色标表达式编辑器'));
    const view = editor(document.body);
    expect(view.state.doc.toString()).toBe('stops(0, #123456, 1, #abcdef80)');
    const custom = 'bandStops(performer.colors ?? [#123456], 0.2)';
    await edit(view, custom);
    await tick(60);
    await click(button(document.body, '应用并关闭'));
    expect(onChange).toHaveBeenLastCalledWith({ ...gradient, stops: [], stopsExpression: custom });
    await choose(container, '表达式', '手动色标');
    expect(onChange).toHaveBeenLastCalledWith({ ...gradient, stops, stopsExpression: null });
    expect(container.textContent).toContain('手动色标控件');
    expect(onChange).toHaveBeenCalledTimes(5);
  });

  it('预览防抖并丢弃忽略取消信号的乱序响应，展示四个情境', async () => {
    vi.useFakeTimers();
    const older = deferred<StyleExpressionEvaluateResponse>();
    const latest = deferred<StyleExpressionEvaluateResponse>();
    const evaluate = vi.fn<Evaluate>().mockReturnValueOnce(older.promise).mockReturnValueOnce(latest.promise);
    const client = clientFor(evaluate);
    function Preview({ source, result }: { source: string; result: 'color' | 'stops' }) {
      const state = useExpressionPreview(client, source, result, scenarios);
      return <ExpressionPreview scenarios={scenarios} response={state?.response} />;
    }
    const { container, render } = mount();
    await render(<Preview source="#000000" result="color" />);
    await tick(59);
    expect(evaluate).not.toHaveBeenCalled();
    await render(<Preview source="#123456" result="color" />);
    await tick(59);
    expect(evaluate).not.toHaveBeenCalled();
    await tick(1);
    expect(evaluate).toHaveBeenCalledTimes(1);
    const [request, signal] = evaluate.mock.calls[0]!;
    expect(request).toEqual({ source: '#123456', expectedResult: 'color', scenarios: scenarios.map(s => s.colors) });
    expect(signal?.aborted).toBe(false);

    await render(<Preview source="softStops(performer.colors ?? [#123456])" result="stops" />);
    expect(signal?.aborted).toBe(true);
    await tick(60);
    expect(evaluate).toHaveBeenCalledTimes(2);
    expect(evaluate.mock.calls[1]![0]).toEqual({
      source: 'softStops(performer.colors ?? [#123456])', expectedResult: 'stops', scenarios: scenarios.map(s => s.colors),
    });
    await act(async () => latest.resolve(stopsResponse));
    const preview = container.querySelector('[aria-label="演唱者情境预览"]')!;
    expect([...preview.querySelectorAll('small')].map(el => el.textContent)).toEqual(['无标注', '1人', '2人合唱', '3人合唱']);
    expect([...preview.querySelectorAll('[title]')].map(el => el.getAttribute('title'))).toEqual([
      '无标注 · 单色已折叠纯色', '1人 · 单色已折叠纯色', '2人合唱', '3人合唱',
    ]);
    const backgrounds = () => [...preview.querySelectorAll('i')].map(el => el.style.background);
    const solid = painted('#123456');
    const gradient = painted('linear-gradient(90deg, #123456 0%, #abcdef80 100%)');
    expect(solid).not.toBe('');
    expect(gradient).not.toBe('');
    expect(backgrounds()).toEqual([solid, solid, gradient, gradient]);
    await act(async () => older.resolve(colorResponse(accent)));
    expect(backgrounds()).toEqual([solid, solid, gradient, gradient]);
  });

  it('非法表达式显示诊断且阻止应用和失焦提交，修正后可应用', async () => {
    vi.useFakeTimers();
    const diagnostic = { code: 'UnknownFunction', message: '未知函数：bogus', offset: 0, length: 5 };
    const invalid: StyleExpressionEvaluateResponse = {
      valid: false, usesPerformer: false, diagnostics: [diagnostic], results: [],
    };
    const evaluate = vi.fn<Evaluate>(async ({ source }) => source.startsWith('bogus') ? invalid : colorResponse(base));
    const onCommit = vi.fn();
    const { container, render } = mount();
    await render(<><StyleExpressionEditor client={clientFor(evaluate)} value="#123456" expectedResult="color" onCommit={onCommit} />
      <button type="button">编辑器外</button></>);
    const view = editor(container);
    await edit(view, 'bogus(#123456)');
    await tick(60);
    const diagnosticSlot = container.querySelector('.expression-diagnostic');
    expect(diagnosticSlot?.textContent).toBe(diagnostic.message);
    expect(view.dom.querySelector('.cm-lintRange-error')?.textContent).toBe('bogus');
    expect(button(container, '应用').disabled).toBe(true);
    await click(button(container, '应用'));
    await act(async () => {
      view.focus();
      button(container, '编辑器外').focus();
    });
    expect(onCommit).not.toHaveBeenCalled();

    await edit(view, 'lighten(#123456, 0.1)');
    await tick(60);
    expect(container.querySelector('.expression-diagnostic')).toBe(diagnosticSlot);
    expect(diagnosticSlot?.textContent).toBe('');
    expect(button(container, '应用').disabled).toBe(false);
    await click(button(container, '应用'));
    expect(onCommit.mock.calls).toEqual([['lighten(#123456, 0.1)']]);
  });
});

function effectStyle(color: StyleColor, colorExpression?: string): CanonicalStyle {
  const paint = { color, ...(colorExpression ? { colorExpression } : {}) };
  return {
    ...STYLE,
    unsung: { ...STYLE.unsung, shadow: { ...DEFAULT_SHADOW, ...paint }, glow: { ...DEFAULT_GLOW, ...paint } },
    sung: { ...STYLE.sung },
    wipe: { ...STYLE.wipe, highlight: { ...DEFAULT_HIGHLIGHT, ...paint } },
  };
}

const performerSource = 'performer.color ?? #123456FF';
const gradientSource = 'softStops(performer.colors ?? [#123456FF])';
const line = lineTarget(LINES[0]!);

function fakeAppearance(effectivePerformers: PerformerDto[], initialExpression = false) {
  const hasExpressionAt = (revision: string) => initialExpression || revision === '1';
  function definitionAt(revision: string) {
    const style = effectStyle(base, hasExpressionAt(revision) ? performerSource : undefined);
    if (initialExpression) {
      style.unsung.fill = { kind: 'expression', expression: performerSource };
      style.sung.fill = { kind: 'gradient', gradient: { ...gradientFrom(base).gradient, stops: [], stopsExpression: gradientSource } };
    }
    return style;
  }
  const result = fakeSession({
    supports: feature => feature.endsWith('style.read'),
    projects: {
      style: async (projectSessionId, target, projectRevision) => {
        return { projectSessionId, target, projectRevision, staticHierarchy: STYLE,
          baseline: STYLE, local: [], hasPresetApplications: false, resolution: 'staticHierarchy', protocolVersion: '1' };
      },
      resolvedStyle: async (_, revision) => {
        const hasExpressions = hasExpressionAt(revision);
        const color = (hasExpressions ? effectivePerformers[0]?.color : undefined) ?? base;
        const style = effectStyle(color);
        if (initialExpression) {
          style.unsung.fill = { kind: 'solid', color };
          style.sung.fill = effectivePerformers.length === 2
            ? { kind: 'gradient', gradient: { ...gradientFrom(base).gradient,
              stops: effectivePerformers.map((p, index) => ({ offset: index, color: p.color })) } }
            : { kind: 'solid', color };
        }
        return { ...resolvedResponse(style, revision), definition: definitionAt(revision), hasExpressions, effectivePerformers };
      },
    },
  });
  cleanups.push(() => result.store.dispose());
  result.store.setTargets([line]);
  return result;
}

async function renderAppearancePage({ client, store, session }: Pick<ReturnType<typeof fakeSession>, 'client' | 'store' | 'session'>) {
  const editorSession = session as unknown as EditorSession;
  const orchestration = new OrchestrationStore(client, editorSession);
  const library = new TemplateLibraryStore(client);
  const thumbnails = new TemplateThumbnails(client);
  cleanups.push(() => orchestration.dispose());
  vi.spyOn(library, 'load').mockResolvedValue(undefined);
  const { container, render } = mount();
  await render(<AppearancePage session={editorSession} store={store} orchestration={orchestration} library={library}
    thumbnails={thumbnails} audio={null} returnTrial={null} onReturnTrialDone={vi.fn()}
    onUndo={vi.fn()} onRedo={vi.fn()} onSave={vi.fn()} onEditCopy={vi.fn()} />);
  return container;
}

describe('B-5b 外观页表达式', () => {
  it.each([
    ['阴影', 'unsung.shadow.color'],
    ['辉光', 'unsung.glow.color'],
    ['擦除与高亮', 'wipe.highlight.color'],
  ] as const)('%s 在表达式与固定色间切换时写入各自的属性', async (group, property) => {
    const { store, commands } = fakeAppearance([{ id: 'lead', name: '主唱', color: accent }]);
    const previewClient = clientFor(vi.fn<Evaluate>().mockResolvedValue(colorResponse(accent)));
    function Panel() {
      useObservable(store.state$);
      return <BasicStyleTab store={store} client={previewClient} onOpenMaterial={vi.fn()} />;
    }
    const { container, render } = mount();
    await render(<Panel />);
    await click(button(container, '高级样式'));
    const heading = [...container.querySelectorAll<HTMLButtonElement>('.basic-heading')]
      .find(el => el.querySelector('.basic-group-title')?.textContent === group)!;
    await click(heading);
    const field = heading.closest('section')!.querySelector('.expression-color')!;
    await choose(field, '固定颜色', '跟随演唱者');
    expect(commands).toEqual([{
      type: 'styles.patch', targets: [line], changes: [{ property: property + 'Expression', value: performerSource }],
    }]);
    await choose(heading.closest('section')!.querySelector('.expression-color')!, '跟随演唱者', '固定颜色');
    expect(commands[1]).toEqual({ type: 'styles.patch', targets: [line], changes: [{ property, value: base }] });
    expect(commands).toHaveLength(2);
  });

  it('上下文求值失败时展示原式和逐属性诊断，可修改一项并恢复另一项', async () => {
    vi.useFakeTimers();
    const bad = 'lighten(#112233, 1 / (4 - performer.count))';
    const fixed = 'performer.color ?? #112233';
    const expression = (source: string) => ({ kind: 'expression' as const, expression: source });
    const result = fakeSession({
      supports: feature => feature.endsWith('style.read'),
      projects: {
        style: async (projectSessionId, target, projectRevision) => ({
          projectSessionId, target, projectRevision, staticHierarchy: STYLE, baseline: STYLE,
          local: [{ property: 'unsung.fill', value: expression(projectRevision === '0' ? bad : fixed) },
            ...(projectRevision === '2' ? [] : [{ property: 'sung.fill' as const, value: expression(bad) }])],
          hasPresetApplications: false, resolution: 'staticHierarchy', protocolVersion: '1',
        }),
        resolvedStyle: async (_, revision) => ({
          ...resolvedResponse(STYLE, revision), hasExpressions: true,
          definition: { ...STYLE,
            unsung: { ...STYLE.unsung, fill: expression(revision === '0' ? bad : fixed) },
            sung: { ...STYLE.sung, fill: revision === '2' ? STYLE.sung.fill : expression(bad) } },
          evaluationDiagnostics: (revision === '0' ? ['unsung.fill', 'sung.fill'] : revision === '1' ? ['sung.fill'] : [])
            .map(propertyPath => ({ propertyPath, code: 'NonFiniteNumber', message: '数值运算产生了非有限结果。' })),
        }),
      },
    });
    Object.assign(result.client, clientFor(vi.fn<Evaluate>().mockResolvedValue(colorResponse(base))));
    cleanups.push(() => result.store.dispose());
    result.store.setTargets([line]);
    const container = await renderAppearancePage(result);
    const failures = () => [...container.querySelectorAll('[role="status"] li')].map(el => el.textContent);
    expect(result.store.state.styles?.status).toBe('ready');
    expect(failures()).toEqual(['unsung.fill', 'sung.fill'].map(path => path + ' · 数值运算产生了非有限结果。（NonFiniteNumber）'));
    await click(button(container, '未唱填充表达式编辑器'));
    const view = editor(document.body);
    expect(view.state.doc.toString()).toBe(bad);
    await edit(view, fixed);
    await tick(60);
    await click(button(document.body, '应用并关闭'));
    expect(result.commands[0]).toEqual({ type: 'styles.patch', targets: [line],
      changes: [{ property: 'unsung.fill', value: expression(fixed) }] });
    expect(failures()).toHaveLength(1);
    await click(button(container, '恢复继承：已唱填充'));
    expect(result.commands[1]).toEqual({ type: 'styles.restore', targets: [line], properties: ['sung.fill'] });
    expect(failures()).toEqual([]);
  });

  it.each([true, false])('摘要显示解析后的色块与有效演唱者（有标注 %s）', async annotated => {
    const name = '<b>合唱</b>';
    const { client, store, session } = fakeAppearance(annotated ? [
      { id: 'lead', name, color: accent }, { id: 'harmony', name: '和声', color: base },
    ] : [], true);
    const container = await renderAppearancePage({ client, store, session });
    const effective = container.querySelector('[aria-label="有效演唱者"]')!;
    expect([...effective.children].map(el => el.textContent)).toEqual(annotated ? [name, '和声', 'fx'] : ['无标注', 'fx']);
    expect(effective.querySelector('b')).toBeNull();
    expect(effective.querySelector('i')?.style.background).toBe(annotated ? painted('#abcdef80') : undefined);

    await click(button(container, '高级样式'));
    const swatches = [...container.querySelectorAll<HTMLElement>('.basic-expression-swatch')].filter(el => el.textContent?.includes('跟随演唱者'));
    expect(swatches.map(el => el.textContent?.trim())).toEqual([
      '未唱 跟随演唱者', '已唱 跟随演唱者 · 柔和',
      '未唱 跟随演唱者', '已唱 跟随演唱者', '未唱 跟随演唱者', '已唱 跟随演唱者', '高亮 跟随演唱者',
    ]);
    const solid = annotated ? 'rgb(171 205 239 / 0.502)' : 'rgb(18 52 86 / 1)';
    const gradient = 'linear-gradient(90deg, rgb(171 205 239 / 0.502) 0%, rgb(18 52 86 / 1) 100%)';
    expect(swatches.map(el => el.title)).toEqual([
      '未唱 · ' + (annotated ? '#abcdef80' : '#123456'),
      '已唱 · ' + (annotated ? '线性渐变 0° · 2 个色标' : '#123456'),
      ...['未唱', '已唱', '未唱', '已唱', '高亮'].map(label => label + ' · ' + (annotated ? '#abcdef80' : '#123456')),
    ]);
    const { resolved } = store.state.styles!;
    const backgrounds = ['fill', 'shadow', 'glow', 'wipe'].flatMap(group =>
      expressionSwatches(group, resolved!).map(swatch => swatch.background));
    expect(backgrounds).toEqual([solid, annotated ? gradient : solid, solid, solid, solid, solid, solid]);
  });
});
