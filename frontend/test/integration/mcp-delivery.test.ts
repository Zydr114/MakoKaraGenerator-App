import { createHash } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { MakoClient, MemoryIdentityStore } from '../../src/client';
import { isTerminalJobState, type AudioMatrixReport, type AudioModelsResponse } from '../../src/protocol';
import { startTestBackend } from '../support/backend';
import { makeWav } from '../support/fixtures';
import { agent, testMcpPort } from '../support/mcp-agent';

it('用户批准后按原修订导出两份 MP4，逐个下载并核对多文件报告', async ctx => {
  const backend = await startTestBackend('mcp-delivery');
  let client: MakoClient | undefined;
  try {
    client = await MakoClient.connect(backend.provider, { identityStore: new MemoryIdentityStore(), environment: null });
    const capabilities = await client.exportCapabilities();
    if (!capabilities.enabled || !capabilities.audioMatrixAvailable || !capabilities.rubberBandAvailable)
      return ctx.skip('隔离多文件验收需要支持音轨矩阵及升降调的导出部署');
    const audio = await client.assets.upload(new Blob([makeWav(1, 44100)]), { fileName: 'tone.wav' });
    const lyrics = await client.assets.upload(new Blob(['[00:00.00]<00:00.00>测试<00:01.00>\n']), { fileName: 'timed.lrc' });
    const { projectSessionId: id, projectRevision: expectedRevision } = await client.projects.create({
      name: 'MCP delivery', audioAssetId: audio.assetId, lyricsAssetId: lyrics.assetId,
      composition: { canvasWidth: 320, canvasHeight: 180, frameRateNumerator: 30, frameRateDenominator: 1, outputDurationUs: 1_000_000 },
    });
    const remote = agent(await client.mcp.createGrant(id, true, { local: true, port: await testMcpPort() }), 60_000);
    await remote.initialize();
    const { bindingId } = await remote.invoke('mako_attach');
    const base = { bindingId, expectedRevision };
    const { roundId } = await remote.invoke('mako_round_begin', { ...base, operationId: 'begin' });
    const { models }: AudioModelsResponse = await remote.invoke('mako_audio_models', { bindingId });
    expect(models.length).toBeGreaterThan(0);
    expect(models.every(item => !item.model.downloadUrl)).toBe(true);
    const audioMatrix = {
      outputMode: 'separateFiles', tracks: [{ recipe: 'original', semitones: 0 }, { recipe: 'original', semitones: 1 }],
    };
    const plan = await remote.invoke('mako_audio_plan', { bindingId, audioMatrix });
    expect(plan).toMatchObject({ separationStages: [], outputFileCount: 2, videoRenderCount: 1 });
    await remote.invoke('mako_round_publish', { ...base, roundId, operationId: 'publish' });
    const review = (await client.collaboration.read(id)).rounds[0]!;
    const start = {
      ...base, kind: 'export', format: 'opaqueMp4', audioMatrix, includeAudio: true,
      quality: 'draft', videoEncoder: 'software', verificationMode: 'fullDecode', operationId: 'deliver',
    };
    await expect(remote.invoke('mako_job_start', { ...start, operationId: 'premature' })).rejects.toThrow('sessionConflict');
    await client.collaboration.change(id, { roundId, action: 'approve', expectedReviewRevision: review.reviewRevision });
    const { jobId } = await remote.invoke('mako_job_start', start);
    expect((await remote.invoke('mako_job_start', start)).jobId).toBe(jobId);
    const job = await vi.waitUntil(async () => {
      const { job } = await remote.invoke('mako_job_read', { bindingId, jobId });
      return isTerminalJobState(job.state) && job;
    }, { interval: 250, timeout: 180_000 });
    expect(job.state, job.failureCode ?? job.error?.message).toBe('succeeded');
    expect(JSON.stringify(job)).not.toContain(audio.assetId);
    const read = (view: string, args: object = {}) => remote.invoke('mako_job_read', { bindingId, jobId, view, ...args });
    const { report } = await read('result');
    expect(report).toMatchObject({ format: 'opaqueMp4', strictlyVerified: true, decodedFrames: 30,
      audioMatrix: { fileSet: 'files-v1', outputMode: 'separateFiles', plan } });
    const { files }: AudioMatrixReport = report.audioMatrix;
    expect(files).toHaveLength(2);
    expect(files[0]!.sha256).not.toBe(files[1]!.sha256);
    await expect(read('content')).rejects.toThrow('exportArtifactNotFound');
    for (const { fileName, sha256, sizeBytes } of files) {
      const hash = createHash('sha256');
      let offset = 0;
      do {
        const chunk = await read('content', { fileName, offset });
        const bytes = Buffer.from(chunk.base64, 'base64');
        if (offset === 0) expect(bytes.toString('ascii', 4, 8)).toBe('ftyp');
        expect(bytes.length).toBeGreaterThan(0);
        hash.update(bytes);
        expect(chunk).toMatchObject({ sha256, size: sizeBytes, offset, contentType: 'video/mp4',
          nextOffset: offset + bytes.length, final: offset + bytes.length === sizeBytes });
        offset = chunk.nextOffset;
      } while (offset < sizeBytes);
      expect(offset).toBe(sizeBytes);
      expect(hash.digest('hex')).toBe(sha256);
    }
    expect((await client.collaboration.read(id)).rounds[0]).toMatchObject({ state: 'approved', roundId });
    await remote.invoke('mako_detach', { bindingId });
  } finally {
    client?.dispose();
    await backend.stop();
  }
}, 240_000);
