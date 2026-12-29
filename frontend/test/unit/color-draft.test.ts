import { expect, it } from 'vitest';
import { colorText, importColor } from '../../src/editor/ui/color-draft';

it.each(['01', '7f', '80', 'fe'])('preserves alpha byte %s and RGB across transparent edits', aa => {
  const color = importColor('123456' + aa, false)!;
  const clear = color.withChannelValue('alpha', 0);
  expect(colorText(clear)).toBe('#12345600');
  expect(colorText(clear.withChannelValue('alpha', color.getChannelValue('alpha')))).toBe('#123456' + aa);
});
it('imports achromatic pixels without overwriting hidden H/S', () => {
  const blue = importColor('00F', false)!;
  const black = importColor('#000', false, blue)!;
  const white = importColor('FFFFFFff', false, blue)!;
  expect(colorText(black.withChannelValue('brightness', 100))).toBe('#0000ff');
  expect(colorText(white.withChannelValue('saturation', 100))).toBe('#0000ff');
  for (const [value, channel] of [[black, 'brightness'], [white, 'saturation']] as const) {
    const green = value.withChannelValue('hue', 120).withChannelValue('alpha', .5).withChannelValue(channel, 100);
    expect(colorText(green)).toBe('#00ff0080');
  }
});
it('normalizes bytes only at the boundary', () => {
  const red = importColor('#f0000012', true)!.withChannelValue('hue', 360).withChannelValue('brightness', 1);
  expect(colorText(red)).toBe('#030000');
  expect(red.getChannelValue('brightness')).toBe(1);
  expect(red.getChannelValue('hue')).toBe(360);
  expect(colorText(importColor('abcDEFff', false)!)).toBe('#abcdef');
  for (const text of ['#', '#F', '#12', 'no']) expect(importColor(text, false)).toBeUndefined();
});
