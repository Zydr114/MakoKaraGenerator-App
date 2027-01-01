import { readFileSync, readdirSync } from 'node:fs';
import { join, sep } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CATALOGS, DEFAULT_LOCALE, LOCALES, getLocale, setLocale, t } from '../../src/editor/i18n';
import { inputMappingText } from '../../src/editor/model/branch-inputs';
import { MODEL_CATALOGS } from '../../src/editor/model/locale';
import { candidateDescription, formatSavedAt } from '../../src/editor/model/recovery';

const srcRoot = join(process.cwd(), 'src');
const allFiles = readdirSync(srcRoot, { recursive: true, encoding: 'utf8' }).map((name) => name.split(sep).join('/'));
const readSrc = (rel: string) => readFileSync(join(srcRoot, rel), 'utf8');

const CJK_RE = /[\u4e00-\u9fff]/;

/**
 * 渐进式锁定路径（Wave 1 — Core Shell, Home, Settings, Workspace, Session, Common UI & fixed models）。
 * 后续 Wave 2/3 每完成一个领域后，将对应目录或文件加入此列表以锁定回归。
 */
const LOCKED_PATHS: readonly string[] = [
  'editor/App.tsx',
  'editor/main.tsx',
  'editor/connection.ts',
  'editor/shell/',
  'editor/home/',
  'editor/settings/',
  'editor/workspace/',
  'editor/session/',
  'editor/ui/',
  'editor/model/recovery.ts',
  'editor/model/branch-inputs.ts',
];

/** 语言学与字体数据豁免（不参与 UI 文案抽取）。 */
const LINGUISTIC_DATA_EXEMPTIONS = new Set([
  'editor/model/japanese-furigana.ts',
  'editor/model/japanese-variants.ts',
  'editor/model/kanji-readings.ts',
  'editor/model/reading.ts',
  'editor/model/mora-splitter.ts',
  'editor/model/fonts.ts',
]);

/** 仅限开发者使用的工具页面豁免。 */
const DEV_ONLY_TOOL_EXEMPTIONS: readonly string[] = [
  'editor/ui/gallery/main.tsx',
  'console/',
];

