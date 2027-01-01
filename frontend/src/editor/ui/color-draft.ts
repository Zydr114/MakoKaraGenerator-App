import { parseColor as ariaColor, type Color } from 'react-aria-components';
import { t } from '../i18n';
import { formatColor, parseColor, type Rgba } from '../model/settings';

/** HEX 只用于交换。黑色没有可推断的饱和度，无彩色没有可推断的色相。 */
export function importColor(text: string, rgbOnly: boolean, previous?: Color): Color | undefined {
  const parsed = parseColor(text);
  if (!parsed.ok) return;
  const bytes = parsed.value;
  let next = ariaColor(formatColor(rgbOnly ? { ...bytes, alpha: 255 } : bytes)).toFormat('hsb');
  if (previous && next.getChannelValue('saturation') === 0) {
    next = next.withChannelValue('hue', previous.getChannelValue('hue'));
    if (next.getChannelValue('brightness') === 0) next = next.withChannelValue('saturation', previous.getChannelValue('saturation'));
  }
  return next;
}

export function colorBytes(color: Color): Rgba {
  const rgb = color.toFormat('rgb');
  return {
    red: rgb.getChannelValue('red'), green: rgb.getChannelValue('green'), blue: rgb.getChannelValue('blue'),
    alpha: Math.round(color.getChannelValue('alpha') * 255),
  };
}

export function colorText(color: Color) {
  return formatColor(colorBytes(color));
}

const channels = { R: 'red', G: 'green', B: 'blue', H: 'hue', S: 'saturation', V: 'brightness', A: 'alpha' } as const;
export type Channel = keyof typeof channels;
export type InputDraft = { field: Channel | 'HEX'; text: string; error?: string };

export function channelValue(color: Color, field: Channel) {
  const value = field === 'R' || field === 'G' || field === 'B'
    ? colorBytes(color)[channels[field]]
    : color.getChannelValue(channels[field]) * (field === 'A' ? 100 : 1);
  return Number(value.toFixed(2));
}

export function maxChannel(field: Channel) {
  return field === 'H' ? 360 : ['R', 'G', 'B'].includes(field) ? 255 : 100;
}

export function editInput(color: Color, field: InputDraft['field'], text: string, rgbOnly: boolean) {
  let next: Color | undefined;
  let error: string;
  if (field === 'HEX') {
    next = importColor(text, rgbOnly, color);
    error = t('ui.colorDraft.invalidHex');
  } else {
    const max = maxChannel(field);
    const value = Number(text);
    const byte = field === 'R' || field === 'G' || field === 'B';
    error = byte
      ? t('ui.colorDraft.invalidByteChannel', { field, max })
      : t('ui.colorDraft.invalidNumberChannel', { field, max });
    if (/^(?:\d+\.?\d*|\.\d+)$/.test(text.trim()) && value <= max && (!byte || Number.isInteger(value))) {
      if (byte) {
        const bytes = { ...colorBytes(color), [channels[field]]: value };
        next = importColor(formatColor(bytes), rgbOnly, color)?.withChannelValue('alpha', color.getChannelValue('alpha'));
      } else next = color.withChannelValue(channels[field], field === 'A' ? value / 100 : value);
    }
  }
  return { color: next ?? color, input: { field, text, ...(!next && { error }) } };
}
