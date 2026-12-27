// 设计令牌静态门禁：零外部依赖扫描 frontend/src/editor 下全部业务样式表，
// 防止未定义 CSS 变量、裸像素字号、非胶囊硬编码圆角、硬编码颜色及阴影令牌误用于 outline 回流。

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { DEFAULT_SEED, buildScheme } from '../../src/editor/theme/scheme';

const EDITOR_DIR = resolve(fileURLToPath(new URL('../../src/editor', import.meta.url)));
const TOKENS_FILE = join(EDITOR_DIR, 'theme', 'tokens.css');

/** 主题基础定义文件（令牌源与字体声明），不作为业务样式表拦截。 */
const FOUNDATION_FILES = new Set(['theme/tokens.css', 'theme/fonts.css']);

/**
 * 运行时由组件或 React Aria 内联注入的 CSS 自定义属性白名单。
 * - React Aria Popover: --trigger-width, --visible-height
 * - 编辑器组件内联样式变量（工作区布局、颜色选择器、模板试样、预览比例等）
 */
const RUNTIME_INJECTED_VARS = new Set([
  '--trigger-width',
  '--visible-height',
  '--a',
  '--b',
  '--c',
  '--d',
  '--v',
  '--x',
  '--left',
  '--left-w',
  '--right',
  '--right-w',
  '--alpha-color',
  '--picker-color',
  '--picker-hue',
  '--preview-ratio',
]);

const EXEMPT_MARKER = 'design-token-exempt:';

function collectCssFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .sort()
    .flatMap((name) => {
      const full = join(dir, name);
      return statSync(full).isDirectory() ? collectCssFiles(full) : name.endsWith('.css') ? [full] : [];
    });
}

function relPath(file: string): string {
  return relative(EDITOR_DIR, file).split(sep).join('/');
}

/** 剥离块注释但保留换行数量，确保行号定位准确。 */
function stripCommentsPreserveLines(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, (match) => '\n'.repeat((match.match(/\n/g) ?? []).length));
}

function collectDeclaredVars(css: string): Set<string> {
  const clean = stripCommentsPreserveLines(css);
  const vars = new Set<string>();
  for (const match of clean.matchAll(/(--[a-zA-Z0-9_-]+)\s*:/g)) {
    vars.add(match[1]!);
  }
  return vars;
}

function collectKnownVariables(businessFiles: string[]): Set<string> {
  const known = new Set<string>(RUNTIME_INJECTED_VARS);

  // 1. tokens.css 声明的令牌
  for (const name of collectDeclaredVars(readFileSync(TOKENS_FILE, 'utf8'))) {
    known.add(name);
  }

  // 2. scheme.ts 导出的全部颜色角色及其 -rgb 变体
  const roles = buildScheme({ seed: DEFAULT_SEED, dark: false, vivid: false });
  for (const role of Object.keys(roles)) {
    known.add(`--${role}`);
    known.add(`--${role}-rgb`);
  }

  // 3. 编辑器业务样式中局部声明的组件级自定义属性（如 --label-w、--stage-fs 等）
  for (const file of businessFiles) {
    for (const name of collectDeclaredVars(readFileSync(file, 'utf8'))) {
      known.add(name);
    }
  }

  return known;
}

interface LintResult {
  undefinedVars: string[];
  bareFontSizes: string[];
  hardcodedRadii: string[];
  hardcodedColors: string[];
  shadowInOutline: string[];
  fontSizeTokenized: number;
  fontSizeTotal: number;
  radiusTokenized: number;
  radiusTotal: number;
  spacingTokenized: number;
  spacingTotal: number;
}

const PILL_OR_ZERO_RADIUS = new Set(['0px', '999px', '9999px']);
const SPACING_PROP_RE =
  /(?<![a-z-])(gap|row-gap|column-gap|padding(?:-(?:top|right|bottom|left|inline|block|inline-start|inline-end|block-start|block-end))?|margin(?:-(?:top|right|bottom|left|inline|block|inline-start|inline-end|block-start|block-end))?)\s*:\s*([^;{}]+)/g;

