// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import type { AudioController } from '../../src/editor/audio/audio-controller';
import type { EditorLine } from '../../src/editor/model/lyrics';
import { PausedCue } from '../../src/editor/lyrics/PausedCue';
import type { EditorSession, EditorState } from '../../src/editor/session/editor-session';
import { TimingCue } from '../../src/editor/lyrics/TimingCue';

const target = { branchId: 'b', lineId: '1', tokenId: 't', rubyId: 'r' };
const lines: EditorLine[] = [
  { id: '1', branchId: 'b', text: '光', tokens: [{ id: 't', lineId: '1', text: '光' }], ruby: [
    { id: 'r', baseTokenId: 't', text: 'ひかり', alignment: 'center', relativeScale: .5, gapPx: 2,
      segments: ['ひ', 'か', 'り'].map((text, i) => ({ id: String(i), text, time: {}, timingStatus: 'missing' })) },
  ] },
  { id: '2', branchId: 'b', text: '星', tokens: [{ id: 'u', lineId: '2', text: '星' }], ruby: [] },
];
const audio = { playheadUs: () => 0, keyTimeUs: () => 1_025_000, audibleRate: 1, state: { rate: 1 } } as unknown as AudioController;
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
    recovering: { target: { ...target, segmentId: '1' }, hasPrior: true, readyAtUs: 1_000_000, replayStartUs: 0 } };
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
  expect(show({ playing: true, audition: 'range' })).toContain('正在试听选段');
});

it('收尾后继续显示下一拍并按实际键提示暂停看成片，只提示可以预览的句子', () => {
  const time = { startUs: 1_000, endUs: 5_000 };
  const first = { ...lines[0]!, ...time, tokens: [{ ...lines[0]!.tokens[0]!, ...time }] };
  const props = {
    lines: [first, lines[1]!], playing: true, finishedId: '1', selection: { lineId: '2', tokenId: 'u' },
    audio: { state: { durationUs: 6_000 } } as AudioController,
  };
  expect(show(props)).toContain('听到「星」时按 D 或 F按 P 暂停后看第 1 句成片');
  expect(show({ ...props, lines })).not.toContain('看第');
  expect(show({ ...props, audio: { state: { durationUs: 1_000 } } as AudioController })).not.toContain('看第');
  expect(show({ ...props, playing: false })).not.toContain('看第');
  expect(show({ ...props, open: { ...target, segmentId: '2' } })).not.toContain('看第');
  expect(show({ ...props, audition: true })).not.toContain('看第');
});

function paused(finishedId: string | null, needsWordTimes = true) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  const root = createRoot(host);
  const preview = vi.fn();
  const playRange = vi.fn();
  const timed = lines.map((line, i) => {
    const time = { startUs: i * 1_000_000, endUs: (i + 1) * 1_000_000 };
    return { ...line, ...time, tokens: needsWordTimes ? line.tokens.map(token => ({ ...token, ...time })) : line.tokens };
  });
  const state = { lines: timed, branchId: 'b', selection: { lineId: '2', tokenId: 'u' }, summary: {} } as EditorState;
  const player = { state: { durationUs: 5_000_000 }, state$: { subscribe: () => () => {}, get: () => ({ status: 'ready' }) }, playRange } as unknown as AudioController;
  act(() => root.render(<PausedCue state={state} audio={player} session={{ state } as EditorSession} languages={{}} keys={{}}
    needsWordTimes={needsWordTimes} onPreview={preview} finishedId={finishedId} onSelect={vi.fn()} onPhonetics={vi.fn()} />));
  cleanups.push(() => act(() => root.unmount()));
  return { host, timed, preview, playRange };
}
it('刚收尾优先上一句，精调后回放和看成片跟随选中句', () => {
  expect(paused('1').host.textContent).toContain('第 1 句已收尾');
  const { host, timed, preview, playRange } = paused(null);
  const click = (text: string) => act(() => [...host.querySelectorAll('button')].find(button => button.textContent === text)!.click());
  click('回放这一句');
  expect(playRange).toHaveBeenCalledWith(1_000_000, 2_000_000);
  click('看第 2 句成片');
  expect(preview).toHaveBeenCalledWith(timed[1], 1_500_000);
});
it('静态来源有整句时间就能预览，不建议重新跟打', () => {
  const { host } = paused(null, false);
  expect(host.textContent).toContain('静态显示');
  expect(host.textContent).toContain('看第 2 句成片');
  expect(host.textContent).not.toContain('跟打');
});

