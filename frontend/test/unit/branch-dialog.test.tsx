// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ObservableValue } from '../../src/client/observable';
import { BranchDialog } from '../../src/editor/lyrics/BranchDialog';
import type { OrchestrationStore } from '../../src/editor/orchestration/orchestration-store';
import type { EditorSession, EditorState } from '../../src/editor/session/editor-session';
import { revision, type LyricBranchSummary } from '../../src/protocol';

vi.mock('../../src/editor/ui/feedback', () => ({ toast: vi.fn() }));
const confirm = vi.hoisted(() => vi.fn());
vi.mock('../../src/editor/ui/dialogs', () => ({ confirmAction: confirm }));

let root: Root;
let container: HTMLDivElement;
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

async function mount(mode: 'create' | 'manage', options: { readOnly?: boolean; dirty?: string; legacy?: boolean } = {}) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const branches: LyricBranchSummary[] = [
    { id: 'p', role: 'primary', name: '主歌词', timingMode: 'independent', lineCount: 2 },
    { id: 'a', role: 'translation', name: '译文', timingMode: 'followPrimary', lineCount: 2 },
  ];
  const current = revision('1');
  const state = { summary: { isReadOnly: !!options.readOnly, projectRevision: current },
    branchId: 'p', primaryBranchId: 'p', branches, linesByBranch: { p: [], a: [{ primaryLineId: 'line' }, {}] } } as unknown as EditorState;
  const command = vi.fn().mockImplementation(async (request) => {
    if (request.type === 'lyrics.addBranch') branches.push({ ...request, id: 'new', lineCount: 0 });
    return { branchResult: { selectedBranchId: 'new' }, changed: true };
  });
  const session = { state, state$: new ObservableValue(state), command, waitForRefresh: vi.fn(),
    supportsCommand: (type: string) => !(options.legacy && type === 'lyrics.addBranch') } as unknown as EditorSession;
  const scene = { revision: current, status: 'ready', model: { byId: new Map(),
    programByBranch: new Map(branches.map(b => [b.id, { branchId: b.id }])) } };
  const orchestration = { state$: new ObservableValue(scene), state: scene } as unknown as OrchestrationStore;
  const onClose = vi.fn();
  const onCreated = vi.fn();
  const onLink = vi.fn();
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
  await act(async () => root.render(<BranchDialog mode={mode} session={session} orchestration={orchestration}
    onClose={onClose} onCreated={onCreated} onLink={onLink} dirtyIds={new Set(options.dirty ? [options.dirty] : [])} />));
  return { command, onCreated, onClose, onLink };
}

const button = (label: string) => [...document.querySelectorAll('button')].find(b => b.textContent === label || b.getAttribute('aria-label') === label)!;
const click = (label: string) => act(async () => button(label).click());
const field = (label: string) => [...document.querySelectorAll('.tf')].find(el => el.querySelector('.lbl')?.textContent === label)!;

async function select(label: string, text: string) {
  await act(async () => field(label).querySelector('button')!.click());
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(el => el.textContent?.includes(text));
  await act(async () => option!.click());
}

