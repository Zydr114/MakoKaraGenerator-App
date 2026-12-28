import { describe, it, expect } from 'vitest';
import { micros, type FullTemplateDefinition, type TextBlockTiming } from '../../src/protocol';
import { STYLE } from '../support/appearance';
import {
  createBlock, createPlainBlock, createRow, draftFields, fieldsForSave, fieldSpan, rowContent, textSpan, timingHint, validateDraft,
} from '../../src/editor/text-blocks/draft';
import { mergeStyle, patchStyle, resolveStyle, SYSTEM_STYLE, templateStyle } from '../../src/editor/text-blocks/styles';

describe('歌曲信息和文本块草稿', () => {
  it.each([
    ['corner', '角标', 'FullDuration'], ['intro', '片头', 'BeforeFirstVisible'],
    ['credits', '片尾署名', 'AfterLastSung'], ['blank', '自由文字', 'Custom'],
  ] as const)('直接添加%s使用普通文字模板，并保留指定父级', (preset, name, mode) => {
    const block = createPlainBlock(preset, 1080, 'stack');
    expect(block).toMatchObject({ name, parentId: 'stack', textBlock: { timing: { mode } } });
    expect(block.placement.anchor).toBe(preset === 'corner' ? 'TopLeft' : 'Center');
    const [row] = block.textBlock.rows;
    const rows = block.textBlock.rows;
    expect(rows.every(line => !line.hideWhenEmpty && line.spans.every(span => span.fieldId == null))).toBe(true);
    expect(rows.map(line => line.spans.map(span => span.text))).toEqual(preset === 'corner'
      ? [['', ' / ', '']] : preset === 'intro'
        ? [[''], ['演唱：', ''], ['专辑：', ''], ['作词：', ''], ['作曲：', ''], ['编曲：', '']] : [['']]);
    row!.spans[0]!.text = 'LIVE';
    expect(validateDraft([], [block])).toBeUndefined();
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
    expect(validateDraft([], [block])).toBeUndefined();
    block.textBlock.rows[1]!.spans.push(textSpan());
    expect(validateDraft([], [block])).toContain('「自由文字」第 2 行最多可以有 128');
    block.textBlock.rows.push(createRow());
    expect(validateDraft([], [block])).toContain('256 行');
  });

  it('新建独立片头、角标和片尾，引用同一份手填字段，无需分支或占位符语法', () => {
    const fields = draftFields([{ id: 'title', name: '歌名', value: '山 | 海' }]);
    const intro = createBlock('intro', 1080);
    const corner = createBlock('corner', 1080);
    expect(new Set([intro.id, corner.id, createBlock('intro', 1080).id]).size).toBe(3);
    expect(intro.textBlock.timing.mode).toBe('BeforeFirstVisible');
    expect(corner.textBlock.timing.mode).toBe('FullDuration');
    expect(createBlock('credits', 1080).textBlock.timing.mode).toBe('AfterLastSung');
    expect(validateDraft(fields, [intro, corner])).toBeUndefined();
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
    expect(validateDraft([{ ...entry, name: '制作人' }], [draft])).toBeUndefined();
    expect(validateDraft([], [draft])).toContain('已删除');
    expect(validateDraft([entry, { ...entry, id: 'b' }], [draft])).toContain('重名');
    expect(validateDraft([{ ...entry, value: 'a'.repeat(4097) }], [draft])).toContain('4096');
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
    const block = resolveStyle(SYSTEM_STYLE, createBlock('intro', 1080).textBlock.style);
    const row = resolveStyle(block, [{ property: 'typography.fontSizePx', value: 90 }]);
    const change = patchStyle([], row, { ...row, typography: { ...row.typography, fontFamilyName: '宋体' } });
    expect(change).toEqual([{ property: 'typography.fontFamilyName', value: '宋体' }]);
    const span = resolveStyle(row, change);
    expect(span.typography).toMatchObject({ fontSizePx: 90, fontFamilyName: '宋体' });
    expect(span.pending).toEqual(block.pending);
    expect(row.typography.fontFamilyName).toBeNull();
    expect(mergeStyle(change, [{ property: 'typography.fontFamilyName', value: null }])).toHaveLength(1);
  });

  it('从模板复制选中的静态外观，跳过扫色、位置、表达式及效果包材质', () => {
    const definition: FullTemplateDefinition = { name: '复合模板', kind: 'line', style: {
      ...STYLE, unsung: {
        ...STYLE.unsung,
        fill: { kind: 'package', packageId: 'fx', exportId: 'a', parametersJson: '{}', revision: '1' },
        glow: { color: { red: 255, green: 255, blue: 255, alpha: 255 }, colorExpression: 'x', blurRadiusPx: 2, spreadPx: 0, opacity: 1 },
      },
    }, properties: ['unsung.fill', 'unsung.glow', 'typography.fontWeight', 'sung.fill', 'horizontalAlignment', 'unsung.shadow'],
    effectRecipes: [], packages: [] };
    expect(templateStyle(definition, SYSTEM_STYLE)).toEqual([
      { property: 'typography.fontWeight', value: 400 }, { property: 'unsung.shadow', value: null },
    ]);
  });
});
