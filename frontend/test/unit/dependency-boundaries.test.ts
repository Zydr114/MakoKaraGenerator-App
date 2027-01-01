// W0 出口 7：src/client 不依赖任何 UI 框架。依赖方向 console → client → protocol，editor → client → protocol。
// W1 设计 §4.1：editor 与 console 互不依赖；editor/model 是纯 TS，只依赖自身与 protocol。
// 扫描 import／export from／动态 import 的目标，按目录检查。

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SRC = resolve(fileURLToPath(new URL('../../src', import.meta.url)));
const IMPORT = /(?:import|export)\s[^'"]*?from\s*['"]([^'"]+)['"]|import\s*\(\s*['"]([^'"]+)['"]\s*\)|import\s+['"]([^'"]+)['"]/g;

function files(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : /\.(ts|tsx)$/.test(name) ? [path] : [];
  });
}

function imports(file: string): string[] {
  const text = readFileSync(file, 'utf8');
  return [...text.matchAll(IMPORT)].map((m) => m[1] ?? m[2] ?? m[3]!).filter(Boolean);
}

interface LayerRules {
  /** 允许相对导入的目录（相对 src，例如 'protocol'、'editor/model'）。 */
  allowed: string[];
  /** 允许依赖的外部包（file 是相对 src 的路径）；缺省为不允许任何包。 */
  packages?: (target: string, file: string) => boolean;
  /** 是否允许 .tsx 文件。 */
  tsx?: boolean;
}

/** 返回违规项：layer 下的文件只能相对导入 allowed 中的目录，外部包只能是 packages 放行的。 */
function violations(layer: string, rules: LayerRules): string[] {
  const root = join(SRC, layer);
  const result: string[] = [];
  for (const file of files(root)) {
    if (!rules.tsx && /\.tsx$/.test(file)) result.push(`${relative(SRC, file)}: 不允许 .tsx 文件`);
    for (const target of imports(file)) {
      if (!target.startsWith('.')) {
        if (!rules.packages?.(target, relative(SRC, file).split(sep).join('/'))) result.push(`${relative(SRC, file)} → ${target}（不允许依赖外部包）`);
        continue;
      }
      const resolved = relative(SRC, resolve(file, '..', target)).split(sep).join('/');
      const inside = rules.allowed.some((dir) => resolved === dir || resolved.startsWith(`${dir}/`));
      if (!inside) result.push(`${relative(SRC, file)} → ${target}（${layer} 不能依赖 ${resolved}）`);
    }
  }
  return result;
}

// Material 调色依赖仅允许 MD3 自己的方案实现使用。
const UI_PACKAGES = (target: string) => /^(react|react-dom|react-aria-components)(\/|$)/.test(target);
/** 歌词编辑器随工作区加载，源码与样式表达式编辑器单独按需加载。外部包按入口精确放行。 */
const LYRIC_EDITOR = 'editor/lyrics/LyricEditor.tsx';
const LYRIC_MARKS = 'editor/lyrics/lyric-editor-marks.ts';
const CODE_EDITOR = 'editor/library/SourceEditor.tsx';
const EXPRESSION_EDITOR = 'editor/library/StyleExpressionEditor.tsx';
const CODEMIRROR_THEME = 'editor/theme/codemirror.ts';
/** 日语注音引擎（Phase 2）：wanakana 与 @patdx/kuromoji 仅限 editor/phonetics/ 使用，严禁引用 IPADIC dict/。 */
const PHONETICS_PACKAGES = (target: string, file: string) =>
  file.startsWith('editor/phonetics/') &&
  (target === 'wanakana' || target === '@patdx/kuromoji');
/** 声学分析与时间轴可视化：按目录精准放行，editor/model 保持零外部依赖。 */
const AUDIO_ANALYSIS_PACKAGES = (target: string, file: string) =>
  file.startsWith('editor/audio/') &&
  (target === 'fft.js' ||
    target === 'pitchy' ||
    target === 'd3-scale' ||
    target === 'd3-scale-chromatic');
