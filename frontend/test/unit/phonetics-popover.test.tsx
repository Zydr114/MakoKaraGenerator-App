import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { PhoneticsPopover } from '../../src/editor/lyrics/PhoneticsPopover';
import { DEFAULT_TIMING_PREFERENCES } from '../../src/editor/phonetics/timing-preferences';
import type { EditorSession, EditorState } from '../../src/editor/session/editor-session';

const stubSession = {
  supportsCommand: () => true,
} as unknown as EditorSession;

const stubState = {
  branchId: 'main',
  branches: [{ id: 'main', name: '主歌词', language: 'ja' }],
  lines: [
    {
      id: 'l1',
      branchId: 'main',
      text: 'その手かざし触れればほら',
      tokens: [],
      ruby: [],
    },
  ],
  linesByBranch: {},
} as unknown as EditorState;

describe('PhoneticsPopover pure panel layout', () => {
  it('renders unified trigger button with dictionary readiness indicator', () => {
    const html = renderToStaticMarkup(
      <PhoneticsPopover
        session={stubSession}
        state={stubState}
        mode="timing"
        selectedLine={stubState.lines[0]}
        dictStatus={{ installed: true, backend: 'opfs' }}
        busy={false}
        prefs={DEFAULT_TIMING_PREFERENCES}
        languages={{}}
        onUpdatePrefs={() => {}}
        onLanguage={() => {}}
        onPrepare={() => {}}
        onSplitOnly={() => {}}
        onFuriganaOnly={() => {}}
        onResplitLine={() => {}}
        onResplitBranch={() => {}}
        onOpenDictManager={() => {}}
      />,
    );
    expect(html).toContain('切分与注音');
    expect(html).toContain('lt-dict-dot ready');
  });

  it('does not attach the narrow scrollable dropdown .popover class or any scrollbar CSS', () => {
    const tsx = readFileSync(resolve(import.meta.dirname, '../../src/editor/lyrics/PhoneticsPopover.tsx'), 'utf8');
    const css = readFileSync(resolve(import.meta.dirname, '../../src/editor/lyrics/phonetics-popover.css'), 'utf8');

    // Must not inherit controls.css .popover (max-width: 360px; overflow: auto)
    expect(tsx).toContain('<Popover className="pp-popover"');
    expect(tsx).not.toMatch(/className="(?:[^"]*\s)?popover(?:\s|")/);

    // Pure panel: never allow horizontal or vertical scrollbars
    expect(css).not.toMatch(/overflow(?:-[xy])?\s*:\s*(?:auto|scroll)\b/);
    expect(css).toMatch(/\.pp-popover\s*\{[^}]*overflow:\s*visible;/s);
    expect(css).toMatch(/\.pp-dialog\s*\{[^}]*overflow:\s*visible;/s);
  });

  it('removes filler copy and models scope and split/ruby actions as orthogonal M3 controls', () => {
    const tsx = readFileSync(resolve(import.meta.dirname, '../../src/editor/lyrics/PhoneticsPopover.tsx'), 'utf8');

    // No meaningless filler copy
    expect(tsx).not.toContain('一键切换常用规则');
    expect(tsx).not.toContain('自动保存');
    expect(tsx).not.toContain('pp-preview-note');

    // Orthogonal M3 scope segmented control + parallel peer actions + single primary filled action
    expect(tsx).toContain('<Segmented<ActionScope>');
    expect(tsx).toContain("variant=\"outlined\"");
    expect(tsx).toContain('仅切分');
    expect(tsx).toContain('仅注音');
    expect(tsx).toContain('切分并注音');

    // Consistent scope wording for advanced resplit dialogs
    expect(tsx).toContain('手动重切当前行…');
    expect(tsx).toContain('按规则重切整个来源…');
  });
});
