import { emptySong } from '../support/empty-song';
import { describe, expect, it } from 'vitest';
import { buildOrchestration } from '../../src/editor/model/orchestration';
import {
  appliedText,
  candidateReasonText,
  candidateSelectable,
  candidateSummary,
  DEFAULT_CUSTOM_SVG,
  DEFAULT_LEAD_IN_SECONDS,
  DEFAULT_LEAD_IN_STYLE,
  LEAD_IN_STYLE_PRESETS,
  MAX_LEAD_IN_SVG_BYTES,
  createLeadInCommand,
  leadInTimingPreview,
  leadInPreviewTime,
  leadInRetention,
  leadInInputUs,
  leadInSecondsBlock,
  leadInSecondsInput,
  leadInStyleOf,
  leadInTextBlock,
  normalizeLeadInStylePatch,
  setProgramLeadInStyleCommand,
  defaultLeadInTarget,
  defaultSelection,
  generationSettingsBlock,
  initialGenerationSettings,
  inlineSvgBlock,
  leadInEditBlock,
  leadInsOf,
  leadInSpan,
  lineContainerText,
  lineDragTransform,
  lineLabel,
  lineTransformCommand,
  newLeadInBlock,
  updateLeadInCommand,
} from '../../src/editor/model/orchestration-lead-ins';
import { DEFAULT_SCENE_TEXT_APPEARANCE } from '../../src/editor/model/style-overrides';
import type { GeometryReference, LeadInGenerationCandidate, OrchestrationLeadIn, OrchestrationNode, OrchestrationProgram, ProjectOrchestrationResponse } from '../../src/protocol';
import { revision } from '../../src/protocol';

const node = (id: string, extra: Partial<OrchestrationNode> = {}): OrchestrationNode => ({
  id,
  placement: { x: 0.5, y: 0.5, anchor: 'Center', rotationDegrees: 0, scale: 1 },
  referenceRect: { widthRatio: 1, heightRatio: 1 },
  ...extra,
});
const layout = { kind: 'Auto', safeArea: { left: 0, top: 0, right: 1, bottom: 1 }, maxWidthRatio: 1, slotIds: [], slotAnimation: null };
const leadIn = (id: string, targetLineId: string, extra: Partial<OrchestrationLeadIn> = {}): OrchestrationLeadIn => ({
  id,
  enabled: true,
  targetLineId,
  styleOverride: null,
  durationUs: '2000000',
  origin: 'Manual',
  ...extra,
});

function scene(program: Partial<OrchestrationProgram> = {}): ProjectOrchestrationResponse {
  return {
    ...emptySong(),
    projectSessionId: 'p',
    projectRevision: revision('7'),
    nodes: [
      node('root'),
      node('root/regular', { parentId: 'root', layout }),
      node('node/center', { parentId: 'root', name: '居中', layout }),
    ],
    programs: [{ id: 'program/primary', branchId: 'primary', rootContainerId: 'root', defaultContainerId: 'root/regular', paragraphs: null, clips: [], leadIns: [], leadInGeneration: null, ...program }],
    protocolVersion: '1',
  };
}

const lines: { id: string; text: string; startUs?: number; endUs?: number }[] = [
  { id: 'l1', text: '一行目のとても長い歌詞です、本当に', startUs: 4_000_000, endUs: 5_000_000 },
  { id: 'l2', text: '二行目', startUs: 6_000_000, endUs: 7_000_000 },
  { id: 'l3', text: '' },
  { id: 'l4', text: '四行目', startUs: 20_000_000, endUs: 21_000_000 },
];

