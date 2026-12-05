import { useEffect, useState, type DragEvent, type ReactNode } from 'react';
import type { FileAccess, ProjectContainerPeekDto, ProjectPathGrantResponse, ProjectSessionSummary, RecentProjectEntryDto, RecentProjectsResponse } from '../../protocol';
import { client } from '../connection';
import { formatSavedAt } from '../model/recovery';
import { formatTime } from '../model/time';
import { EditorSession, errorText } from '../session/editor-session';
import { currentClientId, openProjectByHandle, UnsupportedProjectSchemaError } from '../session/project-files';
import { Button, IconButton } from '../ui/Button';
import { cls } from '../ui/cls';
import { confirmAction } from '../ui/dialogs';
import { TextField } from '../ui/fields';
import { Icon, type IconName } from '../ui/Icon';
import { ProgressBar, Tag } from '../ui/indicators';
import { Menu, MenuItem, MenuTrigger } from '../ui/Menu';
import { NewProjectDialog } from './NewProjectDialog';
import { ProjectCompatibilityDialog, type ProjectCompatibilityInfo } from './ProjectCompatibilityDialog';
import { RecoveryDialog } from './RecoveryDialog';
import './home.css';

type Selection = { kind: 'session' | 'recent'; id: string };

const sessionState = (session: ProjectSessionSummary) => (session.isReadOnly ? '只读' : session.isDirty ? '未保存' : '已保存');
const schemaLabel = (version: number | null | undefined) => (version == null ? '未知' : `Schema ${version}`);
const storageLabel = (kind: ProjectContainerPeekDto['storageKind'] | undefined) => {
  if (kind === 'directory') return '工程文件夹';
  if (kind === 'archive') return '单文件 .mkgproj';
  return '未知';
};

