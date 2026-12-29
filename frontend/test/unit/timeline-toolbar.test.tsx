// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TimelineToolbar } from '../../src/editor/timeline/TimelineToolbar';
import { DEFAULT_TIMELINE_PREFERENCES } from '../../src/editor/timeline/timeline-preferences';
import { MenuItem, MenuSection } from '../../src/editor/ui/Menu';

let root: Root;
let host: HTMLDivElement;
const get = (selector: string) => document.querySelector<HTMLElement>(selector)!;
const click = (selector: string) => act(async () => get(selector).click());

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

async function render() {
  const update = vi.fn(), toggle = vi.fn();
  await act(async () => root.render(
    <TimelineToolbar prefs={DEFAULT_TIMELINE_PREFERENCES} onUpdatePrefs={update}
      hasFrameRate={false} hasAudio spanText="8s" onZoomIn={vi.fn()} onZoomOut={vi.fn()} onFitAll={vi.fn()}
      contentLayers={
        <MenuSection title="内容轨" selectionMode="multiple" selectedKeys={['lyrics']} onSelectionChange={toggle}>
          <MenuItem id="lyrics" disabled>主歌词</MenuItem>
          <MenuItem id="text">文本块</MenuItem>
        </MenuSection>
      } />
  ));
  return { update, toggle };
}

it('图层菜单先列内容轨，显隐操作与声学图层互不影响', async () => {
  const { update, toggle } = await render();
  await click('.timeline-layers-btn');
  expect([...document.querySelectorAll('.menu-head')].map(el => el.textContent))
    .toEqual(['内容轨', '声学辅助层', '频谱色带', '频谱动态范围']);
  expect(get('[data-key="lyrics"]').getAttribute('aria-disabled')).toBe('true');
  await click('[data-key="text"]');
  expect(toggle).toHaveBeenCalledOnce();
  expect(update).not.toHaveBeenCalled();
});

it.each([
  ['spectrogram', { viewMode: 'spectrogram' }],
  ['onset', { snapMode: 'onset' }],
  ['fixed', { fixedPlayhead: true }],
] as const)('窄栏更多菜单保留不可用状态并更新 %s', async (key, patch) => {
  const { update } = await render();
  await click('.timeline-more');
  expect(get('[data-key="frame"]').getAttribute('aria-disabled')).toBe('true');
  expect(get('[data-key="off"]').getAttribute('aria-checked')).toBe('true');
  await click(`[data-key="${key}"]`);
  expect(update).toHaveBeenCalledExactlyOnceWith(patch);
});
