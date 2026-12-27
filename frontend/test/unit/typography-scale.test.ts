import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const FRONTEND_ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const EDITOR_DIR = join(FRONTEND_ROOT, 'src/editor');

function collectCssFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...collectCssFiles(full));
    else if (entry.isFile() && entry.name.endsWith('.css')) out.push(full);
  }
  return out.sort();
}

describe('6 档语义排版阶梯与字重令牌约束', () => {
  it('tokens.css 定义完整 6 档字号、3 档字重与 3 档行高令牌，且不含 12.5px 冗余旧档', () => {
    const tokens = readFileSync(join(EDITOR_DIR, 'theme/skins/md3/tokens.css'), 'utf8');
    expect(tokens).toMatch(/--fs-xs:\s*11px;/);
    expect(tokens).toMatch(/--fs-sm:\s*12px;/);
    expect(tokens).toMatch(/--fs:\s*13px;/);
    expect(tokens).toMatch(/--fs-lg:\s*14px;/);
    expect(tokens).toMatch(/--fs-title:\s*16px;/);
    expect(tokens).toMatch(/--fs-dialog:\s*20px;/);

    expect(tokens).toMatch(/--fw-regular:\s*400;/);
    expect(tokens).toMatch(/--fw-medium:\s*500;/);
    expect(tokens).toMatch(/--fw-semibold:\s*600;/);

    expect(tokens).toMatch(/--lh-tight:\s*1\.25;/);
    expect(tokens).toMatch(/--lh-normal:\s*1\.45;/);
    expect(tokens).toMatch(/--lh-relaxed:\s*1\.55;/);
    expect(tokens).not.toContain('12.5px');
  });

  it('全编辑器 CSS 不含未定义 --fs 变量、碎片字号、非标准字重，且字号令牌覆盖率 >= 95%', () => {
    const tokens = readFileSync(join(EDITOR_DIR, 'theme/skins/md3/tokens.css'), 'utf8');
    const definedFs = new Set(
      [...tokens.matchAll(/(--fs(?:-[a-z]+)?)\s*:/g)].map((m) => m[1]!),
    );

    const files = collectCssFiles(EDITOR_DIR);
    let totalFs = 0;
    let tokenizedFs = 0;
    const undefinedRefs: string[] = [];
    const forbiddenSizes: string[] = [];
    const forbiddenWeights: string[] = [];

    for (const file of files) {
      const rel = relative(EDITOR_DIR, file);
      if (rel === 'theme/fonts.css' || rel === 'theme/skins/md3/tokens.css') continue;

      const css = readFileSync(file, 'utf8');
      for (const m of css.matchAll(/var\((--fs(?:-[a-z0-9-]+)?)\)/g)) {
        if (!definedFs.has(m[1]!)) undefinedRefs.push(`${rel}: var(${m[1]})`);
      }

      for (const m of css.matchAll(/font-size\s*:\s*([^;]+)/g)) {
        const val = m[1]!.trim();
        totalFs++;
        if (val.includes('var(--fs') || val.includes('var(--stage-')) {
          tokenizedFs++;
        }
        if (/\b(?:9\.5|10|11\.5|12\.5)px\b/.test(val)) {
          forbiddenSizes.push(`${rel}: font-size: ${val}`);
        }
      }

      for (const m of css.matchAll(/(?<![-\w])font\s*:\s*([^;]+)/g)) {
        const val = m[1]!.trim();
        if (val === 'inherit') continue;
        totalFs++;
        if (val.includes('var(--fs')) {
          tokenizedFs++;
        }
        if (/\b(?:9\.5|10|11\.5|12\.5)px\b/.test(val)) {
          forbiddenSizes.push(`${rel}: font: ${val}`);
        }
      }

      for (const m of css.matchAll(/font-weight\s*:\s*([^;]+)/g)) {
        const val = m[1]!.trim();
        if (/^(?:550|650)$/.test(val)) {
          forbiddenWeights.push(`${rel}: font-weight: ${val}`);
        }
      }
    }

    expect(undefinedRefs).toEqual([]);
    expect(forbiddenSizes).toEqual([]);
    expect(forbiddenWeights).toEqual([]);
    expect(totalFs).toBeGreaterThan(300);
    expect(tokenizedFs / totalFs).toBeGreaterThanOrEqual(0.95);
  });

  it('表单顶置标签与分组标题 h4 保持清晰视觉区分', () => {
    const controls = readFileSync(join(EDITOR_DIR, 'theme/components/controls.css'), 'utf8');
    const panel = readFileSync(join(EDITOR_DIR, 'theme/components/panels.css'), 'utf8');

    const tfLbl = controls.match(/\.tf\s*>\s*\.lbl\s*\{([^}]+)\}/)?.[1] ?? '';
    const radioLbl = controls.match(/\.radio-group\s*>\s*\.lbl\s*\{([^}]+)\}/)?.[1] ?? '';
    const grpH4 = panel.match(/\.grp\s*>\s*h4\s*\{([^}]+)\}/)?.[1] ?? '';

    expect(tfLbl).toContain('color: var(--on-surface-variant)');
    expect(tfLbl).not.toContain('color: var(--primary)');
    expect(radioLbl).toContain('color: var(--on-surface-variant)');
    expect(radioLbl).not.toContain('color: var(--primary)');
    expect(grpH4).toContain('color: var(--primary)');
    expect(grpH4).toContain('font-weight: var(--fw-semibold)');
  });
});
