// @vitest-environment happy-dom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LeverSelector } from '../../src/editor/ui/LeverSelector';

const options = [{ id: 'text', label: '文字' }, { id: 'fill', label: '填充' }, { id: 'glow', label: '辉光' }];
const select = vi.fn();
let container: HTMLDivElement;
let root: Root;

function Group({ label }: { label: string }) {
  const [value, setValue] = useState('text');
  return <LeverSelector label={label} options={options} value={value} onChange={next => {
    select(next);
    setValue(next);
  }} />;
}

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
  await act(async () => root.render(<><Group label="参数选择" /><Group label="其他选择" /></>));
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  select.mockClear();
});

describe('联锁拨杆', () => {
  it('用同名单选框互锁，点击标签切换后不影响另一组', async () => {
    const groups = container.querySelectorAll('[role="radiogroup"]');
    const first = groups[0]!;
    expect(document.getElementById(first.getAttribute('aria-labelledby')!)?.textContent).toBe('参数选择');
    const radios = [...first.querySelectorAll<HTMLInputElement>('input[type=radio]')];
    expect(radios.map(r => r.value)).toEqual(['text', 'fill', 'glow']);
    expect(new Set(radios.map(r => r.name)).size).toBe(1);
    const other = groups[1]!.querySelector<HTMLInputElement>('input')!;
    expect(other.name).not.toBe(radios[0]!.name);
    expect(radios.map(r => r.checked)).toEqual([true, false, false]);
    await act(async () => first.querySelectorAll('label')[2]!.click());
    await act(async () => radios[2]!.click());
    expect(radios.map(r => r.checked)).toEqual([false, false, true]);
    expect(other.checked).toBe(true);
    expect(select.mock.calls).toEqual([['glow']]);
  });

  it('方向键和空格保留原生单选行为，不触发工作区快捷键，保存仍可冒泡', () => {
    const received: string[] = [];
    const listener = (event: KeyboardEvent) => { received.push(event.key); };
    window.addEventListener('keydown', listener);
    try {
      const input = container.querySelector('input')!;
      for (const key of ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', ' ', 's']) {
        const event = new KeyboardEvent('keydown', { key, ctrlKey: key === 's', bubbles: true, cancelable: true });
        input.dispatchEvent(event);
        expect(event.defaultPrevented).toBe(false);
      }
      expect(received).toEqual(['s']);
    } finally {
      window.removeEventListener('keydown', listener);
    }
  });
});
