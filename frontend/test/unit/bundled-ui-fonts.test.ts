import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const FRONTEND_ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const REPO_ROOT = resolve(FRONTEND_ROOT, '..');

describe('内置跨平台 UI 字体配置与 OFL 许可合规', () => {
  it('docs/third-party/fonts 保留全部内置字体的 SIL OFL-1.1 许可原文与声明索引', () => {
    const dir = join(REPO_ROOT, 'docs/third-party/fonts');
    expect(existsSync(join(dir, 'README.md'))).toBe(true);

    for (const file of ['RobotoFlex-OFL.txt', 'NotoSansSC-OFL.txt', 'NotoSansJP-OFL.txt', 'MapleMono-OFL.txt']) {
      const fullPath = join(dir, file);
      expect(existsSync(fullPath), `缺少许可证原文：${file}`).toBe(true);
      const text = readFileSync(fullPath, 'utf8');
      expect(text).toContain('SIL OPEN FONT LICENSE Version 1.1');
    }
  });

  it('fonts.css 统一声明四套内置 WOFF2 字体且不引入旧版 .woff 资产', () => {
    const css = readFileSync(join(FRONTEND_ROOT, 'src/editor/theme/fonts.css'), 'utf8');
    expect(css).toContain("@import '@fontsource-variable/noto-sans-sc';");
    expect(css).toContain("@import '@fontsource-variable/noto-sans-jp';");
    expect(css).toContain("font-family: 'Roboto Flex';");
    expect(css).toContain("font-family: 'Maple Mono';");
    expect(css).toContain('maple-mono-latin-400-normal.woff2');
    expect(css).toContain('maple-mono-latin-400-italic.woff2');
    expect(css).toContain('maple-mono-latin-700-normal.woff2');
    expect(css).not.toMatch(/\.woff(?=['")])/);
  });

  it('tokens.css 字体令牌优先命中内置字体族，且歌词与编排样式不硬编码系统等宽栈', () => {
    const tokens = readFileSync(join(FRONTEND_ROOT, 'src/editor/theme/skins/md3/tokens.css'), 'utf8');
    expect(readFileSync(join(FRONTEND_ROOT, 'src/editor/theme/core.css'), 'utf8')).toContain("@import './fonts.css';");
    expect(tokens).toMatch(/--font:\s*'Roboto Flex',\s*'Noto Sans SC Variable',\s*'Noto Sans JP Variable'/);
    expect(tokens).toMatch(/--font-ja:\s*'Roboto Flex',\s*'Noto Sans JP Variable',\s*'Noto Sans SC Variable'/);
    expect(tokens).toMatch(/--font-mono:\s*'Maple Mono',\s*'Noto Sans SC Variable',\s*'Noto Sans JP Variable'/);

    const lyricsCss = readFileSync(join(FRONTEND_ROOT, 'src/editor/theme/components/lyrics.css'), 'utf8');
    expect(lyricsCss).not.toContain("'Cascadia Mono'");
    expect(lyricsCss).toContain('font-family: var(--font-mono);');

    const orchestrationCss = readFileSync(join(FRONTEND_ROOT, 'src/editor/theme/components/orchestration.css'), 'utf8');
    expect(orchestrationCss).not.toContain('SFMono-Regular');
    expect(orchestrationCss).toContain('font-family: var(--font-mono);');
  });
});
