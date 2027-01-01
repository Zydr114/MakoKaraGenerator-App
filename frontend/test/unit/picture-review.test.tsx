// @vitest-environment happy-dom
import { act, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ObservableValue, type BinaryResult, type MakoClient } from '../../src/client';
import { micros, revision, type CollaborationResponse, type McpGrantDto, type ReviewRoundDto } from '../../src/protocol';
import { McpGrantStore } from '../../src/editor/collaboration/mcp-grants';
import { usePictureReview } from '../../src/editor/collaboration/ReviewDesk';
import { bindNote } from '../../src/editor/collaboration/ReviewNotes';
import type { AudioController } from '../../src/editor/audio/audio-controller';
import type { PreviewPanel } from '../../src/editor/preview/PreviewPanel';
import type { EditorSession } from '../../src/editor/session/editor-session';
import { installTheme } from '../../src/editor/theme/theme-store';

let stale = false;
let playbackUs: number | undefined;
vi.mock('../../src/editor/preview/PreviewPanel', () => ({
  PreviewStage: ({ children }: { children: React.ReactNode }) => <div className="preview-frame">{children}</div>,
  PreviewPanel: (props: ComponentProps<typeof PreviewPanel>) => props.replacement?.content ?? <div className="preview-frame" data-us={props.pausedFrameUs}>
    {props.replacement ? <img alt="历史帧" src={props.replacement.imageUrl} /> : null}
    {props.overlay?.(props.pausedFrameUs === undefined && playbackUs === undefined ? undefined : {
      revision: props.session.latestRevision, timeUs: (props.pausedFrameUs ?? playbackUs!) + (stale ? 1 : 0),
    })}
  </div>,
}));
vi.mock('../../src/editor/ui/dialogs', () => ({ confirmAction: async () => true }));

const grant: McpGrantDto = {
  projectSessionId: 'p', grantId: 'g', allowEdit: true, attached: true, checkpointCount: 0, paused: false,
  local: true, allowLibrary: true, allowSave: false, allowNetwork: false, expiresAtUtc: new Date(0).toISOString(),
};
const round: ReviewRoundDto = {
  roundId: 'r', projectRevision: revision('7'), reviewRevision: revision('1'), state: 'pending',
  summary: '内部报告', createdAtUtc: new Date(0).toISOString(), notes: [], replies: [],
  preview: { artifactId: 'image', width: 640, height: 360, fpsNumerator: 30000, fpsDenominator: 1001, frameCount: 4,
    durationUs: micros(133467), sourceSha256: 'ab'.repeat(32), hasAudio: false },
};
const snapshot = (...rounds: ReviewRoundDto[]): CollaborationResponse =>
  ({ projectSessionId: 'p', projectRevision: revision('7'), rounds, protocolVersion: '1' });
const read = vi.fn<MakoClient['collaboration']['read']>();
const change = vi.fn<MakoClient['collaboration']['change']>();
const frame = vi.fn<MakoClient['collaboration']['frame']>();
let store: McpGrantStore;
let audio: AudioController | null;
let session: EditorSession;
let root: Root;
let host: HTMLDivElement;
const token = { kind: 'token', lineId: 'unique-line-id', branchId: 'unique-branch-id', tokenId: 'unique-token-id' } as const;

