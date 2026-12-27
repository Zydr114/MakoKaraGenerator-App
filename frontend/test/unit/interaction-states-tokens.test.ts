// @vitest-environment happy-dom
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const EDITOR_ROOT = join(process.cwd(), 'src', 'editor');

function collectCssFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...collectCssFiles(full));
    else if (entry.name.endsWith('.css')) out.push(full);
  }
  return out.sort();
}

describe('editor interaction state & focus ring design tokens', () => {
  const cssFiles = collectCssFiles(EDITOR_ROOT);

  it('defines all required interaction tokens in theme/skins/md3/tokens.css', () => {
    const tokens = readFileSync(join(EDITOR_ROOT, 'theme', 'skins', 'md3', 'tokens.css'), 'utf8');
    expect(tokens).toMatch(/--hover\s*:/);
    expect(tokens).toMatch(/--press\s*:/);
    expect(tokens).toMatch(/--focus-ring\s*:/);
    expect(tokens).toMatch(/--focus-ring-inset\s*:\s*inset 0 0 0 2px var\(--accent\)/);
    expect(tokens).toMatch(/--disabled-opacity\s*:\s*0\.38/);
    expect(tokens).toMatch(/--dur-fast\s*:\s*80ms/);
    expect(tokens).toMatch(/--dur-base\s*:\s*120ms/);
    expect(tokens).toMatch(/--dur-slow\s*:\s*180ms/);

    const stageZoneMatch = /\.stage-zone\s*\{([^}]*)\}/.exec(readFileSync(join(EDITOR_ROOT, 'theme', 'components', 'tokens.css'), 'utf8'));
    expect(stageZoneMatch).not.toBeNull();
    expect(stageZoneMatch![1]).toMatch(/--focus-ring\s*:/);
    expect(stageZoneMatch![1]).toMatch(/--focus-ring-inset\s*:/);
  });

  it.each(['preset', 'custom'])('keeps the %s swatch selection visible alongside keyboard focus', (kind) => {
    const style = document.createElement('style');
    style.textContent = readFileSync(join(EDITOR_ROOT, 'theme', 'components', 'shell.css'), 'utf8');
    const swatch = document.createElement('button');
    swatch.className = kind === 'preset' ? 'sw' : 'sw custom on color-picker-trigger';
    if (kind === 'preset') swatch.setAttribute('data-selected', '');
    swatch.style.setProperty('--primary', 'red');
    swatch.style.setProperty('--focus-ring', '0 0 0 4px blue');
    document.head.append(style);
    document.body.append(swatch);
    try {
      const selection = getComputedStyle(swatch).boxShadow;
      expect(selection).toContain('inset');
      swatch.setAttribute('data-focus-visible', '');
      const focused = getComputedStyle(swatch).boxShadow;
      expect(focused).toContain(selection);
      expect(focused).toContain('0 0 0 4px blue');
      swatch.removeAttribute('data-focus-visible');
      expect(getComputedStyle(swatch).boxShadow).toBe(selection);
    } finally {
      swatch.remove();
      style.remove();
    }
  });

  it('contains zero invalid outline declarations referencing --focus-ring', () => {
    const violations: string[] = [];
    for (const file of cssFiles) {
      const text = readFileSync(file, 'utf8');
      if (/outline\s*:[^;]*var\(--focus-ring\)/.test(text)) {
        violations.push(relative(EDITOR_ROOT, file));
      }
    }
    expect(violations).toEqual([]);
  });

  it('contains zero background shorthand misuses for --hover or --press', () => {
    const violations: string[] = [];
    for (const file of cssFiles) {
      const text = readFileSync(file, 'utf8');
      if (/background\s*:\s*var\(--(?:hover|press)\)/.test(text)) {
        violations.push(relative(EDITOR_ROOT, file));
      }
    }
    expect(violations).toEqual([]);
  });

  it('does not mix React Aria data-* state attributes and native pseudo-classes in the same rule', () => {
    const ariaRe = /\[data-(?:hovered|pressed|focus-visible|disabled)\]/;
    const nativeRe = /:(?:hover|active|focus-visible|disabled)\b/;
    const violations: string[] = [];
    for (const file of cssFiles) {
      const text = readFileSync(file, 'utf8');
      for (const match of text.matchAll(/([^{}]+)\{/g)) {
        const selector = match[1]!.trim();
        if (ariaRe.test(selector) && nativeRe.test(selector)) {
          violations.push(`${relative(EDITOR_ROOT, file)}: ${selector}`);
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it('uses --disabled-opacity instead of hardcoded opacity values on disabled rules', () => {
    const violations: string[] = [];
    for (const file of cssFiles) {
      const text = readFileSync(file, 'utf8');
      for (const match of text.matchAll(/([^{}]*(?::disabled|\[data-disabled\])[^{}]*)\{([^}]*)\}/g)) {
        const selector = match[1]!.trim();
        const body = match[2]!;
        if (/opacity\s*:\s*\.?\d/.test(body)) {
          violations.push(`${relative(EDITOR_ROOT, file)}: ${selector}`);
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it('uses motion duration tokens instead of hardcoded transition durations', () => {
    const violations: string[] = [];
    for (const file of cssFiles) {
      const text = readFileSync(file, 'utf8');
      for (const line of text.split('\n')) {
        if (/transition(?:-[a-z-]+)?\s*:.*\b\d+(?:\.\d+)?m?s\b/.test(line)) {
          violations.push(`${relative(EDITOR_ROOT, file)}: ${line.trim()}`);
        }
      }
    }
    expect(violations).toEqual([]);
  });
});
