// @vitest-environment happy-dom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PerformersPopover, PerformerStrip } from '../../src/editor/lyrics/PerformersPopover';
import type { EditorLine } from '../../src/editor/model/lyrics';
import type { PerformerScope } from '../../src/editor/model/performers';
import type { EditorSession, EditorState } from '../../src/editor/session/editor-session';
import { revision, type PerformerDto, type ProjectCommandResponse } from '../../src/protocol';

const performers: PerformerDto[] = [
  { id: 'p1', name: '主唱', color: { red: 255, green: 102, blue: 170, alpha: 255 } },
  { id: 'p2', name: '和声', color: { red: 76, green: 141, blue: 255, alpha: 255 } },
  { id: 'p3', name: '伴唱', color: { red: 61, green: 220, blue: 151, alpha: 255 } },
];
const lines: EditorLine[] = [
  { id: 'l1', branchId: 'main', text: '朝の', ruby: [], tokens: [
    { id: 't1', lineId: 'l1', text: '朝' },
    { id: 't2', lineId: 'l1', text: 'の' },
  ] },
  { id: 'l2', branchId: 'main', text: '空', ruby: [], tokens: [{ id: 't3', lineId: 'l2', text: '空' }] },
];
const lineTarget = { kind: 'line', branchId: 'main', lineId: 'l1' } as const;
const lineScope: PerformerScope = { value: 'line', label: '当前行', targets: [lineTarget] };
const lineSelectionScope: PerformerScope = {
  value: 'lines', label: '已选 2 行', targets: [lineTarget, { kind: 'line', branchId: 'main', lineId: 'l2' }],
};
const tokenScope: PerformerScope = {
  value: 'tokens', label: '已选 2 词元', targets: [
    { kind: 'token', branchId: 'main', lineId: 'l1', tokenId: 't1' },
    { kind: 'token', branchId: 'main', lineId: 'l1', tokenId: 't2' },
  ],
};
const branchScope: PerformerScope = { value: 'branch', label: '整个来源', targets: [{ kind: 'branch', branchId: 'main' }] };

const receipt: ProjectCommandResponse = {
  projectSessionId: 's1', previousRevision: revision('0'), projectRevision: revision('1'),
  changed: true, isDirty: true, canUndo: true, canRedo: false, protocolVersion: '1',
  changeSet: { areas: [], branchIds: [], lineIds: [], tokenIds: [], requiresFullRefresh: false },
};

let mounted: { root: Root; container: HTMLDivElement } | undefined;
afterEach(async () => {
  if (mounted) {
    const { root, container } = mounted;
    await act(async () => { root.unmount(); });
    container.remove();
    mounted = undefined;
  }
  vi.unstubAllGlobals();
});

function button(root: ParentNode, name: string): HTMLButtonElement {
  const match = [...root.querySelectorAll('button')].find(item =>
    (item.getAttribute('aria-label') ?? item.textContent?.trim()) === name);
  expect(match, name).toBeDefined();
  return match!;
}

function checkbox(dialog: HTMLElement, name: string): HTMLInputElement {
  const match = [...dialog.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].find(item =>
    [...(item.labels ?? [])].some(label => label.textContent?.trim() === name));
  expect(match, name).toBeDefined();
  return match!;
}

async function click(element: HTMLElement) {
  await act(async () => { element.click(); });
}

async function openRosterManager(dialog: HTMLElement) {
  const summary = dialog.querySelector<HTMLElement>('.performer-manager > summary');
  expect(summary).not.toBeNull();
  await click(summary!);
}

