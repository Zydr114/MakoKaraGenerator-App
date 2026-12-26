// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ObservableValue, type MakoClient } from '../../src/client';
import { ExportPage } from '../../src/editor/export/ExportPage';
import { ExportStore, type ExportState } from '../../src/editor/export/export-store';
import type { EditorSession, EditorState } from '../../src/editor/session/editor-session';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  vi.unstubAllGlobals();
});

async function mount({ untimed = false, audio = true, lyrics = true, state = {} }: {
  untimed?: boolean;
  audio?: boolean;
  lyrics?: boolean;
  state?: Partial<ExportState>;
} = {}) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const state$ = new ObservableValue({
    summary: { projectRevision: '3', name: '测试工程', audioAssetId: audio ? 'audio' : null },
    settings: { canvasWidth: 1920, canvasHeight: 1080, frameRateNumerator: 30, frameRateDenominator: 1, outputDurationUs: '1000000' },
    branchId: 'main',
    branches: [{ id: 'main', role: 'primary', timingMode: 'independent', name: '主歌词' }],
    linesByBranch: {
      main: [{ id: 'l1', text: '星', startUs: 0, endUs: 1000000,
        tokens: [{ id: 't1', text: '星', ...(untimed ? {} : { startUs: 0, endUs: 1000000 }) }] }],
    },
  } as unknown as EditorState);
  const session = {
    projectSessionId: 'test',
    state$,
    get state() { return state$.get(); },
    supports: (feature: string) => lyrics && feature === 'project-sessions.lyrics-export-plans',
  } as unknown as EditorSession;
  const client = {
    exportCapabilities: async () => ({ enabled: true, formats: ['opaqueMp4', 'transparentProRes4444'], audioMatrixAvailable: true }),
    validationCapabilities: async () => ({ enabled: true, maxFramesPerOutput: 300 }),
  } as unknown as MakoClient;
  const store = new ExportStore(client, session);
  store.state$.update((value) => ({ ...value, ...state }));
  const start = vi.spyOn(store, 'startExport').mockResolvedValue(undefined);
  const onFix = vi.fn();
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  cleanups.push(() => { act(() => root.unmount()); container.remove(); store.dispose(); });
  await act(async () => { root.render(<ExportPage session={session} store={store} onFix={onFix} />); });
  const button = (name: string) => [...container.querySelectorAll('button')].find((el) => el.textContent === name);
  return { container, store, start, button, onFix };
}

describe('导出页', () => {
  it('待机时优先展示用途、含音轨、保存方式和折叠的检查，用户明确提交后才导出', async () => {
    const { container, start, button } = await mount();
    expect(container.querySelector('.export-stage')).toBeNull();
    expect(container.querySelector('[aria-label="格式"]')?.textContent).toContain('播放或上传');
    expect(container.querySelector('.export-sum')?.textContent).toContain('MP4 · 不透明 · 含音轨');
    expect(container.querySelector('.export-sum')?.textContent).toContain('导出不会保存工程修改');
    expect(container.querySelector('details[open]')).toBeNull();
    expect(container.querySelector('details [data-check="duration"][data-level="ok"]')).toBeTruthy();
    expect(container.querySelector('[aria-label="正式验证"]')).toBeTruthy();
    expect(button('配置多音轨与调性')).toBeTruthy();
    expect(button('导出歌词文件')).toBeTruthy();
    expect(start).not.toHaveBeenCalled();
    await act(async () => { button('开始导出')!.click(); });
    expect(start).toHaveBeenCalledWith(true);
  });

  it('阻断项不折叠，可直接定位歌词字，并保留独立的歌词导出入口', async () => {
    const { container, button, onFix, start } = await mount({ untimed: true });
    const check = container.querySelector('[data-level="block"][data-check="timing"]');
    expect(check?.closest('details')).toBeNull();
    expect(button('开始导出')?.disabled).toBe(true);
    expect(button('导出歌词文件')?.disabled).toBe(false);
    await act(async () => { check!.querySelector('button')!.click(); });
    expect(onFix).toHaveBeenCalledWith({ kind: 'lyrics', branchId: 'main', lineId: 'l1', tokenId: 't1' });
    expect(start).not.toHaveBeenCalled();
  });

  it('工程没有音频时自动输出纯画面，并尊重后端的歌词导出能力', async () => {
    const { button, container, start } = await mount({ audio: false, lyrics: false, state: { format: 'transparentProRes4444' } });
    expect(button('导出歌词文件')).toBeUndefined();
    expect(button('配置多音轨与调性')).toBeUndefined();
    expect(container.querySelector('.export-sum')?.textContent).toContain('MOV · 透明 · 无音轨');
    await act(async () => { button('开始导出')!.click(); });
    expect(start).toHaveBeenCalledWith(false);
  });

  it('运行时将取消和进度放在设置前，显示性能和抽帧，不提供重复提交', async () => {
    const { button, container, store } = await mount();
    const cancel = vi.spyOn(store, 'cancel').mockResolvedValue(undefined);
    await act(async () => {
      store.state$.update((s) => ({
        ...s, exportJob: {
          job: { jobId: 'job-1', kind: 'export', state: 'running', canCancel: true, cancellationRequested: false },
          settled: false, cancelling: false, kind: 'export',
        } as ExportState['exportJob'] & {},
      }));
    });
    expect(container.querySelector('.export-sections')?.firstElementChild?.getAttribute('aria-label')).toBe('导出任务');
    expect(container.querySelector('[aria-label="导出性能"]')).toBeTruthy();
    expect(button('开始导出')).toBeUndefined();
    await act(async () => { button('取消')!.click(); });
    expect(cancel).toHaveBeenCalledWith('export');
  });
});