const TIMELINE_PACKAGES = (target: string, file: string) =>
  file.startsWith('editor/timeline/') &&
  (target === 'd3-shape' ||
    target === 'd3-scale' ||
    target === 'd3-scale-chromatic' ||
    target === '@use-gesture/react');
const EDITOR_PACKAGES = (target: string, file: string) =>
  UI_PACKAGES(target) ||
  (file === 'editor/theme/skins/md3/scheme.ts' && target === '@material/material-color-utilities') ||
  PHONETICS_PACKAGES(target, file) ||
  AUDIO_ANALYSIS_PACKAGES(target, file) ||
  TIMELINE_PACKAGES(target, file) ||
  (file === 'editor/audio/stretch-node.ts' && target === 'signalsmith-stretch?url') ||
  (file === LYRIC_EDITOR && /^@codemirror\/(state|view|commands|search)$/.test(target)) ||
  (file === LYRIC_MARKS && /^@codemirror\/(state|view)$/.test(target)) ||
  (file === EXPRESSION_EDITOR && /^@codemirror\/(state|view|commands|language|autocomplete|lint)$/.test(target)) ||
  (file === CODE_EDITOR && /^@codemirror\/(state|view|commands|language|legacy-modes|lint)(\/|$)/.test(target)) ||
  (file === CODEMIRROR_THEME && /^(@codemirror\/(view|language)|@lezer\/highlight)$/.test(target));

