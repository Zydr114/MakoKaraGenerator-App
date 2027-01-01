import { ObservableValue, type MakoClient } from '../../src/client';
import { AppearanceStore } from '../../src/editor/appearance/appearance-store';
import type { EditorLine } from '../../src/editor/model/lyrics';
import type { EditorNotice, EditorSession } from '../../src/editor/session/editor-session';
import { revision, type CanonicalStyle, type SceneTextAppearance, type ProjectResolvedStyleResponse, type ProjectCommand } from '../../src/protocol';

export const line = (id: string, tokens: string[]): EditorLine => ({
  branchId: 'main',
  id,
  text: tokens.join(''),
  tokens: tokens.map((text, i) => ({ id: `${id}-t${i}`, lineId: id, text })),
  ruby: [],
});
export const LINES = [line('l1', ['朝', 'の']), line('l2', ['空']), line('l3', ['風']), line('l4', ['君'])];
export const BRANCHES = [{ id: 'main', name: '主歌词', role: 'primary' as const, timingMode: 'independent' as const, lineCount: 4 }];
export const BY_BRANCH = { main: LINES };

/** 只有外观状态用到的会话成员：命令按 reply 的设定成功或以 404 拒绝（模板库修订对不上）。 */
export function fakeSession(options: {
  lines?: EditorLine[];
  readOnly?: boolean;
  supportsCommand?: EditorSession['supportsCommand'];
  effectPackages?: Partial<MakoClient['effectPackages']>;
  preview?: Partial<MakoClient['preview']>;
  templates?: Partial<MakoClient['templates']>;
  projects?: Partial<MakoClient['projects']>;
  supports?: (feature: string) => boolean;
  hasOnlyTimingChanges?: EditorSession['hasOnlyTimingChanges'];
  hasOnlyBackgroundChanges?: EditorSession['hasOnlyBackgroundChanges'];
} = {}) {
  const state$ = new ObservableValue({
    summary: { projectRevision: '0', canUndo: false, isReadOnly: !!options.readOnly },
    branchId: 'main',
    branches: BRANCHES,
    lines: options.lines ?? LINES,
    linesByBranch: { main: options.lines ?? LINES },
    notice: undefined as EditorNotice | undefined,
  });
  const commands: ProjectCommand[] = [];
  const control = { reply: 'ok' as 'ok' | 'stale' };
  const session = {
    navigationRange: undefined as EditorSession['navigationRange'],
    shareLineRange(lineIds: readonly string[], anchorId = lineIds[0]!) {
      this.navigationRange = lineIds.length > 1 ? { branchId: this.state.branchId, lineIds, anchorId } : undefined;
    },
    state$,
    get state() {
      return state$.get();
    },
    projectSessionId: 's1',
    historyRevision: undefined as string | undefined,
    get latestRevision() {
      return state$.get().summary.projectRevision;
    },
    hasOnlyTimingChanges: options.hasOnlyTimingChanges ?? (() => false),
    hasOnlyBackgroundChanges: options.hasOnlyBackgroundChanges ?? (() => false),
    supportsCommand: options.supportsCommand ?? (() => true),
    supports: options.supports ?? (() => false),
    selectBranch: () => undefined,
    select: () => undefined,
    notify: (notice: EditorNotice) => state$.set({ ...state$.get(), notice }),
    async command(command: ProjectCommand) {
      commands.push(command);
      if (control.reply === 'stale') {
        state$.set({ ...state$.get(), notice: { level: 'error', message: '操作被拒绝', code: 'resourceNotFound' } });
        return undefined;
      }
      const projectRevision = String(Number(state$.get().summary.projectRevision) + 1);
      if (command.type === 'history.undo' || command.type === 'history.redo') this.historyRevision = projectRevision;
      state$.set({ ...state$.get(), summary: { ...state$.get().summary, projectRevision, canUndo: true } });
      return { changed: true, projectRevision };
    },
    undo() {
      return session.command({ type: 'history.undo' });
    },
  };
  const client = {
    effectPackages: options.effectPackages,
    preview: { runtimeInfo: () => new Promise(() => undefined), ...options.preview },
    ...(options.templates ? { templates: options.templates } : {}),
    ...(options.projects ? { projects: options.projects } : {}),
  } as unknown as MakoClient;
  return { client, store: new AppearanceStore(client, session as unknown as EditorSession), commands, control, session };
}

export const GROUP_APPEARANCE: SceneTextAppearance = {
  typography: { fontFamilyName: null, fallbackFamilyNames: [], fontSizePx: 48, fontWeight: 400, isBold: false, isItalic: false, letterSpacingPx: 0 },
  pending: { fill: { kind: 'solid', color: { red: 255, green: 255, blue: 255, alpha: 255 } }, strokes: [], shadow: null, glow: null },
  elapsed: { fill: { kind: 'solid', color: { red: 255, green: 0, blue: 0, alpha: 255 } }, strokes: { kind: 'follow' }, shadow: { kind: 'follow' }, glow: { kind: 'follow' } },
  opacity: 1,
};

export const STYLE: CanonicalStyle = {
  typography: { ...GROUP_APPEARANCE.typography, fontFamilyName: 'Noto Sans CJK JP', fallbackFamilyNames: ['Arial'] },
  ruby: { relativeScale: null, gapPx: null },
  unsung: { fill: { kind: 'solid', color: { red: 255, green: 255, blue: 255, alpha: 255 } }, strokes: [], shadow: null, glow: null },
  sung: { fill: { kind: 'solid', color: { red: 255, green: 0, blue: 0, alpha: 255 } }, strokes: { kind: 'follow' }, shadow: { kind: 'follow' }, glow: { kind: 'follow' } },
  wipe: { featherRatio: 0, highlight: null },
  verticalCenterRatio: 0.5,
  horizontalAlignment: 'center',
  opacity: 1,
  scale: 1,
};

export function resolvedResponse(style: CanonicalStyle, rev = revision('0')): ProjectResolvedStyleResponse {
  return { projectSessionId: 's1', projectRevision: rev, context: {
    contextKind: 'project', branchId: null, nodeId: null, clipId: null, containerId: null, lineId: null, tokenId: null, textNodeId: null, nodePath: [],
  }, style, definition: style, evaluationDiagnostics: [], hasExpressions: false, effectivePerformers: [], sources: [], resolution: 'staticPresetHierarchy', finalPixelAppearance: false, protocolVersion: '1' };
}
