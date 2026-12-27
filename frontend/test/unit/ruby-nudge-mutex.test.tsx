// @vitest-environment happy-dom
import { act, createRef } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MakoClient, MemoryIdentityStore, staticBootstrapProvider } from '../../src/client';
import { LyricsStageCanvas } from '../../src/editor/lyrics/LyricsStageCanvas';
import { indexLyrics } from '../../src/editor/lyrics/edit-selection';
import { buildPerformerMarkers } from '../../src/editor/model/performers';
import { EditorSession } from '../../src/editor/session/editor-session';
import { useObservable } from '../../src/editor/ui/hooks';
import type { ProjectEditCommand } from '../../src/protocol';
import { createFakeFetch, installFakeBackend, json } from '../support/fake-fetch';

const disposables: (() => void)[] = [];
afterEach(() => {
  disposables.splice(0).forEach((fn) => fn());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function runDelayedRubyNudgeScenario(commandDelayMs: number, windowDelayMs: number) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const fake = createFakeFetch();
  installFakeBackend(fake);

  let rev = 0;
  let segStart = 200_000;
  let segEnd = 300_000;
  const submittedRanges: Array<{ startUs: string; endUs: string }> = [];
  // 并行跑整套测试时渲染有可能超过 50 ms。等第二次点击确实发生后才允许首个响应返回。
  let releaseCommand!: () => void;
  const secondClick = new Promise<void>((resolve) => { releaseCommand = resolve; });
  let releaseWindow: (() => void) | undefined;
  let windowEnteredResolve: (() => void) | undefined;
  const firstRefreshEntered = new Promise<void>((resolve) => {
    windowEnteredResolve = resolve;
  });

  fake.route('GET', '/api/v1/capabilities', () =>
    json(200, {
      protocolVersion: '1',
      hostInstanceId: 'host-N',
      features: [
        'project-sessions.lyrics.branches.read',
        'project-sessions.lyrics.window.read',
        'project-sessions.settings.read',
        'project-sessions.commands.lyrics.setRubySegmentTime',
        'project-sessions.commands.lyrics.clearRubySegmentTime',
      ],
      assetMimeTypes: [],
      maxAssetBytes: 1,
      serverTimeUtc: '2026-10-16T10:00:00Z',
    }),
  );
  fake.route('GET', '/api/v1/project-sessions/pn1', () =>
    json(200, {
      projectSessionId: 'pn1',
      hostInstanceId: 'host-N',
      projectRevision: String(rev),
      name: '注音微调测试',
      audioAssetId: 'a1',
      lyricsLineCount: 1,
      audioDurationUs: 10_000_000,
      isDirty: rev > 0,
      canUndo: rev > 0,
      canRedo: false,
      protocolVersion: '1',
      hasPath: false,
      isReadOnly: false,
    }),
  );
  fake.route('GET', '/api/v1/project-sessions/pn1/lyrics/branches', () =>
    json(200, {
      projectSessionId: 'pn1',
      projectRevision: String(rev),
      primaryBranchId: 'primary',
      offset: 0,
      totalCount: 1,
      branches: [{ id: 'primary', name: '主歌词', role: 'primary', timingMode: 'independent', lineCount: 1 }],
    }),
  );
  fake.route('GET', '/api/v1/project-sessions/pn1/settings', () =>
    json(200, { projectSessionId: 'pn1', projectRevision: String(rev), frameRateNumerator: 30, frameRateDenominator: 1 }),
  );
  fake.route('GET', '/api/v1/project-sessions/pn1/lyrics/window', async () => {
    if (rev === 1 && windowDelayMs > 0) {
      windowEnteredResolve?.();
      windowEnteredResolve = undefined;
      await new Promise<void>((resolve) => {
        releaseWindow = resolve;
      });
    }
    return json(200, {
      projectSessionId: 'pn1',
      projectRevision: String(rev),
      branchId: 'primary',
      offset: 0,
      totalCount: 1,
      lines: [
        {
          branchId: 'primary',
          id: 'l1',
          text: '二人',
          time: { startUs: String(segStart), endUs: String(segEnd) },
          timingStatus: 'edited',
          tokens: [{ id: 't1', text: '二人', time: { startUs: String(segStart), endUs: String(segEnd) }, timingStatus: 'edited' }],
          rubyAnnotations: [
            {
              id: 'r1',
              baseTokenId: 't1',
              text: 'ふたり',
              relativeScale: 0.5,
              gapPx: 2,
              alignment: 'center',
              segments: [
                {
                  id: 's1',
                  text: 'ふ',
                  time: { startUs: String(segStart), endUs: String(segEnd) },
                  timingStatus: 'edited',
                },
              ],
            },
          ],
        },
      ],
    });
  });
  fake.route('POST', '/api/v1/project-sessions/pn1/commands', async (req) => {
    const body = req.body as { command: ProjectEditCommand };
    if (commandDelayMs > 0) {
      await new Promise((r) => setTimeout(r, commandDelayMs));
    }
    await secondClick;
    if (body.command.type === 'lyrics.setRubySegmentTime') {
      submittedRanges.push({ startUs: body.command.startUs, endUs: body.command.endUs });
      const nextStart = Number(body.command.startUs);
      const nextEnd = Number(body.command.endUs);
      const changed = nextStart !== segStart || nextEnd !== segEnd;
      const prev = rev;
      if (changed) {
        rev++;
        segStart = nextStart;
        segEnd = nextEnd;
      }
      return json(200, {
        projectSessionId: 'pn1',
        previousRevision: String(prev),
        projectRevision: String(rev),
        changed,
        isDirty: rev > 0,
        canUndo: rev > 0,
        canRedo: false,
        changeSet: { areas: ['lyricsTiming'], branchIds: ['primary'], lineIds: ['l1'], tokenIds: ['t1'], requiresFullRefresh: false },
        protocolVersion: '1',
      });
    }
    throw new Error(`Unexpected command: ${body.command.type}`);
  });

  const client = await MakoClient.connect(staticBootstrapProvider({ baseUrl: 'http://127.0.0.1:4000', bootstrapToken: 'boot-token' }), {
    fetch: fake.fetch,
    identityStore: new MemoryIdentityStore(),
    environment: null,
  });
  disposables.push(() => client.dispose());
  const session = await EditorSession.attach(client, 'pn1');
  disposables.push(() => session.dispose());
  session.select({ lineId: 'l1', tokenId: 't1', segmentId: 's1' });

  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  disposables.push(() => {
    act(() => root.unmount());
    host.remove();
  });

  function Harness() {
    const state = useObservable(session.state$);
    const index = indexLyrics(state.lines);
    const noop = () => {};
    return (
      <LyricsStageCanvas
        state={state}
        session={session}
        marked={new Set()}
        mark={noop}
        index={index}
        editTokens={null}
        setEditTokens={noop}
        performerMarkers={buildPerformerMarkers(undefined, state.lines, [])}
        mode="timing"
        audio={null}
        scrollMode="free"
        stageFontSize={42}
        openBeat={null}
        onSelect={(sel) => session.select(sel)}
        openStageMenuRef={createRef()}
        inlineEditingLineId={null}
        onInlineEditLine={noop}
        onOpenRubyPopover={noop}
        lineActions={{ run: noop, openLink: noop }}
        onClearLineTiming={noop}
        openPerformers={noop}
        stageRootRef={createRef()}
      />
    );
  }

  await act(async () => root.render(<Harness />));

  const getLaterButton = () => host.querySelector<HTMLButtonElement>('button[aria-label="晚一帧"]')!;
  expect(getLaterButton()).toBeTruthy();

  // 第一次点击「晚一帧」
  await act(async () => {
    getLaterButton().click();
  });
  expect(session.state.pendingCommands).toBe(1);

  // 1) 在命令执行中快速再点一次：必须被同步互斥拦截
  await act(async () => {
    await new Promise((r) => setTimeout(r, Math.min(25, Math.floor(commandDelayMs / 2))));
    expect(session.state.pendingCommands).toBe(1);
    getLaterButton().click();
    releaseCommand();
  });

  // 2) 等待命令返回并进入 /lyrics/window 回读期（pendingCommands === 0 && syncing === true）再点一次：也必须被拦截
  await firstRefreshEntered;
  await act(async () => {
    expect(session.state.pendingCommands).toBe(0);
    expect(session.state.syncing).toBe(true);
    getLaterButton().click();
  });

  // 放行窗口回读并等待同步彻底完成
  await act(async () => {
    releaseWindow?.();
    for (let i = 0; i < 80 && (session.state.pendingCommands > 0 || session.state.syncing); i++) {
      await new Promise((r) => setTimeout(r, 10));
    }
  });

  // 同步互斥期间只能提交 1 次（绝不重复提交旧的 233334–333334）
  expect(submittedRanges).toHaveLength(1);
  expect(submittedRanges[0]).toEqual({ startUs: '233334', endUs: '333334' });
  expect(rev).toBe(1);

  // 同步完成后再次点击：基于最新时间 233334–333334 计算下一帧 266667–366667
  await act(async () => {
    getLaterButton().click();
  });
  await act(async () => {
    for (let i = 0; i < 80 && (session.state.pendingCommands > 0 || session.state.syncing); i++) {
      await new Promise((r) => setTimeout(r, 10));
    }
  });

  expect(submittedRanges).toHaveLength(2);
  expect(submittedRanges[1]).toEqual({ startUs: '266667', endUs: '366667' });
  expect(rev).toBe(2);
}

describe('P1 回归测试：注音拍快速微调在延迟命令回执下绝不重复提交过期时间', () => {
  it('在 50 ms 模拟命令延迟下连续点击不重复提交过期时间', async () => {
    await runDelayedRubyNudgeScenario(50, 30);
  });

  it('在 120 ms 模拟命令延迟下连续点击不重复提交过期时间', async () => {
    await runDelayedRubyNudgeScenario(120, 40);
  });

  it('在 300 ms 模拟命令延迟下连续点击不重复提交过期时间', async () => {
    await runDelayedRubyNudgeScenario(300, 40);
  });
});
