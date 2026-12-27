import { readFileSync, readdirSync } from 'node:fs';
import { join, sep } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SKIN_ID } from '../../src/editor/theme/active-skin';
import { COLOR_ROLES } from '../../src/editor/theme/colors';

const editor = join(process.cwd(), 'src/editor');
const files = readdirSync(editor, { recursive: true, encoding: 'utf8' }).map(name => name.split(sep).join('/'));
const read = (file: string) => readFileSync(join(editor, file), 'utf8');
const styles = files.filter(name => name.endsWith('.css'));
const skin = `theme/skins/${SKIN_ID}/`;
const entries = styles.filter(name => /^theme\/[^/]+\.css$/.test(name));
const source = files.filter(name => /\.tsx?$/.test(name) && !name.endsWith('.generated.ts'));

describe('编辑器外观边界', () => {
  it('样式集中在 theme，布局和当前风格的每个分片都由唯一入口引入', () => {
    expect(styles.filter(name => !name.startsWith('theme/'))).toEqual([]);
    const imports: string[] = [];
    for (const entry of entries) {
      for (const [, path] of read(entry).matchAll(/@import\s+['"]([^'"]+)['"]/g)) {
        expect(path).not.toContain('skins/');
        if (path!.startsWith('@skin/')) imports.push(path!.replace('@skin/', skin));
        if (path!.startsWith('./layout/')) imports.push(path!.replace('./', 'theme/'));
      }
    }
    const parts = styles.filter(name => name.startsWith(skin) || name.startsWith('theme/layout/'));
    expect(imports.sort()).toEqual(parts.sort());
    expect(read('theme/editor.css')).toContain("@import './core.css'");
    expect(read('theme/gallery.css')).toContain("@import './core.css'");
  });

  it('布局只负责几何排布、交互和滚动，视觉规则由风格提供', () => {
    const paint = /(?:^|[;{])\s*((?:background|color|box-shadow|text-shadow|fill|stroke|opacity|outline|font|line-height|letter-spacing|transition|animation|border(?!-collapse|-spacing))(?:-[\w-]+)?)\s*:/g;
    const invalid = styles.filter(name => name.startsWith('theme/layout/')).flatMap(file =>
      [...read(file).matchAll(paint)].map(match => `${file} → ${match[1]}`),
    );
    expect(invalid).toEqual([]);
  });

  it('页面可传递动态尺寸、进度和工程色值，不直接指定固定外观', () => {
    const invalid = source.filter(file => !file.startsWith('theme/')).filter(file => {
      const text = read(file);
      if (/\.(?:fillStyle|strokeStyle|font)\s*=\s*['"]/.test(text)) return true;
      // 领域模型中保存的 SVG 字符串属于工程素材。只限制 JSX 元素的静态表现属性。
      if (!file.endsWith('.tsx')) return false;
      return /\bstyle=\{\{[^}]*?\b(?:color|background(?:Color)?|font(?:Family|Size|Weight)?|boxShadow|border(?:Radius)?)\s*:\s*['"]/.test(text)
        || /\s(?:stroke|fill|strokeWidth|opacity)=["']/.test(text);
    });
    expect(invalid).toEqual([]);
  });

  it('静态 CSS、CodeMirror 和色块引用的必需变量均有来源', () => {
    const css = styles.filter(file => !file.startsWith('theme/skins/') || file.startsWith(skin)).map(read).join('\n');
    const ts = source.map(read).join('\n');
    const known = new Set(COLOR_ROLES.flatMap(role => [`--${role}`, `--${role}-rgb`]));
    for (const [, name] of css.matchAll(/(--[\w-]+)\s*:/g)) known.add(name!);
    // JSX style 对象中的动态自定义属性。带有回退值的可选变量由 CSS 自行处理。
    for (const [, name] of ts.matchAll(/['"](--[\w-]+)['"]\s*:/g)) known.add(name!);
    const missing = [...(css + '\n' + ts).matchAll(/var\((--[\w-]+)\s*\)/g)]
      .map(match => match[1]!).filter(name => !known.has(name));
    expect([...new Set(missing)]).toEqual([]);
  });

  it('MD3 集中定义圆角与动效时长', () => {
    const literal = /border(?:-[a-z-]+)?-radius\s*:[^;{}]*\dpx|animation(?:-duration)?\s*:[^;{}]*\d(?:ms|s)\b/;
    expect(styles.filter(name => name.startsWith('theme/skins/md3/') && literal.test(read(name)))).toEqual([]);
  });
});
