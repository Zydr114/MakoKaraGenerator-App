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
});