describe('中央分支管理', () => {
  it('新建和声可覆盖时间与显示，成功关闭后分屏', async () => {
    const { command, onCreated, onClose } = await mount('create');
    await click('和声');
    expect(field('分支名称').querySelector('input')!.value).toBe('和声');
    expect(field('时间策略').textContent).toContain('独立计时');
    expect(field('显示效果').textContent).toContain('逐字扫色');
    await select('时间策略', '跟随主歌词');
    await select('显示效果', '整行静态');
    await click('创建并分屏');
    expect(command.mock.calls[0]?.[0]).toEqual({ type: 'lyrics.addBranch', role: 'custom', name: '和声', language: null,
      timingMode: 'followPrimary', animationPolicy: 'Static' });
    expect(onCreated).toHaveBeenCalledWith('new', true);
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('连续创建保留设置并建议下一个可区分名称，保持面板打开', async () => {
    const { command, onCreated, onClose } = await mount('create');
    await click('创建并继续');
    expect(command.mock.calls[0]?.[0]).toMatchObject({ name: '声部', timingMode: 'independent', animationPolicy: 'Karaoke' });
    expect(onCreated).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(field('分支名称').querySelector('input')!.value).toBe('声部 2');
  });

  it('设置与扫色一起保存，原本按角色决定动画时只显示生效值', async () => {
    const { command } = await mount('manage');
    const row = button('编辑分支：译文');
    expect(row.textContent).toContain('整行静态');
    expect(row.textContent).toContain('1/2');
    await click('编辑分支：译文');
    await select('时间策略', '独立计时');
    await select('显示效果', '逐字扫色');
    await click('保存设置');
    expect(command.mock.calls[0]?.[0]).toEqual({ type: 'project.applyEdits', edits: [
      { type: 'lyrics.configureBranch', branchId: 'a', name: '译文', language: null, role: 'translation', timingMode: 'independent' },
      { type: 'orchestration.setProgramAnimationPolicy', branchId: 'a', animationPolicy: 'Karaoke' },
    ] });
  });

  it('列表可直接删除副分支，取消不写入，确认后留在列表并校验修订', async () => {
    const { command, onClose } = await mount('manage');
    expect(button('删除分支：主歌词')).toBeUndefined();
    expect(button('删除分支：译文').textContent).toBe('删除');
    confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await click('删除分支：译文');
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({
      headline: '删除分支「译文」？', description: '将删除其中的 2 行歌词。删除操作可撤销。', danger: true,
    }));
    expect(command).not.toHaveBeenCalled();
    await click('删除分支：译文');
    expect(command).toHaveBeenCalledExactlyOnceWith({ type: 'lyrics.removeBranch', branchId: 'a' },
      expect.objectContaining({ preserveSelection: true }));
    const { guard } = command.mock.calls[0]![1];
    expect(guard(revision('1'))).toBe(true);
    expect(guard(revision('2'))).toBe(false);
    expect(button('编辑分支：主歌词')).toBeDefined();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('列表删除失败时显示错误并允许重试', async () => {
    const { command } = await mount('manage');
    command.mockResolvedValueOnce(undefined);
    confirm.mockResolvedValueOnce(true);
    await click('删除分支：译文');
    expect(document.querySelector('.branch-dialog [role=alert]')?.textContent).toContain('修改未提交');
    expect(button('删除分支：译文').disabled).toBe(false);
  });

  it('主歌词角色不可修改，禁止删除；关联和删除不会碰到草稿', async () => {
    await mount('manage', { dirty: 'a' });
    expect(button('删除分支：译文').disabled).toBe(true);
    await click('编辑分支：主歌词');
    expect(field('角色').querySelector('button')!.disabled).toBe(true);
    expect(button('删除分支')).toBeUndefined();
    await click('返回列表');
    await click('编辑分支：译文');
    expect(button('删除分支').disabled).toBe(true);
    expect(button('关联主歌词…').disabled).toBe(true);
  });

  it('未提交的设置请求确认，取消后保留表单', async () => {
    const { onClose } = await mount('create');
    await click('翻译');
    confirm.mockResolvedValueOnce(false);
    await click('取消');
    expect(confirm).toHaveBeenCalledOnce();
    expect(onClose).not.toHaveBeenCalled();
    expect(field('分支名称').querySelector('input')!.value).toBe('翻译');
  });

  it('只读模式允许查看，不提供写入', async () => {
    const { command } = await mount('manage', { readOnly: true });
    expect(button('新建分支').disabled).toBe(true);
    expect(button('删除分支：译文').disabled).toBe(true);
    await click('编辑分支：译文');
    expect(field('分支名称').querySelector('input')!.disabled).toBe(true);
    expect(button('删除分支').disabled).toBe(true);
    expect(command).not.toHaveBeenCalled();
  });
});