describe('依赖边界', () => {
  it('src/protocol 只依赖自身', () => {
    expect(violations('protocol', { allowed: ['protocol'] })).toEqual([]);
  });

  it('src/client 只依赖自身与 protocol，不依赖 React 或任何 UI 代码', () => {
    expect(violations('client', { allowed: ['client', 'protocol'] })).toEqual([]);
  });

  it('src/i18n 只依赖自身与 client，仅 react.ts 依赖 React，不依赖 editor 或 console', () => {
    expect(violations('i18n', {
      allowed: ['i18n', 'client'],
      packages: (target, file) => file === 'i18n/react.ts' && target === 'react',
    })).toEqual([]);
  });

  it('src/editor 只依赖自身、client、protocol、i18n 与 UI 包，不依赖 console', () => {
    expect(violations('editor', { allowed: ['editor', 'client', 'protocol', 'i18n'], packages: EDITOR_PACKAGES, tsx: true })).toEqual([]);
  });

  it('皮肤声明不依赖 React、工作区组件或业务层', () => {
    expect(violations('editor/theme/skins', {
      allowed: ['editor/theme'],
      packages: (target, file) => file === 'editor/theme/skins/md3/scheme.ts' && target === '@material/material-color-utilities',
    })).toEqual([]);
  });

  it('业务组件只能使用主题公共入口，不能直接引用风格实现或布局分片', () => {
    const invalid: string[] = [];
    for (const file of files(join(SRC, 'editor'))) {
      const source = relative(SRC, file).split(sep).join('/');
      if (source.startsWith('editor/theme/')) continue;
      for (const target of imports(file)) {
        if (!target.startsWith('.')) continue;
        const path = relative(SRC, resolve(file, '..', target)).split(sep).join('/');
        if (/^editor\/theme\/(skins|components|layout)\//.test(path) ||
            (target.endsWith('.css') && !/^editor\/theme\/[^/]+\.css$/.test(path))) {
          invalid.push(`${source} → ${target}`);
        }
      }
    }
    expect(invalid).toEqual([]);
  });

  it('源码和样式表达式编辑器只被动态 import（CodeMirror 不进首屏分块）', () => {
    const IMPORTER = /(?:import|export)\s[^'"]*?from\s*['"]([^'"]*(?:SourceEditor|StyleExpressionEditor)(?:\.tsx)?)['"]|import\s+['"]([^'"]*(?:SourceEditor|StyleExpressionEditor)(?:\.tsx)?)['"]/g;
    const statics = files(join(SRC, 'editor')).filter((file) => [...readFileSync(file, 'utf8').matchAll(IMPORTER)].length > 0);
    expect(statics.map((file) => relative(SRC, file))).toEqual([]);
  });

  it('仅两个懒加载编辑器依赖 CodeMirror 主题，避免从主题入口引入编辑引擎', () => {
    const theme = resolve(SRC, CODEMIRROR_THEME);
    const consumers = files(join(SRC, 'editor')).filter(file => imports(file).some(target =>
      target.startsWith('.') && resolve(file, '..', target.replace(/\.(ts|js)$/, '') + '.ts') === theme,
    ));
    expect(consumers.map(file => relative(SRC, file).split(sep).join('/')).sort()).toEqual([CODE_EDITOR, EXPRESSION_EDITOR]);
  });

  it('懒加载页面、弹窗与静态汉字读音表只被动态 import（不进首屏分块）', () => {
    const LAZY_MODULES = [
      'Workspace',
      'OrchestrationPage',
      'PicturePage',
      'AppearancePage',
      'ExportPage',
      'LibraryPage',
      'MarketPage',
      'ProjectSettingsDialog',
      'TextBlocksDialog',
      'AppSettings',
      'AboutDialog',
      'DeepLinkInstallDialog',
      'kanji-readings',
    ];
    const LAZY_STATIC_IMPORTER = new RegExp(
      `(?:import|export)\\s+(?!type\\b)[^'"]*?from\\s*['"]([^'"]*(?:${LAZY_MODULES.join('|')})(?:\\.tsx?|\\.js)?)['"]|import\\s+['"]([^'"]*(?:${LAZY_MODULES.join('|')})(?:\\.tsx?|\\.js)?)['"]`,
      'g',
    );
    const statics = files(join(SRC, 'editor')).filter((file) => [...readFileSync(file, 'utf8').matchAll(LAZY_STATIC_IMPORTER)].length > 0);
    expect(statics.map((file) => relative(SRC, file))).toEqual([]);

    // 自检：确保静态导入会被命中，而仅类型导入和动态 import 放行。
    const badSample = [
      "import { Workspace } from './workspace/Workspace';",
      "import { LibraryPage, type LibrarySection } from './library/LibraryPage';",
      "import { ProjectSettingsDialog } from './settings/ProjectSettingsDialog';",
      "import { lookupStaticKanjiReadings } from './kanji-readings';",
    ].join('\n');
    expect([...badSample.matchAll(LAZY_STATIC_IMPORTER)].map((m) => m[1] ?? m[2])).toEqual([
      './workspace/Workspace',
      './library/LibraryPage',
      './settings/ProjectSettingsDialog',
      './kanji-readings',
    ]);
    const okSample = [
      "import type { LibrarySection } from './library/LibraryPage';",
      "const p = import('./workspace/Workspace');",
      "const k = import('./kanji-readings');",
    ].join('\n');
    expect([...okSample.matchAll(LAZY_STATIC_IMPORTER)]).toEqual([]);
  });

  it('src/editor/model 是纯 TS：只依赖自身、protocol 与 i18n', () => {
    expect(violations('editor/model', { allowed: ['editor/model', 'protocol', 'i18n'] })).toEqual([]);
  });

  it('src/console 只依赖自身、client、protocol、i18n 与 React，不依赖 editor', () => {
    expect(violations('console', { allowed: ['console', 'client', 'protocol', 'i18n'], packages: UI_PACKAGES, tsx: true })).toEqual([]);
  });

  it('检查器本身能发现违规', () => {
    const sample = "import { useState } from 'react';\nimport { App } from '../console/App';";
    expect([...sample.matchAll(IMPORT)].map((m) => m[1])).toEqual(['react', '../console/App']);
  });
});
