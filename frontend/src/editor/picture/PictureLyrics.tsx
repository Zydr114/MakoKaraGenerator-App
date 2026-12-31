import { useEffect, useState, type ReactNode } from 'react';
import type { AudioController } from '../audio/audio-controller';
import { removeLines } from '../lyrics/remove-lines';
import { clipTarget, lineTarget, MAX_TARGETS, targetKey, type AppearanceTarget } from '../model/appearance-targets';
import { isTimed } from '../model/lyrics';
import { clipName, lineRange, lineRangeText } from '../model/orchestration';
import { clipLabel } from '../model/orchestration-clip-members';
import { ClipMemberMenuItems, runClipMemberAction } from '../orchestration/ClipMemberViews';
import type { usePictureOrchestration } from '../orchestration/OrchestrationPanels';
import type { OrchestrationStore } from '../orchestration/orchestration-store';
import type { EditorSession } from '../session/editor-session';
import { Button, IconButton } from '../ui/Button';
import { isEditing } from '../ui/is-editing';
import { ContextMenu, MenuItem, MenuSection, MenuSeparator } from '../ui/Menu';
import type { PictureSelection } from './picture-selection';

type Parts = ReturnType<typeof usePictureOrchestration>;
interface Props {
  children: ReactNode;
  session: EditorSession;
  audio: AudioController | null;
  selection: PictureSelection;
  store: OrchestrationStore;
  parts: Pick<Parts, 'view' | 'state' | 'clips' | 'clipControls' | 'leadInActions' | 'layoutBlock' | 'layoutBusy' | 'newManualClip'>;
}

interface OpenMenu {
  at: HTMLElement | { x: number; y: number };
  anchor: HTMLElement;
  index: boolean;
  revision: EditorSession['latestRevision'];
  focus: PictureSelection['focus'];
  source: string;
  targets: readonly AppearanceTarget[];
}

// 目标键中的 ID 可以包含斜杠。只在打开菜单时匹配完整键，不拆字符串猜来源。
function contextTargets(parts: Props['parts'], selected: readonly AppearanceTarget[], key: string) {
  if (selected.some(t => targetKey(t) === key)) return selected;
  if (key.startsWith('line:')) {
    for (const lines of Object.values(parts.state.linesByBranch)) {
      const line = lines.find(item => targetKey(lineTarget(item)) === key);
      if (line) return [lineTarget(line)];
    }
  } else if (key.startsWith('clip:') && parts.view.model) {
    for (const program of parts.view.model.programByBranch.values()) {
      const clip = program.clips?.find(item => targetKey(clipTarget(program.branchId, item.id)) === key);
      if (clip) return [clipTarget(program.branchId, clip.id)];
    }
  }
  return undefined;
}

export function PictureLyrics(props: Props) {
  const { session, selection, parts } = props;
  const { view, clips } = parts;
  const [menu, setMenu] = useState<OpenMenu>();
  const open = (anchor: Element, targets: readonly AppearanceTarget[], index = false, point?: { x: number; y: number }) => {
    if (!(anchor instanceof HTMLElement)) return;
    anchor.focus({ preventScroll: true });
    setMenu({ at: point ?? anchor, anchor, targets, index, focus: selection.focus,
      source: view.branchId, revision: session.latestRevision });
  };
  const openTree = (el: EventTarget, point?: { x: number; y: number }) => {
    if (!(el instanceof Element)) return false;
    const tree = el.closest<HTMLElement>('.atree');
    if (!tree) return false;
    const row = el.closest<HTMLElement>('[data-target-key]');
    const key = row?.dataset.targetKey;
    const targets = key ? contextTargets(parts, selection.targets, key) : [];
    if (!targets) return false;
    open(row ?? tree, targets, false, point);
    return true;
  };
  const current = menu && menu.source === view.branchId && menu.focus === selection.focus && menu.revision === session.latestRevision;
  useEffect(() => {
    if (menu && !current) {
      setMenu(undefined);
      session.notify({ level: 'info', message: '工程或选区已变化，请重新打开菜单。' });
    }
  }, [menu, current, session]);
  useEffect(() => {
    const anchor = menu?.anchor;
    if (!anchor?.hasAttribute('data-target-key')) return;
    anchor.classList.add('menu-target');
    return () => anchor.classList.remove('menu-target');
  }, [menu]);

  return <div className="picture-lyrics-panel" onContextMenu={event => {
    if (!isEditing(event.nativeEvent) && openTree(event.target, { x: event.clientX, y: event.clientY })) event.preventDefault();
  }} onKeyDown={event => {
    if ((event.key === 'ContextMenu' || event.shiftKey && event.key === 'F10') &&
      !isEditing(event.nativeEvent) && openTree(event.target)) event.preventDefault();
  }}>
    <div className="picture-lyric-tools">
      <Button size="sm" variant="text" trailingIcon="arrow_drop_down" aria-haspopup="menu" aria-expanded={!!menu?.index}
        onPress={event => open(event.target, selection.targets, true)}>歌词片段 {clips.length}</Button>
      <span className="spacer" />
      <IconButton size="sm" icon="more_horiz" label="更多歌词操作" aria-haspopup="menu"
        onPress={event => open(event.target, selection.targets)} />
    </div>
    {props.children}
    {menu && current && <LyricsMenu {...props} menu={menu} close={() => setMenu(undefined)} />}
  </div>;
}

