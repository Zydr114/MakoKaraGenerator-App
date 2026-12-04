'use strict';

const { setTimeout: sleep } = require('node:timers/promises');

const beforeUnloadProbe = "!window.dispatchEvent(new Event('beforeunload', {cancelable: true}))";

function createWindowLifecycle({
  getWindow, isClosing, showMessageBox, closeApp, isolatePreview, isAcceptanceMode,
  getPageUrl, reloadWindow, reportError = console.error, delay = sleep, probeTimeoutMs = 3000,
}) {
  let closeRequest = null;
  let recoveryStage = null;
  let recoveryNavigationUrl = null;

  async function probeBeforeUnload(window) {
    const timeout = new AbortController();
    try {
      return await Promise.race([
        window.webContents.executeJavaScript(beforeUnloadProbe, true),
        delay(probeTimeoutMs, null, { signal: timeout.signal }),
      ]);
    } catch {
      return null;
    } finally {
      timeout.abort();
    }
  }

  async function confirmClose(window) {
    if (!window || window.isDestroyed()) return closeApp();
    const blocked = await probeBeforeUnload(window);
    if (isClosing()) return;
    if (blocked !== false && !window.isDestroyed()) {
      const dirty = blocked === true;
      try {
        const { response } = await showMessageBox(window, {
          type: 'warning', title: 'MakoKara Generator', noLink: true, defaultId: 1, cancelId: 1,
          buttons: dirty ? ['退出', '取消'] : ['强制退出', '继续等待'],
          message: dirty ? '还有没保存的修改' : '页面暂时无响应，无法确认是否有未保存的修改',
          detail: dirty ? '工程、样式库模板或作者草稿有改动还没保存，现在退出会丢掉这些改动。'
            : '强制退出可能丢失未保存的修改。',
        });
        if (response !== 0) return;
      } catch (error) {
        reportError('无法显示退出确认框', error);
        return;
      }
    }
    if (!isClosing()) await closeApp();
  }

  function requestClose() {
    if (isClosing() || recoveryStage === 'confirm') return;
    closeRequest ??= confirmClose(getWindow()).finally(() => { closeRequest = null; });
    return closeRequest;
  }

  function onBeforeQuit(event) {
    if (isClosing()) return;
    event.preventDefault();
    return requestClose();
  }

  function onWillNavigate(event) {
    if (recoveryNavigationUrl !== null && event.isMainFrame && !event.initiator &&
        event.url === recoveryNavigationUrl) {
      recoveryNavigationUrl = null;
      return;
    }
    event.preventDefault();
  }

  function loadRecoveryPage(window) {
    const url = getPageUrl();
    recoveryNavigationUrl = new URL(url).href;
    try {
      return reloadWindow(window, url);
    } finally {
      // Electron 45 loadURL skips will-navigate. Never leave a permit for page events
      // arriving later while the new document is loading.
      recoveryNavigationUrl = null;
    }
  }

  async function onRenderProcessGone(details) {
    if (isClosing() || details?.reason === 'clean-exit' || recoveryStage) return;
    recoveryStage = 'confirm';
    try {
      isolatePreview('gpuRendererLost');
      if (isAcceptanceMode()) return;
      if (closeRequest) await closeRequest;
      const window = getWindow();
      if (isClosing() || !window || window.isDestroyed()) return;
      const { response } = await showMessageBox(window, {
        type: 'error', title: '编辑器界面意外中止', message: '编辑器界面意外中止，无法继续编辑。',
        detail: '可以重新加载界面，或退出应用。未保存的修改可能已丢失。',
        buttons: ['重新加载界面', '退出应用'], defaultId: 0, cancelId: 1, noLink: true,
      });
      if (isClosing() || window.isDestroyed()) return;
      if (response === 0) {
        recoveryStage = 'reload';
        await loadRecoveryPage(window);
      } else {
        await closeApp();
      }
    } catch (error) {
      if (!isClosing()) {
        reportError('编辑器界面恢复失败', error);
        await closeApp();
      }
    } finally {
      recoveryStage = null;
    }
  }

  return { requestClose, onBeforeQuit, onWillNavigate, onRenderProcessGone };
}

module.exports = { createWindowLifecycle };
