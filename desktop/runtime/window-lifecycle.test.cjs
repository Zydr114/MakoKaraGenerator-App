'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const vm = require('node:vm');
const { createWindowLifecycle } = require('./window-lifecycle.cjs');

const pageUrl = 'http://127.0.0.1:5180';
const crash = { reason: 'crashed' };

function fixture({ dirty = false, probe, answer = 1, dialog, reload, acceptance = false, delay, probeTimeoutMs } = {}) {
  const events = [];
  const dialogs = [];
  const errors = [];
  const page = new EventTarget();
  if (dirty) page.addEventListener('beforeunload', (event) => event.preventDefault());
  const window = {
    isDestroyed: () => false,
    webContents: {
      executeJavaScript(script) {
        events.push('probe');
        return probe ? probe() : Promise.resolve(vm.runInNewContext(script, { window: page, Event }));
      },
    },
  };
  const state = { window, closing: false };
  const lifecycle = createWindowLifecycle({
    getWindow: () => state.window,
    isClosing: () => state.closing,
    showMessageBox(parent, options) {
      assert.equal(parent, window);
      events.push('dialog');
      dialogs.push(options);
      return dialog ? dialog() : Promise.resolve({ response: answer });
    },
    closeApp() { events.push('close'); state.closing = true; },
    isolatePreview(code) { events.push(code); },
    isAcceptanceMode: () => acceptance,
    getPageUrl: () => pageUrl,
    reloadWindow(parent, url) {
      assert.equal(parent, window);
      assert.equal(url, pageUrl);
      events.push('reload');
      return reload?.();
    },
    reportError(message, error) { errors.push([message, error]); },
    delay, probeTimeoutMs,
  });
  return { lifecycle, events, state, dialogs, errors };
}

function assertWarning(dialog, buttons) {
  assert.equal(dialog.type, 'warning');
  assert.deepEqual(dialog.buttons, buttons);
  assert.equal(dialog.defaultId, 1);
  assert.equal(dialog.cancelId, 1);
}

test('a clean beforeunload probe closes immediately and cancels its three-second timer', async () => {
  let timerSignal;
  const { lifecycle, events } = fixture({
    delay(ms, value, { signal }) {
      assert.equal(ms, 3000);
      timerSignal = signal;
      return new Promise(() => {});
    },
  });
  await lifecycle.requestClose();
  assert.deepEqual(events, ['probe', 'close']);
  assert.equal(timerSignal.aborted, true);
});

for (const answer of [1, 0]) {
  test(`dirty close asks before exiting (response ${answer})`, async () => {
    const { lifecycle, events, dialogs } = fixture({ dirty: true, answer });
    await lifecycle.requestClose();
    assertWarning(dialogs[0], ['退出', '取消']);
    assert.deepEqual(events, answer === 0 ? ['probe', 'dialog', 'close'] : ['probe', 'dialog']);
  });

  test(`a timed-out probe requires explicit force quit (response ${answer})`, async () => {
    const late = Promise.withResolvers();
    const { lifecycle, events, dialogs } = fixture({ probe: () => late.promise, probeTimeoutMs: 5, answer });
    await lifecycle.requestClose();
    late.resolve(false);
    await late.promise;
    assertWarning(dialogs[0], ['强制退出', '继续等待']);
    assert.equal(dialogs[0].message, '页面暂时无响应，无法确认是否有未保存的修改');
    assert.deepEqual(events, answer === 0 ? ['probe', 'dialog', 'close'] : ['probe', 'dialog']);
  });
}

for (const [name, probe] of [
  ['throws', () => { throw new Error('renderer unavailable'); }],
  ['rejects', () => Promise.reject(new Error('renderer unavailable'))],
]) {
  test(`a probe that ${name} leaves the window open on cancel`, async () => {
    const { lifecycle, events, dialogs } = fixture({ probe });
    await lifecycle.requestClose();
    assertWarning(dialogs[0], ['强制退出', '继续等待']);
    assert.match(dialogs[0].message, /无法确认是否有未保存的修改/);
    assert.deepEqual(events, ['probe', 'dialog']);
  });
}

function electronEvent(properties) {
  return { defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, ...properties };
}

test('before-quit checks a live editor and allows an ongoing shutdown', async () => {
  const { lifecycle, state, events, dialogs } = fixture({ dirty: true });
  const quit = electronEvent();
  await lifecycle.onBeforeQuit(quit);
  assert.equal(quit.defaultPrevented, true);
  assertWarning(dialogs[0], ['退出', '取消']);
  assert.deepEqual(events, ['probe', 'dialog']);
  state.closing = true;
  const shutdown = electronEvent();
  await lifecycle.onBeforeQuit(shutdown);
  assert.equal(shutdown.defaultPrevented, false);
  assert.deepEqual(events, ['probe', 'dialog']);
});

test('before-quit closes directly during splash or after the main window was destroyed', async () => {
  for (const window of [undefined, { isDestroyed: () => true }]) {
    const { lifecycle, events, state } = fixture();
    state.window = window;
    const quit = electronEvent();
    await lifecycle.onBeforeQuit(quit);
    assert.equal(quit.defaultPrevented, true);
    assert.deepEqual(events, ['close']);
  }
});