function Workspace() {
  const review = usePictureReview(session, audio, store, token, false);
  return <>{review.bar}{review.canvas}{review.inspector}</>;
}
async function render() { await act(async () => root.render(<Workspace />)); }
async function state(update: Partial<McpGrantDto>) {
  await act(async () => store.state$.set({ status: 'ready', busy: false, grants: [{ ...grant, ...update }] }));
}
async function click(label: string) {
  const button = [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === label || b.getAttribute('aria-label') === label);
  expect(button, label).toBeDefined();
  await act(async () => button!.click());
}
function draw(x: number, y: number, endX: number, endY: number) {
  const overlay = host.querySelector<HTMLElement>('.annotation-overlay')!;
  overlay.getBoundingClientRect = () => ({ left: 10, top: 30, width: 200, height: 100 } as DOMRect);
  overlay.setPointerCapture = vi.fn();
  const dispatch = (type: string, clientX: number, clientY: number) => overlay.dispatchEvent(new PointerEvent(type,
    { bubbles: true, cancelable: true, button: 0, pointerId: 2, isPrimary: true, clientX, clientY }));
  act(() => { dispatch('pointerdown', x, y); dispatch('pointerup', endX, endY); });
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  installTheme();
  stale = false;
  audio = null;
  playbackUs = undefined;
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  session = {
    projectSessionId: 'p', latestRevision: revision('7'), supports: () => true,
    linesOf: () => [{ id: token.lineId, text: '歌词', tokens: [{ id: token.tokenId, text: '词' }] }],
  } as unknown as EditorSession;
  read.mockReset().mockResolvedValue(snapshot(round));
  frame.mockReset();
  change.mockReset();
  store = new McpGrantStore({ collaboration: { read, change, frame } } as unknown as MakoClient, 'p');
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('附着才显示批注，制作中禁止操作，暂停接管后可开启当前工程批注，断开立即关闭', async () => {
  read.mockResolvedValue(snapshot());
  change.mockResolvedValue(snapshot(round));
  await render();
  expect(host.querySelector('[data-testid=annotation-toggle]')).toBeNull();
  expect(read).not.toHaveBeenCalled();
  await state({ activeRoundId: 'editing' });
  expect(host.querySelector<HTMLButtonElement>('[data-testid=annotation-toggle]')?.disabled).toBe(true);
  expect(host.textContent).toContain('Agent 制作中');
  await state({ paused: true, activeRoundId: 'editing' });
  await click('批注');
  expect(change).toHaveBeenCalledWith('p', expect.objectContaining({ action: 'start', expectedRevision: '7' }));
  expect(host.querySelector('.review-feedback textarea')).toBeTruthy();
  await state({ attached: false });
  expect(host.querySelector('.review-feedback')).toBeNull();
  expect(host.querySelector('.annotation-overlay')).toBeNull();
});

it('送审失败后暂停接管可先查看上一轮并核对版本，明确批注当前画面才开新轮', async () => {
  const failed: ReviewRoundDto = {
    roundId: 'second', projectRevision: revision('7'), reviewRevision: revision('0'), state: 'failed',
    summary: '', createdAtUtc: new Date(0).toISOString(), notes: [], replies: [],
  };
  const prior: ReviewRoundDto = { ...round, projectRevision: revision('6'), state: 'submitted', feedback: '调整布局' };
  read.mockResolvedValue(snapshot(failed, prior));
  frame.mockResolvedValue({ status: 200, blob: new Blob(['png']), contentType: 'image/png' } as BinaryResult);
  change.mockResolvedValue(snapshot({ ...round, roundId: 'new' }, prior));
  await state({ activeRoundId: failed.roundId, paused: true });
  await render();
  await click('批注');
  await click('查看上一轮意见');
  expect(host.textContent).toContain('调整布局');
  expect(host.textContent).toContain('确认版本对齐');
  await click('回到最新一轮');
  expect(change).not.toHaveBeenCalled();
  await click('批注当前画面');
  expect(change).toHaveBeenCalledExactlyOnceWith('p', expect.objectContaining({ action: 'start', expectedRevision: '7' }));
  expect(host.querySelector('.review-feedback textarea')).toBeTruthy();
});

it('无音频时按帧定位，拒绝过期预览和黑边，保存选中歌词字及框选坐标并提交', async () => {
  stale = true;
  await state({});
  await render();
  await click('批注');
  await click('下一帧');
  expect(host.querySelector('.preview-frame')?.getAttribute('data-us')).toBe('33366');
  expect(host.querySelector('.annotation-overlay')?.getAttribute('data-ready')).toBe('false');
  draw(60, 55, 110, 105);
  expect(host.querySelector('.review-note')).toBeNull();
  stale = false;
  await render();
  expect(host.querySelector('.annotation-overlay')?.getAttribute('data-ready')).toBe('true');
  draw(60, 25, 110, 105);
  expect(host.querySelector('.review-note')).toBeNull();
  draw(60, 55, 110, 105);
  expect(host.querySelector('.annotation-marker')).toBeTruthy();
  expect(host.textContent).toContain('歌词字 · 词');
  expect(host.textContent).not.toContain('unique-token-id');
  expect(host.textContent).not.toContain('内部报告');
  const field = host.querySelector<HTMLTextAreaElement>('.review-note textarea')!;
  const updated: ReviewRoundDto = { ...round, reviewRevision: revision('2'), notes: [{
    annotationId: 'anno', text: '调小', intent: 'change', scope: 'line', frameIndex: 1,
  }] };
  change.mockResolvedValueOnce(snapshot(updated)).mockResolvedValueOnce(snapshot({
    ...updated, state: 'submitted', replies: [{ annotationId: 'anno', text: '已调整' }],
  }));
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, '调小');
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await click('保存草稿');
  expect(change).toHaveBeenCalledWith('p', expect.objectContaining({ action: 'draft', notes: [expect.objectContaining({
    scope: 'line', lineId: token.lineId, tokenId: token.tokenId, branchId: token.branchId, text: '调小', frameIndex: 1,
    region: { x: 0.25, y: 0.25, width: 0.25, height: 0.5 },
  })] }));
  await click('下一帧');
  await click('定位批注 1');
  expect(host.querySelector('.preview-frame')?.getAttribute('data-us')).toBe('33366');
  await click('提交意见');
  expect(change).toHaveBeenLastCalledWith('p', { action: 'submit', roundId: 'r', expectedReviewRevision: '2' });
  expect(host.textContent).toContain('已调整');
  expect(host.querySelector('.review-feedback textarea')).toBeNull();
  expect(frame).not.toHaveBeenCalled();
});