describe('前奏（W4 设计 §14.2～§14.4）', () => {
  it('前奏定位限于有效倒计时，保留规则按独立样式、来源默认、内置默认依次读取', () => {
    const cue = leadIn('c', 'l1', { startUs: '100000', endUs: '500000' });
    expect(leadInPreviewTime(cue, 700000)).toBe(400000);
    expect(leadInPreviewTime(cue, 300000)).toBe(250000);
    expect(leadInPreviewTime(cue, 100000)).toBeUndefined();
    expect(leadInPreviewTime({ ...cue, enabled: false }, 700000)).toBeUndefined();
    expect(leadInPreviewTime(leadIn('c', 'l1'), 700000)).toBeUndefined();
    const program = scene({ leadInStyle: { ...DEFAULT_LEAD_IN_STYLE, retention: 'DismissAtStart' } }).programs[0]!;
    expect(leadInRetention(scene().programs[0]!)?.label).toBe('随歌词保留');
    expect(leadInRetention(program, cue)?.label).toBe('起唱时消失');
    expect(leadInRetention(program, { ...cue, styleOverride: DEFAULT_LEAD_IN_STYLE })?.label).toBe('随歌词保留');
  });

  it('添加前奏先看首个完整字时间，保留微秒，没字时间才使用行首', () => {
    const program = scene().programs[0]!;
    const line = { branchId: 'primary', id: 'l1', text: '春风', startUs: 500_000, endUs: 1_000_000, ruby: [],
      tokens: [{ id: 'x', lineId: 'l1', text: '春' }, { id: 'y', lineId: 'l1', text: '风', startUs: 730_001, endUs: 990_000 }] };
    expect(leadInTimingPreview(program, line, '4')).toMatchObject({ suggestedSeconds: '0.730001' });
    expect(leadInTimingPreview(program, line, '0.730001')).toEqual({ startUs: 0, endUs: 730_001 });
    expect(leadInTimingPreview(program, { ...line, tokens: [] }, '4')).toMatchObject({ suggestedSeconds: '0.5' });
    expect(leadInTimingPreview(program, { ...line, tokens: [], startUs: 0 }, '4')).toMatchObject({ message: expect.stringContaining('换一个目标句') });
  });

  it('等待、起唱偏移与同轨前奏限制时长，停用的提示和恰好接在后面的提示不占用', () => {
    const style = { ...DEFAULT_LEAD_IN_STYLE,
      animation: { ...DEFAULT_LEAD_IN_STYLE.animation, waitingTimeUs: '200000', timeOffsetUs: '-100000' } };
    const line = { branchId: 'primary', id: 'l2', text: '风', startUs: 2_000_000, endUs: 3_000_000, tokens: [], ruby: [] };
    const program = scene({ leadInStyle: style, leadIns: [
      leadIn('c1', 'l1', { startUs: '0', endUs: '1000000' }),
      leadIn('c3', 'l3', { startUs: '1900000', endUs: '2400000' }),
      leadIn('c4', 'l4', { enabled: false, startUs: '1700000', endUs: '2300000' }),
    ] }).programs[0]!;
    expect(leadInTimingPreview(program, line, '4')).toMatchObject({ suggestedSeconds: '1.1' });
    expect(leadInTimingPreview(program, line, '1.1')).toEqual({ startUs: 1_000_000, endUs: 1_900_000 });
    expect(leadInTimingPreview(program, line, '0.200003')).toMatchObject({ message: expect.stringContaining('0.200004') });
    expect(leadInTimingPreview(program, line, '0.200004')).toEqual({ startUs: 1_899_996, endUs: 1_900_000 });
  });

  it('列表按目标句的顺序，不在来源里的排最后；时间与句子标签', () => {
    const model = buildOrchestration(scene({ leadIns: [leadIn('a', 'gone'), leadIn('b', 'l4'), leadIn('c', 'l1', { startUs: '2000000', endUs: '4000000' })] }));
    const program = model.programs[0]!;
    expect(leadInsOf(program, lines).map((l) => l.id)).toEqual(['c', 'b', 'a']);
    expect([leadInSpan(program.leadIns![2]!), leadInSpan(program.leadIns![1]!)]).toEqual([{ startUs: 2_000_000, endUs: 4_000_000 }, undefined]);
    expect([lineLabel(lines, 'l1'), lineLabel(lines, 'l2'), lineLabel(lines, 'l3'), lineLabel(lines, 'x')]).toEqual([
      '第 1 句 · 一行目のとても長い歌詞で…',
      '第 2 句 · 二行目',
      '第 3 句',
      'x（不在来源里）',
    ]);
  });

  it('来源不支持时写明原因：跟随主歌词的计时，或明确设成非逐字的动画', () => {
    const program = buildOrchestration(scene()).programs[0]!;
    expect(leadInEditBlock({ role: 'primary', timingMode: 'independent' }, program)).toBeUndefined();
    expect(leadInEditBlock({ role: 'translation', timingMode: 'followPrimary' }, program)).toContain('前奏提示只支持');
    expect(leadInEditBlock({ role: 'custom', timingMode: 'independent' }, program)).toContain('前奏提示只支持');
    expect(leadInEditBlock({ role: 'custom', timingMode: 'independent' }, { ...program, animationPolicy: 'Karaoke' })).toBeUndefined();
    expect(leadInEditBlock({ role: 'primary', timingMode: 'independent' }, { ...program, animationPolicy: 'Static' })).toContain('前奏提示只支持');
  });

  it('修改前奏带完整字段，只换改动的项；名称空白等于不命名', () => {
    const current = leadIn('a', 'l1', { name: '开头' });
    expect(updateLeadInCommand('primary', current, { durationUs: '1500000' })).toEqual({
      type: 'orchestration.updateLeadIn',
      branchId: 'primary',
      leadInId: 'a',
      name: '开头',
      targetLineId: 'l1',
      styleOverride: null,
      durationUs: '1500000',
      enabled: true,
    });
    expect(updateLeadInCommand('primary', current, { name: '  ' })).toMatchObject({ name: null });
    expect(updateLeadInCommand('primary', leadIn('a', 'l1'), { enabled: false })).toMatchObject({ name: null, enabled: false });
  });

  it('添加前奏：预填选中的一句，已有前奏或没选时取第一个有时间、没有前奏的句子；提前检查', () => {
    const program = buildOrchestration(scene({ leadIns: [leadIn('a', 'l1')] })).programs[0]!;
    expect(defaultLeadInTarget(program, lines, ['l4'])).toBe('l4');
    expect(defaultLeadInTarget(program, lines, ['l1'])).toBe('l2');
    expect(defaultLeadInTarget(program, lines, ['l2', 'l4'])).toBe('l2');
    expect(defaultLeadInTarget(program, lines.slice(0, 1), undefined)).toBeUndefined();
    expect(defaultLeadInTarget(program, lines, ['l3'])).toBe('l2');
    expect(newLeadInBlock(program, undefined, '4')).toBe('请选择目标句。');
    expect(newLeadInBlock(program, 'l1', '4')).toBe('这一句已经有前奏。');
    expect(newLeadInBlock(program, 'l2', '0')).toBeTruthy();
    expect(newLeadInBlock(program, 'l2', '4')).toBeUndefined();
  });

  it('创建、更新和设置默认样式构造完整命令，省略覆写与明确清除有各自语义', () => {
    const style = normalizeLeadInStylePatch(DEFAULT_LEAD_IN_STYLE, { shape: { kind: 'Circle' } });
    const input = { targetLineId: 'l1', durationUs: '4000000', name: ' 开头 ' };
    expect(createLeadInCommand('primary', 'lead-in/1', input)).toEqual({
      type: 'orchestration.createLeadIn', branchId: 'primary', leadInId: 'lead-in/1', ...input,
      name: '开头', enabled: true, styleOverride: null,
    });
    expect(createLeadInCommand('primary', 'lead-in/1', { ...input, styleOverride: style }).styleOverride).toBe(style);
    const current = leadIn('lead-in/1', 'l1', { styleOverride: style });
    expect(updateLeadInCommand('primary', current, { enabled: false }).styleOverride).toEqual(style);
    expect(updateLeadInCommand('primary', current, { styleOverride: null }).styleOverride).toBeNull();
    expect(setProgramLeadInStyleCommand('primary', style)).toEqual({ type: 'orchestration.setProgramLeadInStyle', branchId: 'primary', style });
  });
});

