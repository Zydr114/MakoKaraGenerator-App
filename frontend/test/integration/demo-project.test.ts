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

it.each(DEMOS)('首页示例 $label 使用静音、TTML 原始逐字时间和可编辑的独立会话', async ({ value: kind, label }) => {
  const session = await openDemoProject(client, kind, () => undefined);
  const { projectSessionId: id, latestRevision: revision } = session;
  try {
    const introMs = { classic: 2000, neon: 250, credits: 4000 }[kind];
    const durationSec = { classic: 14, neon: 12, credits: 20 }[kind];
    expect(session.state.summary).toMatchObject({
      name: '雪は何色 · ' + label, hasPath: false, isDirty: true, isReadOnly: false,
      lyricsLineCount: 4, audioDurationUs: durationSec * 1_000_000,
    });
    const resources = await client.projects.resourcesAll(id, revision);
    const audio = resources.find(r => r.kind === 'media' && r.roles.some(role => /audio/i.test(role)));
    expect(audio?.preparationStatus).toBe('prepared');
    const wav = await client.fetchBinary(audio!.contentUrl!);
    const pcm = new Int16Array(await wav.blob!.arrayBuffer(), 44);
    expect(pcm).toHaveLength(durationSec * 16_000);
    expect(pcm.every(sample => sample === 0)).toBe(true);

    const { lines } = session.state;
    expect(lines.map(line => line.text)).toEqual([
      'いつか ぶつけ合い戯れた 結晶', '燃えるように綺麗な', '瞳模様をずっと見ていた', '混ざり合っていくんだ',
    ]);
    // 从 L2 首字算起，检查每个原字的起止时间及两处句间停顿。
    const boundaries = [
      [0, 300, 400, 870, 1090, 1270, 1410, 1620, 1880, 2100, 2400, 2720, 3050, 3940],
      [4150, 4380, 4570, 4760, 4920, 5080, 5240, 5460, 5770, 6050],
      [6050, 6630, 6860, 7210, 7430, 7590, 7750, 7910, 8090, 8250, 8400, 9280],
      [9340, 9560, 9890, 10100, 10270, 10430, 10550, 10810, 10970, 11140, 11500],
    ];
    for (const [i, line] of lines.entries()) {
      const times = boundaries[i]!.map(ms => (ms + introMs) * 1000);
      expect(line.tokens.map(t => [t.startUs, t.endUs])).toEqual(times.slice(1).map((end, j) => [times[j], end]));
    }
    const scene = await client.projects.orchestration(id, revision);
    expect(scene.songFields).toMatchObject([
      { id: 'title', value: '雪は何色' }, { id: 'ttmlAuthor', value: 'smzase' },
    ]);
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
      expect(ranges).toContainEqual(expect.objectContaining({ startUs: '15500000', endUs: '20000000' }));
    } else {
      const style = await client.projects.style(id, { kind: 'branch', branchId: session.state.branchId }, revision);
      expect(style.staticHierarchy.sung.fill.kind).toBe('gradient');
      expect(style.staticHierarchy.wipe.highlight).toBeTruthy();
    }
    for (const timeUs of kind === 'credits' ? [0, 5_250_000, 17_000_000] : [0, 2_500_000]) {
      const still = await client.preview.renderStill({ projectSessionId: id, sourceRevision: revision, timeUs: micros(timeUs), size: { width: 320, height: 180 } });
      expect(still.verified).toBe(true);
    }
    expect((await session.command({ type: 'project.rename', name: '个人副本' }))?.changed).toBe(true);
  } finally {
    session.dispose();
    await closeProject(client, id, 'discard');
  }
});