function isLocked(rel: string): boolean {
  if (!/\.tsx?$/.test(rel) || rel.endsWith('.generated.ts')) return false;
  if (rel.startsWith('editor/i18n/')) return false;
  if (LINGUISTIC_DATA_EXEMPTIONS.has(rel)) return false;
  if (DEV_ONLY_TOOL_EXEMPTIONS.some((exempt) => (exempt.endsWith('/') ? rel.startsWith(exempt) : rel === exempt))) {
    return false;
  }
  return LOCKED_PATHS.some((locked) => (locked.endsWith('/') ? rel.startsWith(locked) : rel === locked));
}

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function stripTsComments(source: string): string {
  // 保留字符串字面量，仅移除 /* ... */ 块注释与 // 行注释，避免误删 URL 等内容。
  return source.replace(
    /("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g,
    (_match, stringLiteral: string | undefined) => stringLiteral ?? '',
  );
}

function extractPlaceholders(template: string): string[] {
  return [...new Set([...template.matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map((m) => m[1]!))].sort();
}

describe('前端多语言边界与词典门禁', () => {
  afterEach(() => {
    setLocale(DEFAULT_LOCALE);
  });

  it('所有 CSS 文件不含中文 content 值或中文属性选择器（Wave 0 全局门禁）', () => {
    const cssFiles = allFiles.filter((name) => name.endsWith('.css'));
    expect(cssFiles.length).toBeGreaterThan(0);

    const violations: string[] = [];
    for (const file of cssFiles) {
      const stripped = stripCssComments(readSrc(file));
      for (const match of stripped.matchAll(/\bcontent\s*:[^;{}]*[\u4e00-\u9fff][^;{}]*/g)) {
        violations.push(`${file} → ${match[0].trim()}`);
      }
      for (const match of stripped.matchAll(/\[[^\]]*[\u4e00-\u9fff][^\]]*\]/g)) {
        violations.push(`${file} → ${match[0].trim()}`);
      }
    }
    expect(violations).toEqual([]);
  });

  it('zh-CN、en、ja 词典键集合完全一致，无空值，且占位符变量完全匹配', () => {
    for (const [label, catalogs] of [['CATALOGS', CATALOGS], ['MODEL_CATALOGS', MODEL_CATALOGS]] as const) {
      const baseKeys = Object.keys(catalogs['zh-CN']).sort();
      expect(baseKeys.length, `${label} should not be empty`).toBeGreaterThan(0);

      for (const locale of LOCALES) {
        const catalog = catalogs[locale] as Record<string, string>;
        const keys = Object.keys(catalog).sort();
        expect(keys, `${label}:${locale} key set mismatch`).toEqual(baseKeys);

        for (const key of baseKeys) {
          const value = catalog[key]!;
          expect(value.trim().length, `${label}:${locale}:${key} must not be empty`).toBeGreaterThan(0);
          if (locale !== 'zh-CN') {
            const expectedVars = extractPlaceholders((catalogs['zh-CN'] as Record<string, string>)[key]!);
            const actualVars = extractPlaceholders(value);
            expect(actualVars, `${label}:${locale}:${key} placeholder mismatch`).toEqual(expectedVars);
          }
        }
      }
    }
  });

  it('已锁定的 Wave 1 模块不含运行时硬编码中文（自动豁免注释、语言学数据与开发工具）', () => {
    const lockedFiles = allFiles.filter(isLocked);
    expect(lockedFiles.length).toBeGreaterThan(0);

    const violations: string[] = [];
    for (const file of lockedFiles) {
      const code = stripTsComments(readSrc(file));
      const lines = code.split('\n');
      for (let i = 0; i < lines.length; i++) {
        if (CJK_RE.test(lines[i]!)) {
          violations.push(`${file}:${i + 1}: ${lines[i]!.trim()}`);
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it('i18n 运行时切换语言、插值与 locale 格式化正确生效', () => {
    expect(getLocale()).toBe('zh-CN');
    expect(t('shell.settings.language')).toBe('界面语言');

    setLocale('en');
    expect(getLocale()).toBe('en');
    expect(t('shell.settings.language')).toBe('Language');
    expect(t('session.files.uploadingAudio', { name: 'song.wav' })).toBe('Uploading audio song.wav');

    setLocale('ja');
    expect(getLocale()).toBe('ja');
    expect(t('shell.settings.language')).toBe('表示言語');
    expect(t('session.files.uploadingAudio', { name: 'song.wav' })).toBe('音声をアップロード中：song.wav');
  });

  it('恢复时间与分支映射随当前 UI 语言格式化，不再硬编码 zh-CN', () => {
    const now = new Date(2026, 9, 18, 12, 0, 0);
    const sameDay = new Date(2026, 9, 18, 9, 5, 0).toISOString();
    const candidate = {
      recoveryId: 'r1',
      projectName: 'Demo',
      savedAtUtc: sameDay,
      hasOriginalPath: true,
    };

    setLocale('zh-CN');
    expect(formatSavedAt(sameDay, now)).toBe('今天 09:05');
    expect(candidateDescription(candidate, now)).toBe('今天 09:05 · 记得原来的保存位置');

    setLocale('en');
    expect(formatSavedAt(sameDay, now)).toBe('Today 09:05');
    expect(candidateDescription(candidate, now)).toBe('Today 09:05 · Original save path remembered');
    expect(CJK_RE.test(candidateDescription(candidate, now))).toBe(false);

    setLocale('ja');
    expect(formatSavedAt(sameDay, now)).toBe('今日 09:05');
    expect(candidateDescription(candidate, now)).toBe('今日 09:05 · 元の保存先を記憶しています');

    const mapping = { lead: 'missing-branch', sub: 'b2' };
    const branches = [{ id: 'b2', name: 'Sub', role: 'translation' as const, languageTag: 'en', lineCount: 1, timingMode: 'independent' as const }];

    setLocale('en');
    expect(inputMappingText(mapping, branches)).toBe('lead → Deleted source, sub → Sub');

    setLocale('ja');
    expect(inputMappingText(mapping, branches)).toBe('lead → 削除されたソース、sub → Sub');
  });
});
