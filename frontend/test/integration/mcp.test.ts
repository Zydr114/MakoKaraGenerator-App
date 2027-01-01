// 用发布版 Server 和 GUI 实际使用的 EditorSession 验证跨来源编辑与事件刷新。
import { createHash } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { MakoClient, MemoryIdentityStore } from '../../src/client';
import { EditorSession } from '../../src/editor/session/editor-session';
import { agent, testMcpPort } from '../support/mcp-agent';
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
    const grant = await client.mcp.createGrant(id, true, { port: await testMcpPort() });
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
    session.dispose();
    session = undefined;
    client.dispose();
    client = undefined;
    await backend.restart();
    client = await MakoClient.connect(backend.provider, { identityStore: new MemoryIdentityStore(), environment: null });
    const preferences = await client.mcp.status();
    expect(preferences.port).toBe(Number(new URL(grant.endpoint).port));
    expect(preferences.grants).toEqual([]);
  } finally {
    session?.dispose();
    client?.dispose();
    await backend.stop();
  }
});

it('免令牌的两轮批注按需读取快照原帧，批准后禁止继续编辑但可导出歌词和定点保存', async () => {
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
    const directory = await gui.files.createHandle({ rootGrantId: 'projects', relativePath: 'approved', access: 'readWrite' });
    const grant = await gui.mcp.createGrant(id, true, {
      local: true, port: await testMcpPort(), allowSave: true, saveTargetHandleId: directory.handleId,
    });
    expect(grant.token).toBe('');
    const remote = agent(grant, 60_000);
    await remote.initialize();
    const { bindingId } = await remote.invoke('mako_attach');
    const begin = { bindingId, operationId: 'one', expectedRevision: projectRevision };
    const { roundId } = await remote.invoke('mako_round_begin', begin);
    const editing = (await gui.mcp.status()).grants[0]!;
    expect(editing.activeRoundId).toBe(roundId);
    const published = await remote.invoke('mako_round_publish', { ...begin, roundId, operationId: 'send', renderBackend: 'cpu' });
    expect(published.state).toBe('pending');
    expect((await gui.mcp.status()).grants[0]?.activeRoundId).toBeUndefined();
    const first = (await gui.collaboration.read(id)).rounds[0]!;
    expect(first.preview).toMatchObject({ frameCount: 30, hasAudio: true, width: 320, height: 180 });
    expect(first.film).toBeUndefined();
    const { artifactId, sourceSha256 } = first.preview!;
    const readFrame = () => gui.collaboration.frame(id, artifactId, 12);
    const media = await readFrame();
    expect(media.status).toBe(200);
    expect(media.blob?.type).toBe('image/png');
    const digest = async (blob: Blob) => createHash('sha256').update(new Uint8Array(await blob.arrayBuffer())).digest('hex');
    const firstImage = await digest(media.blob!);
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
    const frame = await reconnected.frame('mako_review_frame', { ...bound, roundId, artifactId, frameIndex: 12 });
    expect(frame).toMatchObject({ artifactId, projectRevision, timeUs: '400000', sourceSha256, pngSha256: firstImage, pngWidth: 320, pngHeight: 180 });
    await reconnected.invoke('mako_round_publish', { ...bound, roundId: next.roundId, operationId: 'send2',
      expectedRevision: changed.projectRevision, summary: '上移单句' });
    const second = (await gui.collaboration.read(id)).rounds[0]!;
    expect(second.state).toBe('pending');
    expect(second.preview?.artifactId).not.toBe(artifactId);
    const approved = await gui.collaboration.change(id, { action: 'approve', roundId: next.roundId,
      expectedReviewRevision: second.reviewRevision });
    expect(approved.rounds.map(r => r.state)).toEqual(['approved', 'submitted']);
    expect(approved.rounds[1]!.replies[0]?.annotationId).toBe('move');
    const oldMedia = await readFrame();
    expect(await digest(oldMedia.blob!)).toBe(firstImage);
    await expect(reconnected.invoke('mako_round_begin', { ...bound, operationId: 'blocked', expectedRevision: changed.projectRevision }))
      .rejects.toThrow('sessionConflict');

    const delivery = { ...bound, expectedRevision: changed.projectRevision };
    const plan = await reconnected.invoke('mako_lyrics_export', {
      ...delivery, action: 'plan', format: 'lrc.plain', branchId, operationId: 'plan',
    });
    const artifact = await reconnected.invoke('mako_lyrics_export', {
      ...delivery, action: 'export', planId: plan.planId, acceptLosses: true, operationId: 'export',
    });
    const block = await reconnected.invoke('mako_lyrics_export_read', { ...bound, exportId: artifact.exportId });
    expect(block.final).toBe(true);
    const bytes = Buffer.from(block.base64, 'base64');
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(artifact.sha256);
    expect(bytes.toString()).toContain('hello');

    const { jobId } = await reconnected.invoke('mako_job_start', { ...delivery, kind: 'save', operationId: 'save' });
    expect((await gui.jobs.waitForTerminal(jobId)).state).toBe('succeeded');
    const { report } = await reconnected.invoke('mako_job_read', { ...bound, jobId, view: 'result' });
    expect(report.savedProjectRevision).toBe(changed.projectRevision);
  } finally {
    client?.dispose();
    await backend.stop();
  }
}, 300_000);