function lintCssContent(source: string, fileLabel: string, knownVars: ReadonlySet<string>): LintResult {
  const result: LintResult = {
    undefinedVars: [],
    bareFontSizes: [],
    hardcodedRadii: [],
    hardcodedColors: [],
    shadowInOutline: [],
    fontSizeTokenized: 0,
    fontSizeTotal: 0,
    radiusTokenized: 0,
    radiusTotal: 0,
    spacingTokenized: 0,
    spacingTotal: 0,
  };

  const rawLines = source.split(/\r?\n/);
  const cleanLines = stripCommentsPreserveLines(source).split(/\r?\n/);

  for (let i = 0; i < cleanLines.length; i++) {
    const lineNo = i + 1;
    const clean = cleanLines[i]!;
    const raw = rawLines[i] ?? '';
    const prevRaw = i > 0 ? rawLines[i - 1] ?? '' : '';
    const isExempt = raw.includes(EXEMPT_MARKER) || prevRaw.includes(EXEMPT_MARKER);

    // 1. 检查未定义 var(--...)
    for (const match of clean.matchAll(/var\(\s*(--[a-zA-Z0-9_-]+)/g)) {
      const varName = match[1]!;
      if (!knownVars.has(varName)) {
        result.undefinedVars.push(`${fileLabel}:${lineNo} 未定义变量 ${varName}`);
      }
    }

    // 2. 检查裸像素字号
    for (const match of clean.matchAll(/\bfont-size\s*:\s*([^;{}]+)/g)) {
      const val = match[1]!.trim();
      if (val.includes('var(')) {
        result.fontSizeTotal++;
        result.fontSizeTokenized++;
      } else if (/\d+(?:\.\d+)?px\b/.test(val)) {
        result.fontSizeTotal++;
        if (!val.startsWith('clamp(')) {
          result.bareFontSizes.push(`${fileLabel}:${lineNo} 硬编码字号 font-size: ${val}`);
        }
      }
    }

    // 3. 检查非胶囊硬编码圆角
    for (const match of clean.matchAll(/\bborder(?:-(?:top|bottom)-(?:left|right))?-radius\s*:\s*([^;{}]+)/g)) {
      const val = match[1]!.trim();
      const hasVar = val.includes('var(');
      const nonPillPx = [...val.matchAll(/\d+(?:\.\d+)?px\b/g)]
        .map((m) => m[0])
        .filter((px) => !PILL_OR_ZERO_RADIUS.has(px));
      if (hasVar || nonPillPx.length > 0) {
        result.radiusTotal++;
        if (hasVar && nonPillPx.length === 0) {
          result.radiusTokenized++;
        } else {
          result.hardcodedRadii.push(`${fileLabel}:${lineNo} 非胶囊硬编码圆角 border-radius: ${val}`);
        }
      }
    }

    // 4. 统计间距令牌覆盖率
    for (const match of clean.matchAll(SPACING_PROP_RE)) {
      const val = match[2]!.trim();
      const tokenHits = [...val.matchAll(/var\(--(?:space-|gap\b)/g)].length;
      const barePxHits = [...val.matchAll(/-?\d+(?:\.\d+)?px\b/g)]
        .map((m) => m[0])
        .filter((px) => px !== '0px' && px !== '-0px').length;
      result.spacingTotal += tokenHits + barePxHits;
      result.spacingTokenized += tokenHits;
    }

    // 5. 检查硬编码十六进制 / rgb() / rgba() / hsl() / hsla() 颜色
    if (!isExempt) {
      const withoutThemeRgb = clean.replace(/rgba?\(\s*var\(--[a-zA-Z0-9_-]+-rgb\)\s*,[^)]+\)/g, '');
      if (/(?:#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(|\bhsla?\s*\()/.test(withoutThemeRgb)) {
        result.hardcodedColors.push(`${fileLabel}:${lineNo} 硬编码颜色 ${clean.trim()}`);
      }
    }

    // 6. 检查将阴影/焦点环盒阴影令牌误用于 outline 简写
    if (/\boutline\s*:[^;{}]*--(?:focus-ring|shadow(?:-[a-z0-9-]+)?)\b/.test(clean)) {
      result.shadowInOutline.push(`${fileLabel}:${lineNo} 阴影令牌误用于 outline: ${clean.trim()}`);
    }
  }

  return result;
}

const ALL_EDITOR_CSS = collectCssFiles(EDITOR_DIR);
const BUSINESS_CSS_FILES = ALL_EDITOR_CSS.filter((file) => !FOUNDATION_FILES.has(relPath(file)));
const KNOWN_VARS = collectKnownVariables(BUSINESS_CSS_FILES);

describe('设计令牌静态门禁', () => {
  it('tokens.css 完整定义两层原子标尺、语义映射与 .stage-zone 局部覆写', () => {
    const tokensCss = readFileSync(TOKENS_FILE, 'utf8');
    const declared = collectDeclaredVars(tokensCss);

    const requiredTokens = [
      // 间距阶梯
      '--space-0-5',
      '--space-1',
      '--space-1-5',
      '--space-2',
      '--space-2-5',
      '--space-3',
      '--space-3-5',
      '--space-4',
      '--space-5',
      '--space-6',
      '--space-7',
      '--space-8',
      // 6 档语义字号阶梯
      '--fs-xs',
      '--fs-sm',
      '--fs',
      '--fs-lg',
      '--fs-title',
      '--fs-dialog',
      // 字重与行高
      '--fw-regular',
      '--fw-medium',
      '--fw-semibold',
      '--lh-tight',
      '--lh-normal',
      '--lh-relaxed',
      // 微控件与容器圆角
      '--radius-2xs',
      '--radius-xs',
      '--radius-sm',
      '--radius-md',
      '--radius-lg',
      '--radius-xl',
      '--radius-2xl',
      '--radius-pill',
      // 边框粗细与动效
      '--border-thin',
      '--border-strong',
      '--dur-fast',
      '--dur-base',
      '--dur-slow',
      '--ease-standard',
      // 既有语义变量向后兼容
      '--gap',
      '--fs',
      '--radius-panel',
      '--radius-row',
      '--radius-field',
      '--radius-tag',
      '--radius-dialog',
      '--focus-ring',
      '--focus-ring-inset',
      '--disabled-opacity',
    ];

    const missing = requiredTokens.filter((token) => !declared.has(token));
    expect(missing).toEqual([]);

    // 保留 .stage-zone 幕后局部覆写语义
    const stageZoneMatch = tokensCss.match(/\.stage-zone\s*\{([^}]+)\}/);
    expect(stageZoneMatch).not.toBeNull();
    const stageZoneBlock = stageZoneMatch![1]!;
    expect(stageZoneBlock).toContain('--sel:');
    expect(stageZoneBlock).toContain('--accent:');
    expect(stageZoneBlock).toContain('--field:');
  });

  it('25 份编辑器业务样式表不存在未定义 var(--...) 引用', () => {
    expect(BUSINESS_CSS_FILES.length).toBeGreaterThanOrEqual(25);
    const violations = BUSINESS_CSS_FILES.flatMap((file) =>
      lintCssContent(readFileSync(file, 'utf8'), relPath(file), KNOWN_VARS).undefinedVars,
    );
    expect(violations).toEqual([]);
  });

  it('禁止裸像素字号与非胶囊硬编码圆角，且令牌覆盖率达标（字号 >= 95%，圆角/间距 >= 90%）', () => {
    const bareFontSizes: string[] = [];
    const hardcodedRadii: string[] = [];
    let fsTok = 0;
    let fsTot = 0;
    let brTok = 0;
    let brTot = 0;
    let spTok = 0;
    let spTot = 0;

    for (const file of BUSINESS_CSS_FILES) {
      const r = lintCssContent(readFileSync(file, 'utf8'), relPath(file), KNOWN_VARS);
      bareFontSizes.push(...r.bareFontSizes);
      hardcodedRadii.push(...r.hardcodedRadii);
      fsTok += r.fontSizeTokenized;
      fsTot += r.fontSizeTotal;
      brTok += r.radiusTokenized;
      brTot += r.radiusTotal;
      spTok += r.spacingTokenized;
      spTot += r.spacingTotal;
    }

    expect(bareFontSizes).toEqual([]);
    expect(hardcodedRadii).toEqual([]);
    expect(fsTok / fsTot).toBeGreaterThanOrEqual(0.95);
    expect(brTok / brTot).toBeGreaterThanOrEqual(0.9);
    expect(spTok / spTot).toBeGreaterThanOrEqual(0.9);
  });

  it('业务样式中禁止未经豁免的硬编码颜色字面量，且禁止将阴影令牌用于 outline 简写', () => {
    const hardcodedColors: string[] = [];
    const shadowInOutline: string[] = [];

    for (const file of BUSINESS_CSS_FILES) {
      const r = lintCssContent(readFileSync(file, 'utf8'), relPath(file), KNOWN_VARS);
      hardcodedColors.push(...r.hardcodedColors);
      shadowInOutline.push(...r.shadowInOutline);
    }

    expect(hardcodedColors).toEqual([]);
    expect(shadowInOutline).toEqual([]);
  });

  it('检查器自检：能准确拦截未定义变量、硬编码字号/圆角/颜色与 outline 阴影误用，同时放行合法写法', () => {
    const badSample = [
      '.bad-var { color: var(--does-not-exist); }',
      '.bad-fs { font-size: 12px; }',
      '.bad-radius { border-radius: 8px; }',
      '.bad-hex { color: #ff0000; }',
      '.bad-rgb { background: rgb(10 20 30); }',
      '.bad-outline { outline: 2px solid var(--focus-ring); }',
    ].join('\n');

    const bad = lintCssContent(badSample, 'sample-bad.css', KNOWN_VARS);
    expect(bad.undefinedVars).toHaveLength(1);
    expect(bad.bareFontSizes).toHaveLength(1);
    expect(bad.hardcodedRadii).toHaveLength(1);
    expect(bad.hardcodedColors).toHaveLength(2);
    expect(bad.shadowInOutline).toHaveLength(1);

    const okSample = [
      '.ok-tokens { font-size: var(--fs); border-radius: var(--radius-field); gap: var(--space-2); }',
      '.ok-pill { border-radius: 999px; }',
      '.ok-circle { border-radius: 50%; }',
      '.ok-zero { border-radius: 0px; }',
      '.ok-rgba-var { background: rgba(var(--primary-rgb), 0.16); }',
      '/* design-token-exempt: canvas-palette */',
      '.ok-exempt { background: linear-gradient(to right, #f00, #00f); }',
      '.ok-focus { outline: none; box-shadow: var(--focus-ring); }',
    ].join('\n');

    const ok = lintCssContent(okSample, 'sample-ok.css', KNOWN_VARS);
    expect(ok.undefinedVars).toEqual([]);
    expect(ok.bareFontSizes).toEqual([]);
    expect(ok.hardcodedRadii).toEqual([]);
    expect(ok.hardcodedColors).toEqual([]);
    expect(ok.shadowInOutline).toEqual([]);
  });
});
