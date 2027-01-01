// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ObservableValue } from '../../src/client';
import { revision } from '../../src/protocol';
import { renderDevice } from '../../src/editor/connection';
import type { PreviewViewState } from '../../src/editor/preview/preview-controller';
import type { GpuPreviewViewState } from '../../src/editor/preview/gpu-preview-controller';
import { PreviewPanel } from '../../src/editor/preview/PreviewPanel';
import type { EditorSession, EditorState } from '../../src/editor/session/editor-session';

vi.mock('../../src/editor/preview/gpu-preview-controller', () => ({
  GpuPreviewController: class {
    state$ = gpu;
    retry = retry;
    setEnabled() {}
    setSize() {}
    show() {}
    dispose() {}
  },
}));
vi.mock('../../src/editor/preview/preview-controller', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../src/editor/preview/preview-controller')>(),
  PreviewController: class {
    state$ = still;
    retry = retry;
    setRenderBackend() {}
    show() {}
    dispose() {}
  },
}));

const gpu = new ObservableValue<GpuPreviewViewState>({ status: 'idle' });
const still = new ObservableValue<PreviewViewState>({ status: 'idle' });
const retry = vi.fn();
const session = {
  state$: new ObservableValue({ summary: { projectRevision: revision('1') } } as EditorState),
  latestRevision: revision('1'), supports: () => true,
} as unknown as EditorSession;
const get = (selector: string) => document.querySelector<HTMLElement>(selector)!;
let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  retry.mockClear();
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  renderDevice.setPreference('default');
  vi.unstubAllGlobals();
});

it('连续预览错误和测量错误合并在画面外，播放恢复后已打开的详情仍可读', async () => {
  const code = 'GraphOutputBudgetExceeded';
  const message = '写入 256 + 1 / 256 · ' + 'a'.repeat(256);
  gpu.set({ status: 'error', frameRevision: revision('1'), frameTimeUs: 250, error: code,
    diagnostics: { total: 2, errorCount: 2, warningCount: 0, truncated: true,
      items: [{ severity: 'error', code, sourceId: 'fx:1', stage: 'ComposeOutputs', message }] } });
  renderDevice.setPreference('gpu');
  vi.stubGlobal('makoDesktopPreview', {});
  await act(async () => root.render(<PreviewPanel session={session} audio={null} measurementError="测量失败" />));
  const canvas = get('.preview-frame canvas');
  expect(canvas).toBeTruthy();
  expect(get('.preview-frame').textContent).toBe('');
  expect(host.querySelectorAll('[role=alert]')).toHaveLength(1);
  expect(get('.preview-stage + .preview-error').textContent).toContain(code);
  await act(async () => get('.preview-retry').click());
  expect(retry).toHaveBeenCalledOnce();
  await act(async () => get('[aria-label="查看预览详情"]').click());
  await act(async () => {
    gpu.set({ status: 'ready', frameRevision: revision('1'), frameTimeUs: 500 });
    root.render(<PreviewPanel session={session} audio={null} />);
  });
  expect(get('.preview-error')).toBeNull();
  expect(get('.preview-frame canvas')).toBe(canvas);
  const details = get('[role=dialog]').textContent;
  for (const text of [code, message, 'ComposeOutputs', 'fx:1', '测量失败', '其余诊断已省略']) {
    expect(details).toContain(text);
  }
  await act(async () => get('.dfoot button').click());
  expect(get('[role=dialog]')).toBeNull();
});

it('区分换源期间的旧画面、补帧后的手动重试和不可重试的隔离', async () => {
  renderDevice.setPreference('gpu');
  vi.stubGlobal('makoDesktopPreview', {});
  const previous = { frameRevision: revision('0'), frameTimeUs: 250 };
  gpu.set({ status: 'ready', ...previous });
  await act(async () => root.render(<PreviewPanel session={session} audio={null} />));
  expect(get('.preview-title').textContent).toContain('仍显示上次画面');
  expect(get('.preview-retry')).toBeNull();
  await act(async () => gpu.set({ status: 'rendering', ...previous, retryable: true }));
  expect(get('.preview-notice [role=status]').textContent).toContain('已自动重试一次');
  await act(async () => get('.preview-retry').click());
  expect(retry).toHaveBeenCalledOnce();
  await act(async () => gpu.set({ status: 'ready', frameRevision: revision('1'), frameTimeUs: 250 }));
  expect(get('.preview-title').textContent).not.toContain('上次画面');
  expect(get('.preview-notice')).toBeNull();
  await act(async () => gpu.set({ status: 'error', error: '预览已隔离', retryable: false }));
  expect(get('.preview-notice [role=alert]').textContent).toContain('预览已隔离');
  expect(get('.preview-retry')).toBeNull();
});

it.each([false, true])('静帧设备错误在画面外重试，已有成功帧 %s', async (hasFrame) => {
  still.set({ status: 'error', error: '设备不可用', deviceBlocked: true,
    ...(hasFrame ? { frameUrl: 'blob:previous', frameTimeUs: 0, frameRevision: revision('1') } : {}) });
  await act(async () => root.render(<PreviewPanel session={session} audio={null} />));
  expect(get('.preview-stage + .preview-error').textContent).toContain('设备不可用');
  expect(get('.preview-frame').textContent).toBe('');
  expect(!!get('.preview-frame img')).toBe(hasFrame);
  await act(async () => get('.preview-retry').click());
  expect(retry).toHaveBeenCalledOnce();
});
