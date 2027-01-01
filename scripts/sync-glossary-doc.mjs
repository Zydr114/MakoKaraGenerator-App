#!/usr/bin/env node
/**
 * Deterministically generates docs/i18n/glossary.md from docs/i18n/glossary.json.
 *
 * Usage:
 *   node scripts/sync-glossary-doc.mjs          # Write docs/i18n/glossary.md
 *   node scripts/sync-glossary-doc.mjs --check  # Verify docs/i18n/glossary.md is up to date (exit 0/1)
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = resolve(import.meta.dirname, '..');
export const DEFAULT_GLOSSARY_JSON = resolve(ROOT, 'docs/i18n/glossary.json');
export const DEFAULT_GLOSSARY_MD = resolve(ROOT, 'docs/i18n/glossary.md');

function escapeCell(value) {
  return String(value ?? '')
    .replace(/\|/g, '\\|')
    .replace(/\r?\n/g, '<br />');
}

function formatCodeList(items) {
  if (!Array.isArray(items) || items.length === 0) return '—';
  return items.map((item) => `\`${escapeCell(item)}\``).join('、');
}

export function renderGlossaryMarkdown(glossary) {
  const terms = Array.isArray(glossary.terms) ? glossary.terms : [];
  const dntList = Array.isArray(glossary.dnt_list) ? glossary.dnt_list : [];
  const whitelist = Array.isArray(glossary.whitelist) ? glossary.whitelist : [];

  const forbiddenCount = terms.reduce(
    (sum, item) => sum + (Array.isArray(item.forbidden_zh) ? item.forbidden_zh.length : 0),
    0,
  );

  const lines = [];
  lines.push('<!-- AUTO-GENERATED FILE — DO NOT EDIT MANUALLY. -->');
  lines.push('<!-- Source of truth: docs/i18n/glossary.json -->');
  lines.push('<!-- Run `node scripts/sync-glossary-doc.mjs` to regenerate. -->');
  lines.push('');
  lines.push('# MakoKara Generator 多语言术语表与 DNT 规范');
  lines.push('');
  lines.push(`> 本文档由 \`docs/i18n/glossary.json\`（版本 \`${glossary.version ?? '1.0.0'}\`）自动生成，严禁手工编辑。`);
  lines.push(`> 当前收录 **${terms.length}** 条核心领域术语、**${dntList.length}** 条 DNT（Do-Not-Translate）保留原词、**${forbiddenCount}** 个中文禁用同义词规则与 **${whitelist.length}** 条显式白名单豁免。`);
  lines.push('');
  lines.push('## 1. 核心领域术语对照表');
  lines.push('');

  const categories = [];
  const byCategory = new Map();
  for (const term of terms) {
    if (!byCategory.has(term.category)) {
      byCategory.set(term.category, []);
      categories.push(term.category);
    }
    byCategory.get(term.category).push(term);
  }

  for (const category of categories) {
    const group = byCategory.get(category);
    lines.push(`### ${category}（${group.length} 条）`);
    lines.push('');
    lines.push('| ID | 中文基准词 | 标准英文（en-US） | 标准日文（ja-JP） | 中文禁用词 | DNT | 语境与行业依据 |');
    lines.push('| :--- | :--- | :--- | :--- | :--- | :---: | :--- |');
    for (const item of group) {
      const basis = [item.context, item.authority_basis ? `依据：${item.authority_basis}` : '']
        .filter(Boolean)
        .join('；');
      lines.push(
        `| \`${escapeCell(item.id)}\` | ${escapeCell(item.zh)} | ${escapeCell(item.en)} | ${escapeCell(item.ja)} | ${formatCodeList(item.forbidden_zh)} | ${item.dnt ? '是' : '否'} | ${escapeCell(basis)} |`,
      );
    }
    lines.push('');
  }

  lines.push('## 2. DNT（Do-Not-Translate 保留原词）清单');
  lines.push('');
  lines.push('以下专有名词、协议标识、文件扩展名与算法/编解码器名称在英文与日文界面中必须保留拉丁原文，不得音译、意译或改写大小写。CI 校验脚本（`pnpm run check:glossary`）将自动保护此清单。');
  lines.push('');

  const dntCategories = [];
  const dntByCategory = new Map();
  for (const entry of dntList) {
    if (!dntByCategory.has(entry.category)) {
      dntByCategory.set(entry.category, []);
      dntCategories.push(entry.category);
    }
    dntByCategory.get(entry.category).push(entry);
  }

  for (const category of dntCategories) {
    const group = dntByCategory.get(category);
    lines.push(`### ${category}（${group.length} 项）`);
    lines.push('');
    lines.push('| 保留原词 | 说明 |');
    lines.push('| :--- | :--- |');
    for (const entry of group) {
      lines.push(`| \`${escapeCell(entry.term)}\` | ${escapeCell(entry.notes)} |`);
    }
    lines.push('');
  }

  lines.push('## 3. 显式白名单豁免清单');
  lines.push('');
  if (whitelist.length === 0) {
    lines.push('当前无配置文件级白名单豁免。');
    lines.push('');
  } else {
    lines.push('| 文件 / Key | 豁免词 | 豁免原因 |');
    lines.push('| :--- | :--- | :--- |');
    for (const entry of whitelist) {
      const target = entry.key ? `\`${escapeCell(entry.file)}\` (\`${escapeCell(entry.key)}\`)` : `\`${escapeCell(entry.file)}\``;
      lines.push(`| ${target} | \`${escapeCell(entry.term)}\` | ${escapeCell(entry.reason)} |`);
    }
    lines.push('');
  }

  lines.push('## 4. 术语维护与白名单豁免流程');
  lines.push('');
  lines.push('### 4.1 新增或修订术语');
  lines.push('');
  lines.push('1. 编辑唯一真值源 `docs/i18n/glossary.json`：补充或更新 `id`、`category`、`zh`、`en`、`ja`、`forbidden_zh`、`dnt`、`context` 与 `authority_basis` 字段。');
  lines.push('2. 运行同步脚本重新生成只读查阅文档：');
  lines.push('   ```bash');
  lines.push('   node scripts/sync-glossary-doc.mjs');
  lines.push('   ```');
  lines.push('3. 运行全套术语与 DNT 校验确认零冲突、零漂移：');
  lines.push('   ```bash');
  lines.push('   pnpm run check:glossary');
  lines.push('   ```');
  lines.push('4. 在 PR 描述中注明变更的术语 ID、行业依据及受影响的前端文案或语言包键名，经评审后合入。');
  lines.push('');
  lines.push('### 4.2 申请白名单豁免');
  lines.push('');
  lines.push('若某条文案因合法多义词（例如“擦除动画模式”而非“卡拉 OK 扫字”）或历史迁移期需要临时豁免禁用词/DNT 检查，可选择以下两种显式方式之一：');
  lines.push('');
  lines.push('- **行内注释豁免（推荐用于单行多义词）**：在对应源码行尾或上一行添加 `// glossary-ignore: <词条>`（或 `/* glossary-ignore: <词条> */`），并简述原因。');
  lines.push('- **配置白名单豁免（适用于整文件或 JSON 资源 Key）**：在 `docs/i18n/glossary.json` 的 `whitelist` 数组中添加 `{ "file": "<相对路径>", "key": "<可选资源键>", "term": "<豁免词>", "reason": "<豁免理由>" }`，并运行 `node scripts/sync-glossary-doc.mjs` 同步本文档。');
  lines.push('');
  lines.push('### 4.3 CI 门禁校验命令');
  lines.push('');
  lines.push('```bash');
  lines.push('# 校验 docs/i18n/glossary.md 与 docs/i18n/glossary.json 是否同步');
  lines.push('node scripts/sync-glossary-doc.mjs --check');
  lines.push('');
  lines.push('# 运行完整术语库结构、文档同步、中文禁用词与 DNT 保留词校验');
  lines.push('pnpm run check:glossary');
  lines.push('```');
  lines.push('');

  return lines.join('\n');
}