describe('自动生成（§14.5）', () => {
  const candidate = (targetLineId: string, status: string, reason = 'None'): LeadInGenerationCandidate => ({ targetLineId, status, reason });

  it('默认时长 4 秒，保留已保存的设置及排除项；微秒范围与符号验证', () => {
    const fresh = scene().programs[0]!;
    expect(DEFAULT_LEAD_IN_SECONDS).toBe(4);
    expect(initialGenerationSettings(fresh)).toEqual({
      includeOpening: true, includeLongGaps: true, gapThresholdUs: '8000000', durationUs: '4000000', excludedLineIds: [],
    });
    const saved = { ...initialGenerationSettings(fresh), includeOpening: false, durationUs: '2000000', excludedLineIds: ['l2'] };
    const settings = initialGenerationSettings({ ...fresh, leadInGeneration: saved });
    expect(settings).toEqual(saved);
    expect(settings.excludedLineIds).not.toBe(saved.excludedLineIds);
    expect(generationSettingsBlock(settings)).toBeUndefined();
    expect(generationSettingsBlock({ ...settings, gapThresholdUs: '-1' })).toBeTruthy();
    expect(generationSettingsBlock({ ...settings, gapThresholdUs: '0', durationUs: '0' })).toBeTruthy();
    expect(generationSettingsBlock({ ...settings, durationUs: '9223372036854775808' })).toBeTruthy();
    expect(generationSettingsBlock({ ...settings, gapThresholdUs: '0', durationUs: '9223372036854775807' })).toBeUndefined();
    expect(leadInSecondsBlock('0', true)).toBeUndefined();
    expect(leadInSecondsBlock('0.0000001')).toBeTruthy();
    expect(leadInSecondsBlock('0.000001')).toBeUndefined();
    expect(leadInSecondsBlock('Infinity')).toBeTruthy();
    expect(leadInInputUs('0.0000005')).toBe('1');
    expect(leadInInputUs('9223372036854.775808')).toBeUndefined();
    expect(leadInInputUs(leadInSecondsInput('9223372036854775807'))).toBe('9223372036854775807');
    expect(leadInSecondsInput('4100001')).toBe('4.100001');
  });

  it('候选：新增、更新、移除能勾，默认勾新增和更新；汇总只写有的；应用后的提示只数勾选的', () => {
    const candidates = [candidate('l1', 'New'), candidate('l2', 'Update'), candidate('l3', 'Remove'), candidate('l4', 'Skipped', 'TooShort'), candidate('l5', 'Preserved', 'ExistingManual')];
    expect(candidates.map(candidateSelectable)).toEqual([true, true, true, false, false]);
    expect(defaultSelection(candidates)).toEqual(['l1', 'l2']);
    expect(candidateSummary(candidates)).toBe('新增 1 · 更新 1 · 移除 1 · 保留 1 · 跳过 1');
    expect(candidateSummary([candidate('l1', 'Skipped', 'NotEligible'), candidate('l2', 'Mystery')])).toBe('跳过 1 · 其他 1');
    expect(candidateSummary([])).toBe('没有候选');
    expect(appliedText(candidates, ['l1', 'l3', 'l4'])).toBe('已应用自动生成：新增 1、移除 1');
    expect([candidateReasonText('TooShort'), candidateReasonText('Unknown')]).toEqual(['起唱前的时间不够一个提示时长', 'Unknown']);
  });
});

