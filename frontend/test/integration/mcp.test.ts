// 用发布版 Server 和 GUI 实际使用的 EditorSession 验证跨来源编辑与事件刷新。
import { expect, it, vi } from 'vitest';
import { MakoClient, MemoryIdentityStore } from '../../src/client';
import { EditorSession } from '../../src/editor/session/editor-session';
import { agent } from '../support/mcp-agent';
import { startTestBackend } from '../support/backend';
import { makeWav } from '../support/fixtures';

it('同机 Agent 读未保存的歌词并移动单句，GUI 自动刷新、一次撤销并保留轮前恢复点', async () => {
  const backend = await startTestBackend('mcp');
  let client: MakoClient | undefined;
  let session: EditorSession | undefined;
  try {
    client = await MakoClient.connect(backend.provider, { identityStore: new MemoryIdentityStore(), environment: null });
    const audio = await client.assets.upload(new Blob([makeWav(5)]), { fileName: 'clip.wav' });
    const lyrics = await client.assets.upload(new Blob(['[00:00.50]hello\n']), { fileName: 'clip.lrc' });
    const { projectSessionId: id } = await client.projects.create({
      name: 'MCP test', audioAssetId: audio.assetId, lyricsAssetId: lyrics.assetId,
      composition: { frameRateNumerator: 30, frameRateDenominator: 1 }, splitRule: 1,
    });
    session = await EditorSession.attach(client, id);
    const branchId = (await client.projects.branches(id, session.latestRevision)).primaryBranchId;
    const lineId = (await client.projects.allLines(id, branchId, session.latestRevision))[0]!.id;
    const first = await session.command({ type: 'lyrics.setLineText', target: { branchId, lineId }, text: 'unsaved' });
    expect(first?.changed).toBe(true);
    const grant = await client.mcp.createGrant(id, true);
    const remote = agent(grant);
    await remote.initialize();
    expect((await client.mcp.status()).grants[0]?.attached).toBe(false);
    const { bindingId, project } = await remote.invoke('mako_attach');
    const base = { bindingId, expectedRevision: first!.projectRevision };
    expect(project.projectRevision).toBe(base.expectedRevision);
    const window = await remote.invoke('mako_project_read', { ...base, view: 'lyrics', branchId });
    expect(window.lines[0].text).toBe('unsaved');
    const { roundId, checkpointId } = await remote.invoke('mako_round_begin', { ...base, operationId: 'begin' });
    const transform = { offsetXRatio: 0, offsetYRatio: -0.04, rotationDegrees: 0, scale: 1 };
    const changed = await remote.invoke('mako_edit', {
      ...base, roundId, operationId: 'move',
      edits: [{ type: 'orchestration.setLineLocalTransform', branchId, lineId, transform }],
    });
    await vi.waitFor(() => expect(session!.state.summary.projectRevision).toBe(changed.projectRevision), { timeout: 10_000 });
    const read = () => client!.projects.lineLocalTransform(id, session!.latestRevision, branchId, lineId);
    expect((await read()).transform).toEqual(transform);
    const stopped = await client.mcp.setPaused(grant.grant.grantId, true);
    expect(stopped.grants[0]).toMatchObject({ attached: true, paused: true, lastEditRevision: changed.projectRevision });
    expect((await session.undo())?.changed).toBe(true);
    expect((await read()).transform).toBeNull();
    expect((await client.mcp.revokeGrant(grant.grant.grantId)).grants).toEqual([]);
    expect((await client.recoveryCandidates()).candidates.some(c => c.recoveryId === checkpointId)).toBe(true);
  } finally {
    session?.dispose();
    client?.dispose();
    await backend.stop();
  }
});