it('看完首句定位下一句只选字，有真实句首才预留半秒，播放中不跳转', () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  cleanups.push(() => { act(() => root.unmount()); host.remove(); });
  const time = { startUs: 452_000, endUs: 1_950_000 };
  const first = { ...lines[0]!, ...time, tokens: [{ ...lines[0]!.tokens[0]!, ...time }] };
  const onSelect = vi.fn(), seek = vi.fn();
  const player = { state: { durationUs: 16_000_000 }, playing: false, playheadUs: () => 1_817_000,
    state$: { subscribe: () => () => {}, get: () => ({ status: 'ready' }) }, seek };
  const second = { lineId: '2', tokenId: 'u' };
  const render = (next: EditorLine, selection: typeof second = target) => {
    const state = { lines: [first, next], branchId: 'b', selection, summary: {} } as EditorState;
    act(() => root.render(<PausedCue state={state} audio={player as unknown as AudioController} session={{ state } as EditorSession}
      languages={{}} keys={{}} needsWordTimes onPreview={vi.fn()} finishedId={null} onSelect={onSelect} onPhonetics={vi.fn()} />));
  };
  const locate = () => act(() => [...host.querySelectorAll('button')].find(button => button.textContent === '定位第 2 句「星」')!.click());
  render(lines[1]!);
  expect(host.textContent).toContain('保留播放位置');
  locate();
  expect(onSelect).toHaveBeenCalledExactlyOnceWith(second);
  expect(seek).not.toHaveBeenCalled();
  render(lines[1]!, second);
  expect(host.textContent).toContain('第 2 句待打');
  expect(host.textContent).not.toContain('补这一拍');
  render({ ...lines[1]!, startUs: 3_200_000 });
  player.playing = true;
  locate();
  expect(onSelect).toHaveBeenCalledOnce();
  expect(seek).not.toHaveBeenCalled();
  player.playing = false;
  locate();
  expect(seek).toHaveBeenCalledExactlyOnceWith(2_700_000);
});

it('末拍已有时间或静态轨播放时不引导继续打拍，仍显示改键后的后果', () => {
  const timed = { ...lines[1]!, tokens: [{ ...lines[1]!.tokens[0]!, startUs: 5, endUs: 10 }] };
  const props = { lines: [timed], selection: { lineId: '2', tokenId: 'u' }, playing: true };
  expect(show(props)).toContain('末拍「星」已有时间，D 或 F 会重打这一拍');
  expect(show(props)).not.toContain('听到');
  expect(show({ ...props, staticLine: true })).toContain('静态显示');
  expect(show({ ...props, staticLine: true })).not.toContain('重打');
});

it('末句确认收尾后先说明结果和预览键，再提醒重打，不宣称全曲完成', () => {
  const time = { startUs: 5, endUs: 10 };
  const last = { ...lines[1]!, ...time, tokens: [{ ...lines[1]!.tokens[0]!, ...time }] };
  const props = { lines: [lines[0]!, last], selection: { lineId: '2', tokenId: 'u' }, playing: true,
    finishedId: '2', audio: { state: { durationUs: 20 } } as AudioController };
  expect(show(props)).toBe('第 2 句已收尾按 P 暂停后看成片D 或 F 会重打末拍「星」');
  expect(show({ ...props, finishedId: null })).not.toContain('已收尾');
  expect(show({ ...props, lines })).not.toContain('已收尾');
  expect(show({ ...props, audio: { state: { durationUs: 4 } } as AudioController })).not.toContain('看成片');
});

it('错过回听窗口再暂停后空格继续，显式重播才回到此前起点', () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  cleanups.push(() => { act(() => root.unmount()); host.remove(); });
  const seek = vi.fn(), play = vi.fn();
  const clock = { ...audio, playheadUs: () => 5e6, seek, play } as unknown as AudioController;
  const recovering = { target, hasPrior: true, readyAtUs: 2e6, replayStartUs: 0 };
  act(() => root.render(<TimingCue {...defaults} audio={clock} recovering={recovering} />));
  expect(host.textContent).toContain('按 P 继续播放');
  expect(host.textContent).not.toContain('按 P 回听');
  expect(seek).not.toHaveBeenCalled();
  const retry = [...host.querySelectorAll('button')].find(el => el.textContent?.includes('从回听点重播'));
  expect(retry).toBeDefined();
  act(() => retry!.click());
  expect(seek).toHaveBeenCalledExactlyOnceWith(0);
  expect(play).toHaveBeenCalledOnce();
});