it('重启后按已保存工程的路径与内容找回待反馈轮次和草稿，修订号以新会话为准', async () => {
  const backend = await startTestBackend('mcp-reopen');
  const connect = () => MakoClient.connect(backend.provider, { identityStore: new MemoryIdentityStore(), environment: null });
  const path = { rootGrantId: 'projects', relativePath: 'saved-review', access: 'readWrite' } as const;
  let gui: MakoClient | undefined;
  try {
    gui = await connect();
    const audio = await gui.assets.upload(new Blob([makeWav(1)]), { fileName: 'clip.wav' });
    const project = await gui.projects.create({ name: 'Before', audioAssetId: audio.assetId,
      composition: { canvasWidth: 320, canvasHeight: 180, frameRateNumerator: 30, frameRateDenominator: 1 } });
    const id = project.projectSessionId;
    const remote = agent(await gui.mcp.createGrant(id, true, { local: true, port: await testMcpPort() }));
    await remote.initialize();
    const { bindingId } = await remote.invoke('mako_attach');
    const base = { bindingId, expectedRevision: project.projectRevision };
    const { roundId } = await remote.invoke('mako_round_begin', { ...base, operationId: 'begin' });
    const changed = await remote.invoke('mako_edit', { ...base, roundId, operationId: 'rename',
      edits: [{ type: 'project.rename', name: 'After' }] });
    const target = await gui.files.createHandle(path);
    const save = await gui.projects.save(id, { targetHandleId: target.handleId });
    expect((await gui.jobs.waitForTerminal(save.jobId)).state).toBe('succeeded');
    const pending = await remote.invoke('mako_round_publish', { bindingId, roundId, operationId: 'handback',
      expectedRevision: changed.projectRevision, renderBackend: 'cpu' });
    const feedback = '保留这个位置';
    // Agent 侧不暴露草稿版本，GUI 用自己的审片修订提交。
    expect(pending.reviewRevision).toBe('0');
    const { reviewRevision } = (await gui.collaboration.read(id)).rounds[0]!;
    await gui.collaboration.change(id, { action: 'draft', roundId, expectedReviewRevision: reviewRevision,
      notes: [], feedback });
    gui.dispose();
    gui = undefined;
    await backend.restart();
    gui = await connect();
    const handle = await gui.files.createHandle(path);
    const open = await gui.projects.open({ projectDirectoryHandleId: handle.handleId, access: 'readWrite' });
    const opened = await gui.jobs.waitForTerminal(open.jobId);
    expect(opened.state).toBe('succeeded');
    const { projectSessionId, projectRevision } = opened.result!;
    const { rounds } = await gui.collaboration.read(projectSessionId);
    expect(rounds).toHaveLength(1);
    expect(rounds[0]).toMatchObject({ state: 'pending', roundId, feedback, alignedRevision: projectRevision,
      projectRevision: changed.projectRevision, preview: { artifactId: pending.preview.artifactId } });
    expect((await gui.collaboration.frame(projectSessionId, pending.preview.artifactId, 0)).status).toBe(200);
  } finally {
    gui?.dispose();
    await backend.stop();
  }
}, 90_000);
