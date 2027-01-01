import { useEffect, useRef, useState, type DragEvent, type ReactNode } from 'react';
import type { FileAccess, ProjectContainerPeekDto, ProjectPathGrantResponse, ProjectSessionSummary, RecentProjectEntryDto, RecentProjectsResponse } from '../../protocol';
import { client } from '../connection';
import { t, useI18n } from '../i18n';
import { formatSavedAt } from '../model/recovery';
import { formatTime } from '../model/time';
import { EditorSession, errorText } from '../session/editor-session';
import { currentClientId, openProjectByHandle, UnsupportedProjectSchemaError } from '../session/project-files';
import { logoIcon } from '../theme/logo/logo';
import { Button, IconButton } from '../ui/Button';
import { cls } from '../ui/cls';
import { confirmAction } from '../ui/dialogs';
import { TextField } from '../ui/fields';
import { Icon, type IconName } from '../ui/Icon';
import { ProgressBar, Tag } from '../ui/indicators';
import { Menu, MenuItem, MenuTrigger } from '../ui/Menu';
import { DemoProjectDialog } from './DemoProjectDialog';
import { NewProjectDialog } from './NewProjectDialog';
import { ProjectCompatibilityDialog, type ProjectCompatibilityInfo } from './ProjectCompatibilityDialog';
import { RecoveryDialog } from './RecoveryDialog';
import { UpgradeGuide, UpgradeNotice, useUpgradeNotice } from './UpgradeGuide';

type Selection = { kind: 'session' | 'recent'; id: string };

const sessionState = (session: ProjectSessionSummary) => (session.isReadOnly ? t('home.state.readOnly') : session.isDirty ? t('home.state.dirty') : t('home.state.saved'));
const schemaLabel = (version: number | null | undefined) => (version == null ? t('home.unknown') : `Schema ${version}`);
const storageLabel = (kind: ProjectContainerPeekDto['storageKind'] | undefined) => {
  if (kind === 'directory') return t('home.storage.directory');
  if (kind === 'archive') return t('home.storage.archive');
  return t('home.unknown');
};

