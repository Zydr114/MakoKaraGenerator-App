import { parseColor as ariaColor, type Color } from 'react-aria-components';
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
