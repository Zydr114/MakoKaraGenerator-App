#!/usr/bin/env node
/**
 * CI Terminology & DNT Gate for MakoKara Generator.
 *
 * Checks:
 *   1. Schema integrity of docs/i18n/glossary.json (required fields, unique IDs, no conflicting forbidden_zh, valid dnt_list).
 *   2. Sync status of docs/i18n/glossary.md against docs/i18n/glossary.json.
 *   3. Chinese UI strings in frontend/src and frontend/src/i18n/locales/zh-CN*.json against forbidden_zh (with inline & config whitelists).
 *   4. DNT (Do-Not-Translate) preservation in en-US*.json and ja-JP*.json locale files against zh-CN*.json source strings.
 *
 * Usage:
 *   node scripts/check-glossary.mjs
 *   node scripts/check-glossary.mjs --glossary <path> --md <path> --src-dir <path> --locales-dir <path> [--skip-doc-check]
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  DEFAULT_GLOSSARY_JSON,
  DEFAULT_GLOSSARY_MD,
  syncGlossaryDoc,
} from './sync-glossary-doc.mjs';

const ROOT = resolve(import.meta.dirname, '..');
const DEFAULT_SRC_DIR = resolve(ROOT, 'frontend/src');
const DEFAULT_LOCALES_DIR = resolve(ROOT, 'frontend/src/i18n/locales');

const REQUIRED_STRING_FIELDS = [
  'id',
  'category',
  'zh',
  'en',
  'ja',
  'context',
  'authority_basis',
];

function toPosix(filePath) {
  return filePath.replace(/\\/g, '/');
}

function escapeRegex(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Builds a boundary-safe matcher for a DNT term so short ASCII acronyms (e.g. ASS, Mel, F0)
 * do not falsely match substrings inside ordinary words (e.g. class, Melody).
 */
export function buildDntRegex(term) {
  const escaped = escapeRegex(term);
  const startsAsciiWord = /^[A-Za-z0-9]/.test(term);
  const endsAsciiWord = /[A-Za-z0-9]$/.test(term);
  const prefix = startsAsciiWord ? '(?<![A-Za-z0-9_.-])' : term.startsWith('.') ? '(?<![A-Za-z0-9_])' : '';
  const suffix = endsAsciiWord ? '(?![A-Za-z0-9_])' : '';
  return new RegExp(`${prefix}${escaped}${suffix}`);
}

