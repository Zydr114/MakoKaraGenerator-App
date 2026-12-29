import type { MakoClient } from '../../client';
import { micros, type Composition, type ProjectEditCommand, type StyleChange, type StyleColor } from '../../protocol';
import { basicLayoutFields, LAYOUT_PRESETS } from '../model/orchestration';
import { DEFAULT_GLOW, DEFAULT_HIGHLIGHT, gradientFrom } from '../model/template-groups';
import { EditorSession } from '../session/editor-session';
import { closeProject, createProject, type ProgressReporter } from '../session/project-files';
import { createBlock, createRow, fieldSpan, textSpan } from '../text-blocks/draft';

export type DemoKind = 'classic' | 'neon' | 'credits';

const LINES = ['汽笛轻轻响起', '海面揉碎晨星', '灯塔眨着眼睛', '小船驶入黎明'];
const HEIGHT = 1080;
const BEAT_MS = 500;

// 在本地生成单声道练习节拍。每拍开头是一次短促的噪声点击，字与波形上的峰值对齐。
function clickTrack(durationMs: number) {
  const rate = 16_000;
  const frames = durationMs * rate / 1000;
  const pcm = new DataView(new ArrayBuffer(44 + frames * 2));
  const ascii = (at: number, text: string) => new Uint8Array(pcm.buffer, at, text.length).set(new TextEncoder().encode(text));
  ascii(0, 'RIFF');
  pcm.setUint32(4, 36 + frames * 2, true);
  ascii(8, 'WAVEfmt ');
  pcm.setUint32(16, 16, true);
  pcm.setUint16(20, 1, true);
  pcm.setUint16(22, 1, true);
  pcm.setUint32(24, rate, true);
  pcm.setUint32(28, rate * 2, true);
  pcm.setUint16(32, 2, true);
  pcm.setUint16(34, 16, true);
  ascii(36, 'data');
  pcm.setUint32(40, frames * 2, true);
  for (let start = 0; start < frames; start += rate * BEAT_MS / 1000) {
    let noise = 1;
    for (let i = 0; i < rate * .025; i++) {
      noise = (noise * 16807) % 2147483647;
      pcm.setInt16(44 + 2 * (start + i), (noise / 2147483647 - .5) * 16000 * Math.exp(-i / 68), true);
    }
  }
  return new File([pcm.buffer], '练习节拍.wav', { type: 'audio/wav' });
}

function demoInput(kind: DemoKind) {
  const introMs = kind === 'credits' ? 4000 : kind === 'classic' ? 2000 : 0;
  let at = introMs;
  // TTML 明确写入每一行的终点，末字不会被延长到片尾署名结束。
  const lines = LINES.map(line => {
    const start = at;
    const spans = Array.from(line, character => {
      const offset = at - start;
      at += BEAT_MS;
      return `<span begin="${offset}ms" dur="${BEAT_MS}ms">${character}</span>`;
    });
    return `<p begin="${start}ms" end="${at}ms">${spans.join('')}</p>`;
  });
  const lyrics = `<tt xmlns="http://www.w3.org/ns/ttml"><body><div>${lines.join('')}</div></body></tt>`;
  const durationMs = at + (kind === 'credits' ? 4000 : 0);
  const composition: Composition = {
    canvasWidth: 1920, canvasHeight: HEIGHT, frameRateNumerator: 30, frameRateDenominator: 1,
    outputDurationUs: durationMs * 1000, backgroundAlpha: 255,
    backgroundRed: 11, backgroundGreen: kind === 'neon' ? 10 : 32, backgroundBlue: 49,
  };
  return {
    composition, introMs, audio: clickTrack(durationMs),
    file: new File([lyrics], '灯塔.ttml', { type: 'application/ttml+xml' }),
  };
}

const color = (red: number, green: number, blue: number): StyleColor => ({ red, green, blue, alpha: 255 });

function lyricStyle(kind: DemoKind): StyleChange[] {
  if (kind !== 'neon') return [
    { property: 'typography.fontSizePx', value: 84 },
    { property: 'unsung.fill', value: { kind: 'solid', color: color(235, 243, 250) } },
    { property: 'sung.fill', value: { kind: 'solid', color: color(255, 196, 96) } },
  ];
  const gradient = gradientFrom(color(90, 255, 247));
  gradient.gradient.stops[1]!.color = color(255, 128, 216);
  gradient.gradient.colorSpace = 'oklch';
  return [
    { property: 'typography.fontSizePx', value: 110 },
    { property: 'typography.letterSpacingPx', value: 8 },
    { property: 'unsung.fill', value: { kind: 'solid', color: color(182, 181, 224) } },
    { property: 'sung.fill', value: gradient },
    { property: 'sung.glow', value: { kind: 'set', value: { ...DEFAULT_GLOW, color: color(125, 90, 255), blurRadiusPx: 18 } } },
    { property: 'wipe.featherRatio', value: .12 },
    { property: 'wipe.highlight', value: DEFAULT_HIGHLIGHT },
  ];
}