function LyricsMenu({ session, audio, selection, parts, store, menu, close }: Props & { menu: OpenMenu; close: () => void }) {
  const { view, state, clips } = parts;
  const { targets } = menu;
  const first = targets[0];
  const branchId = !menu.index && first && 'branchId' in first ? first.branchId : view.branchId;
  const model = view.model;
  const program = model?.programByBranch.get(branchId);
  const controls = parts.clipControls(branchId);
  const lines = state.linesByBranch[branchId] ?? [];
  const ids = targets.flatMap(t => t.kind === 'line' ? [t.lineId] : []);
  const mixed = ids.length > 0 && targets.some(t => t.kind !== 'line' || t.branchId !== branchId);
  const range = !mixed && ids.length ? lineRange(lines, ids) : undefined;
  const line = range?.count === 1 ? lines[range.first - 1] : undefined;
  const member = line && program?.clips?.find(c => c.lineIds.includes(line.id));
  const lead = line && store.lineLeadInAction(branchId, line.id);
  const clip = first?.kind === 'clip' && targets.length === 1 && !menu.index
    ? program?.clips?.find(c => c.id === first.clipId) : undefined;
  const clipMenu = model && program && clip && {
    ...controls, model, program, lines, clip, label: clipLabel(program, lines, clip),
    canSelectLines: clip.lineIds.length <= MAX_TARGETS,
    onSelectLines: () => selection.lines(clip.lineIds, clip.lineIds[0], branchId),
  };
  const busy = parts.layoutBusy || view.revision !== menu.revision;
  const createBlock = mixed ? '请选择同一来源的歌词。' : controls.actions.block;
  const layoutBlock = range && !range.contiguous ? '请选择连续的歌词。' : parts.layoutBlock;
  const canLocate = audio && line && isTimed(line) && line.startUs < Math.min(audio.state.durationUs, line.endUs);
  const removeLabel = line && range ? `删除第 ${range.first} 句` : `删除选中的 ${ids.length} 句`;
  const span = clip && lineRange(lines, clip.lineIds);
  const title = range ? lineRangeText(range) : mixed ? `跨来源 · ${ids.length} 句` : undefined;
  const action = (key: string | number) => {
    close();
    if (session.latestRevision !== menu.revision || store.state.branchId !== menu.source || selection.focus !== menu.focus) {
      session.notify({ level: 'info', message: '工程或选区已变化，请重新打开菜单。' });
      return;
    }
    if (clipMenu) {
      if (key === 'adjust' || key === 'split') selection.choose(targets);
      runClipMemberAction(clipMenu, key);
    } else if (key === 'new' && !createBlock && !busy) {
      if (range) {
        selection.choose(targets);
        controls.actions.onNew();
      } else parts.newManualClip();
    } else if (key === 'locate' && canLocate) {
      selection.choose(targets);
      audio.pause();
      audio.seek(Math.floor(line.startUs + (Math.min(line.endUs, audio.state.durationUs) - line.startUs) * .8));
    } else if (key === 'member' && member) {
      selection.choose([clipTarget(branchId, member.id)]);
    } else if (key === 'leadIn' && line && lead && !lead.block) {
      if (lead.existing) selection.selectLeadIn(lead.existing.id, branchId);
      else {
        selection.choose(targets);
        parts.leadInActions.onAdd(line.id);
      }
    } else if (key === 'layout' && !layoutBlock && !busy && range) {
      selection.choose(targets);
      store.openLayout();
    } else if (key === 'remove' && range && range.count === ids.length) {
      void removeLines(session, branchId, range.lineIds, { headline: removeLabel + '？' });
    } else if (menu.index) {
      const item = clips.find(c => 'jump:' + c.id === key);
      if (item) selection.choose([clipTarget(view.branchId, item.id)]);
    }
  };
  const create = <MenuItem id="new" icon="add" disabled={busy || !!createBlock} description={createBlock}>新建歌词片段…</MenuItem>;
  return <ContextMenu at={menu.at} label={menu.index ? '歌词片段' : '歌词操作'} onClose={close} onAction={action}>
    {menu.index ? <>
      {create}
      {!!clips.length && <MenuSeparator />}
      {clips.map((item, i) => {
        const span = lineRange(lines, item.lineIds);
        return <MenuItem key={item.id} id={'jump:' + item.id} description={span && lineRangeText(span)}>{clipName(item, i + 1)}</MenuItem>;
      })}
    </> : clipMenu ? <ClipMemberMenuItems {...clipMenu}
      title={span ? clipMenu.label + ' · ' + lineRangeText(span) : clipMenu.label} /> : <>
      <MenuSection {...(title && { title })}>
        {line && <MenuItem id="locate" icon="my_location" disabled={!canLocate}>定位本句</MenuItem>}
        {member ? <MenuItem id="member">选中所属片段</MenuItem> : create}
        {range && range.count > 1 && <MenuItem id="layout" icon="wand_stars" disabled={busy || !!layoutBlock}
          description={layoutBlock}>应用布局…</MenuItem>}
        {lead && <MenuItem id="leadIn" icon="schedule" disabled={busy || !!lead.block} description={lead.block}>
          {lead.existing ? '查看前奏提示' : '添加前奏提示…'}
        </MenuItem>}
      </MenuSection>
      {range && <MenuSeparator />}
      {range && <MenuItem id="remove" danger icon="delete"
        disabled={busy || state.summary.isReadOnly || !session.supportsCommand('lyrics.removeLine')}>{removeLabel}…</MenuItem>}
    </>}
  </ContextMenu>;
}
