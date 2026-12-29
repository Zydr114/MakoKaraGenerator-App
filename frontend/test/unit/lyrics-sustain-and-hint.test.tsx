// @vitest-environment happy-dom
import { act, createRef, type ComponentProps } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { revision, type LyricBeatTarget, type ProjectCommand } from '../../src/protocol';
import type { AudioController } from '../../src/editor/audio/audio-controller';
import { TapFeedback } from '../../src/editor/audio/tap-feedback';
import { BeatRecorder } from '../../src/editor/lyrics/beat-recorder';
import { indexLyrics } from '../../src/editor/lyrics/edit-selection';
import { LyricsStageCanvas } from '../../src/editor/lyrics/LyricsStageCanvas';
import { buildPerformerMarkers } from '../../src/editor/model/performers';
import type { Selection } from '../../src/editor/model/lyrics';
import {
  clampHoldThresholdMs,
  DEFAULT_TIMING_PREFERENCES,
  loadTimingPreferences,
  saveTimingPreferences,
  updateTimingPreferences,
  type TimingPreferences,
} from '../../src/editor/phonetics/timing-preferences';
import type { CommandOptions, EditorSession, EditorState } from '../../src/editor/session/editor-session';
import { useLyricsKeymap } from '../../src/editor/workspace/Workspace';

