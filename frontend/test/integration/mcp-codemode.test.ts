import { execFile } from 'node:child_process';
import { mkdtemp } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import { MakoClient, MemoryIdentityStore } from '../../src/client';
import { startTestBackend } from '../support/backend';
import { makeWav } from '../support/fixtures';
import { testMcpPort } from '../support/mcp-agent';

const sdk = process.env.MAKO_PI_SDK;
it.skipIf(!sdk)('从独立 Pi 配置加载原生 CodeMode 并使用 Skill、编辑、图像及批注快照', async () => {
  const backend = await startTestBackend('mcp-codemode');
  let client: MakoClient | undefined;
  try {
    client = await MakoClient.connect(backend.provider, { identityStore: new MemoryIdentityStore(), environment: null });
    const audio = await client.assets.upload(new Blob([makeWav(1)]), { fileName: 'clip.wav' });
    const { projectSessionId: id } = await client.projects.create({
      name: 'CodeMode test', audioAssetId: audio.assetId,
      composition: { canvasWidth: 320, canvasHeight: 180, frameRateNumerator: 30, frameRateDenominator: 1, outputDurationUs: 1_000_000 },
    });
    const { endpoint } = await client.mcp.createGrant(id, true, { local: true, allowLibrary: true, port: await testMcpPort() });
    const cwd = await mkdtemp(join(backend.profile, 'pi-'));
    const runner = fileURLToPath(new URL('../support/pi-codemode.mjs', import.meta.url));
    const { stdout } = await promisify(execFile)(process.execPath, [runner, resolve(sdk!), endpoint, id], {
      cwd, env: {
        PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: cwd, USERPROFILE: cwd,
        PI_CODING_AGENT_DIR: join(cwd, 'agent'), TMPDIR: cwd, TMP: cwd, TEMP: cwd,
      }, timeout: 90_000,
    });
    expect(stdout).toContain('CodeMode verified');
    expect((await client.collaboration.read(id)).rounds[0]).toMatchObject({ state: 'pending', preview: { frameCount: 30 } });
  } finally {
    client?.dispose();
    await backend.stop();
  }
}, 120_000);
