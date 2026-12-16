import { describe, expect, it } from 'vitest';
import type { PerformerDto } from '../../src/protocol';
import {
  buildExpressionPreviewScenarios, buildPerformerColorExpression, buildPerformerStopsExpression,
  detectColorPreset, detectStopsPreset, MSE_SYMBOLS,
} from '../../src/editor/model/style-expressions';

const opaque = { red: 18, green: 52, blue: 86, alpha: 255 };
const translucent = { ...opaque, alpha: 128 };
const pink = { red: 255, green: 102, blue: 170, alpha: 255 };
const blue = { red: 76, green: 141, blue: 255, alpha: 255 };
const green = { red: 61, green: 220, blue: 151, alpha: 255 };
const roster: PerformerDto[] = [
  { id: 'lead', name: '主唱', color: blue },
  { id: 'harmony', name: '和声', color: translucent },
  { id: 'chorus', name: '伴唱', color: pink },
  { id: 'guest', name: '嘉宾', color: opaque },
];

describe('B-5b 样式表达式模型', () => {
  it.each([[opaque, '#123456FF'], [translucent, '#12345680']] as const)('单色预设往返保留 RGBA %j', (color, literal) => {
    const source = buildPerformerColorExpression(color);
    expect(source).toBe('performer.color ?? ' + literal);
    expect(detectColorPreset(source)).toEqual({ kind: 'performer', fallback: color });
  });

  it.each([
    ['hard', opaque, '#123456FF'], ['hard', translucent, '#12345680'],
    ['soft', opaque, '#123456FF'], ['soft', translucent, '#12345680'],
  ] as const)('%s 色标预设往返保留 RGBA %j', (kind, color, literal) => {
    const source = buildPerformerStopsExpression(kind, color);
    expect(source).toBe(`${kind}Stops(performer.colors ?? [${literal}])`);
    expect(detectStopsPreset(source)).toEqual({ kind, fallback: color });
  });

  it('含色相函数或管道的表达式保留为自定义', () => {
    expect(detectColorPreset('hueShift(performer.color ?? #123456, 30)')).toEqual({ kind: 'custom' });
    expect(detectColorPreset('(performer.color ?? #123456) |> hueShift(30)')).toEqual({ kind: 'custom' });
    expect(detectStopsPreset('hardStops(performer.colors ?? [hueShift(#123456, 30)])')).toEqual({ kind: 'custom' });
    expect(detectStopsPreset('(performer.colors ?? [#123456]) |> softStops()')).toEqual({ kind: 'custom' });
  });

  it.each([
    { name: '默认', performers: undefined, label: '1人', colors: [pink, blue, green] },
    { name: '0 人', performers: [], label: '1人', colors: [pink, blue, green] },
    { name: '1 人', performers: roster.slice(0, 1), label: '主唱', colors: [blue, pink, green] },
    { name: '2 人', performers: roster.slice(0, 2), label: '主唱', colors: [blue, translucent, green] },
    { name: '3 人', performers: roster.slice(0, 3), label: '主唱', colors: [blue, translucent, pink] },
    { name: '4 人', performers: roster, label: '主唱', colors: [blue, translucent, pink] },
  ])('$name 名册生成四种情境的标签与颜色', ({ performers, label, colors }) => {
    expect(buildExpressionPreviewScenarios(performers)).toEqual([
      { label: '无标注', colors: [] },
      { label, colors: colors.slice(0, 1) },
      { label: '2人合唱', colors: colors.slice(0, 2) },
      { label: '3人合唱', colors },
    ]);
  });

  it('补全符号包含三个绑定和全部 24 个内置纯函数', () => {
    expect(MSE_SYMBOLS.map(symbol => symbol.name).sort()).toEqual([
      'performer.colors', 'performer.color', 'performer.count',
      'hardStops', 'softStops', 'bandStops', 'stops', 'hueShift', 'lighten', 'darken', 'setLightness',
      'saturate', 'desaturate', 'alpha', 'scaleAlpha', 'mix', 'mixAll', 'contrastColor', 'luminance',
      'first', 'last', 'at', 'reverse', 'take', 'concat', 'clamp', 'lerp',
    ].sort());
    for (const symbol of MSE_SYMBOLS) {
      expect(symbol.signature).not.toBe('');
      expect(symbol.description).not.toBe('');
    }
  });
});