const dispose: (() => void)[] = [];
afterEach(() => {
  dispose.splice(0).forEach(fn => fn());
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function createKeyEvent(type: 'keydown' | 'keyup', key: string, timeStamp: number, extra: KeyboardEventInit = {}) {
  const event = new KeyboardEvent(type, { key, code: `Key${key.toUpperCase()}`, cancelable: true, bubbles: true, ...extra });
  Object.defineProperty(event, 'timeStamp', { value: timeStamp });
  return event;
}

function mountKeymap(prefsPatch: Partial<TimingPreferences> = {}, initialTimeUs = 1_000_000) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  let rev = 0;
  let playheadUs = initialTimeUs;
  const history: string[] = [];
  const sent: ProjectCommand[] = [];
  const lines = [
    {
      id: 'L1',
      branchId: 'main',
      text: '瞳に灯',
      ruby: [],
      tokens: ['瞳', 'に', '灯'].map((text, i) => ({ id: `T${i}`, lineId: 'L1', text })),
    },
  ];
  const state = {
    branchId: 'main',
    lines,
    selection: { lineId: 'L1', tokenId: 'T0' } as Selection,
    summary: { isReadOnly: false },
    performers: [],
    pendingCommands: 0,
    syncing: false,
  };
  const session = {
    state,
    get latestRevision() {
      return revision(String(rev));
    },
    select: vi.fn((next: Selection) => {
      state.selection = next;
    }),
    refresh: vi.fn(),
    notify: vi.fn(),
    supportsCommand: () => true,
    undo: (opts: CommandOptions) => session.command({ type: 'history.undo' }, opts),
    async command(cmd: ProjectCommand, opts: CommandOptions) {
      if (!opts.guard?.(session.latestRevision)) return undefined;
      sent.push(cmd);
      const previousRevision = session.latestRevision;
      rev++;
      if (cmd.type === 'history.undo') history.pop();
      else history.push(cmd.type === 'lyrics.strikeBeat' ? 'beat.strike' : 'beat.close');
      return {
        previousRevision,
        projectRevision: session.latestRevision,
        changed: true,
        undoName: history.at(-1),
        canUndo: history.length > 0,
      };
    },
  } as unknown as EditorSession;

  const audio = {
    state: { rate: 1, playing: true },
    audibleRate: 1,
    toggle: vi.fn(),
    playing: true,
    playheadUs: () => playheadUs,
    keyTimeUs: () => playheadUs,
    seek: vi.fn((us: number) => {
      playheadUs = us;
    }),
  } as unknown as AudioController;

  const publishOpen = vi.fn<(target: LyricBeatTarget | null) => void>();
  const recorder = new BeatRecorder(session, publishOpen);
  const feedback = new TapFeedback();
  const playFeedback = vi.spyOn(feedback, 'play').mockImplementation(() => {});
  const prefs: TimingPreferences = { ...DEFAULT_TIMING_PREFERENCES, ...prefsPatch };
  const noop = () => {};

  function Harness() {
    useLyricsKeymap({
      clearRange: noop,
      marked: new Set(),
      editTokens: null,
      performerScopes: [],
      feedback,
      session,
      audio,
      mode: 'timing',
      prefs,
      recorder,
      clearOpenBeat: recorder.clear,
      openRubyPopover: noop,
      onInlineEditLine: noop,
      onOpenStageMenu: () => false,
      onClearLineTiming: async () => {},
      onUndo: noop,
      onRedo: noop,
      onSave: noop,
    });
    return null;
  }

  const host = document.createElement('div');
  const root = createRoot(host);
  act(() => root.render(<Harness />));
  dispose.push(() => act(() => root.unmount()));

  return {
    sent,
    audio,
    recorder,
    playFeedback,
    setPlayheadUs(us: number) {
      playheadUs = us;
    },
    async flush() {
      for (let i = 0; i < 8; i++) await Promise.resolve();
    },
    dispatchKey(type: 'keydown' | 'keyup', key: string, timeStamp: number, extra?: KeyboardEventInit) {
      const event = createKeyEvent(type, key, timeStamp, extra);
      act(() => {
        window.dispatchEvent(event);
      });
      return event;
    },
  };
}

describe('打轴快捷键的输入边界', () => {
  it('连打时不再逐键查询整个页面，焦点外的嵌套菜单、对话框和同事件内的开关仍然拦截', async () => {
    const portal = document.createElement('div');
    portal.innerHTML = '<div role="dialog"></div>';
    document.body.appendChild(portal);
    try {
      const h = mountKeymap();
      const one = vi.spyOn(document, 'querySelector');
      const all = vi.spyOn(document, 'querySelectorAll');
      const press = () => h.dispatchKey('keydown', ' ', 100).defaultPrevented;
      const dialog = portal.firstElementChild!;
      expect(press()).toBe(false);
      dialog.setAttribute('aria-hidden', 'true');
      expect(press()).toBe(true);
      dialog.removeAttribute('aria-hidden');
      expect(press()).toBe(false);
      dialog.setAttribute('role', 'group');
      expect(press()).toBe(true);
      dialog.innerHTML = '<section><div role="menu"></div><dialog open></dialog></section>';
      expect(press()).toBe(false);
      const menu = dialog.firstElementChild!.firstElementChild!;
      menu.remove();
      expect(press()).toBe(false);
      dialog.firstElementChild!.firstElementChild!.removeAttribute('open');
      expect(press()).toBe(true);
      menu.setAttribute('role', 'alertdialog');
      dialog.appendChild(menu);
      await h.flush();
      expect(press()).toBe(false);
      portal.remove();
      expect(press()).toBe(true);
      h.dispatchKey('keydown', 'j', 150);
      document.body.appendChild(portal);
      h.dispatchKey('keyup', 'j', 600);
      await h.flush();
      expect(h.sent.map(command => command.type)).toEqual(['lyrics.strikeBeat']);
      expect(one).not.toHaveBeenCalled();
      expect(all).not.toHaveBeenCalled();
    } finally { portal.remove(); }
  });

  it('播放和打拍都使用本机改键，组合输入期间或弹窗尚未获得焦点时跳过', async () => {
    const h = mountKeymap({ keymapOverrides: { strikeBeat: ['f'], togglePlay: ['p'] } });
    h.dispatchKey('keydown', ' ', 100);
    h.dispatchKey('keydown', 'p', 110, { isComposing: true });
    h.dispatchKey('keydown', 'f', 120, { isComposing: true });
    const ime = createKeyEvent('keydown', 'f', 130);
    Object.defineProperty(ime, 'keyCode', { value: 229 });
    window.dispatchEvent(ime);
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    document.body.appendChild(dialog);
    try {
      h.dispatchKey('keydown', 'p', 140);
      h.dispatchKey('keydown', 'f', 150);
    } finally { dialog.remove(); }
    expect(h.audio.toggle).not.toHaveBeenCalled();
    expect(h.recorder.currentOpen).toBeUndefined();
    h.dispatchKey('keydown', 'p', 160);
    h.dispatchKey('keydown', 'f', 170);
    await h.flush();
    expect(h.audio.toggle).toHaveBeenCalledTimes(1);
    expect(h.sent.map(command => command.type)).toEqual(['lyrics.strikeBeat']);
  });

  it('焦点停在普通控件时空格只播放一次，打轴键仍让给开关和滑块', () => {
    const h = mountKeymap();
    const host = document.body.appendChild(document.createElement('div'));
    host.innerHTML = '<button>保存</button><div class="performer-strip"><button>成员</button></div>' +
      '<input type="range"><input type="checkbox" role="switch"><button role="radio">选项</button>';
    const local = vi.fn();
    host.addEventListener('keydown', local);
    host.addEventListener('keyup', local);
    try {
      const controls = host.querySelectorAll<HTMLElement>('button, input');
      for (const control of controls) {
        control.focus();
        for (const e of [createKeyEvent('keydown', ' ', 100), createKeyEvent('keydown', ' ', 150, { repeat: true }), createKeyEvent('keyup', ' ', 200)]) {
          control.dispatchEvent(e);
          expect(e.defaultPrevented).toBe(true);
        }
        expect(document.activeElement).toBe(control);
      }
      expect(local).not.toHaveBeenCalled();
      expect(h.audio.toggle).toHaveBeenCalledTimes(controls.length);
      for (const el of host.querySelectorAll('input, [role=radio]')) {
        for (const key of ['j', 'k', 'l']) el.dispatchEvent(createKeyEvent('keydown', key, 250));
      }
      expect(h.sent).toEqual([]);
    } finally { host.remove(); }
  });

  it('输入、CodeMirror 和菜单拥有自己的按键，组合结束不会误收尾', async () => {
    const h = mountKeymap();
    for (const element of ['<input>', '<textarea></textarea>', '<select></select>',
      '<div role="textbox"></div>', '<div role="combobox"></div>', '<div role="menu"></div>',
      '<div class="cm-editor"></div>', '<div contenteditable="plaintext-only"></div>']) {
      const host = document.createElement('div');
      host.innerHTML = element;
      document.body.appendChild(host);
      try {
        for (const key of [' ', 'j', 'k', 'l']) {
          const e = createKeyEvent('keydown', key, 100);
          host.firstElementChild!.dispatchEvent(e);
          expect(e.defaultPrevented, element).toBe(false);
        }
      } finally { host.remove(); }
    }
    expect(h.audio.toggle).not.toHaveBeenCalled();
    h.dispatchKey('keydown', 'j', 150);
    h.setPlayheadUs(1_600_000);
    h.dispatchKey('keyup', 'j', 700, { isComposing: true });
    h.dispatchKey('keyup', 'j', 710);
    await h.flush();
    expect(h.sent.map(command => command.type)).toEqual(['lyrics.strikeBeat']);
  });
});

describe('打轴偏好持久化：长音模式与下一个轴点提示器', () => {
  it('默认开启长音模式（阈值 250ms）与下一个轴点提示器，并正确校验与持久化', () => {
    expect(DEFAULT_TIMING_PREFERENCES.holdToClose).toBe(true);
    expect(DEFAULT_TIMING_PREFERENCES.holdThresholdMs).toBe(250);
    expect(DEFAULT_TIMING_PREFERENCES.showNextBeatHint).toBe(true);

    // 兼容旧版存储（缺少新字段时按默认值补齐）
    localStorage.setItem('mako.lyrics.timingPreferences.v1', JSON.stringify({ tagOffsetMs: 30 }));
    const migrated = loadTimingPreferences();
    expect(migrated.holdToClose).toBe(true);
    expect(migrated.holdThresholdMs).toBe(250);
    expect(migrated.showNextBeatHint).toBe(true);
    expect(migrated.tagOffsetMs).toBe(30);

    // 阈值范围裁剪 [80, 1500]
    expect(clampHoldThresholdMs(20)).toBe(80);
    expect(clampHoldThresholdMs(2400)).toBe(1500);
    expect(clampHoldThresholdMs(Number.NaN)).toBe(250);

    // 更新并持久化
    updateTimingPreferences({ holdToClose: false, holdThresholdMs: 320, showNextBeatHint: false });
    const reloaded = loadTimingPreferences();
    expect(reloaded.holdToClose).toBe(false);
    expect(reloaded.holdThresholdMs).toBe(320);
    expect(reloaded.showNextBeatHint).toBe(false);

    saveTimingPreferences(DEFAULT_TIMING_PREFERENCES);
  });
});

describe('打轴长音模式（短按连打与长按松手收尾共存）', () => {
  it('短按松手不收尾，保留当前拍由下一拍无缝衔接', async () => {
    const h = mountKeymap({ holdToClose: true, holdThresholdMs: 250 });

    h.setPlayheadUs(1_000_000);
    h.dispatchKey('keydown', 'j', 1000);
    h.setPlayheadUs(1_120_000);
    h.dispatchKey('keyup', 'j', 1120); // 120ms < 250ms

    await h.flush();
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]).toMatchObject({ type: 'lyrics.strikeBeat', openTarget: { tokenId: 'T0' } });
    expect(h.recorder.currentOpen?.target.tokenId).toBe('T0');

    // 下一次击键无缝关闭 T0 并开启 T1
    h.setPlayheadUs(1_300_000);
    h.dispatchKey('keydown', 'k', 1300);
    await h.flush();
    expect(h.sent[1]).toMatchObject({
      type: 'lyrics.strikeBeat',
      closeTarget: { tokenId: 'T0' },
      openTarget: { tokenId: 'T1' },
    });
  });

  it('长按超过阈值松手自动收尾、抑制系统连发并播放收尾按键音', async () => {
    const h = mountKeymap({ holdToClose: true, holdThresholdMs: 250, sound: true });

    h.setPlayheadUs(2_000_000);
    h.dispatchKey('keydown', 'j', 2000);

    // 长按期间的系统 repeat 事件应被拦截且不重复开拍
    const repeatEvent = h.dispatchKey('keydown', 'j', 2300, { repeat: true });
    expect(repeatEvent.defaultPrevented).toBe(true);

    h.setPlayheadUs(2_420_000);
    h.dispatchKey('keyup', 'j', 2420); // 420ms >= 250ms

    await h.flush();
    expect(h.sent.map(c => c.type)).toEqual(['lyrics.strikeBeat', 'lyrics.closeBeat']);
    expect(h.sent[1]).toMatchObject({ type: 'lyrics.closeBeat', target: { tokenId: 'T0' }, playheadUs: '2420000' });
    expect(h.recorder.currentOpen).toBeUndefined();
    expect(h.playFeedback).toHaveBeenNthCalledWith(1, DEFAULT_TIMING_PREFERENCES.strike, DEFAULT_TIMING_PREFERENCES.volume);
    expect(h.playFeedback).toHaveBeenNthCalledWith(2, DEFAULT_TIMING_PREFERENCES.close, DEFAULT_TIMING_PREFERENCES.volume);
  });

  it('J/K 轮指重叠时松开旧键不会误关新拍，松开新键超阈值后正常收尾', async () => {
    const h = mountKeymap({ holdToClose: true, holdThresholdMs: 250 });

    h.setPlayheadUs(1_000_000);
    h.dispatchKey('keydown', 'j', 1000); // T0

    h.setPlayheadUs(1_200_000);
    h.dispatchKey('keydown', 'k', 1200); // 关闭 T0，开启 T1

    h.setPlayheadUs(1_360_000);
    h.dispatchKey('keyup', 'j', 1360); // J 按住 360ms >= 250ms，但此时当前拍已是 T1

    await h.flush();
    expect(h.sent.map(c => c.type)).toEqual(['lyrics.strikeBeat', 'lyrics.strikeBeat']);
    expect(h.recorder.currentOpen?.target.tokenId).toBe('T1');

    h.setPlayheadUs(1_600_000);
    h.dispatchKey('keyup', 'k', 1600); // K 按住 400ms >= 250ms，关闭 T1
    await h.flush();
    expect(h.sent.map(c => c.type)).toEqual(['lyrics.strikeBeat', 'lyrics.strikeBeat', 'lyrics.closeBeat']);
    expect(h.sent[2]).toMatchObject({ target: { tokenId: 'T1' }, playheadUs: '1600000' });
  });

  it('关闭长音模式时，长按松手不自动收尾', async () => {
    const h = mountKeymap({ holdToClose: false, holdThresholdMs: 250 });
    h.setPlayheadUs(1_000_000);
    h.dispatchKey('keydown', 'j', 1000);
    h.setPlayheadUs(1_600_000);
    h.dispatchKey('keyup', 'j', 1600);
    await h.flush();
    expect(h.sent.map(c => c.type)).toEqual(['lyrics.strikeBeat']);
  });

  it('长按期间按 Backspace 撤回后松手不会误关', async () => {
    const h = mountKeymap({ holdToClose: true, holdThresholdMs: 250 });
    h.setPlayheadUs(1_000_000);
    h.dispatchKey('keydown', 'j', 1000);
    h.dispatchKey('keydown', 'Backspace', 1200, { code: 'Backspace' });
    h.setPlayheadUs(1_500_000);
    h.dispatchKey('keyup', 'j', 1500);
    await h.flush();
    expect(h.sent.map(c => c.type)).not.toContain('lyrics.closeBeat');
  });

  it('窗口失焦后松手不触发自动收尾', async () => {
    const h = mountKeymap({ holdToClose: true, holdThresholdMs: 250 });
    h.setPlayheadUs(1_000_000);
    h.dispatchKey('keydown', 'j', 1000);
    act(() => {
      window.dispatchEvent(new Event('blur'));
    });
    h.setPlayheadUs(1_500_000);
    h.dispatchKey('keyup', 'j', 1500);
    await h.flush();
    expect(h.sent.map(c => c.type)).toEqual(['lyrics.strikeBeat']);
  });

  it('暂停态播放头未前进时松手不产生 1ms 收尾', async () => {
    const h = mountKeymap({ holdToClose: true, holdThresholdMs: 250 });
    h.setPlayheadUs(1_000_000);
    h.dispatchKey('keydown', 'j', 1000);
    h.dispatchKey('keyup', 'j', 1500);
    await h.flush();
    expect(h.sent.map(c => c.type)).toEqual(['lyrics.strikeBeat']);
  });
});

