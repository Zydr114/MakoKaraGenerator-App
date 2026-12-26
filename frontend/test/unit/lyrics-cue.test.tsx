// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import type { AudioController } from '../../src/editor/audio/audio-controller';
import type { EditorLine } from '../../src/editor/model/lyrics';
import { TimingCue } from '../../src/editor/lyrics/TimingCue';

const target = { branchId: 'b', lineId: '1', tokenId: 't', rubyId: 'r' };
const lines: EditorLine[] = [
  { id: '1', branchId: 'b', text: '光', tokens: [{ id: 't', lineId: '1', text: '光' }], ruby: [
    { id: 'r', baseTokenId: 't', text: 'ひかり', alignment: 'center', relativeScale: .5, gapPx: 2,
      segments: ['ひ', 'か', 'り'].map((text, i) => ({ id: String(i), text, time: {}, timingStatus: 'missing' })) },
  ] },
  { id: '2', branchId: 'b', text: '星', tokens: [{ id: 'u', lineId: '2', text: '星' }], ruby: [] },
];
const audio = { keyTimeUs: () => 1_025_000, audibleRate: 1, state: { rate: 1 } } as unknown as AudioController;
const defaults = {
  lines, audio, selection: { ...target, segmentId: '0' }, open: null, recovering: null, playing: false,
  keys: { strikeBeat: ['KeyD', 'f'], closeBeat: ['s'], togglePlay: ['p'] },
  offset: 0, hold: true, onHide: () => {},
};
const cleanups: (() => void)[] = [];
function show(props: Partial<Parameters<typeof TimingCue>[0]>) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  const root = createRoot(host);
  act(() => root.render(<TimingCue {...defaults} {...props} />));
  cleanups.push(() => act(() => root.unmount()));
  return host.textContent;
}
afterEach(() => { cleanups.splice(0).forEach(cleanup => cleanup()); vi.unstubAllGlobals(); });

it('待打与多拍汉字从实际绑定和选中读音生成', () => {
  expect(show({})).toContain('P 播放，听到「ひ」时按 D 或 F');
  expect(show({ playing: true, open: { ...target, segmentId: '1' }, selection: { ...target, segmentId: '2' } }))
    .toContain('光 第 2/3 拍「か」→ 下一拍 光 第 3/3 拍「り」');
});
it('收尾提示属于唱到的这一句，光标已经移到下一句也不改变', () => {
  const live = { playing: true, open: { ...target, segmentId: '2' }, selection: { lineId: '2', tokenId: 'u' } };
  expect(show(live)).toContain('唱完按 S 收尾，长按可松手收尾');
  expect(show({ ...live, hold: false })).not.toContain('长按');
});
it('撤回覆盖正在记录的状态，使用补偿后的时间判定能否补打', () => {
  const props = { open: { ...target, segmentId: '0' }, selection: { ...target, segmentId: '1' },
    recovering: { target: { ...target, segmentId: '1' }, hasPrior: true, readyAtUs: 1_000_000 } };
  expect(show(props)).toContain('按 P 回听后补打「か」');
  const waiting = show({ ...props, playing: true, offset: 35 });
  expect(waiting).toContain('等上一拍开始');
  expect(waiting).not.toContain('正在记录');
  expect(show({ ...props, playing: true })).toContain('可按 D 或 F 补打「か」');
});

it('回放时不把待打的下一句误报为当前任务', () => {
  const cue = show({ playing: true, audition: true });
  expect(cue).toContain('回放这一句');
  expect(cue).not.toContain('听到');
});