it('免令牌的两轮送审固定原视频，反馈在 GUI 提交后可读，批准后保持只读', async () => {
  const backend = await startTestBackend('mcp-review');
  let client: MakoClient | undefined;
  try {
    const gui = client = await MakoClient.connect(backend.provider, { identityStore: new MemoryIdentityStore(), environment: null });
    const audio = await gui.assets.upload(new Blob([makeWav(1)]), { fileName: 'clip.wav' });
    const lyrics = await gui.assets.upload(new Blob(['[00:00.00]<00:00.00>hello<00:01.00>\n']), { fileName: 'clip.lrc' });
    const { projectSessionId: id, projectRevision } = await gui.projects.create({
      name: 'MCP review', audioAssetId: audio.assetId, lyricsAssetId: lyrics.assetId,
      composition: { canvasWidth: 320, canvasHeight: 180, frameRateNumerator: 30, frameRateDenominator: 1, outputDurationUs: 1_000_000 },
    });
    const branchId = (await gui.projects.branches(id, projectRevision)).primaryBranchId;
    const lineId = (await gui.projects.allLines(id, branchId, projectRevision))[0]!.id;
    const grant = await gui.mcp.createGrant(id, true, { local: true });
    expect(grant.token).toBe('');
    const remote = agent(grant, 60_000);
    await remote.initialize();
    const { bindingId } = await remote.invoke('mako_attach');
    const begin = { bindingId, operationId: 'one', expectedRevision: projectRevision };
    const { roundId } = await remote.invoke('mako_round_begin', begin);
    const waitForFilm = async (round: string) => {
      for (let attempt = 0; attempt < 480; attempt++) {
        const entry = (await gui.collaboration.read(id)).rounds.find(r => r.roundId === round);
        if (entry?.state === 'failed') throw new Error(entry.error);
        if (entry?.state === 'pending') return entry;
        await new Promise(resolve => setTimeout(resolve, 250));
      }
      throw new Error('等待审片超时');
    };
    await remote.invoke('mako_round_publish', { ...begin, roundId, operationId: 'send', summary: '初稿' });
    const first = await waitForFilm(roundId);
    expect(first.film).toMatchObject({ frameCount: 30, hasAudio: true, width: 320, height: 180 });
    const { artifactId } = first.film!;
    const media = await gui.collaboration.media(id, artifactId, { range: 'bytes=0-127' });
    expect(media.status).toBe(206);
    expect(media.blob?.size).toBe(128);
    const note = { annotationId: 'move', intent: 'change', scope: 'line', frameIndex: 12, branchId, lineId,
      region: { x: 0.1, y: 0.6, width: 0.5, height: 0.25 }, text: '上移' } as const;
    const draft = await gui.collaboration.change(id, {
      action: 'draft', roundId, expectedReviewRevision: first.reviewRevision, notes: [note], feedback: '保留时间',
    });
    const before = await remote.invoke('mako_review_read', { bindingId, roundId });
    expect(before.notes).toEqual([]);
    expect(before.feedback).toBeUndefined();
    await gui.collaboration.change(id, { action: 'submit', roundId, expectedReviewRevision: draft.rounds[0]!.reviewRevision });
    const reconnected = agent(grant, 60_000);
    await reconnected.initialize();
    const resumed = await reconnected.invoke('mako_attach');
    expect(resumed.review.state).toBe('submitted');
    const bound = { bindingId: resumed.bindingId };
    const feedback = await reconnected.invoke('mako_review_read', { ...bound, roundId });
    expect(feedback.notes[0]).toMatchObject({ ...note, timeUs: '400000' });
    const next = await reconnected.invoke('mako_round_begin', { ...bound, operationId: 'second', expectedRevision: projectRevision,
      parentRoundId: roundId, submittedReviewRevision: feedback.submittedReviewRevision });
    const transform = { offsetXRatio: 0, offsetYRatio: -0.04, rotationDegrees: 0, scale: 1 };
    const changed = await reconnected.invoke('mako_edit', { ...bound, roundId: next.roundId, operationId: 'move',
      expectedRevision: projectRevision, edits: [{ type: 'orchestration.setLineLocalTransform', branchId, lineId, transform }] });
    await reconnected.invoke('mako_review_reply', { ...bound, roundId, operationId: 'reply', annotationId: 'move',
      submittedReviewRevision: feedback.submittedReviewRevision, text: '按原始时间上移 4%' });
    const frame = await reconnected.invoke('mako_review_frame', { ...bound, roundId, artifactId, frameIndex: 12 });
    expect(frame).toMatchObject({ artifactId, projectRevision, timeUs: '400000', sha256: first.film!.sha256 });
    await reconnected.invoke('mako_round_publish', { ...bound, roundId: next.roundId, operationId: 'send2',
      expectedRevision: changed.projectRevision, summary: '上移单句' });
    const second = await waitForFilm(next.roundId);
    expect(second.film?.artifactId).not.toBe(artifactId);
    const approved = await gui.collaboration.change(id, { action: 'approve', roundId: next.roundId,
      expectedReviewRevision: second.reviewRevision });
    expect(approved.rounds.map(r => r.state)).toEqual(['approved', 'submitted']);
    expect(approved.rounds[1]!.replies[0]?.annotationId).toBe('move');
    const oldMedia = await gui.collaboration.media(id, artifactId, { range: 'bytes=0-127' });
    expect(await oldMedia.blob!.arrayBuffer()).toEqual(await media.blob!.arrayBuffer());
    await expect(reconnected.invoke('mako_round_begin', { ...bound, operationId: 'blocked', expectedRevision: changed.projectRevision }))
      .rejects.toThrow('sessionConflict');
  } finally {
    client?.dispose();
    await backend.stop();
  }
}, 300_000);