async function openPopover({ roster = performers, scopes = [lineScope], lyrics = lines, strip = false }: {
  strip?: boolean;
  roster?: readonly PerformerDto[];
  scopes?: readonly PerformerScope[];
  lyrics?: EditorLine[];
} = {}) {
  const state: EditorState = {
    summary: {
      projectSessionId: 's1', hostInstanceId: 'host', projectRevision: revision('0'), name: '分色测试',
      audioAssetId: 'audio', lyricsLineCount: lyrics.length, performerCount: roster.length, isDirty: false,
      canUndo: false, canRedo: false, protocolVersion: '1', hasPath: false, isReadOnly: false,
    },
    readModel: 'editable', branchId: 'main', primaryBranchId: 'main', performers: roster,
    branches: [{ id: 'main', name: '主歌词', role: 'primary', timingMode: 'independent', lineCount: lyrics.length }],
    lines: lyrics, linesByBranch: { main: lyrics }, syncing: false, pendingCommands: 0,
  };
  const command = vi.fn<EditorSession['command']>().mockResolvedValue(receipt);
  const session = {
    command,
    supports: (feature: string) => feature === 'project-sessions.performers.read',
    supportsCommand: () => true,
  } satisfies Pick<EditorSession, 'command' | 'supports' | 'supportsCommand'>;

  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  mounted = { root, container };
  await act(async () => {
    root.render(strip ? <PerformerStrip state={state} session={session as unknown as EditorSession}
      scopes={scopes} onUndo={vi.fn()} /> : <PerformersPopover state={state} session={session as unknown as EditorSession} scopes={scopes}
      entry={null} closeEntry={vi.fn()} onUndo={vi.fn()} />);
  });
  if (strip) return { dialog: container, state, command };
  await click(button(container, `演唱者 ${roster.length}`));
  const dialog = document.querySelector<HTMLElement>('.performer-dialog[role="dialog"]');
  expect(dialog).not.toBeNull();
  return { dialog: dialog!, command, state };
}

