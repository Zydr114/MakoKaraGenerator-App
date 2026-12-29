// @vitest-environment happy-dom
import { act, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { clearRecentColors, recentColors } from '../../src/editor/model/color-palette';
import { ColorField } from '../../src/editor/ui/fields';

it('restores authoritative HEX after a failed write and accepts the same input again', async () => {
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const save = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(true);
  clearRecentColors();
  const input = () => host.querySelector('input')!;
  const submit = async (value: string) => {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input(), value);
      input().dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      input().dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    });
  };
  try {
    await act(async () => root.render(<StrictMode>
      <ColorField label="底色" value={{ red: 0, green: 0, blue: 255, alpha: 255 }} onCommit={save} />
    </StrictMode>));
    await submit('0000FFFF');
    expect(save).not.toHaveBeenCalled();
    expect(input().value).toBe('#0000ff');
    await submit('00ff0080');
    expect(save).toHaveBeenCalledTimes(1);
    expect(recentColors()).toEqual([]);
    expect(input().value).toBe('#0000ff');
    expect(host.textContent).toContain('重试');
    await submit('00ff0080');
    expect(save).toHaveBeenCalledTimes(2);
    expect(recentColors()).toEqual(['#00ff0080']);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    clearRecentColors();
  }
});
