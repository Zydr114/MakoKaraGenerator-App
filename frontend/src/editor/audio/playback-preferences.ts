const KEY = 'mako.audio.preservePitch.v1';
let sessionValue = true;

export function loadPreservePitch(): boolean {
  try {
    const storage = globalThis.localStorage;
    return storage ? storage.getItem(KEY) !== 'false' : sessionValue;
  } catch {
    return sessionValue;
  }
}

export function savePreservePitch(preserve: boolean): void {
  sessionValue = preserve;
  try {
    globalThis.localStorage?.setItem(KEY, String(preserve));
  } catch { /* Storage may be restricted; keep the current session choice. */ }
}
