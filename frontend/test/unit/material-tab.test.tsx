// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MaterialTab } from '../../src/editor/library/MaterialTab';
import type { TemplateLibraryStore } from '../../src/editor/library/template-library-store';
import type { DefinitionIssue } from '../../src/editor/model/full-template';
import type { FullTemplateDefinition, FullTemplateMaterial, StyleStroke, TemplateMaterialSlot } from '../../src/protocol';
import { STYLE } from '../support/appearance';

const black: FullTemplateMaterial = { kind: 'solid', color: { red: 0, green: 0, blue: 0, alpha: 255 } };
const strokeLayer = (widthPx: number): StyleStroke<FullTemplateMaterial> => ({ material: black, widthPx, join: 'round' });

function makeDefinition(
  unsungStrokes: StyleStroke<FullTemplateMaterial>[],
  sungStrokes: FullTemplateDefinition['style']['sung']['strokes'],
): FullTemplateDefinition {
  return {
    name: '多层描边测试',
    kind: 'line',
    properties: ['unsung.fill', 'sung.fill', 'unsung.strokes', 'sung.strokes'],
    style: {
      ...STYLE,
      unsung: { ...STYLE.unsung, strokes: unsungStrokes },
      sung: { ...STYLE.sung, strokes: sungStrokes },
    },
    effectRecipes: [],
    packages: [],
  };
}

const fakeStore = {
  state: { selection: null },
  edit: vi.fn(),
  useComponentMaterial: vi.fn(),
  inspectPackageFile: vi.fn(),
} as unknown as TemplateLibraryStore;

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  vi.unstubAllGlobals();
});

async function renderMaterialTab(options: {
  definition: FullTemplateDefinition;
  slot: TemplateMaterialSlot;
  issues?: readonly DefinitionIssue[];
  onSlot?: (slot: TemplateMaterialSlot) => void;
}) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  const onSlot = options.onSlot ?? vi.fn();
  cleanups.push(() => {
    act(() => root.unmount());
    container.remove();
  });
  await act(async () => {
    root.render(
      <MaterialTab
        store={fakeStore}
        definition={options.definition}
        draft={undefined}
        catalog={new Map()}
        issues={options.issues ?? []}
        slot={options.slot}
        onSlot={onSlot}
        onOpenAppearance={vi.fn()}
        disabled={false}
        components={undefined}
      />,
    );
  });
  return { container, onSlot };
}

const buttonTexts = (container: Element, selector: string) => [...container.querySelectorAll(`${selector} button`)].map((b) => b.textContent?.trim());

