import { describe, it, expect } from 'vitest';
import { micros, type StyleChange, type TextBlockTiming } from '../../src/protocol';
import { DEFAULT_GLOW, DEFAULT_SHADOW } from '../../src/editor/model/template-groups';
import { STYLE } from '../support/appearance';
import {
  createBlock, createPlainBlock, createRow, draftFields, fieldsForSave, fieldSpan, rowContent, textSpan, timingHint, validateDraft,
} from '../../src/editor/text-blocks/draft';
import { mergeStyle, patchStyle, resolveStyle } from '../../src/editor/text-blocks/styles';

describe('歌曲信息和文本块草稿', () => {
  it.each([
    ['corner', '角标', 'FullDuration'], ['intro', '片头', 'BeforeFirstVisible'],
    ['credits', '片尾署名', 'AfterLastSung'], ['blank', '自由文字', 'Custom'],
  ] as const)('直接添加%s使用普通文字模板，并保留指定父级', (preset, name, mode) => {
    const block = createPlainBlock(preset, 1080, 'stack');
    expect(block.textBlock.rows.every(row => row.style.length === 0)).toBe(true);
    expect(block).toMatchObject({ initialPreset: preset, name, parentId: 'stack', textBlock: { style: [], timing: { mode } } });
    expect(block.placement.anchor).toBe(preset === 'corner' ? 'TopLeft' : 'Center');
    const [row] = block.textBlock.rows;
    const rows = block.textBlock.rows;
    expect(rows.every(line => !line.hideWhenEmpty && line.spans.every(span => span.fieldId == null))).toBe(true);
    expect(rows.map(line => line.spans.map(span => span.text))).toEqual(preset === 'corner'
      ? [['', ' / ', '']] : preset === 'intro'
        ? [[''], ['演唱：', ''], ['专辑：', ''], ['作词：', ''], ['作曲：', ''], ['编曲：', '']] : [['']]);
    row!.spans[0]!.text = 'LIVE';
    expect(validateDraft([], [block]).error).toBeUndefined();
    expect(fieldsForSave([], draftFields([]), [block])).toEqual([]);
    row!.spans.push(fieldSpan('artist'));
    expect(rowContent(row!, new Map()).visible).toBe(true);
    expect(fieldsForSave([], draftFields([]), [block])).toEqual([{ id: 'artist', name: '演唱', value: '' }]);
  });

  it('保存保留原有歌曲信息顺序和空值，按需补齐新增或引用的字段，允许删除自定义字段', () => {
    const original = [{ id: 'custom', name: ' 监制 ', value: '明月' }, { id: 'artist', name: '歌手', value: '' }];
    const fields = draftFields(original);
    expect(fieldsForSave(original, fields, [createPlainBlock('corner', 720)])).toEqual(original);
    const corner = createBlock('corner', 720);
    const prepared = fields.filter(field => field.id !== 'custom').map(field =>
      field.id === 'album' ? { ...field, value: '夜色' } : field);
    expect(fieldsForSave(original, prepared, [corner])).toEqual([
      original[1], { id: 'title', name: '歌名', value: '' }, { id: 'album', name: '专辑', value: '夜色' },
    ]);
  });

  it('行和文字块超限时指出所属字幕与行号', () => {
    const block = createPlainBlock('blank', 1080);
    block.textBlock.rows = Array.from({ length: 256 }, () => createRow());
    block.textBlock.rows[1]!.spans = Array.from({ length: 128 }, () => textSpan('字'));
    expect(validateDraft([], [block]).error).toBeUndefined();
    block.textBlock.rows[1]!.spans.push(textSpan());
    expect(validateDraft([], [block]).error).toContain('「自由文字」第 2 行最多可以有 128');
    block.textBlock.rows.push(createRow());
    expect(validateDraft([], [block]).error).toContain('256 行');
  });

  it('新建独立片头、角标和片尾，引用同一份手填字段，无需分支或占位符语法', () => {
    const fields = draftFields([{ id: 'title', name: '歌名', value: '山 | 海' }]);
    const intro = createBlock('intro', 1080);
    const corner = createBlock('corner', 1080);
    expect(new Set([intro.id, corner.id, createBlock('intro', 1080).id]).size).toBe(3);
    expect(intro.textBlock.timing.mode).toBe('BeforeFirstVisible');
    expect(corner.textBlock.timing.mode).toBe('FullDuration');
    expect(createBlock('credits', 1080).textBlock.timing.mode).toBe('AfterLastSung');
    expect(validateDraft(fields, [intro, corner]).error).toBeUndefined();
    const values = new Map(fields.map(field => [field.id, field.value]));
    const lines = () => [intro, corner].map(block => block.textBlock.rows.map(row => rowContent(row, values))
      .filter(row => row.visible).map(row => row.spans.map(span => span.text).join('').trim()));
    expect(lines()).toEqual([['山 | 海'], ['/ 山 | 海']]);
    values.set('title', '晨雾');
    values.set('artist', '甲');
    expect(lines()).toEqual([['晨雾', '演唱：甲'], ['甲 / 晨雾']]);
  });

  it('自定义字段重命名保留引用，拒绝悬空引用、重名和超长内容', () => {
    const entry = { id: 'credit', name: '监制', value: '甲' };
    const draft = createBlock('blank', 720);
    draft.textBlock.rows = [createRow(textSpan('制作　'), fieldSpan(entry.id))];
    expect(validateDraft([{ ...entry, name: '制作人' }], [draft]).error).toBeUndefined();
    expect(validateDraft([], [draft]).error).toContain('已删除');
    expect(validateDraft([entry, { ...entry, id: 'b' }], [draft]).error).toContain('重名');
    expect(validateDraft([{ ...entry, value: 'a'.repeat(4097) }], [draft]).error).toContain('4096');
  });

  it('可关闭空字段隐藏，字面 |、空格和前缀均原样保留', () => {
    const row = createRow(textSpan('演唱 | '), fieldSpan('artist'));
    expect(rowContent(row, new Map()).visible).toBe(false);
    row.hideWhenEmpty = false;
    const content = rowContent(row, new Map());
    expect(content.visible).toBe(true);
    expect(content.spans[0]?.text).toBe('演唱 | ');
  });

  it('预显与开唱使用不同边界，时间偏移有符号，超出输出截断，零区间和未打轴提示', () => {
    const timing: TextBlockTiming = { ...createBlock('intro', 1080).textBlock.timing, endOffsetUs: micros(-500_000) };
    const range = (start: number, end: number) => ({ startUs: micros(start), endUs: micros(end) });
    const defaults = { beforeFirstVisible: range(0, 3_000_000), beforeFirstSung: range(0, 5_000_000),
      fullDuration: range(0, 18_000_000), afterLastSung: range(14_000_000, 18_000_000) };
    expect(timingHint(timing, defaults).range).toBe('0:00.000 – 0:02.500');
    expect(timingHint({ ...timing, mode: 'BeforeFirstSung' }, defaults).range).toBe('0:00.000 – 0:04.500');
    expect(timingHint({ ...timing, mode: 'Custom', endUs: micros(50_000_000) }, defaults).range).toBe('0:00.000 – 0:18.000');
    expect(timingHint({ ...timing, startOffsetUs: micros(3_000_000) }, defaults).warning).toContain('没有可用');
    const atZero = { ...defaults, beforeFirstVisible: range(0, 0) };
    expect(timingHint(timing, atZero).warning).toContain('没有可用');
    expect(timingHint({ ...timing, endOffsetUs: micros(1_000_000) }, atZero).range).toBe('0:00.000 – 0:01.000');
    expect(timingHint(timing, { ...defaults, beforeFirstVisible: { ...range(0, 0), warning: '请先打轴' } }).warning).toBe('请先打轴');
  });
});