function credits(stackId: string): ProjectEditCommand[] {
  const title = createBlock('intro', HEIGHT);
  title.parentId = stackId;
  title.name = '片头歌名';
  title.referenceRect.heightRatio = .15;
  title.textBlock.rows = [createRow(fieldSpan('title'))];
  title.textBlock.style = [{ property: 'typography.fontSizePx', value: 112 }];
  const subtitle = createBlock('intro', HEIGHT);
  subtitle.parentId = stackId;
  subtitle.name = '片头副标题';
  subtitle.referenceRect.heightRatio = .07;
  subtitle.textBlock.rows = [createRow(textSpan('练习作品  /  '), fieldSpan('artist'))];
  subtitle.textBlock.style = [
    { property: 'typography.fontSizePx', value: 38 },
    { property: 'unsung.fill', value: { kind: 'solid', color: color(255, 196, 96) } },
  ];
  const ending = createBlock('credits', HEIGHT);
  ending.textBlock.rows = [createRow(fieldSpan('title')), createRow(textSpan('字幕制作  /  '), fieldSpan('artist'))];
  return [
    { type: 'orchestration.setStack', containerId: stackId,
      stack: { direction: 'Vertical', mainAlign: 'Center', crossAlign: 'Center', gapPx: 12, paddingPx: 0 } },
    { type: 'orchestration.setTextBlocks',
      songFields: [{ id: 'title', name: '歌名', value: '灯塔' }, { id: 'artist', name: '演唱', value: '海岸电台' }],
      blocks: [title, subtitle, createBlock('corner', HEIGHT), ending] },
  ];
}

/** 每次创建未指定保存位置的新会话，不读个人库，不对现有工程发命令。 */
export async function openDemoProject(client: MakoClient, kind: DemoKind, report: ProgressReporter): Promise<EditorSession> {
  const { audio, composition, file, introMs } = demoInput(kind);
  const { assetId } = await client.assets.upload(file, { fileName: file.name });
  const label = { classic: '经典双行', neon: '动感歌词', credits: '字幕包装' }[kind];
  const { projectSessionId: id, projectRevision } = await createProject(client, {
    name: '灯塔 · ' + label, audio, composition, lyrics: { file, assetId, importerId: 'ttml' }, splitRule: 0,
  }, report);
  try {
    report('正在编排' + label);
    const { primaryBranchId: branchId } = await client.projects.branches(id, projectRevision);
    const layout = kind === 'classic' ? 'KaraokeDouble' : 'SingleCentered';
    const preset = LAYOUT_PRESETS.find(p => p.preset === layout)!;
    const edits: ProjectEditCommand[] = [
      { type: 'styles.patch', targets: [{ kind: 'branch', branchId }], changes: lyricStyle(kind) },
      { type: 'orchestration.applyBasicLayout', ...basicLayoutFields(branchId, preset) },
    ];
    if (kind === 'classic') {
      const [first] = await client.projects.allLines(id, branchId, projectRevision);
      if (!first) throw new Error('未能读取示例歌词。');
      edits.push({ type: 'orchestration.createLeadIn', branchId, leadInId: 'lead-in/demo', name: '开场倒计时',
        targetLineId: first.id, durationUs: micros(introMs * 1000), enabled: true, styleOverride: null });
    }
    if (kind === 'credits') {
      const { structureResult } = await client.projects.command(id, {
        type: 'orchestration.createNode', kind: 'stack', parentId: null, name: '片头排版', slotCount: null,
      });
      if (!structureResult?.nodeId) throw new Error('未能建立片头堆叠容器。');
      edits.push(...credits(structureResult.nodeId));
    }
    await client.projects.command(id, { type: 'project.applyEdits', edits });
    return await EditorSession.attach(client, id, { composition });
  } catch (error) {
    await closeProject(client, id, 'discard').catch(() => undefined);
    throw error;
  }
}
