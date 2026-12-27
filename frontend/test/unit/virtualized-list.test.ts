import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { List } from '../../src/editor/ui/collections';

interface RowItem {
  id: string;
  label: string;
}

const items: RowItem[] = [
  { id: '1', label: 'row 1' },
  { id: '2', label: 'row 2' },
];

describe('虚拟滚动列表布局（Issue #10 回归）', () => {
  it('仅在启用 rowSize 或 estimatedRowSize 时附加 list-virtualized 类', () => {
    const plain = renderToStaticMarkup(
      createElement(List<RowItem>, {
        label: 'plain',
        items,
        textValue: (item) => item.label,
        children: (item) => createElement('span', null, item.label),
      }),
    );
    expect(plain).toContain('class="list"');
    expect(plain).not.toContain('list-virtualized');

    const fixed = renderToStaticMarkup(
      createElement(List<RowItem>, {
        label: 'fixed',
        items,
        textValue: (item) => item.label,
        rowSize: 50,
        children: (item) => createElement('span', null, item.label),
      }),
    );
    expect(fixed).toContain('list-virtualized');

    const estimated = renderToStaticMarkup(
      createElement(List<RowItem>, {
        label: 'estimated',
        items,
        textValue: (item) => item.label,
        estimatedRowSize: 50,
        children: (item) => createElement('span', null, item.label),
      }),
    );
    expect(estimated).toContain('list-virtualized');
  });

  it('collections.css 为虚拟列表解除 Flex 压缩、重复内边距与横向滚动条', () => {
    const css = readFileSync(fileURLToPath(new URL('../../src/editor/theme/layout/collections.css', import.meta.url)), 'utf8');
    const virtualizedRule = css.match(/\.list\.list-virtualized\s*\{([^}]*)\}/)?.[1];
    expect(virtualizedRule).toBeDefined();
    expect(virtualizedRule).toMatch(/display:\s*block\b/);
    expect(virtualizedRule).toMatch(/padding:\s*0\b/);
    expect(virtualizedRule).toMatch(/overflow-x:\s*hidden\b/);
    expect(virtualizedRule).toMatch(/overflow-y:\s*auto\b/);

    const canvasRule = css.match(/\.list\.list-virtualized\s*>\s*\[role=['"]presentation['"]\]\s*\{([^}]*)\}/)?.[1];
    expect(canvasRule).toBeDefined();
    expect(canvasRule).toMatch(/flex:\s*none\b/);
  });
});