export function Home(props: {
  ready: boolean;
  current: EditorSession | null;
  notice?: string | null;
  requestedAction?: 'new' | 'open' | 'recent' | 'recover' | 'close' | undefined;
  onRequestHandled?: () => void;
  onEnter: (session: EditorSession, page?: 'picture') => void;
  onResume: () => void;
}) {
  const { t: tr } = useI18n();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sessions, setOpenSessions] = useState<ProjectSessionSummary[]>();
  const openSessions = sessions ?? [];
  const [recentData, setRecentData] = useState<RecentProjectsResponse | null>();
  const [selection, setSelection] = useState<Selection | null>(null);
  const [dialog, setDialog] = useState<'new' | 'recover' | 'upgrade' | 'demo' | null>(null);
  const upgrade = useUpgradeNotice();
  const [compatibility, setCompatibility] = useState<ProjectCompatibilityInfo | null>(null);
  const [dragging, setDragging] = useState(false);
  const [query, setQuery] = useState('');

  const desktop = window.makoDesktopFiles;
  const currentSessionId = props.current?.projectSessionId;
  const disabled = !props.ready || busy !== null;
  const pickerDisabled = disabled || !desktop;
  // React 门户内的拖放也会冒泡到首页。弹窗只处理自己的素材，不授予打开工程的权限。
  const projectDropDisabled = pickerDisabled || !!dialog || !!compatibility;

  useEffect(() => {
    if (!props.ready) return;
    let active = true;
    client.clientState().then(
      (state) => active && setOpenSessions(state.sessions),
      () => active && setOpenSessions([]),
    );
    client.recentProjects.list().then(
      (data) => active && setRecentData(data),
      () => active && setRecentData(null),
    );
    return () => {
      active = false;
    };
  }, [props.ready, currentSessionId]);

  const run = async (task: () => Promise<void>, message = tr('home.busy.wait')) => {
    if (disabled) return;
    setError(null);
    setBusy(message);
    try {
      await task();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  const openGranted = async (grant: ProjectPathGrantResponse, access: FileAccess) => {
    const { displayPath, peek } = grant;
    if (!peek.exists) {
      setError(tr('home.error.projectNotFound'));
      return;
    }

    const showCompatibility = (details: ProjectContainerPeekDto) =>
      setCompatibility({
        displayPath,
        ...(peek.name != null ? { name: peek.name } : {}),
        peek: details,
        ...(recentData ? { currentApplicationVersion: recentData.currentApplicationVersion } : {}),
      });

    if (peek.compatibility !== 'compatible') {
      showCompatibility(peek);
      return;
    }

    let summary: ProjectSessionSummary;
    try {
      summary = await openProjectByHandle(client, grant.handleId, displayPath, setBusy, access);
    } catch (e) {
      if (!(e instanceof UnsupportedProjectSchemaError)) throw e;
      showCompatibility({ ...peek, compatibility: 'invalidFormat', message: e.message });
      return;
    }

    setBusy(tr('home.busy.loadingProject'));
    props.onEnter(await EditorSession.attach(client, summary.projectSessionId, { summary }));
  };

  const pickOpen = (kind: 'archive' | 'directory', access: FileAccess) => {
    if (!desktop) return;
    return run(async () => {
      const options = { clientId: currentClientId(client), access };
      const grant = kind === 'archive' ? await desktop.pickOpenProject(options) : await desktop.pickOpenProjectDirectory(options);
      if (grant) await openGranted(grant, access);
    }, tr('home.busy.pickingProject'));
  };

  const handling = useRef(false);
  useEffect(() => {
    if (!props.requestedAction) { handling.current = false; return; }
    if (handling.current || disabled || props.current) return;
    handling.current = true;
    props.onRequestHandled?.();
    // The home page already lists recent projects. Only an explicit user click may select one.
    if (props.requestedAction === 'recover' || (desktop && props.requestedAction === 'new')) setDialog(props.requestedAction);
    if (desktop && props.requestedAction === 'open') void pickOpen('archive', 'readWrite');
  }, [props.requestedAction, props.current, disabled, desktop, props.onRequestHandled, pickOpen]);

  const openRecent = (entry: RecentProjectEntryDto, access: FileAccess = 'readWrite') => {
    if (!entry.peek.exists) return;
    return run(async () => {
      const grant = await client.recentProjects.openGrant(entry.entryId, { access });
      await openGranted(grant, access);
    });
  };

  const revealRecent = (entry: RecentProjectEntryDto) => {
    if (!desktop || !entry.peek.exists) return;
    return run(async () => {
      if (!(await desktop.revealInFolder({ displayPath: entry.displayPath }))) setError(tr('home.error.projectNotFound'));
    });
  };

  const clearRecent = async () => {
    if (!(await confirmAction({
      headline: tr('home.clearRecent.headline'),
      description: tr('home.clearRecent.desc', { count: recentData?.entries.length ?? 0 }),
      confirmText: tr('home.clearRecent.confirm'),
    }))) return;
    await run(async () => {
      setRecentData(await client.recentProjects.clear());
    });
  };

  const onDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = projectDropDisabled ? 'none' : 'copy';
    setDragging(!projectDropDisabled);
  };

  const onDragLeave = (event: DragEvent<HTMLDivElement>) => {
    if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) setDragging(false);
  };

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    setDragging(false);
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    const file = event.dataTransfer.files[0];
    if (projectDropDisabled || !desktop || !file) return;

    void run(async () => {
      const grant = await desktop.grantDroppedProject(file, { clientId: currentClientId(client), access: 'readWrite' });
      await openGranted(grant, 'readWrite');
    });
  };

  const attach = (id: string) => {
    if (disabled) return;
    if (id === currentSessionId) {
      props.onResume();
      return;
    }
    return run(async () => props.onEnter(await EditorSession.attach(client, id)), tr('home.busy.loadingProject'));
  };

  const enterFromDialog = (session: EditorSession) => {
    setDialog(null);
    props.onEnter(session);
  };

  const recent = recentData?.entries ?? [];
  const search = query.trim().toLowerCase();
  const shownRecent = recent.filter((entry) => entry.name.toLowerCase().includes(search) || entry.displayPath.toLowerCase().includes(search));
  const selectedSession = selection?.kind === 'session' ? openSessions.find((session) => session.projectSessionId === selection.id) : undefined;
  const selectedRecent = selection?.kind === 'recent' ? shownRecent.find((entry) => entry.entryId === selection.id) : undefined;
  const detailSession = selectedSession ?? (selectedRecent ? undefined : openSessions.find((session) => session.projectSessionId === currentSessionId) ?? openSessions[0]);
  const detailRecent = detailSession ? undefined : selectedRecent ?? shownRecent[0];
  const pending = props.ready && (recentData === undefined || sessions === undefined);
  const recentStatus = !props.ready ? tr('home.recent.notConnected') : recentData === null ? tr('home.recent.loadFailed') : !recentData ? tr('home.recent.loading')
    : recent.length ? tr('home.recent.countHint', { count: recent.length }) : tr('home.recent.zero');

  return (
    <div className={cls('home', dragging && !pickerDisabled && 'is-dragging')} onDragOver={onDragOver} onDragLeave={onDragLeave} onDrop={onDrop}>
      <main className="home-main" aria-label={tr('home.projectsAria')}>
        <header className="home-head">
          <h2>{tr('home.projectsTitle')}</h2>
          <span className="grow" />
          <TextField
            label={tr('home.searchRecent')}
            labelPlacement="none"
            size="sm"
            icon="search"
            placeholder={tr('home.searchRecent')}
            value={query}
            className="home-search"
            disabled={!props.ready}
            onChange={setQuery}
            onEscape={() => setQuery('')}
          />
          <Button variant="ghost" icon="settings_backup_restore" isDisabled={disabled} onPress={() => setDialog('recover')}>
            {tr('home.recoverFromBackup')}
          </Button>
          <div className="home-open">
            <Button variant="tonal" icon="folder_open" isDisabled={pickerDisabled} onPress={() => void pickOpen('archive', 'readWrite')}>
              {tr('home.openProject')}
            </Button>
            <MenuTrigger>
              <IconButton icon="keyboard_arrow_down" variant="tonal" label={tr('home.moreOpenWays')} isDisabled={disabled} />
              <Menu label={tr('home.moreOpenWays')} placement="bottom end">
                <MenuItem id="directory" icon="folder" disabled={pickerDisabled} onAction={() => void pickOpen('directory', 'readWrite')}>{tr('home.openProjectDir')}</MenuItem>
                <MenuItem id="read-file" icon="lock" disabled={pickerDisabled} onAction={() => void pickOpen('archive', 'read')}>{tr('home.openProjectReadOnly')}</MenuItem>
                <MenuItem id="read-directory" icon="lock" disabled={pickerDisabled} onAction={() => void pickOpen('directory', 'read')}>{tr('home.openProjectDirReadOnly')}</MenuItem>
                <MenuItem id="demo" icon="library_books" onAction={() => setDialog('demo')}>{tr('home.demoProject')}</MenuItem>
              </Menu>
            </MenuTrigger>
          </div>
          <Button variant="filled" icon="add" isDisabled={pickerDisabled} onPress={() => setDialog('new')}>
            {tr('home.newProject')}
          </Button>
        </header>

        {busy && (
          <div className="home-busy">
            <ProgressBar label={busy} />
            <span role="status">{busy}</span>
          </div>
        )}

        {(!desktop || props.notice || error) && (
          <div className="home-banners">
            {!desktop && (
              <div className="banner" role="status">
                <Icon name="info" />
                <span>{tr('home.desktopOnlyBanner')}</span>
              </div>
            )}
            {props.notice && (
              <div className="banner" role="status">
                <Icon name="info" />
                <span>{props.notice}</span>
              </div>
            )}
            {error && (
              <div className="banner error" role="alert">
                <Icon name="error" />
                <span>{error}</span>
                <IconButton icon="close" size="sm" label={tr('home.dismissError')} onPress={() => setError(null)} />
              </div>
            )}
          </div>
        )}

        <div className="home-body">
          {desktop && !upgrade.dismissed && <UpgradeNotice onOpen={() => setDialog('upgrade')} onDismiss={upgrade.dismiss} />}
          {openSessions.length > 0 && (
            <section aria-label={tr('home.activeSessions')}>
              <h3 className="grouphead">
                {tr('home.activeSessions')}<span>{tr('home.activeSessionsSub')}</span>
              </h3>
              <div className="sessions" role="list">
                {openSessions.map((session) => {
                  const id = session.projectSessionId;
                  const editing = id === currentSessionId;
                  const selected = id === detailSession?.projectSessionId;
                  return (
                    <div key={id} role="listitem" className={cls('session-row', selected && 'is-sel')} data-session-id={id}>
                      <button
                        type="button"
                        className="session-main"
                        disabled={!props.ready}
                        aria-pressed={selected}
                        onClick={() => setSelection({ kind: 'session', id })}
                        onDoubleClick={() => void attach(id)}
                      >
                        <span className="session-icon">
                          <Icon name={editing ? 'edit' : 'music_note'} />
                        </span>
                        <span className="session-text">
                          <span className="home-row-heading">
                            <b className="session-name" title={session.name}>{session.name}</b>
                            <Tag>{schemaLabel(session.schemaVersion ?? recentData?.requiredProjectSchemaVersion)}</Tag>
                          </span>
                          <span className="session-meta">
                            {session.displayPath && <span className="home-path" title={session.displayPath}>{session.displayPath} · </span>}
                            {tr('home.revisionState', { revision: session.projectRevision, state: sessionState(session) })}
                          </span>
                        </span>
                      </button>
                      <Button variant={editing ? 'tonal' : 'ghost'} size="sm" isDisabled={disabled} onPress={() => void attach(id)}>
                        {editing ? tr('home.resumeEditing') : tr('home.attachSession')}
                      </Button>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          <section aria-label={tr('home.recentProjects')} className="home-recent-section">
            <div className="home-group-bar">
              <h3 className="grouphead">
                {tr('home.recentProjects')}
                <span>{recentStatus}</span>
              </h3>
              {desktop && upgrade.dismissed && (
                <Button variant="ghost" size="sm" icon="info" onPress={() => setDialog('upgrade')}>{tr('home.upgradeGuide')}</Button>
              )}
              {recent.length > 0 && (
                <Button variant="ghost" size="sm" isDisabled={disabled} onPress={() => void clearRecent()}>
                  {tr('home.clear')}
                </Button>
              )}
            </div>
            {shownRecent.length > 0 ? (
              <ul className="home-rows">
                {shownRecent.map((entry) => (
                  <ProjectRow
                    key={entry.entryId}
                    name={entry.name}
                    icon={entry.peek.storageKind === 'directory' ? 'folder' : 'description'}
                    tag={<RecentTag peek={entry.peek} />}
                    missing={!entry.peek.exists}
                    incompatible={entry.peek.exists && entry.peek.compatibility !== 'compatible'}
                    selected={entry.entryId === detailRecent?.entryId}
                    onSelect={() => setSelection({ kind: 'recent', id: entry.entryId })}
                    onOpen={() => void openRecent(entry)}
                    actions={
                      <>
                        <Button variant="ghost" size="sm" isDisabled={disabled || !entry.peek.exists} onPress={() => void openRecent(entry)}>{tr('home.open')}</Button>
                        <MenuTrigger>
                          <IconButton icon="more_vert" size="sm" label={tr('home.moreActionsFor', { name: entry.name })} isDisabled={disabled} />
                          <Menu label={tr('home.moreActionsFor', { name: entry.name })} placement="bottom end">
                            <MenuItem id="read" icon="lock" disabled={!entry.peek.exists} onAction={() => void openRecent(entry, 'read')}>{tr('home.openReadOnly')}</MenuItem>
                            <MenuItem id="reveal" icon="folder_open" disabled={!desktop || !entry.peek.exists} onAction={() => void revealRecent(entry)}>{tr('home.revealInFolder')}</MenuItem>
                            <MenuItem id="remove" icon="close" onAction={() => void run(async () => {
                              setRecentData(await client.recentProjects.remove(entry.entryId));
                            })}>{tr('home.removeFromList')}</MenuItem>
                          </Menu>
                        </MenuTrigger>
                      </>
                    }
                  >
                    <span className="home-path" title={entry.displayPath}>{entry.displayPath}</span>
                    <time dateTime={entry.lastOpenedAtUtc}>{formatSavedAt(entry.lastOpenedAtUtc)}</time>
                  </ProjectRow>
                ))}
              </ul>
            ) : (
              <div className="home-empty">
                <p>
                  {!props.ready ? tr('home.empty.notConnected')
                    : recentData === null ? tr('home.empty.loadFailed')
                    : !recentData ? tr('home.empty.loading')
                    : recent.length > 0 ? tr('home.empty.noMatch')
                    : !desktop ? tr('home.empty.noneWeb')
                    : tr('home.empty.noneDesktop')}
                </p>
              </div>
            )}
          </section>
        </div>
      </main>

      <aside className="home-detail stage-zone" aria-label={tr('home.detailAria')}>
        {detailSession ? (
          <Detail
            name={detailSession.name}
            tag={detailSession.projectSessionId === currentSessionId ? <Tag tone="accent">{tr('home.activeSessions')}</Tag> : <Tag>{sessionState(detailSession)}</Tag>}
            facts={[
              [tr('home.fact.formatVersion'), schemaLabel(detailSession.schemaVersion ?? recentData?.requiredProjectSchemaVersion)],
              [tr('home.fact.storageKind'), detailSession.hasPath ? storageLabel(detailSession.storageKind) : tr('home.fact.notSavedYet')],
              [tr('home.fact.saveLocation'), detailSession.displayPath ?? (detailSession.hasPath ? tr('home.unknown') : tr('home.fact.notSavedYet'))],
              [tr('home.fact.sessionState'), tr('home.revisionState', { revision: detailSession.projectRevision, state: sessionState(detailSession) })],
              [tr('home.fact.lyrics'), detailSession.lyricsLineCount > 0 ? tr('home.fact.lyricsLines', { count: detailSession.lyricsLineCount }) : tr('home.fact.noLyrics')],
              [tr('home.fact.audio'), !detailSession.audioAssetId ? tr('home.fact.noAudio') : detailSession.audioDurationUs == null ? tr('home.fact.unknownDuration') : formatTime(detailSession.audioDurationUs)],
            ]}
            actions={
              <Button variant="filled" size="lg" className="grow" isDisabled={disabled} onPress={() => void attach(detailSession.projectSessionId)}>
                {detailSession.projectSessionId === currentSessionId ? tr('home.resumeEditing') : tr('home.attachSession')}
              </Button>
            }
          />
        ) : detailRecent ? (
          <Detail
            name={detailRecent.name}
            tag={<RecentTag peek={detailRecent.peek} detail />}
            facts={[
              [tr('home.fact.location'), detailRecent.displayPath],
              [tr('home.fact.formatVersion'), schemaLabel(detailRecent.peek.projectSchemaVersion)],
              ...(detailRecent.peek.applicationVersion ? [[tr('home.fact.savedBy'), detailRecent.peek.applicationVersion] as const] : []),
              [tr('home.fact.lastOpened'), formatSavedAt(detailRecent.lastOpenedAtUtc)],
            ]}
            note={detailRecent.peek.exists ? detailRecent.peek.message : tr('home.missingFileNote')}
            actions={
              <>
                <Button variant="filled" size="lg" className="grow" isDisabled={disabled || !detailRecent.peek.exists} onPress={() => void openRecent(detailRecent)}>
                  {tr('home.open')}
                </Button>
                <Button size="lg" icon="lock" isDisabled={disabled || !detailRecent.peek.exists} onPress={() => void openRecent(detailRecent, 'read')}>
                  {tr('home.readOnly')}
                </Button>
                <IconButton
                  icon="folder_open"
                  size="lg"
                  variant="tonal"
                  label={tr('home.revealInFolder')}
                  isDisabled={disabled || !desktop || !detailRecent.peek.exists}
                  onPress={() => void revealRecent(detailRecent)}
                />
              </>
            }
          />
        ) : (
          <Detail
            name={pending ? tr('home.loadingProjects') : tr('home.noProjectSelected')}
            note={tr('home.selectHint')}
          />
        )}
      </aside>

      {dialog === 'demo' && <DemoProjectDialog ready={props.ready} onClose={() => setDialog(null)} onEnter={props.onEnter} />}
      <NewProjectDialog open={dialog === 'new'} onClose={() => setDialog(null)} onCreated={enterFromDialog} />
      <RecoveryDialog open={dialog === 'recover'} onClose={() => setDialog(null)} onRecovered={enterFromDialog} />
      <ProjectCompatibilityDialog info={compatibility} onClose={() => setCompatibility(null)} onUpgrade={() => {
        setCompatibility(null);
        setDialog('upgrade');
      }} />
      {dialog === 'upgrade' && <UpgradeGuide onClose={() => {
        setDialog(null);
        upgrade.dismiss();
      }} />}
    </div>
  );
}

function RecentTag({ peek, detail = false }: { peek: ProjectContainerPeekDto; detail?: boolean }) {
  const { t: tr } = useI18n();
  if (!peek.exists) return <Tag tone="warn">{tr('home.tag.missing')}</Tag>;
  if (peek.compatibility !== 'compatible') {
    return (
      <Tag tone="error">
        {detail
          ? tr('home.tag.incompatible')
          : peek.projectSchemaVersion == null
            ? tr('home.tag.formatIncompatible')
            : tr('home.tag.incompatibleWithSchema', { schema: schemaLabel(peek.projectSchemaVersion) })}
      </Tag>
    );
  }
  return <Tag>{detail ? storageLabel(peek.storageKind) : schemaLabel(peek.projectSchemaVersion)}</Tag>;
}

function ProjectRow(props: {
  name: string;
  icon: IconName;
  tag: ReactNode;
  missing?: boolean;
  incompatible?: boolean;
  selected: boolean;
  onSelect: () => void;
  onOpen: () => void;
  actions: ReactNode;
  children: ReactNode;
}) {
  return (
    <li className={cls('home-row', props.selected && 'is-selected', props.missing && 'is-missing', props.incompatible && 'is-incompatible')}>
      <button type="button" className="home-row-main" aria-pressed={props.selected} onClick={props.onSelect} onDoubleClick={props.onOpen}>
        <span className="home-row-icon"><Icon name={props.icon} /></span>
        <span className="home-row-text">
          <span className="home-row-heading">
            <strong title={props.name}>{props.name}</strong>
            {props.tag}
          </span>
          <span className="home-row-meta">{props.children}</span>
        </span>
      </button>
      <div className="home-row-actions">{props.actions}</div>
    </li>
  );
}

function Detail(props: { name: string; tag?: ReactNode; facts?: readonly (readonly [string, string])[]; note?: string; actions?: ReactNode }) {
  return (
    <div className="detail">
      <div className="detail-frame" aria-hidden>
        <img src={logoIcon} alt="" />
      </div>
      <div className="detail-title">
        <h2>{props.name}</h2>
        {props.tag}
      </div>
      {props.facts && (
        <dl className="dl detail-facts">
          {props.facts.map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      )}
      {props.note && <p className="detail-note">{props.note}</p>}
      {props.actions && <div className="detail-actions">{props.actions}</div>}
    </div>
  );
}
