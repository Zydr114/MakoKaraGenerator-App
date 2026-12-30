// @vitest-environment happy-dom
import { act, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ObservableValue } from '../../src/client';
import { revision, type RenderBackendsResponse } from '../../src/protocol';
import { client, renderDevice } from '../../src/editor/connection';
import { SceneCanvas } from '../../src/editor/orchestration/SceneCanvas';

vi.mock('../../src/editor/preview/PreviewPanel', () => ({ PreviewPanel: () => null, previewTimeUs: () => 37_033_000 }));

const backends = (gpu: boolean): RenderBackendsResponse => ({
  defaultBackend: 'cpu',
  backends: [
    { renderBackend: 'cpu', api: 'raster', available: true },
    { renderBackend: 'gpu', api: 'vulkan', available: gpu },
  ],
});

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  renderDevice.setPreference('default');
  renderDevice.state$.set({ preference: 'default', checking: false });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function mount(streams = true) {
  const measure = vi.spyOn(client.projects, 'measureScene').mockImplementation((_id, _request, signal) =>
    new Promise((_, reject) => signal?.addEventListener('abort', () => reject(signal.reason), { once: true })));
  const props = {
    session: {
      projectSessionId: 'p1', latestRevision: revision('1'),
      state$: new ObservableValue({ settings: { canvasWidth: 1920, canvasHeight: 1080 } }),
      supports: (feature: string) => feature !== 'preview.gpu-streams' || streams,
    },
    audio: null, view: {}, properties: {},
  } as unknown as ComponentProps<typeof SceneCanvas>;
  await act(async () => root.render(<SceneCanvas {...props} />));
  return measure;
}

const settle = () => act(async () => vi.advanceTimersByTimeAsync(400));

it('桌面连续预览自动选择 Vulkan 时，时间几何和布局图都跟随 GPU，显式切换设备会重测', async () => {
  vi.stubGlobal('makoDesktopPreview', {});
  renderDevice.state$.set({ preference: 'default', checking: false, backends: backends(true) });
  const measure = await mount();
  await settle();
  expect(measure.mock.calls[0]?.[1]).toMatchObject({ mode: 'time', geometryOnly: true, renderBackend: 'gpu' });
  await act(async () => host.querySelectorAll<HTMLElement>('.seg-btn')[1]!.click());
  expect(measure.mock.calls[1]?.[1]).toMatchObject({ mode: 'layout', renderBackend: 'gpu' });
  await act(async () => renderDevice.setPreference('cpu'));
  expect(measure.mock.calls[2]?.[1].renderBackend).toBe('cpu');
  await act(async () => renderDevice.setPreference('gpu'));
  expect(measure.mock.calls[3]?.[1].renderBackend).toBe('gpu');
});

it('桌面默认设备等待检测，默认仍为 CPU 但 GPU 可用性改变时取消旧请求并重测', async () => {
  vi.stubGlobal('makoDesktopPreview', {});
  const measure = await mount();
  await settle();
  expect(measure).not.toHaveBeenCalled();
  await act(async () => renderDevice.state$.set({ preference: 'default', checking: false, backends: backends(false) }));
  await settle();
  expect(measure.mock.calls[0]?.[1].renderBackend).toBe('cpu');
  await act(async () => renderDevice.state$.set({ preference: 'default', checking: false, backends: backends(true) }));
  await settle();
  expect(measure.mock.calls[0]?.[2]?.aborted).toBe(true);
  expect(measure.mock.calls[1]?.[1].renderBackend).toBe('gpu');
});

it('首次设备检测失败后仍可按静态预览的默认设备测量', async () => {
  vi.stubGlobal('makoDesktopPreview', {});
  const measure = await mount();
  await act(async () => renderDevice.state$.set({ preference: 'default', checking: false, checkError: '检测失败' }));
  await settle();
  expect(measure).toHaveBeenCalledOnce();
  expect(measure.mock.calls[0]?.[1]).not.toHaveProperty('renderBackend');
});

it.each([[false, true], [true, false]])('静态预览跟随后端默认时省略设备字段（桌面接口 %s，连续流 %s）', async (desktop, streams) => {
  if (desktop) vi.stubGlobal('makoDesktopPreview', {});
  renderDevice.state$.set({ preference: 'default', checking: false, backends: backends(true) });
  const measure = await mount(streams);
  await settle();
  expect(measure).toHaveBeenCalledOnce();
  expect(measure.mock.calls[0]?.[1]).not.toHaveProperty('renderBackend');
});
