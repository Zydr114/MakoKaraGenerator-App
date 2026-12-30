import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  DEFAULT_GLOSSARY_JSON,
  DEFAULT_GLOSSARY_MD,
  syncGlossaryDoc,
} from './sync-glossary-doc.mjs';
import {
  runGlossaryChecks,
  scanLocaleFiles,
  scanSourceFiles,
  validateGlossarySchema,
} from './check-glossary.mjs';

const ROOT = resolve(import.meta.dirname, '..');

function withTempDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'mako-glossary-test-'));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('i18n glossary single source of truth & CI gate', () => {
  it('docs/i18n/glossary.json has 76 core terms, complete DNT list, and synced glossary.md', () => {
    const glossary = JSON.parse(readFileSync(DEFAULT_GLOSSARY_JSON, 'utf8'));
    assert.equal(glossary.terms.length, 76);
    assert.ok(glossary.dnt_list.length >= 80);
    assert.deepEqual(validateGlossarySchema(glossary), []);

    const syncResult = syncGlossaryDoc({
      jsonPath: DEFAULT_GLOSSARY_JSON,
      mdPath: DEFAULT_GLOSSARY_MD,
      check: true,
    });
    assert.equal(syncResult.ok, true);

    const checkResult = runGlossaryChecks();
    assert.equal(checkResult.ok, true, checkResult.errors.join('\n'));
  });

  it('detects drifted docs/i18n/glossary.md in --check mode', () => {
    withTempDir((dir) => {
      const mdPath = join(dir, 'glossary.md');
      writeFileSync(mdPath, '# stale doc\n', 'utf8');
      const result = syncGlossaryDoc({
        jsonPath: DEFAULT_GLOSSARY_JSON,
        mdPath,
        check: true,
      });
      assert.equal(result.ok, false);
      assert.match(result.reason, /out of sync/i);
    });
  });

  it('rejects duplicate IDs, missing required fields, and conflicting forbidden_zh', () => {
    const invalid = {
      version: '1.0.0',
      terms: [
        {
          id: 'dup',
          category: '外观与渲染',
          zh: '扫字',
          en: 'Wipe',
          ja: 'ワイプ',
          forbidden_zh: ['擦除'],
          dnt: false,
          context: 'ctx',
          authority_basis: 'basis',
        },
        {
          id: 'dup',
          category: '外观与渲染',
          zh: '擦除',
          en: 'Erase',
          ja: '消去',
          forbidden_zh: ['扫字'],
          dnt: 'not-a-bool',
          context: '',
          authority_basis: 'basis',
        },
      ],
      dnt_list: [],
    };
    const errors = validateGlossarySchema(invalid);
    assert.ok(errors.some((e) => e.includes('Duplicate term id')));
    assert.ok(errors.some((e) => e.includes('boolean field "dnt"')));
    assert.ok(errors.some((e) => e.includes('Conflicting forbidden_zh')));
    assert.ok(errors.some((e) => e.includes('dnt_list')));
  });

  it('catches forbidden Chinese synonyms in TSX UI strings while ignoring comments and respecting whitelists', () => {
    const glossary = JSON.parse(readFileSync(DEFAULT_GLOSSARY_JSON, 'utf8'));
    withTempDir((dir) => {
      const srcDir = join(dir, 'src');
      mkdirSync(srcDir, { recursive: true });
      writeFileSync(
        join(srcDir, 'BadPanel.tsx'),
        [
          '// 注释中的 擦除 与 动态模糊 不应报错',
          'export function BadPanel() {',
          '  console.debug("歌词元素 debug log");',
          '  const a = "拆分歌词元素";',
          '  const b = "启用动态模糊";',
          '  const c = "未到（待唱状态）";',
          '  const allowed = "擦除画布缓存"; // glossary-ignore: 擦除',
          '  return <div>擦除</div>;',
          '}',
        ].join('\n'),
        'utf8',
      );

      const errors = scanSourceFiles({ srcDir, rootDir: dir, glossary });
      assert.equal(errors.length, 4, errors.join('\n'));
      assert.ok(errors.some((e) => e.includes('歌词元素')));
      assert.ok(errors.some((e) => e.includes('动态模糊')));
      assert.ok(errors.some((e) => e.includes('未到（待唱状态）')));
      assert.ok(errors.some((e) => e.includes('擦除')));
      assert.ok(!errors.some((e) => e.includes('擦除画布缓存')));
    });
  });

  it('catches forbidden_zh in zh-CN.json and DNT mistranslations in en-US.json / ja-JP.json', () => {
    const glossary = JSON.parse(readFileSync(DEFAULT_GLOSSARY_JSON, 'utf8'));
    withTempDir((dir) => {
      const localesDir = join(dir, 'locales');
      mkdirSync(localesDir, { recursive: true });

      writeFileSync(
        join(localesDir, 'zh-CN.json'),
        JSON.stringify({
          style: {
            wipe: '使用擦除效果',
            oklch: '使用 OKLCH 色空间与 MKFX 效果包',
            vulkan: '启用 Vulkan 硬件渲染',
          },
        }),
        'utf8',
      );
      writeFileSync(
        join(localesDir, 'en-US.json'),
        JSON.stringify({
          style: {
            wipe: 'Use Karaoke Wipe',
            oklch: 'Use perceptual color space with MakoFX package',
            vulkan: 'Enable Vulkan hardware rendering',
          },
        }),
        'utf8',
      );
      writeFileSync(
        join(localesDir, 'ja-JP.json'),
        JSON.stringify({
          style: {
            wipe: 'ワイプを使用',
            oklch: 'OKLCH 色空間と MKFX パッケージを使用',
            vulkan: 'バルカンハードウェアレンダリングを有効化',
          },
        }),
        'utf8',
      );

      const errors = scanLocaleFiles({ localesDir, rootDir: dir, glossary });
      assert.ok(errors.some((e) => e.includes('zh-CN.json') && e.includes('擦除')), errors.join('\n'));
      assert.ok(errors.some((e) => e.includes('en-US.json') && e.includes('OKLCH')), errors.join('\n'));
      assert.ok(errors.some((e) => e.includes('en-US.json') && e.includes('MKFX')), errors.join('\n'));
      assert.ok(errors.some((e) => e.includes('ja-JP.json') && e.includes('Vulkan')), errors.join('\n'));
      assert.equal(errors.length, 4, errors.join('\n'));
    });
  });

  it('passes clean en-US and ja-JP locales that preserve all DNT terms', () => {
    const glossary = JSON.parse(readFileSync(DEFAULT_GLOSSARY_JSON, 'utf8'));
    withTempDir((dir) => {
      const localesDir = join(dir, 'locales');
      mkdirSync(localesDir, { recursive: true });

      writeFileSync(
        join(localesDir, 'zh-CN.json'),
        JSON.stringify({
          export: {
            alpha: '透明通道（VP9 Alpha / ProRes 4444）与 MDX-Net 分离',
          },
        }),
        'utf8',
      );
      writeFileSync(
        join(localesDir, 'en-US.json'),
        JSON.stringify({
          export: {
            alpha: 'Alpha Channel (VP9 Alpha / ProRes 4444) & MDX-Net Separation',
          },
        }),
        'utf8',
      );
      writeFileSync(
        join(localesDir, 'ja-JP.json'),
        JSON.stringify({
          export: {
            alpha: 'アルファチャンネル（VP9 Alpha / ProRes 4444）と MDX-Net 分離',
          },
        }),
        'utf8',
      );

      const errors = scanLocaleFiles({ localesDir, rootDir: dir, glossary });
      assert.deepEqual(errors, []);
    });
  });
});