describe('三个层级的文字外观', () => {
  it('逐属性继承，局部修改并不固定其他层的外观', () => {
    const block = resolveStyle(STYLE, createBlock('intro', 1080).textBlock.style);
    const row = resolveStyle(block, [{ property: 'typography.fontSizePx', value: 90 }]);
    const change = patchStyle([], row, { ...row, typography: { ...row.typography, fontFamilyName: '宋体' } });
    expect(change).toEqual([{ property: 'typography.fontFamilyName', value: '宋体' }]);
    const span = resolveStyle(row, change);
    expect(span.typography).toMatchObject({ fontSizePx: 90, fontFamilyName: '宋体' });
    expect(span.unsung).toEqual(block.unsung);
    expect(row.typography.fontFamilyName).toBe(STYLE.typography.fontFamilyName);
    expect(mergeStyle(change, [{ property: 'typography.fontFamilyName', value: null }])).toHaveLength(1);
  });

  it('更换模板时局部阴影和辉光仅保留手动修改的叶属性，关闭时清除这些叶', () => {
    const inherited = { ...STYLE, unsung: { ...STYLE.unsung, shadow: DEFAULT_SHADOW, glow: DEFAULT_GLOW } };
    const next = { ...inherited, unsung: { ...inherited.unsung, shadow: { ...DEFAULT_SHADOW, distancePx: 19 },
      glow: { ...DEFAULT_GLOW, blurRadiusPx: 31 } } };
    const patch = patchStyle([], inherited, next);
    expect(patch).toEqual([{ property: 'unsung.shadow.distancePx', value: 19 }, { property: 'unsung.glow.blurRadiusPx', value: 31 }]);
    const replaced = resolveStyle({ ...inherited, unsung: { ...inherited.unsung,
      shadow: { ...DEFAULT_SHADOW, opacity: 0.39 }, glow: { ...DEFAULT_GLOW, spreadPx: 27 } } }, patch);
    expect(replaced.unsung.shadow).toMatchObject({ distancePx: 19, opacity: 0.39 });
    expect(replaced.unsung.glow).toMatchObject({ blurRadiusPx: 31, spreadPx: 27 });
    const off = patchStyle(patch, replaced, { ...replaced, unsung: { ...replaced.unsung, shadow: null, glow: null } });
    expect(off).toEqual([{ property: 'unsung.shadow', value: null }, { property: 'unsung.glow', value: null }]);
    expect(resolveStyle(inherited, off).unsung.shadow).toBeNull();
    expect(resolveStyle(inherited, []).unsung.shadow).toEqual(DEFAULT_SHADOW);
  });

  it('整项覆写编辑后保持单一表示，包材质、表达式在调整字号时原样保留', () => {
    const current: StyleChange[] = [
      { property: 'unsung.fill', value: { kind: 'package', packageId: 'fx', exportId: 'a', revision: '1', parametersJson: '{}' } },
      { property: 'unsung.shadow', value: DEFAULT_SHADOW },
      { property: 'unsung.glow.colorExpression', value: 'x' },
    ];
    const before = resolveStyle(STYLE, current);
    expect(before.unsung.glow).toMatchObject({ opacity: 1, colorExpression: 'x', blurRadiusPx: 0 });
    expect(patchStyle(current, before, { ...before, typography: { ...before.typography, fontSizePx: 49 } }))
      .toEqual([...current, { property: 'typography.fontSizePx', value: 49 }]);
    const shadow = { ...DEFAULT_SHADOW, blurRadiusPx: 51 };
    expect(patchStyle(current, before, { ...before, unsung: { ...before.unsung, shadow } }))
      .toEqual([current[0], current[2], { property: 'unsung.shadow', value: shadow }]);
  });
});