describe('画布下一个轴点提示器与底栏长音提示', () => {
  function stageHarness(showNextBeatHint: boolean, holdToClose: boolean, tail = false,
    scrollMode: TimingPreferences['scrollMode'] = 'free', situation?: 'retry' | 'last' | 'line') {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const lines = [
      {
        id: 'L1',
        branchId: 'main',
        text: '瞳に',
        ruby: [],
        tokens: [
          { id: 'T0', lineId: 'L1', text: '瞳' },
          { id: 'T1', lineId: 'L1', text: 'に' },
        ],
      },
    ];
    if (tail) lines.push({ id: 'L2', branchId: 'main', text: '星', ruby: [], tokens: [{ id: 'T2', lineId: 'L2', text: '星' }] });
    if (situation === 'last') Object.assign(lines[0]!.tokens[1]!, { startUs: 40, endUs: 80, status: 'estimated' });
    const state = {
      lines,
      branchId: 'main',
      linesByBranch: { main: lines },
      selection: situation === 'line' ? { lineId: 'L1' } : tail ? { lineId: 'L2', tokenId: 'T2' } : { lineId: 'L1', tokenId: 'T1' },
      pendingCommands: 0,
      syncing: false,
    } as unknown as EditorState;
    const session = { state, supportsCommand: () => true } as unknown as EditorSession;
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    dispose.push(() => {
      act(() => root.unmount());
      host.remove();
    });
    const noop = () => {};
    const render = (patch: Partial<ComponentProps<typeof LyricsStageCanvas>> = {}) => act(() => {
      root.render(
        <LyricsStageCanvas
          state={state}
          session={session}
          marked={new Set()}
          mark={noop}
          index={indexLyrics(lines)}
          editTokens={null}
          setEditTokens={noop}
          performerMarkers={buildPerformerMarkers(undefined, lines, [])}
          mode="timing"
          audio={situation === 'line' ? { playheadUs: () => 0, timelineReset$: { subscribe: () => noop } } as unknown as AudioController : null}
          scrollMode={scrollMode}
          stageFontSize={42}
          showNextBeatHint={showNextBeatHint}
          holdToClose={holdToClose}
          openBeat={situation === 'line' ? null : { branchId: 'main', lineId: 'L1', tokenId: tail || situation === 'last' ? 'T1' : 'T0' }}
          recovering={situation === 'retry' ? { target: { branchId: 'main', lineId: 'L1', tokenId: 'T1' }, readyAtUs: 50, hasPrior: true } : null}
          onSelect={noop}
          openStageMenuRef={createRef()}
          inlineEditingLineId={null}
          onInlineEditLine={noop}
          onOpenRubyPopover={noop}
          lineActions={{ run: noop, openLink: noop }}
          onClearLineTiming={noop}
          openPerformers={noop}
          stageRootRef={createRef()}
          {...patch}
        />,
      );
    });
    render();
    return { host, render, state };
  }

  const mountStage = (...args: Parameters<typeof stageHarness>) => stageHarness(...args).host;

  it('末拍已有导入时间就不再提示收尾，估算、缺终点、无效和正在打拍仍各有标记', () => {
    const { host, render, state } = stageHarness(true, false);
    const line = state.lines[0]!;
    const ending = (status: 'imported' | 'estimated' | 'invalid' | undefined, open = false, timed = true) => {
      const tokens = [line.tokens[0]!, { ...line.tokens[1]!, startUs: 10, ...(timed ? { endUs: 100 } : {}), ...(status && { status }) }];
      const lines = [{ ...line, tokens }];
      render({
        state: { ...state, lines, linesByBranch: { main: lines }, selection: { lineId: 'L1', tokenId: 'T0' } },
        openBeat: open ? { branchId: 'main', lineId: 'L1', tokenId: 'T1' } : null,
      });
      return host.querySelectorAll<HTMLElement>('.st-dot')[1]!;
    };
    expect(ending('imported').title).toBe('已导入收尾时间');
    expect(ending(undefined).classList.contains('dot-closed')).toBe(true);
    expect(ending('estimated').classList.contains('dot-estimated')).toBe(true);
    expect(ending('imported', false, false).classList.contains('dot-phrase-hint')).toBe(true);
    expect(ending('invalid').classList.contains('dot-invalid')).toBe(true);
    expect(ending('imported', true).classList.contains('dot-live')).toBe(true);
  });

  it('复用未选中的打轴行时，仍同步行号、前后位置、回听状态、伴随翻译与演唱者', () => {
    const { host, render, state } = stageHarness(true, true, true);
    const row = () => host.querySelector<HTMLElement>('[data-stage-line="L1"]')!;
    render({ openBeat: null });
    expect(row().dataset.rel).toBe('past');
    expect(row().querySelector('.slg-num')?.textContent).toBe('01');
    render({ openBeat: null, timing: { needsWordTimes: true, recoveringId: 'L1' } });
    expect(row().querySelector('.status-icon')?.getAttribute('aria-label')).toBe('待补打');
    const main = [...state.lines].reverse();
    const companion = { ...main[0]!, branchId: 'translation', primaryLineId: 'L1', id: 'C1', text: '眼中' };
    const next: EditorState = { ...state, lines: main, primaryBranchId: 'main',
      branches: [
        { id: 'main', role: 'primary', name: '主歌词', timingMode: 'independent', lineCount: 2 },
        { id: 'translation', role: 'translation', name: '翻译', timingMode: 'followPrimary', lineCount: 1 },
      ],
      linesByBranch: { main, translation: [companion] } };
    render({ state: next, openBeat: null });
    expect(row().dataset.rel).toBe('future');
    expect(row().querySelector('.slg-num')?.textContent).toBe('02');
    expect(row().querySelector('.status-icon')).toBeNull();
    expect(row().querySelector('.stage-ghost')?.textContent).toContain('眼中');
    const singer = { id: 'p1', name: '主唱', color: { red: 10, green: 30, blue: 50, alpha: 255 } };
    const markers = { ...buildPerformerMarkers(undefined, main, []), lines: new Map([['L1', [singer]]]) };
    render({ state: next, openBeat: null, performerMarkers: markers });
    expect(row().querySelector('.performer-dots')?.getAttribute('aria-label')).toBe('主唱');
    render({ state: { ...next, linesByBranch: { main, translation: [{ ...companion, text: '眼眸' }] } },
      openBeat: null, performerMarkers: markers });
    expect(row().querySelector('.stage-ghost')?.textContent).toContain('眼眸');
    render({ state: next, openBeat: null, marked: new Set(['L1', 'L2']) });
    expect(row().querySelector('.slg-mark')).not.toBeNull();
    expect(row().querySelector('.performer-dots')).toBeNull();
    render({ state: next, openBeat: null });
    expect(row().querySelector('.slg-mark')).toBeNull();
    expect(row().querySelector('.stage-ghost')?.textContent).toContain('眼中');
  });

  it('缩放只校准跟随和锁定模式，跨句未收尾仍以正在录的字为中心', () => {
    let resize: () => void;
    const observe = vi.fn();
    vi.stubGlobal('ResizeObserver', class {
      constructor(fn: () => void) { resize = fn; }
      observe = observe;
      disconnect() {}
    });
    mountStage(true, true);
    expect(observe).not.toHaveBeenCalled();
    for (const mode of ['follow', 'lock'] as const) {
      const stage = mountStage(true, true, true, mode);
      const container = stage.querySelector<HTMLElement>('.lyrics-stage-scroll')!;
      const target = stage.querySelector<HTMLElement>('[data-stage-line="L1"] .is-open-beat')!;
      expect(observe).toHaveBeenCalledWith(container);
      Object.defineProperties(container, { clientHeight: { value: 200 }, scrollHeight: { value: 1000 } });
      vi.spyOn(target, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 300, 50, 80));
      const scroll = vi.spyOn(container, 'scrollTo').mockImplementation(() => {});
      resize!();
      expect(scroll).toHaveBeenCalledWith({ top: 240, behavior: 'auto' });
    }
  });

  it('整句选中时对准换行前的首拍，只标出下一拍，底栏仍编辑整句', () => {
    let resize: () => void;
    vi.stubGlobal('ResizeObserver', class {
      constructor(fn: () => void) { resize = fn; }
      observe() {}
      disconnect() {}
    });
    const stage = mountStage(true, true, false, 'follow', 'line');
    const container = stage.querySelector<HTMLElement>('.lyrics-stage-scroll')!;
    const first = stage.querySelector<HTMLElement>('[data-token-id="T0"]')!;
    Object.defineProperties(container, { clientHeight: { value: 200 }, scrollHeight: { value: 1000 } });
    vi.spyOn(first, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 250, 50, 80));
    const scroll = vi.spyOn(container, 'scrollTo').mockImplementation(() => {});
    resize!();
    expect(scroll).toHaveBeenCalledWith({ top: 190, behavior: 'auto' });
    expect(stage.querySelectorAll('.dot-next')).toHaveLength(1);
    expect(first.querySelector('.dot-next')).not.toBeNull();
    expect(stage.querySelector('.stage-tok.is-sel')).toBeNull();
    expect(stage.querySelector('.sf-timing')?.textContent).toContain('本行');
  });

  it('从歌词导航回到舞台时可直接空格播放，异步到达时不抢走正在输入的焦点', () => {
    const nav = document.body.appendChild(document.createElement('button'));
    const field = document.body.appendChild(document.createElement('input'));
    dispose.push(() => { nav.remove(); field.remove(); });
    nav.dataset.page = 'lyrics';
    nav.setAttribute('aria-current', 'page');
    nav.focus();
    const host = mountStage(true, false);
    expect(document.activeElement).toBe(host.querySelector('.lyrics-stage-shell'));
    field.focus();
    mountStage(true, false);
    expect(document.activeElement).toBe(field);
  });

  it('跨句末拍尚未收尾时保持视觉中心，精调仍明确指向下一句', () => {
    const stage = mountStage(true, true, true);
    expect(stage.querySelector<HTMLElement>('[data-stage-line="L1"]')?.dataset.rel).toBe('current');
    expect(stage.querySelector<HTMLElement>('[data-stage-line="L2"]')?.dataset.rel).toBe('future');
    expect(stage.querySelector('.stage-cue')?.textContent).toContain('待收尾');
    expect(stage.querySelector('.sf-lbl')?.textContent).toBe('下一句');
    expect(stage.querySelector('.sf-name')?.textContent).toBe('星');
    expect(stage.querySelector('.sf-timing')?.textContent).toContain('清除第 2 句时间');
  });

  it('撤回回听时只突出待补拍，不把上一拍标成正在录制；最后一拍暂停显示估算', () => {
    const retry = mountStage(true, false, false, 'free', 'retry');
    expect(retry.querySelector('.dot-live, .has-open-beat')).toBeNull();
    expect(retry.querySelector('.stage-tok.is-sel .st-base')?.textContent).toBe('に');
    expect(retry.querySelector('.sf-lbl')?.textContent).toBe('待补打');
    const last = mountStage(true, false, false, 'free', 'last');
    expect(last.querySelector('.sf-lbl')?.textContent).toBe('待收尾');
    expect(last.querySelector('.sf-timing')?.textContent).toContain('估算');
  });

  it('开启提示器时不附加 hide-next-beat-hint，关闭后仅隐藏画布淡色框并保留舞台下一拍文字提示', () => {
    const shown = mountStage(true, true);
    const shownShell = shown.querySelector('.lyrics-stage-shell')!;
    expect(shownShell.classList.contains('has-open-beat')).toBe(true);
    expect(shownShell.classList.contains('hide-next-beat-hint')).toBe(false);
    expect(shown.querySelector('.stage-cue')?.textContent).toContain('→ 下一拍 「に」');
    expect(shown.querySelector('.sf-lbl')?.textContent).toBe('下一拍');
    expect(shown.querySelector('.stage-footer')?.textContent).toContain('连打 / 长按收尾');

    const hidden = mountStage(false, false);
    const hiddenShell = hidden.querySelector('.lyrics-stage-shell')!;
    expect(hiddenShell.classList.contains('has-open-beat')).toBe(true);
    expect(hiddenShell.classList.contains('hide-next-beat-hint')).toBe(true);
    expect(hidden.querySelector('.stage-cue')?.textContent).toContain('→ 下一拍 「に」');
    expect(hidden.querySelector('.stage-footer')?.textContent).not.toContain('长按收尾');
  });
});
