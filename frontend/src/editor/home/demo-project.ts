import type { MakoClient } from '../../client';
import { micros, type Composition, type ProjectEditCommand, type StyleChange, type StyleColor, type TextBlockEdit } from '../../protocol';
import { basicLayoutFields, LAYOUT_PRESETS } from '../model/orchestration';
import { DEFAULT_GLOW, DEFAULT_HIGHLIGHT, gradientFrom } from '../model/template-groups';
import { EditorSession } from '../session/editor-session';
import { closeProject, createProject, type ProgressReporter } from '../session/project-files';
import { createBlock, createRow, fieldSpan, textSpan } from '../text-blocks/draft';
import { DEMOS, DEMO_TITLE, DEMO_TTML_AUTHOR, type DemoKind } from './demo-options';

// 《雪は何色》TTML（smzase）L2–L5。每行记录原始逐字起点和末字终点，单位为毫秒。
const LINES = [
  { text: 'いつか ぶつけ合い戯れた 結晶', times: [12450, 12750, 12850, 13320, 13540, 13720, 13860, 14070, 14330, 14550, 14850, 15170, 15500, 16390] },
  { text: '燃えるように綺麗な', times: [16600, 16830, 17020, 17210, 17370, 17530, 17690, 17910, 18220, 18500] },
  { text: '瞳模様をずっと見ていた', times: [18500, 19080, 19310, 19660, 19880, 20040, 20200, 20360, 20540, 20700, 20850, 21730] },
  { text: '混ざり合っていくんだ', times: [21790, 22010, 22340, 22550, 22720, 22880, 23000, 23260, 23420, 23590, 23950] },
] as const;
const HEIGHT = 1080;

// 播放和导出需要音轨。仅写入 WAV 头，保留 PCM 数据区的全零初值。
function silentTrack(durationMs: number) {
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
  return new File([pcm.buffer], DEMO_TITLE + '（静音）.wav', { type: 'audio/wav' });
}

function demoInput(kind: DemoKind) {
  const introMs = kind === 'credits' ? 4000 : kind === 'classic' ? 2000 : 250;
  const outroMs = kind === 'credits' ? 4500 : kind === 'classic' ? 500 : 250;
  const shiftMs = introMs - LINES[0].times[0];
  // AMLL 采用绝对时间。保留原文空格，把它们附在前一字末尾，避免生成未打轴的空白字。
  const lines = LINES.map(({ text, times }) => {
    const at = times.map(ms => ms + shiftMs);
    const spans = text.match(/\S */gu)!.map((token, i) =>
      `<span begin="${at[i]}ms" end="${at[i + 1]}ms">${token}</span>`);
    return `<p begin="${at[0]}ms" end="${at.at(-1)}ms">${spans.join('')}</p>`;
  });
  const lyrics = `<tt xmlns="http://www.w3.org/ns/ttml" xmlns:amll="http://www.example.com/ns/amll" xml:lang="ja" xml:space="preserve">
    <head><metadata>
      <amll:meta key="musicName" value="${DEMO_TITLE}"/>
      <amll:meta key="ttmlAuthorGithubLogin" value="${DEMO_TTML_AUTHOR}"/>
    </metadata></head>
    <body><div>${lines.join('')}</div></body></tt>`;
  const durationMs = LINES.at(-1)!.times.at(-1)! + shiftMs + outroMs;
  const composition: Composition = {
    canvasWidth: 1920, canvasHeight: HEIGHT, frameRateNumerator: 30, frameRateDenominator: 1,
    outputDurationUs: durationMs * 1000, backgroundAlpha: 255,
    backgroundRed: 11, backgroundGreen: kind === 'neon' ? 10 : 32, backgroundBlue: 49,
  };
  return {
    composition, introMs, audio: silentTrack(durationMs),
    file: new File([lyrics], DEMO_TITLE + '（片段）.ttml', { type: 'application/ttml+xml' }),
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

function creditBlocks(stackId: string) {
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
  subtitle.textBlock.rows = [createRow(textSpan('TTML  /  '), fieldSpan('ttmlAuthor'))];
  subtitle.textBlock.style = [
    { property: 'typography.fontSizePx', value: 38 },
    { property: 'unsung.fill', value: { kind: 'solid', color: color(255, 196, 96) } },
  ];
  const corner = createBlock('corner', HEIGHT);
  corner.textBlock.rows = [createRow(fieldSpan('title'), textSpan('  /  TTML  '), fieldSpan('ttmlAuthor'))];
  const ending = createBlock('credits', HEIGHT);
  ending.textBlock.rows = [createRow(fieldSpan('title')), createRow(textSpan('TTML 制作  /  '), fieldSpan('ttmlAuthor'))];
  return [title, subtitle, corner, ending];
}

/** 每次创建未指定保存位置的新会话，不读个人库，不对现有工程发命令。 */
export async function openDemoProject(client: MakoClient, kind: DemoKind, report: ProgressReporter): Promise<EditorSession> {
  const { audio, composition, file, introMs } = demoInput(kind);
  const { assetId } = await client.assets.upload(file, { fileName: file.name });
  const { label } = DEMOS.find(item => item.value === kind)!;
  const { projectSessionId: id, projectRevision } = await createProject(client, {
    name: DEMO_TITLE + ' · ' + label, audio, composition, lyrics: { file, assetId, importerId: 'ttml' }, splitRule: 0,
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
    let blocks: TextBlockEdit[] = [];
    if (kind === 'credits') {
      const { structureResult } = await client.projects.command(id, {
        type: 'orchestration.createNode', kind: 'stack', parentId: null, name: '片头排版', slotCount: null,
      });
      if (!structureResult?.nodeId) throw new Error('未能建立片头堆叠容器。');
      const stackId = structureResult.nodeId;
      edits.push({ type: 'orchestration.setStack', containerId: stackId,
        stack: { direction: 'Vertical', mainAlign: 'Center', crossAlign: 'Center', gapPx: 12, paddingPx: 0 } });
      blocks = creditBlocks(stackId);
    }
    edits.push({ type: 'orchestration.setTextBlocks', blocks, songFields: [
      { id: 'title', name: '歌名', value: DEMO_TITLE },
      { id: 'ttmlAuthor', name: 'TTML 制作', value: DEMO_TTML_AUTHOR },
    ] });
    await client.projects.command(id, { type: 'project.applyEdits', edits });
    return await EditorSession.attach(client, id, { composition });
  } catch (error) {
    await closeProject(client, id, 'discard').catch(() => undefined);
    throw error;
  }
}
