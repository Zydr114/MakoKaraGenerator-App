'use strict';

(function initSplash() {
  const versionEl = document.getElementById('splash-version');
  const statusEl = document.getElementById('splash-status');

  function resolveLocale(preferred) {
    const candidates = [];
    if (typeof preferred === 'string' && preferred.trim()) candidates.push(preferred.trim());
    if (typeof navigator !== 'undefined') {
      if (Array.isArray(navigator.languages)) candidates.push(...navigator.languages);
      if (navigator.language) candidates.push(navigator.language);
    }
    for (const raw of candidates) {
      const tag = String(raw || '').trim().toLowerCase().replace(/_/g, '-');
      if (tag === 'zh' || tag.startsWith('zh-')) return 'zh-CN';
      if (tag === 'en' || tag.startsWith('en-')) return 'en';
      if (tag === 'ja' || tag.startsWith('ja-')) return 'ja';
    }
    return 'zh-CN';
  }

  function applyState(state) {
    if (!state || typeof state !== 'object') return;
    if (typeof state.locale === 'string' && state.locale.trim()) {
      document.documentElement.lang = resolveLocale(state.locale);
    }
    if (typeof state.version === 'string' && state.version.trim() && versionEl) {
      versionEl.textContent = `v${state.version.trim().replace(/^v/i, '')}`;
    }
    if (typeof state.text === 'string' && state.text.trim() && statusEl) {
      statusEl.textContent = state.text.trim();
    }
  }

  const params = new URLSearchParams(window.location.search);
  document.documentElement.lang = resolveLocale(params.get('lang'));
  applyState({
    version: params.get('v') || undefined,
    text: params.get('text') || undefined,
    locale: params.get('lang') || undefined,
  });

  if (window.makoSplash && typeof window.makoSplash.onState === 'function') {
    window.makoSplash.onState(applyState);
  }
})();
