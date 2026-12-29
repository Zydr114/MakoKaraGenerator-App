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

it.each(DEMOS)('首页示例 $label 使用静音、逐字及注音时间和可编辑的独立会话', async ({ value: kind, label }) => {
  const session = await openDemoProject(client, kind, () => undefined);
  const { projectSessionId: id, latestRevision: revision } = session;
  try {
    const introUs = { classic: 2_000_000, neon: 500_000, credits: 4_000_000 }[kind];
    const durationSec = { classic: 15, neon: 14, credits: 21 }[kind];
    expect(session.state.summary).toMatchObject({
      name: '雪为何色 · ' + label, hasPath: false, isDirty: true, isReadOnly: false,
      lyricsLineCount: 5, audioDurationUs: durationSec * 1_000_000,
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
      'からん ころん', 'いつか ぶつけ合い戯れた 結晶', '燃えるように綺麗な', '瞳模様をずっと 見ていた', '混ざり合っていくんだ',
    ]);
    // 相对于第一字的微秒时间。原稿第 2、4 行在上一行唱完之前开始，首字另有独立时间。
    expect(lines.map(line => [line.startUs! - introUs, line.endUs! - introUs])).toEqual([
      [0, 1256927], [1081163, 5211163], [5407468, 7250124], [7221163, 10491163], [10640385, 12605927],
    ]);
    const boundaries = [
      [0, 110664, 223883, 550366, 849720, 1043963, 1256927],
      [1256927, 1504112, 1589291, 2042134, 2225106, 2381074, 2543586, 2712327, 3054633, 3210600, 3556267, 3898031, 4248415, 5069897],
      [5407468, 5555178, 5704604, 5919351, 6077124, 6273969, 6403618, 6559566, 6917750, 7250124],
      [7250124, 7747902, 7914746, 8425663, 8603188, 8728530, 8899340, 9074007, 9241379, 9370315, 9560992, 10276249],
      [10640385, 10819869, 10946016, 11211946, 11372769, 11587597, 11841669, 11966819, 12086283, 12301635, 12605927],
    ];
    for (const [i, line] of lines.entries()) {
      const times = boundaries[i]!.map(us => us + introUs);
      expect(line.tokens.map(t => [t.startUs, t.endUs])).toEqual(times.slice(1).map((end, j) => [times[j], end]));
    }
    // 每组注音覆盖对应原字，逐段检查多音节的分界点。
    const readings = lines.flatMap(line => line.ruby.map(({ baseTokenId, segments }) => {
      const base = line.tokens.find(t => t.id === baseTokenId)!;
      let start = base.startUs!;
      for (const segment of segments) {
        expect(segment.time.startUs).toBe(String(start));
        start = Number(segment.time.endUs);
      }
      expect(start).toBe(base.endUs);
      return [base.text, segments.map(s => s.text), ...segments.slice(1).map(s => Number(s.time.startUs) - introUs)];
    }));
    expect(readings).toEqual([
      ['合', ['あ']], ['戯', ['じゃ']], ['結', ['け', 'っ'], 4015859], ['晶', ['しょ', 'う'], 4368986],
      ['燃', ['も']], ['綺', ['き']], ['麗', ['れ', 'い'], 6715877],
      ['瞳', ['ひ', 'と', 'み'], 7410370, 7564903], ['模', ['も']], ['様', ['よ', 'う'], 8072276], ['見', ['み']],
      ['混', ['ま']], ['合', ['あ']],
    ]);
    const scene = await client.projects.orchestration(id, revision);
    expect(scene.songFields).toMatchObject([
      { id: 'title', value: '雪为何色' }, { id: 'artist', name: '演唱', value: 'Kotoha' },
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
      expect(ranges).toContainEqual(expect.objectContaining({ startUs: '16605927', endUs: '21000000' }));
    } else {
      const style = await client.projects.style(id, { kind: 'branch', branchId: session.state.branchId }, revision);
      expect(style.staticHierarchy.sung.fill.kind).toBe('gradient');
      expect(style.staticHierarchy.wipe.highlight).toBeTruthy();
    }
    for (const timeUs of [0, introUs + 3_000_000, ...(kind === 'credits' ? [18_000_000] : [])]) {
      const still = await client.preview.renderStill({ projectSessionId: id, sourceRevision: revision, timeUs: micros(timeUs), size: { width: 320, height: 180 } });
      expect(still.verified).toBe(true);
    }
    expect((await session.command({ type: 'project.rename', name: '个人副本' }))?.changed).toBe(true);
  } finally {
    session.dispose();
    await closeProject(client, id, 'discard');
  }
});