export function validateGlossarySchema(glossary) {
  const errors = [];

  if (!glossary || typeof glossary !== 'object') {
    return ['Glossary root must be a JSON object.'];
  }

  if (!Array.isArray(glossary.terms) || glossary.terms.length === 0) {
    errors.push('Glossary "terms" must be a non-empty array.');
    return errors;
  }

  const seenIds = new Set();
  const standardZhVariants = new Set();
  const forbiddenOwner = new Map();

  for (let i = 0; i < glossary.terms.length; i += 1) {
    const term = glossary.terms[i];
    const label = term?.id ? `term "${term.id}"` : `terms[${i}]`;

    if (!term || typeof term !== 'object') {
      errors.push(`${label} must be an object.`);
      continue;
    }

    for (const field of REQUIRED_STRING_FIELDS) {
      if (typeof term[field] !== 'string' || term[field].trim().length === 0) {
        errors.push(`${label} is missing required non-empty string field "${field}".`);
      }
    }

    if (typeof term.dnt !== 'boolean') {
      errors.push(`${label} must have boolean field "dnt".`);
    }

    if (!Array.isArray(term.forbidden_zh)) {
      errors.push(`${label} must have array field "forbidden_zh".`);
    } else {
      for (const bad of term.forbidden_zh) {
        if (typeof bad !== 'string' || bad.trim().length === 0) {
          errors.push(`${label} contains an empty or non-string entry in "forbidden_zh".`);
        }
      }
    }

    if (typeof term.id === 'string' && term.id.trim()) {
      if (seenIds.has(term.id)) {
        errors.push(`Duplicate term id "${term.id}".`);
      }
      seenIds.add(term.id);
    }

    if (typeof term.zh === 'string' && term.zh.trim()) {
      standardZhVariants.add(term.zh.trim());
      for (const part of term.zh.split('/').map((s) => s.trim()).filter(Boolean)) {
        standardZhVariants.add(part);
      }
    }
  }

  for (const term of glossary.terms) {
    if (!term || !Array.isArray(term.forbidden_zh)) continue;
    for (const bad of term.forbidden_zh) {
      if (typeof bad !== 'string' || !bad.trim()) continue;
      if (standardZhVariants.has(bad)) {
        errors.push(`Conflicting forbidden_zh "${bad}" in term "${term.id}" matches a standard "zh" term.`);
      }
      const prev = forbiddenOwner.get(bad);
      if (prev && prev !== term.id) {
        errors.push(`Duplicate forbidden_zh "${bad}" declared in both "${prev}" and "${term.id}".`);
      } else {
        forbiddenOwner.set(bad, term.id);
      }
    }
  }

  if (!Array.isArray(glossary.dnt_list) || glossary.dnt_list.length === 0) {
    errors.push('Glossary "dnt_list" must be a non-empty array.');
  } else {
    const seenDnt = new Set();
    for (let i = 0; i < glossary.dnt_list.length; i += 1) {
      const entry = glossary.dnt_list[i];
      if (!entry || typeof entry !== 'object') {
        errors.push(`dnt_list[${i}] must be an object.`);
        continue;
      }
      for (const field of ['term', 'category', 'notes']) {
        if (typeof entry[field] !== 'string' || entry[field].trim().length === 0) {
          errors.push(`dnt_list[${i}] is missing required non-empty string field "${field}".`);
        }
      }
      if (typeof entry.term === 'string' && entry.term.trim()) {
        if (seenDnt.has(entry.term)) {
          errors.push(`Duplicate DNT term "${entry.term}" in dnt_list.`);
        }
        seenDnt.add(entry.term);
      }
    }
  }

  if (glossary.whitelist !== undefined) {
    if (!Array.isArray(glossary.whitelist)) {
      errors.push('Glossary "whitelist" must be an array when present.');
    } else {
      for (let i = 0; i < glossary.whitelist.length; i += 1) {
        const entry = glossary.whitelist[i];
        if (!entry || typeof entry !== 'object') {
          errors.push(`whitelist[${i}] must be an object.`);
          continue;
        }
        for (const field of ['file', 'term', 'reason']) {
          if (typeof entry[field] !== 'string' || entry[field].trim().length === 0) {
            errors.push(`whitelist[${i}] is missing required non-empty string field "${field}".`);
          }
        }
      }
    }
  }

  return errors;
}

function walkFiles(dir, extensions) {
  const results = [];
  if (!existsSync(dir)) return results;

  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'dist') continue;
      results.push(...walkFiles(full, extensions));
    } else if (entry.isFile() && extensions.some((ext) => entry.name.endsWith(ext))) {
      results.push(full);
    }
  }
  return results.sort();
}