describe('句子：本句微调与进入动画（§14.7、§14.8）', () => {
  it('本句微调带完整四项，原来没有时用初值；拖动按编辑参考换算，保留旋转和缩放', () => {
    expect(lineTransformCommand('primary', 'l1', null, { offsetXRatio: 0.1 })).toEqual({
      type: 'orchestration.setLineLocalTransform',
      branchId: 'primary',
      lineId: 'l1',
      transform: { offsetXRatio: 0.1, offsetYRatio: 0, rotationDegrees: 0, scale: 1 },
    });
    const reference: GeometryReference = {
      width: 1920,
      height: 1080,
      worldMatrix: { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 },
      pivot: { x: 0, y: 0 },
      worldCorners: [],
    };
    expect(lineDragTransform({ offsetXRatio: 0.1, offsetYRatio: 0, rotationDegrees: 10, scale: 1.2 }, reference, 192, -108)).toEqual({
      offsetXRatio: 0.2,
      offsetYRatio: -0.1,
      rotationDegrees: 10,
      scale: 1.2,
    });
    expect(lineDragTransform(null, { ...reference, width: 0 }, 10, 10)).toBeUndefined();
  });

  it('句子显示在哪里：片段的目标容器，否则默认容器', () => {
    const model = buildOrchestration(scene({ clips: [{ id: 'clip/1', name: '副歌', lineIds: ['l2'], containerId: 'node/center' }] }));
    const program = model.programs[0]!;
    expect([lineContainerText(model, program, 'l1'), lineContainerText(model, program, 'l2')]).toEqual(['常规（默认容器）', '居中（片段“副歌”的目标容器）']);
  });

});