it('偏离版本后只读取对应历史帧，换帧取消旧请求，过期返回不可切回旧图', async () => {
  read.mockResolvedValue(snapshot({ ...round, state: 'submitted', projectRevision: revision('6') }));
  let finish!: (value: BinaryResult) => void;
  const image = { status: 200, blob: new Blob(['png']), contentType: 'image/png' } as BinaryResult;
  frame.mockReturnValueOnce(new Promise(resolve => { finish = resolve; })).mockResolvedValue(image);
  await state({});
  await render();
  await click('批注');
  expect(frame).toHaveBeenCalledWith('p', 'image', 0, expect.any(AbortSignal));
  await click('下一帧');
  expect(frame.mock.calls[0]![3]!.aborted).toBe(true);
  expect(frame).toHaveBeenLastCalledWith('p', 'image', 1, expect.any(AbortSignal));
  const url = host.querySelector('img')?.src;
  expect(url).toMatch(/^blob:/);
  await act(async () => finish({ ...image, blob: new Blob(['other']) }));
  expect(host.querySelector('img')?.src).toBe(url);
  expect(host.textContent).toContain('确认版本对齐');
  expect(host.textContent).not.toContain('批注此帧');
});

const regionNote = {
  annotationId: 'n', text: '入场慢一些', intent: 'change', scope: 'region', frameIndex: 1,
  region: { x: 0.1, y: 0, width: 0.9, height: 0.5 },
} as const;

it('前后帧均可调整区间，在末帧定位、关联歌词、保存草稿、恢复单帧时保留原框选', async () => {
  read.mockResolvedValue(snapshot({ ...round, notes: [regionNote] }));
  change.mockResolvedValueOnce(snapshot({ ...round, reviewRevision: revision('2'), notes: [{ ...regionNote, endFrameIndex: 3 }] }));
  await state({});
  await render();
  await click('批注');
  await click('定位批注 1');
  await click('下一帧');
  expect(host.querySelector('.review-box')).toBeNull();
  stale = true;
  await render();
  await click('设为终点');
  expect(host.querySelector('.annotation-range')).toBeNull();
  stale = false;
  await click('下一帧');
  await click('设为终点');
  expect(host.querySelector('.review-box')).toBeTruthy();
  const range = host.querySelector<HTMLElement>('.annotation-range')!;
  expect(parseFloat(range.style.width)).toBeCloseTo(75);
  await click('上一帧');
  expect(host.querySelector('.review-box')).toBeTruthy();
  await click('关联选中项');
  await click('定位起点');
  expect(host.querySelector('.preview-frame')?.getAttribute('data-us')).toBe('33366');
  await click('上一帧');
  expect(host.querySelector('.review-box')).toBeNull();
  await click('设为起点');
  expect(host.querySelector('.review-box')).toBeTruthy();
  await click('下一帧');
  await click('设为起点');
  await click('定位终点');
  expect(host.querySelector('.preview-frame')?.getAttribute('data-us')).toBe('100100');
  await click('保存草稿');
  expect(change).toHaveBeenCalledWith('p', expect.objectContaining({ notes: [expect.objectContaining({
    scope: 'line', tokenId: token.tokenId, region: regionNote.region, frameIndex: 1, endFrameIndex: 3,
  })] }));
  await click('恢复单帧');
  expect(host.querySelector('.annotation-range')).toBeNull();
  expect(host.querySelector('.review-box')).toBeNull();
  await click('定位批注 1');
  expect(host.querySelector('.review-box')).toBeTruthy();
});

