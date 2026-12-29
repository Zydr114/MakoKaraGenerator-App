// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ObservableValue } from '../../src/client';
import { revision } from '../../src/protocol';
import { renderDevice } from '../../src/editor/connection';
import { FrameSource, type FrameInput } from '../../src/editor/preview/frame-source';
import { PreviewPanel, SharedPreviewProvider } from '../../src/editor/preview/PreviewPanel';
import type { EditorSession, EditorState } from '../../src/editor/session/editor-session';

vi.mock('../../src/editor/preview/gpu-preview-controller', () => ({
  GpuPreviewController: class {
    state$ = new ObservableValue({ status: 'ready', frameRevision: revision('1'), frameTimeUs: 75 });
    setEnabled() {}
    setSize() {}
    show() {}
    dispose() {}
  },
}));

let root: Root;
let host: HTMLDivElement;
const source = { current: null as FrameInput | null };
const command = vi.fn();
const state = { summary: { projectRevision: revision('1') }, settings: { canvasWidth: 360, canvasHeight: 640 } } as EditorState;
const session = {
  state$: new ObservableValue(state), latestRevision: revision('1'), command,
  supports: (feature: string) => feature === 'preview.gpu-streams',
} as unknown as EditorSession;
const get = (selector: string) => document.querySelector<HTMLElement>(selector)!;
const click = (selector: string) => act(async () => get(selector).click());
const toggle = async (key: string) => {
  if (!get('[role=menu]')) await click('.preview-guides-button');
  await click(`[data-key="${key}"]`);
};

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  renderDevice.setPreference('default');
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const render = async (page: string, imageUrl?: string) => act(async () => root.render(
  <FrameSource value={source}>
    <SharedPreviewProvider active>
      <section key={page} className={page}>
        <PreviewPanel session={session} audio={null}
          replacement={imageUrl ? { title: '布局参考', imageUrl, placeholder: '', hint: '' } : undefined}
          overlay={() => <div className="hit-layer" />} />
      </section>
    </SharedPreviewProvider>
  </FrameSource>,
));

it('辅助线默认关闭，三项可叠加、单独关闭、跨页复用，取色和命中仍指向原帧和原选区', async () => {
  await render('orchestration', 'blob:layout');
  expect(get('.preview-guides')).toBeNull();
  const image = get('.preview-frame img');
  const hit = get('.hit-layer');
  await toggle('center');
  expect(get('.preview-guides').getAttribute('aria-hidden')).toBe('true');
  expect(get('.preview-guides line[x1="50%"]').getAttribute('y2')).toBe('100%');
  expect(get('.preview-guides line[y1="50%"]').getAttribute('x2')).toBe('100%');
  await toggle('safe5');
  await toggle('safe10');
  expect(get('.preview-guides rect[x="5%"][y="5%"][width="90%"][height="90%"]')).toBeTruthy();
  expect(get('.preview-guides rect[x="10%"][y="10%"][width="80%"][height="80%"]')).toBeTruthy();
  expect(get('.preview-guides + .hit-layer')).toBe(hit);
  expect(source.current?.element).toBe(image);
  await toggle('safe5');
  expect(get('.preview-guides rect[x="5%"]')).toBeNull();
  await render('appearance', 'blob:trial');
  expect(get('.appearance .preview-guides rect[x="10%"]')).toBeTruthy();
  expect(source.current?.element).toBe(get('.preview-frame img'));
  await act(async () => root.render(null));
  await render('picture', 'blob:template');
  expect(get('.picture .preview-guides line')).toBeTruthy();
  expect(get('.picture .preview-guides rect[x="10%"]')).toBeTruthy();
  await toggle('center');
  await toggle('safe10');
  expect(get('.preview-guides')).toBeNull();
  expect(command).not.toHaveBeenCalled();
});

it('桌面画布继续供吸管取色，布局参考按实际竖屏静帧比例显示', async () => {
  renderDevice.setPreference('gpu');
  vi.stubGlobal('makoDesktopPreview', {});
  await render('picture');
  const canvas = get('canvas.preview-video');
  expect(canvas).toBeTruthy();
  await toggle('safe10');
  expect(get('.preview-frame .preview-guides')).toBeTruthy();
  expect(source.current?.element).toBe(canvas);
  await render('orchestration', 'blob:layout');
  expect(source.current?.size).toEqual({ width: 360, height: 640 });
  expect(get('.preview-frame').style.getPropertyValue('--preview-ratio')).toBe(String(360 / 640));
  expect(get('.preview-frame .preview-guides rect[x="10%"]')).toBeTruthy();
  expect(source.current?.element).toBe(get('.preview-frame img'));
});

it('偏好损坏或本机拒绝写入时仍可使用辅助线', async () => {
  localStorage.setItem('mako.preview.guides', '{');
  await render('appearance', 'blob:trial');
  expect(get('.preview-guides')).toBeNull();
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('unavailable'); });
  await toggle('safe5');
  expect(get('.preview-guides rect[x="5%"]')).toBeTruthy();
});
