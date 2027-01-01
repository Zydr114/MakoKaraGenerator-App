// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import type { MakoClient } from '../../src/client';
import type { TemplateSummary } from '../../src/protocol';
import { TemplateWorkshop } from '../../src/editor/library/template-workshop';
import { SampleView, TemplateThumb } from '../../src/editor/library/TemplateThumb';
import { TemplateThumbnails } from '../../src/editor/library/template-thumbnails';

it('列表只观察有布局尺寸的缩略图本体，进入可见范围才触发试样，移出后取消排队', () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const observe = vi.fn(), disconnect = vi.fn();
  let visible!: (hit: boolean) => void;
  vi.stubGlobal('IntersectionObserver', class {
    observe = observe;
    disconnect = disconnect;
    constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
      visible = hit => callback([{ isIntersecting: hit }]);
    }
  });
  const thumbnails = new TemplateThumbnails({} as MakoClient);
  const request = vi.spyOn(thumbnails, 'request').mockImplementation(() => {});
  const cancel = vi.spyOn(thumbnails, 'cancelQueued');
  const host = document.createElement('div');
  const root = createRoot(host);
  const summary: TemplateSummary = { name: '测试', templateId: 'saved', templateRevision: '5',
    kind: 'line', properties: ['sung.fill'], hasEffectRecipes: false, hasPackageMaterials: false, hasPackages: false };
  try {
    act(() => root.render(<TemplateThumb thumbnails={thumbnails} libraryId="personal" libraryRevision="7" summary={summary} />));
    const box = host.querySelector('.template-thumb');
    expect(box).toBeTruthy();
    expect(observe).toHaveBeenCalledWith(box);
    expect(request).not.toHaveBeenCalled();
    act(() => visible(true));
    expect(request).toHaveBeenCalledWith('personal', '7', summary);
    cancel.mockClear();
    act(() => visible(false));
    expect(cancel).toHaveBeenCalledWith('personal|saved|5');
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
  expect(disconnect).toHaveBeenCalled();
});

it('试样错误、详情和重试保留在静态或连续画面之外', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const workshop = new TemplateWorkshop({} as MakoClient);
  const retry = vi.spyOn(workshop, 'retryStream');
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const code = 'GraphOutputBudgetExceeded';
  try {
    workshop.state$.set({ ...workshop.state, frame: { status: 'error', message: '静帧预算超限',
      lastGood: { frame: new Blob(), sha256: 'prev', timeUs: 10 } } });
    await act(async () => root.render(<SampleView workshop={workshop} />));
    expect(host.querySelector('.sample-stage img[data-stale]')).toBeTruthy();
    expect(host.querySelector('.sample-stage .preview-overlay')).toBeNull();
    expect(host.querySelector('.sample-stage + .preview-error')?.textContent).toContain('静帧预算超限');
    await act(async () => workshop.state$.set({ ...workshop.state, streamMode: true,
      stream: { status: 'loading', frameTimeUs: 10, retryable: true } }));
    expect(host.querySelector('.preview-notice [role=status]')?.textContent).toContain('已自动重试一次');
    expect(host.querySelector('.preview-retry')).toBeTruthy();
    await act(async () => workshop.state$.set({ ...workshop.state,
      stream: { status: 'error', error: '预览已隔离', retryable: false } }));
    expect(host.querySelector('.preview-notice [role=alert]')?.textContent).toContain('预览已隔离');
    expect(host.querySelector('.preview-retry')).toBeNull();
    await act(async () => workshop.state$.set({ ...workshop.state, streamMode: true,
      stream: { status: 'error', error: code, diagnostics: { total: 1, errorCount: 1, warningCount: 0, truncated: false,
        items: [{ severity: 'error', code, stage: 'Evaluate', message: '写入 256 + 1 / 256' }] } } }));
    expect(host.querySelector('.sample-stage canvas')).toBeTruthy();
    expect(host.querySelector('.sample-stage .preview-overlay')).toBeNull();
    await act(async () => host.querySelector<HTMLElement>('.preview-retry')!.click());
    expect(retry).toHaveBeenCalledOnce();
    await act(async () => host.querySelector<HTMLElement>('[aria-label="查看预览详情"]')!.click());
    expect(document.querySelector('[role=dialog]')?.textContent).toContain('写入 256 + 1 / 256');
  } finally {
    await act(async () => root.unmount());
    workshop.dispose();
    host.remove();
    vi.unstubAllGlobals();
  }
});
