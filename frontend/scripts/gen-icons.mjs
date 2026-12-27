// 生成图标模块（界面改版 §2.1）：从 @material-symbols/svg-400（Rounded，Apache-2.0）只取用到的图标，
// 写到 src/editor/theme/skins/md3/icons.generated.ts。新增图标时在 src/editor/theme/icons.ts 里补名字（Material Symbols 的名字），重新运行：
//   node scripts/gen-icons.mjs
// 带 -fill 的是填充版，Icon 组件用 filled 属性取它。

import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import { ICON_NAMES } from '../src/editor/theme/icons.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const lines = [];
for (const name of ICON_NAMES) {
  const svg = await readFile(`${root}node_modules/@material-symbols/svg-400/rounded/${name}.svg`, 'utf8');
  if (!svg.includes('viewBox="0 -960 960 960"')) throw new Error(`${name}：viewBox 不是 0 -960 960 960`);
  const paths = [...svg.matchAll(/<path d="([^"]+)"/g)].map((m) => m[1]);
  if (!paths.length) throw new Error(`${name}：找不到 path`);
  lines.push(`  '${name}': '${paths.join('')}',`);
}

await writeFile(
  `${root}src/editor/theme/skins/md3/icons.generated.ts`,
  `// 由 scripts/gen-icons.mjs 生成，不要手改。Material Symbols Rounded，字重 400（Apache-2.0）；viewBox 是 0 -960 960 960。
import type { IconSet } from '../../icons';

const paths = {
${lines.join('\n')}
} as const;

export const md3Icons: IconSet = { viewBox: '0 -960 960 960', paths };
`,
);
console.log(`已生成 ${ICON_NAMES.length} 个图标。`);