it('播放中按实际送显时间显示闭区间，不能添加或改定端点', async () => {
  const state$ = new ObservableValue({ status: 'ready', durationUs: 133467, playing: false });
  const timelineReset$ = new ObservableValue(0);
  audio = { state$, timelineReset$, pause: vi.fn(), seek: vi.fn(), playheadUs: () => 0,
    get playing() { return state$.get().playing; } } as unknown as AudioController;
  read.mockResolvedValue(snapshot({ ...round, notes: [{ ...regionNote, endFrameIndex: 2 }] }));
  await state({});
  await render();
  await click('批注');
  await click('定位起点');
  playbackUs = 80000;
  await act(async () => state$.update(s => ({ ...s, playing: true })));
  expect(host.querySelector('.review-box')).toBeTruthy();
  expect(host.querySelector('.annotation-overlay')?.getAttribute('data-ready')).toBe('false');
  await click('设为起点');
  draw(10, 50, 90, 60);
  expect(host.querySelectorAll('.review-note')).toHaveLength(1);
  playbackUs = 100100;
  await render();
  expect(host.querySelector('.review-box')).toBeNull();
  expect(change).not.toHaveBeenCalled();
});

const parentRound: ReviewRoundDto = {
  ...round, roundId: 'parent', state: 'submitted', projectRevision: revision('6'),
  preview: { ...round.preview!, artifactId: 'old', fpsNumerator: 24, fpsDenominator: 1, frameCount: 2, durationUs: micros(83334) },
};
const png = (): BinaryResult => ({ status: 200, blob: new Blob(['png']), contentType: 'image/png' } as BinaryResult);
async function openComparison() {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  read.mockResolvedValue(snapshot({ ...round, parentRoundId: parentRound.roundId }, parentRound));
  await state({});
  await render();
  await click('批注');
  expect(frame).not.toHaveBeenCalled();
  await click('对比上一轮');
  expect(host.querySelector('.review-comparison')).toBeTruthy();
}
const settleComparison = () => act(async () => { await vi.advanceTimersByTimeAsync(110); });

it('两轮先按绝对微秒对齐再映射至各自帧率，只在本轮已加载的画幅批注，上一轮结束时不钳到尾帧', async () => {
  frame.mockImplementation(async () => png());
  await openComparison();
  await click('下一帧');
  await settleComparison();
  expect(frame).toHaveBeenCalledTimes(2);
  expect(frame).toHaveBeenCalledWith('p', 'old', 0, expect.any(AbortSignal));
  expect(frame).toHaveBeenCalledWith('p', 'image', 1, expect.any(AbortSignal));
  expect(host.querySelector('.review-comparison .annotation-overlay')).toBeNull();
  const old = host.querySelector<HTMLImageElement>('img[alt="上一轮"]')!;
  const current = host.querySelector<HTMLImageElement>('img[alt="本轮"]')!;
  await act(async () => { old.dispatchEvent(new Event('load')); current.dispatchEvent(new Event('load')); });
  expect(old.parentElement!.querySelector('.annotation-overlay')).toBeNull();
  expect(current.parentElement!.querySelector('.annotation-overlay')?.getAttribute('data-ready')).toBe('true');
  draw(60, 55, 110, 105);
  expect(host.querySelector('.review-note')).toBeTruthy();
  await click('下一帧');
  expect(host.querySelector('.review-comparison img')).toBeNull();
  await settleComparison();
  expect(frame).toHaveBeenCalledWith('p', 'old', 1, expect.any(AbortSignal));
  expect(frame).toHaveBeenCalledWith('p', 'image', 2, expect.any(AbortSignal));
  await click('下一帧');
  await settleComparison();
  expect(host.textContent).toContain('已超出上一轮时长');
  expect(host.querySelector('img[alt="上一轮"]')).toBeNull();
  expect(frame).toHaveBeenCalledTimes(5);
  await click('对比上一轮');
  expect(host.querySelector('.review-comparison')).toBeNull();
  expect(host.querySelector('.preview-frame')?.getAttribute('data-us')).toBe('100100');
  expect(host.querySelector('.review-note')).toBeTruthy();
  expect(change).not.toHaveBeenCalled();
});

it('历史画面读取失败时只重试该侧，复用同帧。断开时撤销在途请求，迟到的响应不能再显示', async () => {
  let failed = false;
  let release!: (value: BinaryResult) => void;
  frame.mockImplementation(async (_id, artifact, index) => {
    if (!failed && artifact === 'old') { failed = true; throw new Error(); }
    if (index === 1) return new Promise<BinaryResult>(resolve => { release = resolve; });
    return png();
  });
  await openComparison();
  await settleComparison();
  expect(host.textContent).toContain('画面读取失败');
  await click('重试');
  await settleComparison();
  expect(frame).toHaveBeenCalledTimes(3);
  const original = host.querySelector<HTMLImageElement>('img[alt="上一轮"]')!.src;
  await click('下一帧');
  await settleComparison();
  expect(host.querySelector<HTMLImageElement>('img[alt="上一轮"]')!.src).toBe(original);
  expect(frame).toHaveBeenCalledTimes(4);
  const request = frame.mock.calls[3]![3]!;
  expect(request.aborted).toBe(false);
  await state({ attached: false });
  expect(request.aborted).toBe(true);
  await act(async () => release(png()));
  expect(host.querySelector('.review-comparison')).toBeNull();
});

