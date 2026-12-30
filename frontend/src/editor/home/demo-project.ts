import type { MakoClient } from '../../client';
import { micros, type Composition, type ProjectEditCommand, type StyleChange, type StyleColor, type TextBlockEdit } from '../../protocol';
import { basicLayoutFields, LAYOUT_PRESETS } from '../model/orchestration';
import { t } from '../i18n';
import { DEFAULT_GLOW, DEFAULT_HIGHLIGHT, gradientFrom } from '../model/template-groups';
import { EditorSession } from '../session/editor-session';
import { closeProject, createProject, type ProgressReporter } from '../session/project-files';
import { createBlock, createRow, fieldSpan, textSpan } from '../text-blocks/draft';
import demoLyrics from './demo-lyrics.ttml?raw';
import { demoOptions, demoTitle, DEMO_ARTIST, type DemoKind } from './demo-options';

const HEIGHT = 1080;
const SOURCE_START_US = 11_328_837;
const TIMINGS = {
  classic: { introMs: 2000, durationMs: 15_000 },
  neon: { introMs: 500, durationMs: 14_000 },
  credits: { introMs: 4000, durationMs: 21_000 },
};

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
  return new File([pcm.buffer], t('home.demo.silentFile', { title: demoTitle() }), { type: 'audio/wav' });
}

function demoInput(kind: DemoKind) {
  const { introMs, durationMs } = TIMINGS[kind];
  // 内置片段的行、字和注音都使用绝对秒数。以整数微秒平移，保留原始停顿和行间交叠。
  const shiftUs = introMs * 1000 - SOURCE_START_US;
  const lyrics = demoLyrics
    .replace(/\b(begin|end)="(\d+(?:\.\d+)?)s"/g, (_, attr, seconds) =>
      `${attr}="${(Math.round(Number(seconds) * 1_000_000) + shiftUs) / 1000}ms"`)
    // 将字间空格归到前一字，避免生成未打轴的空白字。
    .replaceAll('</span> <span', ' </span><span');
  const composition: Composition = {
    canvasWidth: 1920, canvasHeight: HEIGHT, frameRateNumerator: 30, frameRateDenominator: 1,
    outputDurationUs: durationMs * 1000, backgroundAlpha: 255,
    backgroundRed: 11, backgroundGreen: kind === 'neon' ? 10 : 32, backgroundBlue: 49,
  };
  return {
    composition, introMs, audio: silentTrack(durationMs),
    file: new File([lyrics], t('home.demo.clipFile', { title: demoTitle() }), { type: 'application/ttml+xml' }),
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
  title.name = t('home.demo.block.introTitle');
  title.referenceRect.heightRatio = .15;
  title.textBlock.rows = [createRow(fieldSpan('title'))];
  title.textBlock.style = [{ property: 'typography.fontSizePx', value: 112 }];
  const subtitle = createBlock('intro', HEIGHT);
  subtitle.parentId = stackId;
  subtitle.name = t('home.demo.block.introSubtitle');
  subtitle.referenceRect.heightRatio = .07;
  subtitle.textBlock.rows = [createRow(textSpan(t('home.demo.block.artistPrefix')), fieldSpan('artist'))];
  subtitle.textBlock.style = [
    { property: 'typography.fontSizePx', value: 38 },
    { property: 'unsung.fill', value: { kind: 'solid', color: color(255, 196, 96) } },
  ];
  const corner = createBlock('corner', HEIGHT);
  corner.textBlock.rows = [createRow(fieldSpan('title'), textSpan('  /  '), fieldSpan('artist'))];
  const ending = createBlock('credits', HEIGHT);
  ending.textBlock.rows = [createRow(fieldSpan('title')), createRow(textSpan(t('home.demo.block.artistPrefix')), fieldSpan('artist'))];
  return [title, subtitle, corner, ending];
}

/** 每次创建未指定保存位置的新会话，不读个人库，不对现有工程发命令。 */
export async function openDemoProject(client: MakoClient, kind: DemoKind, report: ProgressReporter): Promise<EditorSession> {
  const { audio, composition, file, introMs } = demoInput(kind);
  const { assetId } = await client.assets.upload(file, { fileName: file.name });
  const { label } = demoOptions().find(item => item.value === kind)!;
  const title = demoTitle();
  const { projectSessionId: id, projectRevision } = await createProject(client, {
    name: title + ' · ' + label, audio, composition, lyrics: { file, assetId, importerId: 'ttml' }, splitRule: 0,
  }, report);
  try {
    report(t('home.demo.arranging', { label }));
    const { primaryBranchId: branchId } = await client.projects.branches(id, projectRevision);
    const layout = kind === 'classic' ? 'KaraokeDouble' : 'SingleCentered';
    const preset = LAYOUT_PRESETS.find(p => p.preset === layout)!;
    const edits: ProjectEditCommand[] = [
      { type: 'styles.patch', targets: [{ kind: 'branch', branchId }], changes: lyricStyle(kind) },
      { type: 'orchestration.applyBasicLayout', ...basicLayoutFields(branchId, preset) },
    ];
    if (kind === 'classic') {
      const [first] = await client.projects.allLines(id, branchId, projectRevision);
      if (!first) throw new Error(t('home.demo.noDemoLyrics'));
      edits.push({ type: 'orchestration.createLeadIn', branchId, leadInId: 'lead-in/demo', name: t('home.demo.leadInName'),
        targetLineId: first.id, durationUs: micros(introMs * 1000), enabled: true, styleOverride: null });
    }
    let blocks: TextBlockEdit[] = [];
    if (kind === 'credits') {
      const { structureResult } = await client.projects.command(id, {
        type: 'orchestration.createNode', kind: 'stack', parentId: null, name: t('home.demo.introStackName'), slotCount: null,
      });
      if (!structureResult?.nodeId) throw new Error(t('home.demo.stackCreateFailed'));
      const stackId = structureResult.nodeId;
      edits.push({ type: 'orchestration.setStack', containerId: stackId,
        stack: { direction: 'Vertical', mainAlign: 'Center', crossAlign: 'Center', gapPx: 12, paddingPx: 0 } });
      blocks = creditBlocks(stackId);
    }
    edits.push({ type: 'orchestration.setTextBlocks', blocks, songFields: [
      { id: 'title', name: t('home.demo.field.title'), value: title },
      { id: 'artist', name: t('home.demo.field.artist'), value: DEMO_ARTIST },
    ] });
    await client.projects.command(id, { type: 'project.applyEdits', edits });
    return await EditorSession.attach(client, id, { composition });
  } catch (error) {
    await closeProject(client, id, 'discard').catch(() => undefined);
    throw error;
  }
}
