import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { FilterChip, Tag } from '../../src/editor/ui/indicators';

describe('Tag 原语', () => {
  it('支持语义色调、状态圆点、自定义色点、role 透传与填充图标', () => {
    const statusHtml = renderToStaticMarkup(
      <Tag tone="ok" dot role="status">
        运行中
      </Tag>,
    );
    expect(statusHtml).toContain('class="tag ok"');
    expect(statusHtml).toContain('role="status"');
    expect(statusHtml).toContain('class="tag-dot"');

    const pulseHtml = renderToStaticMarkup(
      <Tag tone="error" dot dotPulse role="status">
        录制中
      </Tag>,
    );
    expect(pulseHtml).toContain('class="tag error"');
    expect(pulseHtml).toContain('class="tag-dot is-pulse"');

    const customDotHtml = renderToStaticMarkup(
      <Tag dot="#ff4081" title="演唱者 A">
        主唱
      </Tag>,
    );
    expect(customDotHtml).toContain('class="tag-dot is-custom"');
    expect(customDotHtml).toContain('background:#ff4081');
    expect(customDotHtml).toContain('title="演唱者 A"');

    const iconHtml = renderToStaticMarkup(
      <Tag tone="ok" icon="check_circle" iconFilled>
        已安装
      </Tag>,
    );
    expect(iconHtml).toContain('class="tag ok"');
    expect(iconHtml).toContain('已安装');
  });
});

describe('FilterChip 原语', () => {
  it('渲染分面切换芯片并保留 aria-pressed、计数与自定义色点', () => {
    const html = renderToStaticMarkup(
      <FilterChip selected dotColor="#3b82f6" count={12} onPress={vi.fn()}>
        火花
      </FilterChip>,
    );
    expect(html).toContain('class="filter-chip"');
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain('filter-chip-dot');
    expect(html).toContain('background:#3b82f6');
    expect(html).toContain('<small class="filter-chip-count">12</small>');
    expect(html).toContain('火花');
  });

  it('渲染仅移除芯片时为单一按钮且附带关闭图标', () => {
    const html = renderToStaticMarkup(
      <FilterChip selected aria-label="移除条件：火花" onRemove={vi.fn()}>
        火花
      </FilterChip>,
    );
    expect(html).toContain('class="filter-chip is-selected is-removable"');
    expect(html).toContain('aria-label="移除条件：火花"');
    expect(html).toContain('filter-chip-remove');
  });

  it('同时传入 onPress 与 onRemove 时拆分为两个非嵌套按钮', () => {
    const html = renderToStaticMarkup(
      <FilterChip selected onPress={vi.fn()} onRemove={vi.fn()} aria-label="火花">
        火花
      </FilterChip>,
    );
    expect(html).toContain('class="filter-chip-group is-selected"');
    expect(html).toContain('class="filter-chip-main"');
    expect(html).toContain('class="filter-chip-close"');
    expect(html).toContain('aria-label="移除 火花"');
  });
});
