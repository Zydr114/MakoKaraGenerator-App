// @vitest-environment happy-dom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LazyDialogBoundary, LazyPageBoundary, retryableLazy } from '../../src/editor/shell/LazyBoundary';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let host: HTMLDivElement | undefined;

afterEach(async () => {
  if (root) {
    await act(async () => {
      root?.unmount();
    });
    root = undefined;
  }
  host?.remove();
  host = undefined;
  vi.restoreAllMocks();
});

async function mount(element: React.ReactElement): Promise<HTMLDivElement> {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root?.render(element);
  });
  return host;
}

describe('LazyBoundary 与可重试懒加载', () => {
  it('页面分包加载中展示轻量占位，首次失败后点击重试可恢复', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    let attempt = 0;
    let resolveSecond!: (value: { default: () => React.ReactElement }) => void;
    const LazyView = retryableLazy(() => {
      attempt += 1;
      if (attempt === 1) return Promise.reject(new Error('network timeout'));
      return new Promise<{ default: () => React.ReactElement }>((resolve) => {
        resolveSecond = resolve;
      });
    });

    const container = await mount(
      <LazyPageBoundary resetKey="export" label="导出页" onRetry={LazyView.reload}>
        <LazyView.Component />
      </LazyPageBoundary>,
    );

    expect(container.textContent).toContain('导出页加载失败：network timeout');
    const retryBtn = container.querySelector('button');
    expect(retryBtn?.textContent).toContain('重试');

    await act(async () => {
      retryBtn?.click();
    });
    expect(container.textContent).toContain('正在加载导出页…');

    await act(async () => {
      resolveSecond({ default: () => <div data-loaded="ok">导出页已就绪</div> });
    });
    expect(container.querySelector('[data-loaded="ok"]')?.textContent).toBe('导出页已就绪');
    expect(attempt).toBe(2);
  });

  it('弹窗分包加载失败时可重试恢复，也可关闭', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    let attempt = 0;
    const onClose = vi.fn();
    const LazyDlg = retryableLazy(() => {
      attempt += 1;
      if (attempt === 1) return Promise.reject(new Error('chunk 404'));
      return Promise.resolve({ default: () => <div data-dialog="ready">弹窗内容</div> });
    });

    await mount(
      <LazyDialogBoundary label="应用设置" onClose={onClose} onRetry={LazyDlg.reload}>
        <LazyDlg.Component />
      </LazyDialogBoundary>,
    );

    expect(document.body.textContent).toContain('应用设置加载失败');
    expect(document.body.textContent).toContain('chunk 404');

    const buttons = Array.from(document.body.querySelectorAll('button'));
    const retryBtn = buttons.find((b) => b.textContent?.includes('重试'));
    expect(retryBtn).toBeDefined();

    await act(async () => {
      retryBtn?.click();
    });

    expect(document.body.querySelector('[data-dialog="ready"]')?.textContent).toBe('弹窗内容');
    expect(attempt).toBe(2);
  });
});