describe('歌词页演唱者弹窗', () => {
  it('同一面板可新增演唱者，并将新建项自动选入当前分配', async () => {
    const { dialog, command, state } = await openPopover({ roster: [] });
    expect(dialog.querySelector<HTMLDetailsElement>('.performer-manager')?.open).toBe(true);
    command.mockImplementation(async input => {
      if (input.type === 'performers.add') state.performers = [...state.performers, { id: input.id!, name: input.name, color: input.color }];
      return receipt;
    });
    expect(dialog.textContent).toContain('暂无演唱者');
    expect(button(dialog, '添加').disabled).toBe(true);
    const input = dialog.querySelector<HTMLInputElement>('input[aria-label="新增演唱者名称"]');
    expect(input).not.toBeNull();
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '  新演唱者  ');
      input!.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(button(dialog, '添加').disabled).toBe(false);
    await act(async () => { input!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    expect(command).toHaveBeenCalledTimes(1);
    expect(command.mock.calls[0]?.[0]).toEqual(expect.objectContaining({
      type: 'performers.add', id: expect.any(String), name: '新演唱者', color: { red: 255, green: 102, blue: 170, alpha: 255 },
    }));
    expect(input!.value).toBe('');
    expect(checkbox(dialog, '选择新演唱者').checked).toBe(true);
    expect(button(dialog, '应用分配').disabled).toBe(false);
    await click(button(dialog, '应用分配'));
    expect(command.mock.calls[1]?.[0]).toEqual({
      type: 'lyrics.setPerformers', targets: [lineTarget], mode: 'set',
      performerIds: [(command.mock.calls[0]?.[0] as { id: string }).id],
    });
  });

  it('勾选两位演唱者后点击应用，一次提交合唱分配', async () => {
    const { dialog, command } = await openPopover();
    expect(button(dialog, '应用分配').disabled).toBe(true);
    await click(checkbox(dialog, '选择主唱'));
    await click(checkbox(dialog, '选择和声'));
    expect(checkbox(dialog, '选择主唱').checked).toBe(true);
    expect(checkbox(dialog, '选择和声').checked).toBe(true);
    expect(checkbox(dialog, '选择伴唱').checked).toBe(false);
    expect(command).not.toHaveBeenCalled();
    await click(button(dialog, '应用分配'));
    expect(command.mock.calls).toEqual([[{
      type: 'lyrics.setPerformers', targets: [lineTarget], mode: 'set', performerIds: ['p1', 'p2'],
    }]]);
  });

  it('混合分配显示半选，勾选半选项后可向所选多行应用合唱', async () => {
    const lyrics = lines.map((line, index) => ({ ...line, performerIds: index === 0 ? ['p1', 'p2'] : ['p1'] }));
    const { dialog, command } = await openPopover({ lyrics, scopes: [lineSelectionScope] });
    expect(dialog.textContent).toContain('混合分配');
    expect(checkbox(dialog, '选择主唱').checked).toBe(true);
    expect(checkbox(dialog, '选择和声').indeterminate).toBe(true);
    expect(button(dialog, '应用分配').disabled).toBe(true);
    await click(checkbox(dialog, '选择和声'));
    expect(checkbox(dialog, '选择和声').checked).toBe(true);
    expect(checkbox(dialog, '选择和声').indeterminate).toBe(false);
    await click(button(dialog, '应用分配'));
    expect(command.mock.calls).toEqual([[{
      type: 'lyrics.setPerformers', targets: lineSelectionScope.targets, mode: 'set', performerIds: ['p1', 'p2'],
    }]]);
  });

  it.each([['恢复继承', 'inherit'], ['设为无演唱者', 'clear']] as const)('点击「%s」提交 %s', async (label, mode) => {
    const { dialog, command } = await openPopover();
    await click(button(dialog, label));
    expect(command.mock.calls).toEqual([[{ type: 'lyrics.setPerformers', mode, targets: [lineTarget] }]]);
  });

  it('点击演唱者序号立即提交单人分配', async () => {
    const { dialog, command } = await openPopover();
    await click(checkbox(dialog, '选择主唱'));
    const shortcut = button(dialog, '只分配给和声');
    expect(shortcut.textContent).toBe('2');
    await click(shortcut);
    expect(command.mock.calls).toEqual([[{
      type: 'lyrics.setPerformers', targets: [lineTarget], mode: 'set', performerIds: ['p2'],
    }]]);
  });

  it.each([
    ['上移和声', ['p2', 'p1', 'p3']],
    ['下移和声', ['p1', 'p3', 'p2']],
  ] as const)('点击「%s」提交调整后的名册顺序', async (label, performerIds) => {
    const { dialog, command } = await openPopover();
    await openRosterManager(dialog);
    expect(button(dialog, '上移主唱').disabled).toBe(true);
    expect(button(dialog, '下移伴唱').disabled).toBe(true);
    await click(button(dialog, label));
    expect(command.mock.calls).toEqual([[{ type: 'performers.reorder', performerIds }]]);
  });

  it('点击删除仅提交所选演唱者的 ID', async () => {
    const { dialog, command } = await openPopover();
    await openRosterManager(dialog);
    await click(button(dialog, '删除和声'));
    expect(command.mock.calls).toEqual([[{ type: 'performers.remove', performerId: 'p2' }]]);
  });

  it('在词元、多行、当前行与整个来源之间切换，并按当前范围提交目标', async () => {
    const scopes = [tokenScope, lineSelectionScope, lineScope, branchScope];
    const { dialog, command } = await openPopover({ scopes });
    expect(button(dialog, tokenScope.label).getAttribute('aria-checked')).toBe('true');
    for (const scope of scopes) {
      await click(button(dialog, scope.label));
      expect(button(dialog, scope.label).getAttribute('aria-checked')).toBe('true');
      await click(button(dialog, '设为无演唱者'));
    }
    expect(command.mock.calls).toEqual(scopes.map(scope => [{ type: 'lyrics.setPerformers', mode: 'clear', targets: scope.targets }]));
  });
});

describe('常驻演唱者分色条', () => {
  it('无需切换模式，点击未选或部分选中者补齐，点击全选者移除', async () => {
    const lyrics = lines.map((line, i) => ({ ...line, performerIds: i ? ['p1'] : ['p1', 'p2'] }));
    const { dialog, command } = await openPopover({ lyrics, scopes: [lineSelectionScope], strip: true });
    const [lead, harmony, backing] = dialog.querySelectorAll<HTMLButtonElement>('.performer-choices button');
    expect(harmony!.getAttribute('aria-pressed')).toBe('mixed');
    expect(dialog.textContent).not.toMatch(/独唱|合唱/);
    expect(dialog.querySelector('.performer-actions + .performer-choices')).toBeTruthy();
    expect(dialog.querySelector('.performer-actions')?.textContent).toContain('管理演唱者');
    await click(backing!);
    await click(harmony!);
    await click(lead!);
    await click(button(dialog, '恢复继承'));
    await click(button(dialog, '无演唱者'));
    expect(command.mock.calls.map(([command]) => command)).toEqual([
      { mode: 'add', performerIds: ['p3'] }, { mode: 'add', performerIds: ['p2'] },
      { mode: 'remove', performerIds: ['p1'] }, { mode: 'inherit' }, { mode: 'clear' },
    ].map(action => ({ ...action, type: 'lyrics.setPerformers', targets: lineSelectionScope.targets })));
  });
  it('没有选区时不直接修改来源默认分配', async () => {
    const { dialog, command } = await openPopover({ scopes: [branchScope], strip: true });
    const lead = dialog.querySelector<HTMLButtonElement>('.performer-choices button')!;
    expect(lead.disabled).toBe(true);
    await click(lead);
    expect(command).not.toHaveBeenCalled();
  });
});