it('开始播放自动退出并排并中止读帧，暂停后按需开启，未绑定父轮次不会与邻近轮次误配', async () => {
  const state$ = new ObservableValue({ status: 'ready', durationUs: 133467, playing: false });
  const pause = vi.fn();
  audio = { state$, timelineReset$: new ObservableValue(0), pause, playheadUs: () => 0,
    get playing() { return state$.get().playing; } } as unknown as AudioController;
  frame.mockImplementation(async () => new Promise<BinaryResult>(() => {}));
  await openComparison();
  expect(pause).toHaveBeenCalledTimes(2);
  await settleComparison();
  expect(frame).toHaveBeenCalledTimes(2);
  await act(async () => state$.update(s => ({ ...s, playing: true })));
  expect(frame.mock.calls.every(call => call[3]?.aborted)).toBe(true);
  expect(host.querySelector('.review-comparison')).toBeNull();
  await act(async () => state$.update(s => ({ ...s, playing: false })));
  expect(host.querySelector('.review-comparison')).toBeNull();
  await state({ attached: false });
  read.mockResolvedValue(snapshot(round, parentRound));
  await state({});
  await click('批注');
  expect(host.textContent).not.toContain('对比上一轮');
});

it('修订 7 的待审快照验明后重开为 0，允许在新会话中关联并批注，再次到 7 不复用旧画面', async () => {
  let current = revision('0');
  Object.defineProperty(session, 'latestRevision', { get: () => current });
  const reopened = { ...round, alignedRevision: current };
  read.mockResolvedValue({ ...snapshot(reopened), projectRevision: current });
  frame.mockResolvedValue({ status: 200, blob: new Blob(['png']), contentType: 'image/png' } as BinaryResult);
  await state({});
  await render();
  await click('批注');
  expect(frame).not.toHaveBeenCalled();
  expect(host.textContent).not.toContain('批注当前画面');
  expect(host.querySelector('.annotation-overlay')?.getAttribute('data-ready')).toBe('true');
  await click('下一帧');
  draw(60, 55, 60, 55);
  expect(host.textContent).toContain('歌词字 · 词');
  expect(host.textContent).toContain('关联选中项');
  expect(host.querySelector('.annotation-marker')).toBeTruthy();
  current = revision('7');
  await render();
  expect(frame).toHaveBeenCalledWith('p', 'image', 0, expect.any(AbortSignal));
  expect(host.textContent).toContain('批注当前画面');
  expect(host.textContent).not.toContain('歌词字 · 词');
  expect(host.textContent).not.toContain('关联选中项');
  expect(host.querySelector('.annotation-overlay')?.getAttribute('data-ready')).toBe('false');
  draw(10, 50, 90, 60);
  expect(host.querySelectorAll('.review-note')).toHaveLength(1);
  expect(change).not.toHaveBeenCalled();
});

it.each(['0', '7'])('已提交后人工对齐到 0，工程修订 %s 仍展示历史快照', async current => {
  Object.defineProperty(session, 'latestRevision', { value: revision(current) });
  read.mockResolvedValue(snapshot({ ...round, state: 'submitted', alignedRevision: revision('0') }));
  frame.mockResolvedValue({ status: 200, blob: new Blob(['png']), contentType: 'image/png' } as BinaryResult);
  await state({});
  await render();
  await click('批注');
  expect(frame).toHaveBeenCalledWith('p', 'image', 0, expect.any(AbortSignal));
  expect(host.textContent?.includes('确认版本对齐')).toBe(current !== '0');
});

it('编排节点与片段可替换原歌词关联，保留帧和坐标', () => {
  const note = bindNote({ text: '例', scope: 'line', intent: 'change', annotationId: 'a', frameIndex: 0,
    region: { x: 0, y: 0, width: 1, height: 1 } }, token);
  const node = bindNote(note, { kind: 'node', nodeId: 'n', includeDescendants: false });
  expect(node).toMatchObject({ nodeId: 'n', scope: 'region', frameIndex: 0, region: note.region });
  expect(node.tokenId).toBeUndefined();
  const clip = bindNote(node, { kind: 'clip', branchId: 'main', clipId: 'c' });
  expect(clip.clipId).toBe('c');
  expect(clip.nodeId).toBeUndefined();
  expect(clip.branchId).toBeUndefined();
});
