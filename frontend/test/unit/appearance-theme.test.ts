// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('外观检查器的折叠标记', () => {
  it('展开分组只旋转箭头，尺寸不受覆写圆点样式影响', () => {
    const style = document.createElement('style');
    const root = document.createElement('div');
    style.textContent = ['layout', 'components'].map(folder =>
      readFileSync(join(process.cwd(), 'src/editor/theme', folder, 'appearance.css'), 'utf8'),
    ).join('\n');
    root.className = 'appearance-insp';
    root.innerHTML = '<div class="basic-group"><button class="basic-heading"><i class="chev"></i><i class="override-dot"></i></button></div>';
    document.head.append(style);
    document.body.append(root);
    try {
      const arrow = root.querySelector('.chev')!;
      const size = getComputedStyle(arrow).width;
      expect(size).toBe('18px');
      root.querySelector('.basic-group')!.classList.add('open');
      expect(getComputedStyle(arrow).width).toBe(size);
      expect(getComputedStyle(arrow).transform).toBe('rotate(90deg)');
      expect(getComputedStyle(root.querySelector('.override-dot')!).width).toBe('6px');
    } finally {
      root.remove();
      style.remove();
    }
  });
});