export function Home(props: {
  ready: boolean;
  current: EditorSession | null;
  notice?: string | null;
  onEnter: (session: EditorSession) => void;
  onResume: () => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [openSessions, setOpenSessions] = useState<ProjectSessionSummary[]>([]);
  const [recentData, setRecentData] = useState<RecentProjectsResponse | null>();
  const [selection, setSelection] = useState<Selection | null>(null);
  const [dialog, setDialog] = useState<'new' | 'recover' | null>(null);
  const [compatibility, setCompatibility] = useState<ProjectCompatibilityInfo | null>(null);
  const [dragging, setDragging] = useState(false);
  const [query, setQuery] = useState('');

  const desktop = window.makoDesktopFiles;
  const currentSessionId = props.current?.projectSessionId;
  const disabled = !props.ready || busy !== null;
  const pickerDisabled = disabled || !desktop;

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

  const run = async (task: () => Promise<void>, message = '请稍候') => {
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
      setError('找不到这个工程文件。');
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

    setBusy('正在读取工程');
    props.onEnter(await EditorSession.attach(client, summary.projectSessionId));
  };

  const pickOpen = (kind: 'archive' | 'directory', access: FileAccess) => {
    if (!desktop) return;
    return run(async () => {
      const options = { clientId: currentClientId(client), access };
      const grant = kind === 'archive' ? await desktop.pickOpenProject(options) : await desktop.pickOpenProjectDirectory(options);
      if (grant) await openGranted(grant, access);
    }, '正在选择工程');
  };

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
      if (!(await desktop.revealInFolder({ displayPath: entry.displayPath }))) setError('找不到这个工程文件。');
    });
  };

  const clearRecent = async () => {
    if (!(await confirmAction({
      headline: '清空最近打开的记录？',
      description: `共 ${recentData?.entries.length ?? 0} 条记录。`,
      confirmText: '清空',
    }))) return;
    await run(async () => {
      setRecentData(await client.recentProjects.clear());
    });
  };

  const onDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = pickerDisabled ? 'none' : 'copy';
    setDragging(!pickerDisabled);
  };

  const onDragLeave = (event: DragEvent<HTMLDivElement>) => {
    if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) setDragging(false);
  };

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    setDragging(false);
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    const file = event.dataTransfer.files[0];
    if (pickerDisabled || !desktop || !file) return;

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
    return run(async () => props.onEnter(await EditorSession.attach(client, id)), '正在读取工程');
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

  return (
    <div className={cls('home', dragging && !pickerDisabled && 'is-dragging')} onDragOver={onDragOver} onDragLeave={onDragLeave} onDrop={onDrop}>
      <header className="home-head">
        <h2>工程</h2>
        <TextField
          label="搜索最近打开"
          labelPlacement="none"
          size="sm"
          icon="search"
          placeholder="搜索最近打开"
          value={query}
          className="home-search"
          disabled={!props.ready}
          onChange={setQuery}
          onEscape={() => setQuery('')}
        />
        <div className="home-actions">
          <Button variant="ghost" icon="settings_backup_restore" isDisabled={disabled} onPress={() => setDialog('recover')}>
            从备份恢复…
          </Button>
          <div className="home-open">
            <Button icon="folder_open" isDisabled={pickerDisabled} onPress={() => void pickOpen('archive', 'readWrite')}>
              打开工程…
            </Button>
            <MenuTrigger>
              <IconButton icon="keyboard_arrow_down" variant="outlined" label="更多打开方式" isDisabled={pickerDisabled} />
              <Menu label="更多打开方式" placement="bottom end">
                <MenuItem id="directory" icon="folder" onAction={() => void pickOpen('directory', 'readWrite')}>打开工程文件夹…</MenuItem>
                <MenuItem id="read-file" icon="lock" onAction={() => void pickOpen('archive', 'read')}>只读打开工程…</MenuItem>
                <MenuItem id="read-directory" icon="lock" onAction={() => void pickOpen('directory', 'read')}>只读打开工程文件夹…</MenuItem>
              </Menu>
            </MenuTrigger>
          </div>
          <Button variant="filled" icon="add" isDisabled={pickerDisabled} onPress={() => setDialog('new')}>
            新建工程
          </Button>
        </div>
      </header>

      {(!desktop || props.notice || error || busy) && (
        <div className="home-status">
          {!desktop && <div className="banner" role="status">打开和保存本地工程请在桌面应用中使用。</div>}
          {props.notice && <div className="banner" role="status">{props.notice}</div>}
          {error && (
            <div className="banner error" role="alert">
              <Icon name="error" />
              <span>{error}</span>
              <IconButton icon="close" size="sm" label="关闭提示" onPress={() => setError(null)} />
            </div>
          )}
          {busy && (
            <div className="home-busy">
              <ProgressBar label={busy} />
              <span role="status">{busy}</span>
            </div>
          )}
        </div>
      )}

      <div className={cls('home-body', (detailSession || detailRecent) && 'with-detail')}>
        <div className="home-list">
          {openSessions.length > 0 && (
            <section aria-label="正在编辑">
              <div className="home-group"><h3>正在编辑</h3></div>
              <ul className="home-rows">
                {openSessions.map((session) => {
                  const id = session.projectSessionId;
                  const editing = id === currentSessionId;
                  return (
                    <ProjectRow
                      key={id}
                      name={session.name}
                      icon="edit"
                      tag={<Tag>{schemaLabel(session.schemaVersion ?? recentData?.requiredProjectSchemaVersion)}</Tag>}
                      selected={id === detailSession?.projectSessionId}
                      onSelect={() => setSelection({ kind: 'session', id })}
                      onOpen={() => void attach(id)}
                      actions={
                        <Button variant={editing ? 'tonal' : 'ghost'} size="sm" isDisabled={disabled} onPress={() => void attach(id)}>
                          {editing ? '继续编辑' : '接回'}
                        </Button>
                      }
                    >
                      {session.displayPath && <span className="home-path" title={session.displayPath}>{session.displayPath}</span>}
                      <span>修订 {session.projectRevision}，{sessionState(session)}</span>
                    </ProjectRow>
                  );
                })}
              </ul>
            </section>
          )}

          <section aria-label="最近打开">
            <div className="home-group">
              <h3>最近打开</h3>
              {recentData && <span>{recent.length} 项</span>}
              {recent.length > 0 && <Button variant="ghost" size="sm" isDisabled={disabled} onPress={() => void clearRecent()}>清空</Button>}
            </div>
            {shownRecent.length > 0 ? (
              <ul className="home-rows">
                {shownRecent.map((entry) => (
                  <ProjectRow
                    key={entry.entryId}
                    name={entry.name}
                    icon={entry.peek.storageKind === 'directory' ? 'folder' : 'description'}
                    tag={<RecentTag peek={entry.peek} />}
                    selected={entry.entryId === detailRecent?.entryId}
                    onSelect={() => setSelection({ kind: 'recent', id: entry.entryId })}
                    onOpen={() => void openRecent(entry)}
                    actions={
                      <>
                        <Button variant="ghost" size="sm" isDisabled={disabled || !entry.peek.exists} onPress={() => void openRecent(entry)}>打开</Button>
                        <MenuTrigger>
                          <IconButton icon="more_vert" size="sm" label={`${entry.name} 的更多操作`} isDisabled={disabled} />
                          <Menu label={`${entry.name} 的更多操作`} placement="bottom end">
                            <MenuItem id="read" icon="lock" disabled={!entry.peek.exists} onAction={() => void openRecent(entry, 'read')}>只读打开</MenuItem>
                            <MenuItem id="reveal" icon="folder_open" disabled={!desktop || !entry.peek.exists} onAction={() => void revealRecent(entry)}>在文件夹中显示</MenuItem>
                            <MenuItem id="remove" icon="close" onAction={() => void run(async () => {
                              setRecentData(await client.recentProjects.remove(entry.entryId));
                            })}>从列表移除</MenuItem>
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
              <p className="home-empty">
                {recentData === null ? '读取最近工程失败。'
                  : props.ready && !recentData ? '正在读取最近工程…'
                  : recent.length > 0 ? '没有找到匹配的工程。'
                  : '可新建工程、选择“打开工程…”或拖入 .mkgproj 文件。'}
              </p>
            )}
          </section>
        </div>

        {detailSession && (
          <Detail
            name={detailSession.name}
            tag={detailSession.projectSessionId === currentSessionId ? <Tag tone="accent">正在编辑</Tag> : <Tag>{sessionState(detailSession)}</Tag>}
            facts={[
              ['格式版本', schemaLabel(detailSession.schemaVersion ?? recentData?.requiredProjectSchemaVersion)],
              ['保存形式', detailSession.hasPath ? storageLabel(detailSession.storageKind) : '还未保存'],
              ['保存位置', detailSession.displayPath ?? (detailSession.hasPath ? '未知' : '还未保存')],
              ['会话状态', `修订 ${detailSession.projectRevision}，${sessionState(detailSession)}`],
              ['歌词', detailSession.lyricsLineCount > 0 ? `${detailSession.lyricsLineCount} 行` : '没有歌词'],
              ['音频', !detailSession.audioAssetId ? '没有音频' : detailSession.audioDurationUs == null ? '时长未知' : formatTime(detailSession.audioDurationUs)],
            ]}
            actions={
              <Button variant="filled" isDisabled={disabled} onPress={() => void attach(detailSession.projectSessionId)}>
                {detailSession.projectSessionId === currentSessionId ? '继续编辑' : '接回'}
              </Button>
            }
          />
        )}
        {detailRecent && (
          <Detail
            name={detailRecent.name}
            tag={<RecentTag peek={detailRecent.peek} detail />}
            facts={[
              ['位置', detailRecent.displayPath],
              ['格式版本', schemaLabel(detailRecent.peek.projectSchemaVersion)],
              ...(detailRecent.peek.applicationVersion ? [['保存程序', detailRecent.peek.applicationVersion] as const] : []),
              ['上次打开时间', formatSavedAt(detailRecent.lastOpenedAtUtc)],
              ['兼容性说明', detailRecent.peek.exists ? detailRecent.peek.message : '找不到这个工程文件。'],
            ]}
            actions={
              <>
                <Button variant="filled" isDisabled={disabled || !detailRecent.peek.exists} onPress={() => void openRecent(detailRecent)}>打开</Button>
                <Button isDisabled={disabled || !detailRecent.peek.exists} onPress={() => void openRecent(detailRecent, 'read')}>只读打开</Button>
                <Button variant="ghost" icon="folder_open" isDisabled={disabled || !desktop || !detailRecent.peek.exists} onPress={() => void revealRecent(detailRecent)}>在文件夹中显示</Button>
              </>
            }
          />
        )}
      </div>

      <NewProjectDialog open={dialog === 'new'} onClose={() => setDialog(null)} onCreated={enterFromDialog} />
      <RecoveryDialog open={dialog === 'recover'} onClose={() => setDialog(null)} onRecovered={enterFromDialog} />
      <ProjectCompatibilityDialog info={compatibility} onClose={() => setCompatibility(null)} />
    </div>
  );
}

function RecentTag({ peek, detail = false }: { peek: ProjectContainerPeekDto; detail?: boolean }) {
  if (!peek.exists) return <Tag tone="warn">文件已不存在</Tag>;
  if (peek.compatibility !== 'compatible') {
    return <Tag tone="error">{detail ? '不兼容' : peek.projectSchemaVersion == null ? '格式不兼容' : `不兼容 · ${schemaLabel(peek.projectSchemaVersion)}`}</Tag>;
  }
  return <Tag>{detail ? storageLabel(peek.storageKind) : schemaLabel(peek.projectSchemaVersion ?? 36)}</Tag>;
}

function ProjectRow(props: {
  name: string;
  icon: IconName;
  tag: ReactNode;
  selected: boolean;
  onSelect: () => void;
  onOpen: () => void;
  actions: ReactNode;
  children: ReactNode;
}) {
  return (
    <li className={cls('home-row', props.selected && 'is-selected')}>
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

function Detail(props: { name: string; tag: ReactNode; facts: readonly (readonly [string, string])[]; actions: ReactNode }) {
  return (
    <aside className="home-detail" aria-label="工程详情">
      <div className="home-detail-title">
        <h3>{props.name}</h3>
        {props.tag}
      </div>
      <dl className="dl home-detail-facts">
        {props.facts.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      <div className="home-actions">{props.actions}</div>
    </aside>
  );
}