function parseIgnoreDirective(commentText) {
  const match = commentText.match(/glossary-ignore(?:\s*:\s*([^\n*]+))?/i);
  if (!match) return null;
  if (!match[1] || !match[1].trim()) return '*';
  return match[1]
    .split(/[,，、]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Strips comments from a TS/TSX source file while preserving line numbers
 * and recording `glossary-ignore` directives per line.
 */
function stripCommentsAndCollectIgnores(source) {
  const ignoresByLine = new Map();
  const addIgnore = (lineNo, directive) => {
    if (!directive) return;
    const existing = ignoresByLine.get(lineNo) ?? new Set();
    if (directive === '*') {
      existing.add('*');
    } else {
      for (const t of directive) existing.add(t);
    }
    ignoresByLine.set(lineNo, existing);
  };

  let out = '';
  let i = 0;
  let line = 1;
  let lineHasCode = false;
  let inSingle = false;
  let inDouble = false;
  let inTemplate = false;

  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];

    if (ch === '\n') {
      line += 1;
      lineHasCode = false;
      inSingle = false;
      inDouble = false;
      out += '\n';
      i += 1;
      continue;
    }

    if (inSingle) {
      out += ch;
      if (ch === '\\' && i + 1 < source.length) {
        out += source[i + 1];
        i += 2;
        continue;
      }
      if (ch === "'") inSingle = false;
      i += 1;
      continue;
    }

    if (inDouble) {
      out += ch;
      if (ch === '\\' && i + 1 < source.length) {
        out += source[i + 1];
        i += 2;
        continue;
      }
      if (ch === '"') inDouble = false;
      i += 1;
      continue;
    }

    if (inTemplate) {
      out += ch;
      if (ch === '\\' && i + 1 < source.length) {
        out += source[i + 1];
        i += 2;
        continue;
      }
      if (ch === '`') inTemplate = false;
      i += 1;
      continue;
    }

    if (ch === "'" && !inDouble && !inTemplate) {
      inSingle = true;
      lineHasCode = true;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === '"' && !inSingle && !inTemplate) {
      inDouble = true;
      lineHasCode = true;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === '`' && !inSingle && !inDouble) {
      inTemplate = true;
      lineHasCode = true;
      out += ch;
      i += 1;
      continue;
    }

    // Single-line comment
    if (ch === '/' && next === '/') {
      const start = i;
      while (i < source.length && source[i] !== '\n') i += 1;
      const comment = source.slice(start, i);
      const directive = parseIgnoreDirective(comment);
      if (directive) {
        addIgnore(lineHasCode ? line : line + 1, directive);
      }
      continue;
    }

    // Multi-line comment
    if (ch === '/' && next === '*') {
      const start = i;
      const hadCode = lineHasCode;
      i += 2;
      while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) {
        if (source[i] === '\n') {
          line += 1;
          lineHasCode = false;
          out += '\n';
        }
        i += 1;
      }
      i = Math.min(source.length, i + 2);
      const comment = source.slice(start, i);
      const directive = parseIgnoreDirective(comment);
      if (directive) {
        addIgnore(hadCode ? line : line + 1, directive);
      }
      continue;
    }

    if (!/\s/.test(ch)) lineHasCode = true;
    out += ch;
    i += 1;
  }

  return { code: out, ignoresByLine };
}

