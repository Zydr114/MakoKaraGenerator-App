// 显式设置 MAKO_MKFX_CLI 为本次发布的 mkfx 路径时，必须完成真实 CLI 与 GPU 的整条链路。
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants, copyFile, readFile, unlink, writeFile } from 'node:fs/promises';
import { basename, isAbsolute, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { expect, it, vi } from 'vitest';
import { MakoClient, MemoryIdentityStore } from '../../src/client';
import {
  isTerminalJobState, micros, normalizeSeverity,
  type AssetResponse, type BackendDiagnostic, type EffectPackageInspectResponse, type FullTemplateDefinition,
  type ProjectCommandResponse, type ProjectPresetApplicationSnapshotResponse, type TemplateFullDetailResponse, type ReviewRoundDto,
  type TemplateLibraryCommandResponse, type TemplateListResponse,
} from '../../src/protocol';
import { startTestBackend } from '../support/backend';
import { makeWav } from '../support/fixtures';
import { agent, testMcpPort } from '../support/mcp-agent';

const cliPath = process.env.MAKO_MKFX_CLI;
const packageId = 'demo.local-mcp';
const exportId = 'demo-mcp';
const sample = { width: 320, height: 180, timeUs: '500000', renderBackend: 'gpu' };

const run = promisify(execFile);
const cli = cliPath ? resolve(cliPath) : 'mkfx';

async function packEffect(cwd: string, output: string) {
  await run(cli, ['pack', 'DemoMcp', '--strict', '-o', output], { cwd, timeout: 60_000, windowsHide: true });
  return join(cwd, output, 'DemoMcp.mkfx');
}

async function initEffect(cwd: string) {
  const options = { cwd, timeout: 60_000, windowsHide: true };
  try {
    await run(cli, ['init', 'DemoMcp', '--template', 'visual', '--id', packageId], options);
  } catch (error) {
    if (!cliPath && (error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
  return packEffect(cwd, 'dist');
}

function higherLift(source: string) {
  const modified = source.replace('-data.LiftPx * envelope', '-(data.LiftPx + 26.0) * envelope');
  expect(modified).not.toBe(source);
  return modified;
}

async function changeSource(cwd: string) {
  const path = join(cwd, 'DemoMcp', 'package', 'src', 'DemoMcp.cs');
  await writeFile(path, higherLift(await readFile(path, 'utf8')));
  await run(cli, ['refresh', 'DemoMcp'], { cwd, timeout: 60_000, windowsHide: true });
  return packEffect(cwd, 'revised');
}

type Round = { bindingId: string; roundId: string; expectedRevision: string };

async function compilePackage(remote: ReturnType<typeof agent>, round: Round, version: string, archive: string, inboxPath: string) {
  const { bindingId } = round;
  expect(isAbsolute(inboxPath)).toBe(true);
  const bytes = await readFile(archive);
  const expectedSha256 = createHash('sha256').update(bytes).digest('hex');
  const relativePath = basename(archive);
  const copy = join(inboxPath, relativePath);
  const request = { ...round, operationId: version + '-import', relativePath, expectedSha256 };
  let asset: AssetResponse;
  await copyFile(archive, copy, constants.COPYFILE_EXCL);
  try {
    asset = await remote.invoke('mako_asset_import', request);
  } finally {
    await unlink(copy);
  }
  // 清理临时副本后，重试和编译仍只使用本次导入的素材。
  expect(asset).toMatchObject({ fileName: relativePath, size: bytes.length, sha256: expectedSha256 });
  expect(await remote.invoke('mako_asset_import', request)).toEqual(asset);
  const packageAssetId = asset.assetId;
  const block = await remote.invoke('mako_asset_read', { bindingId, assetId: packageAssetId });
  expect(block).toMatchObject({ final: true, size: bytes.length, sha256: expectedSha256 });
  expect(Buffer.from(block.base64, 'base64').equals(bytes)).toBe(true);
  const inspected: EffectPackageInspectResponse = await remote.invoke('mako_mkfx_inspect', { bindingId, packageAssetId });
  expect(inspected).toMatchObject({ structureValid: true, packageId, reference: { kind: 'asset', packageAssetId } });
  expect(inspected.exports.some(e => e.id === exportId)).toBe(true);
  const compiled = await remote.invoke('mako_compile', { ...round, operationId: version + '-compile', packageAssetId, exportId });
  expect(compiled).toMatchObject({ succeeded: true, stale: false });
  return inspected;
}

// Pure MCP never touches a package file, a local CLI or a pre-existing GUI draft.
function draftAuthor(remote: ReturnType<typeof agent>) {
  let head: { draftId: string; draftRevision: string; sourceRevision: string };
  return async (round: Round, version: 'original' | 'revised'): Promise<EffectPackageInspectResponse> => {
    const { bindingId } = round;
    const write = (action: string, input: object) => remote.invoke('mako_draft_write', {
      ...round, action, operationId: version + '-' + action, ...input,
    });
    const exact = () => ({ draftId: head.draftId, expectedDraftRevision: head.draftRevision, sourceRevision: head.sourceRevision });
    if (version === 'original') {
      const sdk = await remote.invoke('mako_describe', { bindingId, sdkQuery: 'BeatClock.Phase', exact: true });
      expect(sdk.results).toContainEqual(expect.objectContaining({ name: 'Phase', apiRequirement: 'sdk.api.2.10.r1' }));
      head = await write('scaffold', { template: 'visual', name: 'DemoMcp', packageId });
      expect(head).toMatchObject({ packageId, exportId, canCompile: true });
    } else {
      const contents = await remote.invoke('mako_draft_read', { bindingId, ...exact(), view: 'files' });
      const file = contents.files.find((item: { role: string }) => item.role === 'csharp');
      const previous = head;
      head = await write('update', { ...exact(), files: [{ path: file.path, text: higherLift(file.text) }] });
      expect(head.sourceRevision).not.toBe(previous.sourceRevision);
      expect(head.draftId).toBe(previous.draftId);
    }
    const compiled = await write('compile', exact());
    expect(compiled).toMatchObject({ succeeded: true, stale: false });
    if (version === 'original') {
      const status = await remote.invoke('mako_draft_read', { bindingId, draftId: head.draftId });
      const example = status.sampleOptions.samples[0];
      const target = { bindingId, ...exact(), sampleId: example.sampleId, targetKey: example.targets[0].key,
        sourceRevision: status.configuration.sourceRevision, renderBackend: 'gpu' };
      expect(target.sourceRevision).toBe(head.sourceRevision);
      const result = await remote.frame('mako_draft_sample', { ...target, width: 320, height: 180, timeUs: '1000000' });
      expect(result.pngWidth).toBe(320);
      const { jobId } = await remote.invoke('mako_draft_validate', { ...round, ...target, operationId: 'workshop' });
      const finished = await vi.waitUntil(async () => {
        const { job } = await remote.invoke('mako_validation_read', { bindingId, jobId });
        return isTerminalJobState(job.state) && job;
      }, { timeout: 90_000, interval: 500 });
      expect(finished).toMatchObject({ state: 'succeeded', validationResult: { passed: true } });
    }
    const asset = await write('export', exact());
    const archive = await remote.invoke('mako_draft_read', { bindingId, ...exact(), view: 'package' });
    expect(archive.final).toBe(true);
    expect(createHash('sha256').update(Buffer.from(archive.base64, 'base64')).digest('hex')).toBe(asset.sha256);
    const inspected = await remote.invoke('mako_mkfx_inspect', { bindingId, packageAssetId: asset.assetId });
    expect(inspected).toMatchObject({ structureValid: true, packageId, reference: { kind: 'asset', packageAssetId: asset.assetId } });
    return inspected;
  };
}

async function publish(gui: MakoClient, id: string, remote: ReturnType<typeof agent>, round: Round, summary: string) {
  const published = await remote.invoke('mako_round_publish', {
    ...round, operationId: 'publish-' + round.roundId, renderBackend: 'gpu', summary,
  });
  expect(published.state).toBe('pending');
  const ready = (await gui.collaboration.read(id)).rounds[0]!;
  expect(ready.preview?.artifactId).toBe(published.preview.artifactId);
  expect(ready.film).toBeUndefined();
  expect(ready.projectRevision).toBe(round.expectedRevision);
  expect(ready.preview).toMatchObject({ frameCount: 48, fpsNumerator: 24, fpsDenominator: 1, hasAudio: true });
  return ready;
}

async function reviewFrame(remote: ReturnType<typeof agent>, bindingId: string, review: ReviewRoundDto) {
  const { artifactId, sourceSha256, width, height } = review.preview!;
  const frame = await remote.frame('mako_review_frame', { bindingId, roundId: review.roundId, artifactId, frameIndex: 12 });
  expect(frame).toMatchObject({
    artifactId, sourceSha256, frameIndex: 12, timeUs: sample.timeUs, projectRevision: review.projectRevision,
    pngWidth: width, pngHeight: height,
  });
  return frame.pngSha256;
}

async function createTimedProject(client: MakoClient) {
  const audio = await client.assets.upload(new Blob([makeWav(2)]), { fileName: 'sample.wav' });
  const lyrics = await client.assets.upload(new Blob(['[00:00.10]光\n[00:01.20]影\n']), { fileName: 'sample.lrc' });
  const { projectSessionId: id, projectRevision } = await client.projects.create({
    name: 'MCP authoring', audioAssetId: audio.assetId, lyricsAssetId: lyrics.assetId, splitRule: 2,
    composition: { canvasWidth: 640, canvasHeight: 360, frameRateNumerator: 24, frameRateDenominator: 1, outputDurationUs: 2_000_000 },
  });
  const { primaryBranchId: branchId } = await client.projects.branches(id, projectRevision);
  const lines = await client.projects.allLines(id, branchId, projectRevision);
  const timing = await client.projects.command(id, {
    type: 'lyrics.setTokenTimes',
    changes: lines.map((line, index) => ({
      target: { branchId, lineId: line.id, tokenId: line.tokens[0]!.id },
      startUs: micros(index === 0 ? 100_000 : 1_200_000), endUs: micros(index === 0 ? 900_000 : 1_900_000),
    })),
  });
  return { id, revision: timing.projectRevision };
}

it.for(['MCP', 'CLI'])('本机 Agent 用 %s 制作模板，按区间批注改源码，更新后对比两轮快照', { timeout: 360_000 }, async (mode, ctx) => {
  const backend = await startTestBackend('mcp-authoring');
  let client: MakoClient | undefined;
  try {
    client = await MakoClient.connect(backend.provider, { identityStore: new MemoryIdentityStore(), environment: null });
    const { backends } = await client.preview.renderBackends();
    const gpu = backends.some(b => b.renderBackend === 'gpu' && b.available);
    if (!gpu && !cliPath) return ctx.skip('SDK v2 预演需要 GPU');
    expect(gpu, '显式请求真实 CLI 联调时需要 GPU').toBe(true);
    const archive = mode === 'CLI' ? await initEffect(backend.profile) : undefined;
    if (mode === 'CLI' && !archive) return ctx.skip('未安装 mkfx。可用 MAKO_MKFX_CLI 指定发布产物');

    const { id, revision } = await createTimedProject(client);
    const grant = await client.mcp.createGrant(id, true, { local: true, allowLibrary: true, port: await testMcpPort() });
    expect(grant.token).toBe('');
    const remote = agent(grant, 90_000);
    await remote.initialize();
    const attached = await remote.invoke('mako_attach');
    expect(attached).toMatchObject({ allowEdit: true, allowLibrary: true, local: true, project: { projectRevision: revision } });
    const { bindingId } = attached;
    const { roundId } = await remote.invoke('mako_round_begin', { bindingId, expectedRevision: revision, operationId: 'begin' });
    const round = { bindingId, roundId, expectedRevision: revision };
    if (mode === 'MCP') {
      const read = (view: string, params = {}) => remote.invoke('mako_project_read', { bindingId, expectedRevision: revision, view, ...params });
      const scene = await read('measurements', { timeUs: sample.timeUs });
      expect(scene).toMatchObject({ mode: 'time', timeUs: sample.timeUs, canvasWidth: 640, canvasHeight: 360 });
      expect(scene.elements.length).toBeGreaterThan(0);
      const fonts = await read('fonts', { limit: 3 });
      expect(fonts.families.length).toBeGreaterThan(0);
      const glyphs = await remote.invoke('mako_evaluate', { bindingId, expectedRevision: revision,
        kind: 'font', text: '光', family: fonts.families[0] });
      expect(glyphs).toHaveProperty('resolvedFamily');
      const { waveform } = await read('waveform');
      expect(waveform.available).toBe(true);
      const peaks = await read('waveformPeaks', { waveformId: waveform.waveformId, level: 0, offset: 0, limit: 1 });
      expect(peaks.peaks).toHaveLength(1);
      expect(peaks.peaks[0][0]).toBeLessThanOrEqual(peaks.peaks[0][1]);
    }
    const author = draftAuthor(remote);
    const inspected = archive ? await compilePackage(remote, round, 'original', archive, attached.localFiles.inboxPath)
      : await author(round, 'original');

    const list = async (libraryId: string): Promise<TemplateListResponse> =>
      remote.invoke('mako_template_read', { bindingId, view: 'list', libraryId });
    const builtin: TemplateFullDetailResponse = await remote.invoke('mako_template_read', {
      bindingId, view: 'detail', libraryId: 'builtin', libraryRevision: (await list('builtin')).revision,
      templateId: 'builtin:line-classic',
    });
    expect(builtin).toMatchObject({ definitionFormat: 'full', definition: { packages: [] } });
    const definition: FullTemplateDefinition = {
      name: 'MCP sample', kind: 'composite', style: builtin.definition.style, properties: [], packages: [inspected.reference],
      effectRecipes: [{
        recipeId: 'glow', name: 'Glow', target: 'application', packageId, revision: inspected.packageRevision, exportId,
        parametersJson: '{"glowOpacity":1}', overlayLayer: 'package', enabled: true, readScope: 'boundSources',
        fixedSeed: '42', branchInput: null, configurationId: null,
      }],
    };
    const libraryId = 'personal';
    const created: TemplateLibraryCommandResponse = await remote.invoke('mako_template_write', {
      ...round, operationId: 'create', libraryRevision: (await list(libraryId)).revision,
      command: { type: 'create', definitionFormat: 'full', definition },
    });
    const { templateId, revision: libraryRevision } = created;
    const saved: TemplateFullDetailResponse = await remote.invoke('mako_template_read', {
      bindingId, view: 'detail', libraryId, libraryRevision, templateId,
    });
    const targets = [{ kind: 'project' }];
    const candidate = await remote.frame('mako_template_preview', {
      ...round, ...sample, operationId: 'preview', libraryId, libraryRevision, templateId,
      templateRevision: saved.summary.templateRevision, targets,
    });
    expect(candidate).toMatchObject(sample);
    expect((await remote.invoke('mako_status', { bindingId })).project.projectRevision).toBe(revision);

    const applied: ProjectCommandResponse = await remote.invoke('mako_edit', {
      ...round, operationId: 'apply', edits: [{
        type: 'presetApplications.apply', templateLibraryId: libraryId, templateId, templateRevision: libraryRevision, targets,
      }],
    });
    const applicationId = applied.editResults?.[0]?.presetApplicationResult?.applicationIds[0];
    expect(applicationId).toBeTruthy();
    const frame = async (expectedRevision: string) => {
      const image = await remote.frame('mako_frame', { bindingId, expectedRevision, ...sample });
      expect(image).toMatchObject({ ...sample, sourceRevision: expectedRevision, inspection: { prepared: true } });
      expect(image.inspection.effects).toContainEqual(expect.objectContaining({ packageId, exportId }));
      expect(image.diagnostics.filter((d: BackendDiagnostic) => normalizeSeverity(d.severity) === 'error')).toEqual([]);
      return image.sha256;
    };
    const before = await frame(applied.projectRevision);
    const next = { ...round, expectedRevision: applied.projectRevision };
    const replacement = {
      ...saved.definition,
      effectRecipes: saved.definition.effectRecipes.map(recipe => ({ ...recipe, parametersJson: '{"glowOpacity":0}' })),
    };
    const replaced = await remote.invoke('mako_template_write', {
      ...next, operationId: 'replace', libraryRevision,
      command: { type: 'replace', templateId, definitionFormat: 'full', definition: replacement },
    });
    expect(replaced.backupId).toBeTruthy();
    expect(replaced.revision).not.toBe(libraryRevision);
    const fixedRecipe = async (expectedRevision: string) => {
      const snapshot: ProjectPresetApplicationSnapshotResponse = await remote.invoke('mako_project_read', {
        bindingId, expectedRevision, view: 'snapshot', applicationId,
      });
      return snapshot.definition.effectRecipes[0]!;
    };
    expect(JSON.parse((await fixedRecipe(applied.projectRevision)).parametersJson).glowOpacity).toBe(1);
    const updated: ProjectCommandResponse = await remote.invoke('mako_edit', {
      ...next, operationId: 'update', edits: [{
        type: 'presetApplications.update', applicationId, templateLibraryId: libraryId, templateId, templateRevision: replaced.revision,
      }],
    });
    expect(updated.changed).toBe(true);
    const initialRecipe = await fixedRecipe(updated.projectRevision);
    expect(JSON.parse(initialRecipe.parametersJson).glowOpacity).toBe(0);
    expect(await frame(updated.projectRevision)).not.toBe(before);

    const { jobId } = await remote.invoke('mako_validate', {
      ...round, operationId: 'validate', expectedRevision: updated.projectRevision, framesPerOutput: 2, renderBackend: 'gpu',
    });
    const result = await vi.waitUntil(async () => {
      const page = await remote.invoke('mako_validation_read', { bindingId, jobId });
      return isTerminalJobState(page.job.state) && page;
    }, { timeout: 90_000, interval: 500 });
    expect(result.job).toMatchObject({ state: 'succeeded', validationResult: { passed: true, opaqueFrames: 2, transparentFrames: 2 } });
    expect(result.page).toBeDefined();

    const firstRound = { ...round, expectedRevision: updated.projectRevision };
    const firstReview = await publish(client, id, remote, firstRound, '使用本轮制作的效果包，关闭辉光。');
    const firstPng = await reviewFrame(remote, bindingId, firstReview);
    const feedback = '保留现有参数，唱到每个字时比现在多上移 26 像素。';
    const note = { annotationId: 'lift', scope: 'application', intent: 'change', applicationId: applicationId!,
      frameIndex: 12, endFrameIndex: 23, text: '这一段上移' } as const;
    const draft = await client.collaboration.change(id, {
      roundId, action: 'draft', expectedReviewRevision: firstReview.reviewRevision, notes: [note], feedback,
    });
    await client.collaboration.change(id, {
      roundId, action: 'submit', expectedReviewRevision: draft.rounds[0]!.reviewRevision,
    });
    const submitted = await remote.invoke('mako_review_read', { bindingId, roundId });
    expect(submitted).toMatchObject({ state: 'submitted', feedback, notes: [{ ...note, timeUs: '500000', endTimeUs: '958333' }] });
    const second = await remote.invoke('mako_round_begin', {
      bindingId, operationId: 'second', expectedRevision: updated.projectRevision, parentRoundId: roundId,
      submittedReviewRevision: submitted.submittedReviewRevision,
    });
    const secondRound = { ...firstRound, roundId: second.roundId };
    const revised = archive ? await compilePackage(remote, secondRound, 'revised', await changeSource(backend.profile), attached.localFiles.inboxPath)
      : await author(secondRound, 'revised');
    expect(revised.packageRevision).not.toBe(inspected.packageRevision);

    // 两轮送审保持同一模板、参数和应用，只切换包的源码修订。
    const revisedDefinition: FullTemplateDefinition = {
      ...replacement, packages: [revised.reference],
      effectRecipes: replacement.effectRecipes.map(recipe => ({ ...recipe, revision: revised.packageRevision })),
    };
    const savedAgain = await remote.invoke('mako_template_write', {
      ...secondRound, operationId: 'replace-source', libraryRevision: replaced.revision,
      command: { type: 'replace', templateId, definitionFormat: 'full', definition: revisedDefinition },
    });
    expect(savedAgain.backupId).toBeTruthy();
    expect(savedAgain.revision).not.toBe(replaced.revision);
    expect(await fixedRecipe(updated.projectRevision)).toEqual(initialRecipe);
    const changed: ProjectCommandResponse = await remote.invoke('mako_edit', {
      ...secondRound, operationId: 'update-source', edits: [{
        type: 'presetApplications.update', applicationId, templateLibraryId: libraryId, templateId, templateRevision: savedAgain.revision,
      }],
    });
    expect(changed.changed).toBe(true);
    expect(await fixedRecipe(changed.projectRevision)).toMatchObject({
      revision: revised.packageRevision, parametersJson: initialRecipe.parametersJson,
    });
    const secondReview = await publish(client, id, remote,
      { ...secondRound, expectedRevision: changed.projectRevision }, '调整效果包内的上移动画，模板参数保持不变。');
    expect(secondReview.parentRoundId).toBe(roundId);
    expect(secondReview.preview!.artifactId).not.toBe(firstReview.preview!.artifactId);
    expect(await reviewFrame(remote, bindingId, secondReview)).not.toBe(firstPng);
    expect(await reviewFrame(remote, bindingId, firstReview)).toBe(firstPng);
    const final = await client.collaboration.change(id, {
      action: 'approve', roundId: second.roundId, expectedReviewRevision: secondReview.reviewRevision,
    });
    expect(final.rounds.map(r => r.state)).toEqual(['approved', 'submitted']);
    await remote.invoke('mako_detach', { bindingId });
    expect((await client.mcp.status()).grants).toEqual([]);
  } finally {
    client?.dispose();
    await backend.stop();
  }
});
