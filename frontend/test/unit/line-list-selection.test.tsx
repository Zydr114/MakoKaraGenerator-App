// @vitest-environment happy-dom
import { act, createRef } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LyricsStageCanvas } from '../../src/editor/lyrics/LyricsStageCanvas';
import { indexLyrics, tokenKey, type EditTokenSelection } from '../../src/editor/lyrics/edit-selection';
import { buildPerformerMarkers } from '../../src/editor/model/performers';
import type { EditorSession, EditorState } from '../../src/editor/session/editor-session';

const lines = ['风吹', '天晴', '', '花开'].map((text, i) => ({
  id: String(i), branchId: 'main', text, ruby: [],
  tokens: [...text].map((text, j) => ({ id: String(j), text, lineId: String(i) })),
}));
const index = indexLyrics(lines);
const dispose: (() => void)[] = [];
afterEach(() => {
  dispose.splice(0).forEach(fn => fn());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function mount(mode: 'edit' | 'timing') {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  dispose.push(() => { act(() => root.unmount()); host.remove(); });
  const state = { lines, branchId: 'main', linesByBranch: { main: lines }, selection: { lineId: '0' } } as unknown as EditorState;
  const session = { state, supportsCommand: () => true } as unknown as EditorSession;
  const mark = vi.fn();
  const selectTokens = vi.fn<(selection: EditTokenSelection | null) => void>();
  const noop = () => {};
  await act(async () => root.render(<LyricsStageCanvas state={state} session={session} marked={new Set()} mark={mark}
    index={index} editTokens={null} setEditTokens={selectTokens} performerMarkers={buildPerformerMarkers(undefined, lines, [])}
    mode={mode} audio={null} scrollMode="free" stageFontSize={42} openBeat={null} onSelect={noop} tokenMenuOpen={false}
    onTokenMenuOpenChange={noop} inlineEditingLineId={null} onInlineEditLine={noop} onOpenRubyPopover={noop}
    onResplitLine={noop} onClearLineTiming={noop} openPerformers={noop} stageRootRef={createRef()} />));
  selectTokens.mockClear();
  const hit = vi.spyOn(document, 'elementFromPoint');
  const drag = async (selector: string) => {
    const cells = host.querySelectorAll(selector);
    hit.mockReturnValue(cells[1]!);
    const pointer = (type: string, x: number) => new PointerEvent(type, { bubbles: true, pointerId: 1, clientX: x, pointerType: 'mouse' });
    await act(async () => {
      cells[cells.length - 1]!.dispatchEvent(pointer('pointerdown', 80));
      window.dispatchEvent(pointer('pointermove', 10));
      window.dispatchEvent(pointer('pointerup', 10));
    });
  };
  return { host, mark, selectTokens, drag };
}

describe('歌词编辑列表', () => {
  it('反向跨行拖词元，跳过空行，同名词元按行区分', async () => {
    const { drag, host, mark, selectTokens } = await mount('edit');
    expect(host.querySelector('.stage-line.is-selected')).toBeNull();
    await drag('.stage-tok');
    const selected = selectTokens.mock.lastCall![0]!;
    expect(index.scope(selected.ids, 'main').targets).toEqual([
      ['0', '1'], ['1', '0'], ['1', '1'], ['3', '0'], ['3', '1'],
    ].map(([lineId, tokenId]) => ({ kind: 'token', branchId: 'main', lineId, tokenId })));
    expect(mark).not.toHaveBeenCalled();
  });
  it('拖行号整行选择，包括空行', async () => {
    const { drag, mark, selectTokens } = await mount('edit');
    await drag('.slg-num');
    expect(mark).toHaveBeenCalledWith(new Set(['1', '2', '3']));
    expect(selectTokens).toHaveBeenCalledWith(null);
  });
  it('打轴模式保持当前行和单击行为', async () => {
    const { drag, host, mark, selectTokens } = await mount('timing');
    expect(host.querySelector('.stage-line.is-selected')).toBeTruthy();
    await drag('.stage-tok');
    await drag('.slg-num');
    expect(mark).not.toHaveBeenCalled();
    expect(selectTokens).not.toHaveBeenCalled();
  });
  it('Shift 缩短范围时保留额外加选项', () => {
    const base = new Set([tokenKey('3', '1')]);
    const start = tokenKey('0', '0');
    expect(index.tokenRange(start, tokenKey('1', '1'), base).size).toBe(5);
    expect(index.tokenRange(start, start, base)).toEqual(new Set([...base, start]));
  });
});