export function syncGlossaryDoc({
  jsonPath = DEFAULT_GLOSSARY_JSON,
  mdPath = DEFAULT_GLOSSARY_MD,
  check = false,
} = {}) {
  const glossary = JSON.parse(readFileSync(jsonPath, 'utf8'));
  const expected = renderGlossaryMarkdown(glossary);

  if (check) {
    if (!existsSync(mdPath)) {
      return { ok: false, reason: `Missing generated glossary doc: ${mdPath}` };
    }
    const actual = readFileSync(mdPath, 'utf8').replace(/\r\n/g, '\n');
    if (actual !== expected) {
      return {
        ok: false,
        reason: `${mdPath} is out of sync with ${jsonPath}. Run 'node scripts/sync-glossary-doc.mjs' to update it.`,
      };
    }
    return { ok: true };
  }

  writeFileSync(mdPath, expected, 'utf8');
  return { ok: true, wrote: mdPath };
}

function main() {
  const args = process.argv.slice(2);
  let check = false;
  let jsonPath = DEFAULT_GLOSSARY_JSON;
  let mdPath = DEFAULT_GLOSSARY_MD;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--check') {
      check = true;
    } else if (arg === '--json' && args[i + 1]) {
      jsonPath = resolve(args[++i]);
    } else if (arg === '--md' && args[i + 1]) {
      mdPath = resolve(args[++i]);
    } else {
      console.error(`Unknown argument: ${arg}`);
      process.exitCode = 2;
      return;
    }
  }

  const result = syncGlossaryDoc({ jsonPath, mdPath, check });
  if (!result.ok) {
    console.error(`[sync-glossary-doc] ${result.reason}`);
    process.exitCode = 1;
    return;
  }

  if (check) {
    console.log('[sync-glossary-doc] OK: docs/i18n/glossary.md is in sync with docs/i18n/glossary.json.');
  } else {
    console.log(`[sync-glossary-doc] Generated ${result.wrote}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main();
}
