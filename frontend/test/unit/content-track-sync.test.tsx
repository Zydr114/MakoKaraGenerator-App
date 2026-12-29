// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ORCHESTRATION_READ, OrchestrationStore } from '../../src/editor/orchestration/orchestration-store';
import type { EditorSession } from '../../src/editor/session/editor-session';
import { createBlock } from '../../src/editor/text-blocks/draft';
import { useContentTracks } from '../../src/editor/timeline/use-content-tracks';
import { micros, type ProjectOrchestrationResponse, type Revision } from '../../src/protocol';
import { fakeSession, LINES } from '../support/appearance';
import { emptySong } from '../support/empty-song';

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const dispose of cleanup.splice(0)) dispose();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function mount(dynamic: 'text' | 'lead' | 'none' = 'text') {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const reads: string[] = [];
  const control = {
    timing: true,
    delay: undefined as Promise<void> | undefined,
    mismatch: undefined as 'session' | 'revision' | undefined,
  };
  const fake = fakeSession({
    lines: LINES.map(line => ({ ...line, startUs: 3000, endUs: 8000 })),
    hasOnlyTimingChanges: () => control.timing,
    supports: feature => feature === ORCHESTRATION_READ,
    projects: {
      async orchestration(projectSessionId, projectRevision): Promise<ProjectOrchestrationResponse> {
        reads.push(projectRevision);
        if (control.delay) await control.delay;
        const end = 1000 + Number(projectRevision);
        const node = (kind: 'intro' | 'corner') => ({
          ...createBlock(kind, 720), id: kind, textBlockRange: { startUs: micros(0), endUs: micros(kind === 'intro' ? end : 9000) },
        });
        return {
          ...emptySong(), protocolVersion: '1',
          projectSessionId: control.mismatch === 'session' ? 'other' : projectSessionId,
          projectRevision: control.mismatch === 'revision' ? '999' as Revision : projectRevision,
          nodes: dynamic === 'text' ? [node('corner'), node('intro')] : [node('corner')],
          programs: [{ id: 'p', branchId: 'main', rootContainerId: 'root', defaultContainerId: 'regular', paragraphs: null,
            leadIns: dynamic === 'lead' ? [{ id: 'pre', enabled: true, targetLineId: 'l1', origin: 'Manual',
              startUs: '0', endUs: String(end), durationUs: String(end) }] : [] }],
        };
      },
    },
  });
  const editor = fake.session as unknown as EditorSession;
  const store = new OrchestrationStore(fake.client, editor);
  let result: ReturnType<typeof useContentTracks>;
  function View() {
    result = useContentTracks(editor, store);
    return null;
  }
  const root = createRoot(document.createElement('div'));
  cleanup.push(() => { act(() => root.unmount()); store.dispose(); fake.store.dispose(); });
  const show = () => act(async () => { root.render(<View />); });
  await show();
  return {
    reads, store, control, show,
    hide: () => act(async () => { root.render(null); }),
    get view() { return result; },
    advance: (projectRevision: string) => act(async () => {
      fake.session.state$.update(state => ({ ...state, summary: { ...state.summary, projectRevision } }));
    }),
    flush: (ms = 500) => act(async () => { await vi.advanceTimersByTimeAsync(ms); }),
  };
}

describe('跨页时间轴按需读回', () => {
  it('选区变化复用轨道，常驻角标不因纯计时重读', async () => {
    const page = await mount('none');
    const tracks = page.view.tracks;
    await act(async () => page.store.select('corner'));
    expect(page.view.tracks).toBe(tracks);
    await page.advance('1');
    await page.flush();
    expect(page.reads).toEqual(['0']);
    expect(page.view.tracks).toBe(tracks);
  });

  it('连打只取最后一拍，过期片头不命中，角标和歌词保留', async () => {
    const page = await mount();
    for (const revision of ['1', '2', '3']) {
      await page.advance(revision);
      await page.flush(200);
    }
    expect(page.reads).toEqual(['0']);
    expect(page.view.status).toContain('更新中');
    expect(page.view.tracks[0]!.branch!.lines).toHaveLength(4);
    expect(page.view.tracks[1]!.bands.map(band => band.id)).toEqual(['corner']);
    await page.flush();
    expect(page.reads).toEqual(['0', '3']);
    expect(page.view.status).toBeUndefined();
    expect(page.view.tracks[1]!.bands[1]!.endUs).toBe(1003);
  });

  it('服务端前奏时间跟随修订，跨页不重复读取，离开所有时间轴后不发请求，回来补读', async () => {
    const page = await mount('lead');
    await page.advance('1');
    await page.hide();
    await page.show();
    await page.flush();
    expect(page.reads).toEqual(['0', '1']);
    await page.advance('2');
    expect(page.view.tracks[2]!.bands).toHaveLength(0);
    await page.hide();
    await page.flush();
    expect(page.reads).toEqual(['0', '1']);
    await page.show();
    expect(page.view.tracks[2]!.bands[0]!.endUs).toBe(1002);
    expect(page.reads).toEqual(['0', '1', '2']);
  });

  it('新修订到达后拒绝迟到的旧区间，结构写入打断合并等待并立即读取', async () => {
    const page = await mount();
    let resolve!: () => void;
    page.control.delay = new Promise<void>(done => { resolve = done; });
    await page.advance('1');
    await page.flush();
    await page.advance('2');
    page.control.delay = undefined;
    await act(async () => resolve());
    expect(page.store.state.model?.revision).toBe('0');
    expect(page.view.tracks[1]!.bands.map(band => band.id)).toEqual(['corner']);
    page.control.timing = false;
    await page.advance('3');
    await page.flush();
    expect(page.reads).toEqual(['0', '1', '3']);
    expect(page.view.tracks[1]!.bands[1]!.endUs).toBe(1003);
  });

  it.each(['session', 'revision'] as const)('不采纳与当前工程不一致的响应 %s', async mismatch => {
    const page = await mount();
    page.control.mismatch = mismatch;
    await page.advance('1');
    await page.flush();
    expect(page.store.state.status).toBe('error');
    expect(page.view.status).toContain('失败');
    expect(page.view.tracks[1]!.bands).toHaveLength(0);
    expect(page.view.tracks[0]!.branch!.lines).toHaveLength(4);
  });
});