describe('MaterialTab 部位选择器', () => {
  it('没有描边时只显示填充部位，不展开描边按钮或层级选择器', async () => {
    const { container } = await renderMaterialTab({
      definition: makeDefinition([], { kind: 'set', value: [] }),
      slot: 'unsungFill',
    });
    expect(buttonTexts(container, '.slot-buttons')).toEqual(['未唱填充', '已唱填充']);
    expect(container.querySelector('.slot-layers')).toBeNull();
  });

  it('单层描边时主按钮保持 4 项且不展开冗余层级选择器', async () => {
    const { container } = await renderMaterialTab({
      definition: makeDefinition([strokeLayer(2)], { kind: 'follow' }),
      slot: 'stroke',
    });
    expect(buttonTexts(container, '.slot-buttons')).toEqual(['未唱填充', '已唱填充', '未唱描边', '已唱描边']);
    expect(container.querySelector('.slot-layers')).toBeNull();
  });

  it('已唱描边独立关闭时按需隐藏已唱描边按钮', async () => {
    const { container } = await renderMaterialTab({
      definition: makeDefinition([strokeLayer(2), strokeLayer(4)], { kind: 'set', value: [] }),
      slot: 'stroke2',
    });
    expect(buttonTexts(container, '.slot-buttons')).toEqual(['未唱填充', '已唱填充', '未唱描边']);
    expect(buttonTexts(container, '.slot-layer-buttons')).toEqual(['第 1 层', '第 2 层']);
  });

  it('多层描边仅在选中描边时按需展开层级选择器，且主栏不塞入所有层级', async () => {
    const def = makeDefinition([strokeLayer(2), strokeLayer(4), strokeLayer(6)], { kind: 'follow' });
    const fillView = await renderMaterialTab({ definition: def, slot: 'unsungFill' });
    expect(buttonTexts(fillView.container, '.slot-buttons')).toEqual(['未唱填充', '已唱填充', '未唱描边', '已唱描边']);
    expect(fillView.container.querySelector('.slot-layers')).toBeNull();

    const sungView = await renderMaterialTab({ definition: def, slot: 'sungStroke2' });
    expect(buttonTexts(sungView.container, '.slot-buttons')).toEqual(['未唱填充', '已唱填充', '未唱描边', '已唱描边']);
    expect(buttonTexts(sungView.container, '.slot-layer-buttons')).toEqual(['第 1 层', '第 2 层', '第 3 层']);
    expect(sungView.container.querySelector('.slot-layers-hint')?.textContent).toContain('共 3 层，由内到外 · 跟随未唱');
  });

  it('在未唱描边与已唱描边间切换时保留层级（超出则回落），从填充切入则选第 1 层', async () => {
    const onSlot = vi.fn();
    const uneven = makeDefinition([strokeLayer(2), strokeLayer(4), strokeLayer(6)], { kind: 'set', value: [strokeLayer(2)] });
    const fromStroke3 = await renderMaterialTab({ definition: uneven, slot: 'stroke3', onSlot });
    const sungBtn = [...fromStroke3.container.querySelectorAll<HTMLButtonElement>('.slot-buttons button')].find((b) => b.textContent?.trim() === '已唱描边')!;
    await act(async () => {
      sungBtn.click();
    });
    expect(onSlot).toHaveBeenLastCalledWith('sungStroke');

    const even = makeDefinition([strokeLayer(2), strokeLayer(4)], { kind: 'set', value: [strokeLayer(2), strokeLayer(4)] });
    const fromStroke2 = await renderMaterialTab({ definition: even, slot: 'stroke2', onSlot });
    const sungBtn2 = [...fromStroke2.container.querySelectorAll<HTMLButtonElement>('.slot-buttons button')].find((b) => b.textContent?.trim() === '已唱描边')!;
    await act(async () => {
      sungBtn2.click();
    });
    expect(onSlot).toHaveBeenLastCalledWith('sungStroke2');

    const fromFill = await renderMaterialTab({ definition: even, slot: 'unsungFill', onSlot });
    const unsungStrokeBtn = [...fromFill.container.querySelectorAll<HTMLButtonElement>('.slot-buttons button')].find((b) => b.textContent?.trim() === '未唱描边')!;
    await act(async () => {
      unsungStrokeBtn.click();
    });
    expect(onSlot).toHaveBeenLastCalledWith('stroke');
  });

  it('点击层级按钮会切换到对应描边槽位', async () => {
    const onSlot = vi.fn();
    const def = makeDefinition([strokeLayer(2), strokeLayer(4), strokeLayer(6)], { kind: 'follow' });
    const { container } = await renderMaterialTab({ definition: def, slot: 'stroke', onSlot });
    const layer3 = [...container.querySelectorAll<HTMLButtonElement>('.slot-layer-buttons button')].find((b) => b.textContent?.trim() === '第 3 层')!;
    await act(async () => {
      layer3.click();
    });
    expect(onSlot).toHaveBeenCalledWith('stroke3');
  });

  it('任意描边层有校验问题时，主栏与层级按钮都会标出错误图标', async () => {
    const def = makeDefinition([strokeLayer(2), strokeLayer(4), strokeLayer(6)], { kind: 'follow' });
    const issues: DefinitionIssue[] = [{ where: { kind: 'slot', slot: 'stroke3' }, message: '参数非法' }];
    const { container } = await renderMaterialTab({ definition: def, slot: 'stroke', issues });
    const unsungStrokeBtn = [...container.querySelectorAll('.slot-buttons button')].find((b) => b.textContent?.trim() === '未唱描边')!;
    const layer3Btn = [...container.querySelectorAll('.slot-layer-buttons button')].find((b) => b.textContent?.trim() === '第 3 层')!;
    const layer2Btn = [...container.querySelectorAll('.slot-layer-buttons button')].find((b) => b.textContent?.trim() === '第 2 层')!;
    expect(unsungStrokeBtn.querySelector('.ic')).not.toBeNull();
    expect(layer3Btn.querySelector('.ic')).not.toBeNull();
    expect(layer2Btn.querySelector('.ic')).toBeNull();
  });
});
