// 显式设置 MAKO_MKFX_CLI 为本次发布的 mkfx 路径时，必须完成真实 CLI 与 GPU 的整条链路。
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { expect, it, vi } from 'vitest';
import { MakoClient, MemoryIdentityStore } from '../../src/client';
import {
  isTerminalJobState, micros, normalizeSeverity,
  type AssetResponse, type BackendDiagnostic, type EffectPackageInspectResponse, type FullTemplateDefinition,
  type ProjectCommandResponse, type ProjectPresetApplicationSnapshotResponse, type TemplateFullDetailResponse,
  type TemplateLibraryCommandResponse, type TemplateListResponse,
} from '../../src/protocol';
import { startTestBackend } from '../support/backend';
import { makeWav } from '../support/fixtures';
import { agent } from '../support/mcp-agent';

const cliPath = process.env.MAKO_MKFX_CLI;
const packageId = 'demo.local-mcp';
const exportId = 'demo-mcp';
const sample = { width: 320, height: 180, timeUs: '500000', renderBackend: 'gpu' };

async function packEffect(cwd: string) {
  const run = promisify(execFile);
  const cli = cliPath ? resolve(cliPath) : 'mkfx';
  const options = { cwd, timeout: 60_000, windowsHide: true };
  try {
    await run(cli, ['init', 'DemoMcp', '--template', 'visual', '--id', packageId], options);
  } catch (error) {
    if (!cliPath && (error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
  await run(cli, ['pack', 'DemoMcp', '--strict', '-o', 'dist'], options);
  return readFile(join(cwd, 'dist', 'DemoMcp.mkfx'));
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

it('本机 Agent 从 CLI 样包制作模板，预演、应用、替换并显式更新后同帧复核和验证', async ctx => {
  const backend = await startTestBackend('mcp-authoring');
  let client: MakoClient | undefined;
  try {
    client = await MakoClient.connect(backend.provider, { identityStore: new MemoryIdentityStore(), environment: null });
    const { backends } = await client.preview.renderBackends();
    const gpu = backends.some(b => b.renderBackend === 'gpu' && b.available);
    if (!gpu && !cliPath) return ctx.skip('SDK v2 预演需要 GPU');
    expect(gpu, '显式请求真实 CLI 联调时需要 GPU').toBe(true);
    const bytes = await packEffect(backend.profile);
    if (!bytes) return ctx.skip('未安装 mkfx。可用 MAKO_MKFX_CLI 指定发布产物');

    const { id, revision } = await createTimedProject(client);
    const grant = await client.mcp.createGrant(id, true, { local: true, allowLibrary: true });
    expect(grant.token).toBe('');
    const remote = agent(grant, 90_000);
    await remote.initialize();
    const attached = await remote.invoke('mako_attach');
    expect(attached).toMatchObject({ allowEdit: true, allowLibrary: true, local: true, project: { projectRevision: revision } });
    const { bindingId } = attached;
    const { roundId } = await remote.invoke('mako_round_begin', { bindingId, expectedRevision: revision, operationId: 'begin' });
    const round = { bindingId, roundId, expectedRevision: revision };
    const upload = { ...round, fileName: 'DemoMcp.mkfx' };
    const first = { ...upload, operationId: 'import-start', base64: bytes.subarray(0, 1024).toString('base64'), final: false };
    const partial = await remote.invoke('mako_asset_import', first);
    expect(partial.offset).toBe(1024);
    expect(await remote.invoke('mako_asset_import', first)).toEqual(partial);
    const asset: AssetResponse = await remote.invoke('mako_asset_import', {
      ...upload, operationId: 'import-finish', uploadId: partial.uploadId, offset: partial.offset,
      base64: bytes.subarray(partial.offset).toString('base64'),
    });
    expect(asset).toMatchObject({ size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') });
    const packageAssetId = asset.assetId;
    const inspected: EffectPackageInspectResponse = await remote.invoke('mako_mkfx_inspect', { bindingId, packageAssetId });
    expect(inspected).toMatchObject({ structureValid: true, packageId, reference: { kind: 'asset', packageAssetId } });
    expect(inspected.exports.some(e => e.id === exportId)).toBe(true);
    const compiled = await remote.invoke('mako_compile', { ...round, operationId: 'compile', packageAssetId, exportId });
    expect(compiled).toMatchObject({ succeeded: true, stale: false });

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
    const opacity = async (expectedRevision: string) => {
      const snapshot: ProjectPresetApplicationSnapshotResponse = await remote.invoke('mako_project_read', {
        bindingId, expectedRevision, view: 'snapshot', applicationId,
      });
      return JSON.parse(snapshot.definition.effectRecipes[0]!.parametersJson).glowOpacity;
    };
    expect(await opacity(applied.projectRevision)).toBe(1);
    const updated: ProjectCommandResponse = await remote.invoke('mako_edit', {
      ...next, operationId: 'update', edits: [{
        type: 'presetApplications.update', applicationId, templateLibraryId: libraryId, templateId, templateRevision: replaced.revision,
      }],
    });
    expect(updated.changed).toBe(true);
    expect(await opacity(updated.projectRevision)).toBe(0);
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
    await remote.invoke('mako_detach', { bindingId });
    expect((await client.mcp.status()).grants).toEqual([]);
  } finally {
    client?.dispose();
    await backend.stop();
  }
}, 180_000);
