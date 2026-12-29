import { afterAll, beforeAll, expect, it } from 'vitest';
import { MakoClient, MemoryIdentityStore } from '../../src/client';
import { DEMOS } from '../../src/editor/home/demo-options';
import { openDemoProject } from '../../src/editor/home/demo-project';
import { closeProject } from '../../src/editor/session/project-files';
import { micros } from '../../src/protocol';
import { startTestBackend, type TestBackend } from '../support/backend';

let backend: TestBackend;
let client: MakoClient;

beforeAll(async () => {
  backend = await startTestBackend('demo');
  client = await MakoClient.connect(backend.provider, { identityStore: new MemoryIdentityStore(), environment: null, jobPollIntervalMs: 250 });
});

afterAll(async () => {
  client?.dispose();
  await backend?.stop();
});

it.each(DEMOS.map(item => item.value))('首页示例 %s 使用真实逐字时间、可编辑场景和独立会话', async kind => {
  const session = await openDemoProject(client, kind, () => undefined);
  const { projectSessionId: id, latestRevision: revision } = session;
  try {
    expect(session.state.summary).toMatchObject({ hasPath: false, isDirty: true, isReadOnly: false, lyricsLineCount: 4 });
    const { lines } = session.state;
    expect(lines).toHaveLength(4);
    for (const line of lines) {
      expect(line.tokens).toHaveLength(6);
      for (const token of line.tokens) expect(token.endUs! - token.startUs!).toBe(500_000);
    }
    const scene = await client.projects.orchestration(id, revision);
    const [program] = scene.programs;
    if (kind === 'classic') {
      expect(program?.recognizedLayoutPreset).toBe('KaraokeDouble');
      expect(program?.leadIns).toMatchObject([{ startUs: '0', endUs: '2000000' }]);
    } else if (kind === 'credits') {
      const stack = scene.nodes.find(node => node.layout?.kind === 'Stack');
      expect(stack).toBeDefined();
      expect(scene.nodes.filter(node => node.parentId === stack!.id)).toHaveLength(2);
      expect(scene.nodes.filter(node => node.textBlock)).toHaveLength(4);
      const ranges = scene.nodes.filter(node => node.textBlock).map(node => node.textBlockRange!);
      expect(ranges.every(range => BigInt(range.endUs) > BigInt(range.startUs))).toBe(true);
      expect(ranges).toContainEqual(expect.objectContaining({ startUs: '16000000', endUs: '20000000' }));
    } else {
      const style = await client.projects.style(id, { kind: 'branch', branchId: session.state.branchId }, revision);
      expect(style.staticHierarchy.sung.fill.kind).toBe('gradient');
      expect(style.staticHierarchy.wipe.highlight).toBeTruthy();
    }
    for (const timeUs of [0, 5_250_000]) {
      const still = await client.preview.renderStill({ projectSessionId: id, sourceRevision: revision, timeUs: micros(timeUs), size: { width: 320, height: 180 } });
      expect(still.verified).toBe(true);
    }
    expect((await session.command({ type: 'project.rename', name: '个人副本' }))?.changed).toBe(true);
  } finally {
    session.dispose();
    await closeProject(client, id, 'discard');
  }
});