describe('内联前奏样式', () => {
  it('默认值与预设保持独立，并包含对应的定位、图形与动画', () => {
    expect(DEFAULT_LEAD_IN_STYLE).toMatchObject({
      placement: { position: 'InlinePrefix' }, retention: 'StayWithLine',
      shape: { kind: 'VolumeBars', count: 4, heightRatio: 3, columnWidthRatio: 0.24, verticalAlign: 'Center' },
      animation: { mode: 'BlinkThenStepFill', flashCount: 3, flashDurationRatio: 1, flashMinOpacity: 0 },
      appearance: { mode: 'Auto', custom: null }, effects: { participateInTextEffects: true, syncSingingEmphasis: false },
    });
    expect(LEAD_IN_STYLE_PRESETS.map(({ id, style }) => [id, style.placement.position, style.shape.kind, style.shape.count, style.animation.mode])).toEqual([
      ['volumeBars', 'InlinePrefix', 'VolumeBars', 4, 'BlinkThenStepFill'],
      ['volumeBarsWipe', 'InlinePrefix', 'VolumeBars', 4, 'BlinkThenWipeFill'],
      ['aboveDots', 'AboveStart', 'Circle', 4, 'ExtinguishFade'],
      ['aboveStars', 'AboveStart', 'Star', 3, 'ExtinguishSlide'],
      ['inlineCountdownText', 'InlinePrefix', 'Text', 3, 'ExtinguishFade'],
      ['musicNotes', 'InlinePrefix', 'MusicNote', 4, 'BlinkThenStepFill'],
    ]);
    for (const preset of LEAD_IN_STYLE_PRESETS.slice(2, 4)) {
      expect(preset.style).toMatchObject({ retention: 'DismissAtStart', animation: { direction: 'RightToLeft' } });
    }
    const program = scene().programs[0]!;
    expect(leadInStyleOf(program)).toEqual(DEFAULT_LEAD_IN_STYLE);
    const textStyle = LEAD_IN_STYLE_PRESETS[4].style;
    const copy = leadInStyleOf({ ...program, leadInStyle: textStyle });
    copy.shape.markTexts[0] = '★';
    expect(textStyle.shape.markTexts).toEqual(['3', '2', '1']);
  });

  it('切换文字与数量时生成倒数文本，并保留已有自定义文字', () => {
    const text = normalizeLeadInStylePatch(DEFAULT_LEAD_IN_STYLE, { shape: { kind: 'Text' } });
    expect(text.shape.markTexts).toEqual(['4', '3', '2', '1']);
    const three = normalizeLeadInStylePatch(text, { shape: { count: 3 } });
    expect(three.shape.markTexts).toEqual(['3', '2', '1']);
    const stars = normalizeLeadInStylePatch(three, { shape: { count: 4, markTexts: ['★', '●', '◆'] } });
    expect(stars.shape.markTexts).toEqual(['★', '●', '◆', '1']);
    expect(normalizeLeadInStylePatch(stars, { shape: { kind: 'Circle' } }).shape.markTexts).toEqual([]);
    expect(leadInTextBlock('　')).toBeTruthy();
    expect(leadInTextBlock('🎵'.repeat(33))).toBeTruthy();
    expect(leadInTextBlock('🎵'.repeat(32))).toBeUndefined();
  });

  it('SVG 与独立外观在切换时补齐有效默认值，并在退出时清空', () => {
    const set = normalizeLeadInStylePatch(DEFAULT_LEAD_IN_STYLE, { shape: { kind: 'CustomSvg' }, appearance: { mode: 'Custom' } });
    expect(set.shape.svgXml).toBe(DEFAULT_CUSTOM_SVG);
    expect(set.appearance.custom).toEqual(DEFAULT_SCENE_TEXT_APPEARANCE);
    const customSvg = '<svg><circle r="4"/></svg>';
    const tuned = normalizeLeadInStylePatch(set, { shape: { svgXml: customSvg }, appearance: { opacity: 0.4 } });
    expect(tuned.shape.svgXml).toBe(customSvg);
    expect(normalizeLeadInStylePatch(tuned, { shape: { kind: 'Diamond' }, appearance: { mode: 'Auto' } })).toMatchObject({
      shape: { svgXml: null }, appearance: { mode: 'Auto', custom: null, opacity: 0.4 },
    });
    const customDefault = { ...DEFAULT_SCENE_TEXT_APPEARANCE, opacity: 0.8 };
    expect(normalizeLeadInStylePatch(DEFAULT_LEAD_IN_STYLE, { appearance: { mode: 'Custom' } }, customDefault).appearance.custom).toEqual(customDefault);
  });

  it('静态 SVG 校验支持内部引用，拦截超限、非 SVG 根节点、脚本与外部引用', () => {
    expect(inlineSvgBlock(DEFAULT_CUSTOM_SVG)).toBeUndefined();
    expect(inlineSvgBlock('<svg/>')).toBeUndefined();
    expect(inlineSvgBlock(`<svg><use href="#dot" fill="url('#paint')"/></svg>`)).toBeUndefined();
    expect(inlineSvgBlock(`<svg><title>${'前'.repeat(MAX_LEAD_IN_SVG_BYTES / 2)}</title></svg>`)).toContain('64 KiB');
    for (const xml of [
      '', '<div/>', '<!DOCTYPE svg><svg/>', '<svg><?external test?></svg>',
      '<svg><script>alert(1)</script></svg>', '<svg><image href="#x"/></svg>',
      '<svg><g onclick="go()"/></svg>', '<svg><use href="https://example.com/a.svg#x"/></svg>',
      '<svg><rect fill="url(https://example.com/g)"/></svg>',
    ]) expect(inlineSvgBlock(xml), xml).toBeTruthy();
  });
});
