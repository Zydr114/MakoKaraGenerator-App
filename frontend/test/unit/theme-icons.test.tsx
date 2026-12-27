import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ICON_NAMES } from '../../src/editor/theme/icons';
import { DEFAULT_SKIN, SKINS } from '../../src/editor/theme/skin';
import { Icon } from '../../src/editor/ui/Icon';

const { icons } = SKINS[DEFAULT_SKIN];

describe('编辑器图标', () => {
  it('当前图标集完整覆盖编辑器声明的图形', () => {
    for (const name of ICON_NAMES) expect(icons.paths[name], name).toBeTruthy();
  });

  it('从风格读取坐标、选中态和默认图形，保留可访问名称', () => {
    const selected = renderToStaticMarkup(<Icon name="lyrics" filled label="歌词" />);
    expect(selected).toContain(`viewBox="${icons.viewBox}"`);
    expect(selected).toContain(`d="${icons.paths['lyrics-fill']}"`);
    expect(selected).toContain('aria-label="歌词"');
    const plain = renderToStaticMarkup(<Icon name="add" filled />);
    expect(plain).toContain(`d="${icons.paths.add}"`);
    expect(plain).toContain('aria-hidden="true"');
  });
});