test('window close and before-quit share one open dialog and allow a retry after cancel', async () => {
  const shown = Promise.withResolvers();
  const choice = Promise.withResolvers();
  const { lifecycle, events } = fixture({
    dirty: true,
    dialog() { shown.resolve(); return choice.promise; },
  });
  const first = lifecycle.requestClose();
  await shown.promise;
  const quit = electronEvent();
  const second = lifecycle.onBeforeQuit(quit);
  assert.equal(quit.defaultPrevented, true);
  assert.deepEqual(events, ['probe', 'dialog']);
  choice.resolve({ response: 1 });
  await Promise.all([first, second]);
  await lifecycle.requestClose();
  assert.deepEqual(events, ['probe', 'dialog', 'probe', 'dialog']);
});

test('renderer loss in acceptance mode only isolates preview', async () => {
  const { lifecycle, events } = fixture({ acceptance: true });
  await lifecycle.onRenderProcessGone(crash);
  assert.deepEqual(events, ['gpuRendererLost']);
});

for (const answer of [0, 1]) {
  test(`renderer loss offers native recovery after isolating preview (response ${answer})`, async () => {
    const { lifecycle, events, dialogs } = fixture({ answer });
    await lifecycle.onRenderProcessGone(crash);
    const [dialog] = dialogs;
    assert.equal(dialog.type, 'error');
    assert.match(dialog.message, /编辑器界面意外中止/);
    assert.deepEqual(dialog.buttons, ['重新加载界面', '退出应用']);
    assert.equal(dialog.defaultId, 0);
    assert.equal(dialog.cancelId, 1);
    assert.deepEqual(events, ['gpuRendererLost', 'dialog', answer === 0 ? 'reload' : 'close']);
  });
}

test('clean exits and shutdown skip renderer recovery', async () => {
  const { lifecycle, state, events } = fixture();
  await lifecycle.onRenderProcessGone({ reason: 'clean-exit' });
  state.closing = true;
  await lifecycle.onRenderProcessGone(crash);
  assert.deepEqual(events, []);
});

test('repeated crashes and quit requests cannot stack dialogs during recovery', async () => {
  const choice = Promise.withResolvers();
  const { lifecycle, events } = fixture({ dialog: () => choice.promise });
  const first = lifecycle.onRenderProcessGone(crash);
  await lifecycle.onRenderProcessGone(crash);
  await lifecycle.onBeforeQuit(electronEvent());
  assert.deepEqual(events, ['gpuRendererLost', 'dialog']);
  choice.resolve({ response: 0 });
  await first;
  assert.deepEqual(events, ['gpuRendererLost', 'dialog', 'reload']);
});

test('a crash during close confirmation waits for the existing choice', async () => {
  const shown = Promise.withResolvers();
  const choice = Promise.withResolvers();
  const { lifecycle, events } = fixture({
    dirty: true,
    dialog() { shown.resolve(); return choice.promise; },
  });
  const close = lifecycle.requestClose();
  await shown.promise;
  const recovery = lifecycle.onRenderProcessGone(crash);
  assert.deepEqual(events, ['probe', 'dialog', 'gpuRendererLost']);
  choice.resolve({ response: 0 });
  await Promise.all([close, recovery]);
  assert.deepEqual(events, ['probe', 'dialog', 'gpuRendererLost', 'close']);
});

test('recovery load failure reports the error and shuts down', async () => {
  const error = new Error('load failed');
  const { lifecycle, events, errors } = fixture({ answer: 0, reload: () => Promise.reject(error) });
  await lifecycle.onRenderProcessGone(crash);
  assert.deepEqual(events, ['gpuRendererLost', 'dialog', 'reload', 'close']);
  assert.deepEqual(errors, [['编辑器界面恢复失败', error]]);
});

test('only the single exact main-process recovery navigation can pass the guard', async () => {
  const loaded = Promise.withResolvers();
  const started = Promise.withResolvers();
  function blocked(properties) {
    const event = electronEvent({ url: new URL(pageUrl).href, isMainFrame: true, initiator: null, ...properties });
    lifecycle.onWillNavigate(event);
    return event.defaultPrevented;
  }
  const { lifecycle, errors } = fixture({
    answer: 0,
    reload() {
      started.resolve();
      assert.equal(blocked({ url: 'https://example.com/' }), true);
      assert.equal(blocked({ url: pageUrl + '/other' }), true);
      assert.equal(blocked({ isMainFrame: false }), true);
      assert.equal(blocked({ initiator: {} }), true);
      assert.equal(blocked(), false);
      assert.equal(blocked(), true);
      return loaded.promise;
    },
  });
  assert.equal(blocked(), true);
  const recovery = lifecycle.onRenderProcessGone(crash);
  await started.promise;
  assert.equal(blocked(), true);
  loaded.resolve();
  await recovery;
  assert.deepEqual(errors, []);
  assert.equal(blocked(), true);
});

test('loadURL without a navigation event leaves no permission during asynchronous loading', async () => {
  const loaded = Promise.withResolvers();
  const started = Promise.withResolvers();
  const { lifecycle, events } = fixture({ answer: 0, reload() { started.resolve(); return loaded.promise; } });
  const recovery = lifecycle.onRenderProcessGone(crash);
  await started.promise;
  const event = electronEvent({ url: new URL(pageUrl).href, isMainFrame: true, initiator: null });
  lifecycle.onWillNavigate(event);
  assert.equal(event.defaultPrevented, true);
  await lifecycle.onBeforeQuit(electronEvent());
  assert.deepEqual(events, ['gpuRendererLost', 'dialog', 'reload', 'probe', 'close']);
  loaded.resolve();
  await recovery;
});
