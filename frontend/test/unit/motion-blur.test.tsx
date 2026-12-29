// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { motionBlurText } from '../../src/editor/model/motion-blur';
import type { EditorSession, EditorState } from '../../src/editor/session/editor-session';
import { ProjectMotionBlur } from '../../src/editor/settings/MotionBlurFields';
import { revision, type MotionBlurSettings } from '../../src/protocol';

const settings: MotionBlurSettings = { enabled: true, shutterAngle: 135.5, sampleCount: 8, samplePattern: 'Uniform' };
const command = vi.fn();
let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  command.mockReset().mockResolvedValue({ changed: true, canUndo: true, projectRevision: revision('6') });
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

async function render(motionBlur: MotionBlurSettings = settings, { readOnly = false, supported = true, busy = false } = {}) {
  const state = {
    settings: { motionBlur }, summary: { projectRevision: revision('5'), isReadOnly: readOnly }, pendingCommands: busy ? 1 : 0,
  } as EditorState;
  const session = {
    state, command, supportsCommand: (key: string) => supported && key === 'composition.setMotionBlur',
  } as unknown as EditorSession;
  await act(async () => root.render(<ProjectMotionBlur session={session} state={state} />));
  return host.querySelector<HTMLButtonElement>('.switch-btn')!;
}

async function selectQuality(label: string) {
  await act(async () => [...host.querySelectorAll<HTMLButtonElement>('.seg-btn')].find(button => button.textContent === label)!.click());
}

async function edit(index: number, value: string) {
  const field = host.querySelectorAll<HTMLInputElement>('.g2 input')[index]!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => { field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
}

describe('工程运动模糊', () => {
  it('开关只改变启用状态，一次提交完整设置并锁定修订，跟随撤销的读模型', async () => {
    const off = { ...settings, enabled: false };
    const toggle = await render(off);
    expect(host.querySelector('.g2')).toBeNull();
    await act(async () => toggle.click());
    expect(command).toHaveBeenCalledExactlyOnceWith({ type: 'composition.setMotionBlur', motionBlur: settings }, { guard: expect.any(Function) });
    const guard = command.mock.calls[0]![1].guard;
    expect(guard('5')).toBe(true);
    expect(guard('6')).toBe(false);
    await render();
    expect([...host.querySelectorAll<HTMLInputElement>('.g2 input')].map(f => f.value)).toEqual(['135.5', '8']);
    await render(off);
    expect(host.querySelector('.g2')).toBeNull();
    expect(command).toHaveBeenCalledOnce();
  });

  it('预设只改采样，自定义校验采样整数和角度边界', async () => {
    await render();
    await selectQuality('高');
    expect(command.mock.calls[0]![0].motionBlur).toEqual({ ...settings, sampleCount: 16 });
    await render({ ...settings, sampleCount: 16 });
    await selectQuality('自定义');
    await edit(1, '1.25');
    await edit(1, '17');
    await edit(0, '361');
    expect(command).toHaveBeenCalledOnce();
    await edit(1, '3');
    expect(command.mock.calls[1]![0].motionBlur).toEqual({ ...settings, sampleCount: 3 });
    await render({ ...settings, sampleCount: 3 });
    await edit(0, '0');
    expect(command.mock.calls[2]![0].motionBlur).toEqual({ ...settings, sampleCount: 3, shutterAngle: 0 });
    await render({ ...settings, sampleCount: 3, shutterAngle: 0 });
    expect(host.textContent).toContain('当前无模糊');
  });

  it('拒绝后恢复工程值，允许重试相同角度', async () => {
    await render();
    command.mockResolvedValueOnce(undefined);
    await edit(0, '90');
    expect(host.querySelector<HTMLInputElement>('.g2 input')!.value).toBe('135.5');
    await edit(0, '90');
    expect(command).toHaveBeenCalledTimes(2);
  });

  it('只读、缺少命令或写入中不可更改', async () => {
    for (const options of [{ readOnly: true }, { supported: false }, { busy: true }]) {
      const toggle = await render(settings, options);
      expect(toggle.hasAttribute('data-disabled')).toBe(true);
      expect([...host.querySelectorAll<HTMLInputElement>('.g2 input')].every(field => field.disabled)).toBe(true);
      await act(async () => toggle.click());
      await selectQuality('低');
      expect(command).not.toHaveBeenCalled();
    }
  });

  it('区分未记录、关闭与打开后不产生模糊的两种情况', () => {
    expect(motionBlurText(undefined)).toBe('未记录');
    expect(motionBlurText({ ...settings, enabled: false })).toBe('关闭');
    expect(motionBlurText(settings)).toBe('135.5° · 8 次采样');
    expect(motionBlurText({ ...settings, shutterAngle: 0 })).toContain('无模糊');
    expect(motionBlurText({ ...settings, sampleCount: 1 })).toContain('无模糊');
  });
});