function extractUiSnippets(lineText, isTsx) {
  const snippets = [];
  if (/^\s*import\s+/.test(lineText) || /\bconsole\.(?:log|warn|error|debug|info)\s*\(/.test(lineText)) {
    return snippets;
  }

  // Extract string literals ('...', "...", `...`)
  const stringPattern = /'([^'\\]*(?:\\.[^'\\]*)*)'|"([^"\\]*(?:\\.[^"\\]*)*)"|`([^`\\]*(?:\\.[^`\\]*)*)`/g;
  for (const match of lineText.matchAll(stringPattern)) {
    const value = match[1] ?? match[2] ?? match[3] ?? '';
    if (value) snippets.push(value);
  }

  // Extract JSX text content between > and < (or end of line)
  if (isTsx) {
    const jsxPattern = />([^<>{}]+)(?=<|$)/g;
    for (const match of lineText.matchAll(jsxPattern)) {
      const value = match[1].trim();
      if (value) snippets.push(value);
    }
    // Also catch standalone CJK text lines inside JSX elements
    const trimmed = lineText.trim();
    if (trimmed && !/[=<>{}'"`();]/.test(trimmed) && /[\u4e00-\u9fff]/.test(trimmed)) {
      snippets.push(trimmed);
    }
  }

  return snippets;
}

function isWhitelisted(whitelist, relFile, term, key = undefined) {
  return whitelist.some((entry) => {
    if (toPosix(entry.file) !== relFile) return false;
    if (entry.term !== term && entry.term !== '*') return false;
    if (entry.key !== undefined && entry.key !== key) return false;
    return true;
  });
}

function isInlineIgnored(ignoresByLine, lineNo, term) {
  const set = ignoresByLine.get(lineNo);
  if (!set) return false;
  return set.has('*') || set.has(term);
}

function buildForbiddenRules(glossary) {
  const rules = [];
  for (const entry of glossary.terms ?? []) {
    for (const bad of entry.forbidden_zh ?? []) {
      const isAscii = /^[A-Za-z0-9_.-]+$/.test(bad);
      const regex = isAscii
        ? new RegExp(`(?<![A-Za-z0-9_])${escapeRegex(bad)}(?![A-Za-z0-9_])`)
        : new RegExp(escapeRegex(bad));
      rules.push({
        term: bad,
        regex,
        recommended: entry.zh,
        id: entry.id,
      });
    }
  }
  rules.sort((a, b) => b.term.length - a.term.length);
  return rules;
}

export function scanSourceFiles({ srcDir, rootDir = ROOT, glossary }) {
  const errors = [];
  const rules = buildForbiddenRules(glossary);
  const whitelist = glossary.whitelist ?? [];
  const files = walkFiles(srcDir, ['.ts', '.tsx']);

  for (const filePath of files) {
    const relFile = toPosix(relative(rootDir, filePath));
    const isTsx = filePath.endsWith('.tsx');
    const raw = readFileSync(filePath, 'utf8');
    const { code, ignoresByLine } = stripCommentsAndCollectIgnores(raw);
    const lines = code.split(/\r?\n/);

    for (let idx = 0; idx < lines.length; idx += 1) {
      const lineNo = idx + 1;
      const snippets = extractUiSnippets(lines[idx], isTsx);
      if (snippets.length === 0) continue;

      for (const snippet of snippets) {
        const matchedIds = new Set();
        for (const rule of rules) {
          if (matchedIds.has(rule.id)) continue;
          if (!rule.regex.test(snippet)) continue;
          matchedIds.add(rule.id);
          if (isInlineIgnored(ignoresByLine, lineNo, rule.term)) continue;
          if (isWhitelisted(whitelist, relFile, rule.term)) continue;

          errors.push(
            `${relFile}:${lineNo} — 命中中文禁用词「${rule.term}」（术语 ${rule.id}，请改用「${rule.recommended}」）：${snippet}`,
          );
        }
      }
    }
  }

  return errors;
}

function flattenJsonMessages(obj, prefix = '', out = new Map()) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return out;
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (typeof v === 'string') {
      out.set(key, v);
    } else if (v && typeof v === 'object' && !Array.isArray(v)) {
      flattenJsonMessages(v, key, out);
    }
  }
  return out;
}

export function scanLocaleFiles({ localesDir, rootDir = ROOT, glossary }) {
  const errors = [];
  if (!existsSync(localesDir)) return errors;

  const rules = buildForbiddenRules(glossary);
  const whitelist = glossary.whitelist ?? [];
  const dntTerms = new Set((glossary.dnt_list ?? []).map((entry) => entry.term));
  for (const entry of glossary.terms ?? []) {
    if (entry.dnt) dntTerms.add(entry.zh);
  }
  const dntMatchers = [...dntTerms].map((term) => ({ term, regex: buildDntRegex(term) }));

  const files = walkFiles(localesDir, ['.json']);
  const zhFiles = files.filter((f) => /(?:^|[\\/])zh-CN(?:\.[^\\/]+)?\.json$/.test(f));

  for (const zhFile of zhFiles) {
    const relZh = toPosix(relative(rootDir, zhFile));
    const zhMessages = flattenJsonMessages(JSON.parse(readFileSync(zhFile, 'utf8')));

    // 1. Check zh-CN locale values against forbidden_zh
    for (const [key, value] of zhMessages.entries()) {
      const matchedIds = new Set();
      for (const rule of rules) {
        if (matchedIds.has(rule.id)) continue;
        if (!rule.regex.test(value)) continue;
        matchedIds.add(rule.id);
        if (isWhitelisted(whitelist, relZh, rule.term, key)) continue;
        errors.push(
          `${relZh} [${key}] — 命中中文禁用词「${rule.term}」（术语 ${rule.id}，请改用「${rule.recommended}」）：${value}`,
        );
      }
    }

    // 2. Check corresponding en-US and ja-JP locale files for DNT preservation
    for (const targetLocale of ['en-US', 'ja-JP']) {
      const targetFile = zhFile.replace(/zh-CN((?:\.[^\\/]+)?\.json)$/, `${targetLocale}$1`);
      if (!existsSync(targetFile)) continue;

      const relTarget = toPosix(relative(rootDir, targetFile));
      const targetMessages = flattenJsonMessages(JSON.parse(readFileSync(targetFile, 'utf8')));

      for (const [key, zhValue] of zhMessages.entries()) {
        if (!targetMessages.has(key)) continue;
        const targetValue = targetMessages.get(key);

        for (const { term, regex } of dntMatchers) {
          if (!regex.test(zhValue)) continue;
          if (regex.test(targetValue)) continue;
          if (isWhitelisted(whitelist, relTarget, term, key)) continue;

          errors.push(
            `${relTarget} [${key}] — DNT 保留词「${term}」未在 ${targetLocale} 译文中原样保留（源文：「${zhValue}」，译文：「${targetValue}」）`,
          );
        }
      }
    }
  }

  return errors;
}

export function runGlossaryChecks({
  jsonPath = DEFAULT_GLOSSARY_JSON,
  mdPath = DEFAULT_GLOSSARY_MD,
  srcDir = DEFAULT_SRC_DIR,
  localesDir = DEFAULT_LOCALES_DIR,
  rootDir = ROOT,
  skipDocCheck = false,
} = {}) {
  const errors = [];

  if (!existsSync(jsonPath)) {
    return { ok: false, errors: [`Missing glossary JSON: ${jsonPath}`] };
  }

  let glossary;
  try {
    glossary = JSON.parse(readFileSync(jsonPath, 'utf8'));
  } catch (err) {
    return { ok: false, errors: [`Failed to parse ${jsonPath}: ${err.message}`] };
  }

  const schemaErrors = validateGlossarySchema(glossary);
  errors.push(...schemaErrors);

  if (!skipDocCheck && schemaErrors.length === 0) {
    const syncResult = syncGlossaryDoc({ jsonPath, mdPath, check: true });
    if (!syncResult.ok) {
      errors.push(syncResult.reason);
    }
  }

  if (schemaErrors.length === 0) {
    if (srcDir && existsSync(srcDir)) {
      errors.push(...scanSourceFiles({ srcDir, rootDir, glossary }));
    }
    if (localesDir && existsSync(localesDir)) {
      errors.push(...scanLocaleFiles({ localesDir, rootDir, glossary }));
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    stats: {
      terms: glossary.terms?.length ?? 0,
      dnt: glossary.dnt_list?.length ?? 0,
    },
  };
}

function main() {
  const args = process.argv.slice(2);
  const options = {};

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--glossary' && args[i + 1]) options.jsonPath = resolve(args[++i]);
    else if (arg === '--md' && args[i + 1]) options.mdPath = resolve(args[++i]);
    else if (arg === '--src-dir' && args[i + 1]) options.srcDir = resolve(args[++i]);
    else if (arg === '--locales-dir' && args[i + 1]) options.localesDir = resolve(args[++i]);
    else if (arg === '--root-dir' && args[i + 1]) options.rootDir = resolve(args[++i]);
    else if (arg === '--skip-doc-check') options.skipDocCheck = true;
    else {
      console.error(`Unknown argument: ${arg}`);
      process.exitCode = 2;
      return;
    }
  }

  const result = runGlossaryChecks(options);
  if (!result.ok) {
    console.error(`[check-glossary] FAILED (${result.errors.length} issue${result.errors.length === 1 ? '' : 's'}):`);
    for (const err of result.errors) {
      console.error(`  - ${err}`);
    }
    process.exitCode = 1;
    return;
  }

  console.log(
    `[check-glossary] OK: ${result.stats.terms} domain terms, ${result.stats.dnt} DNT entries, glossary.md synced, 0 terminology violations.`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main();
}
