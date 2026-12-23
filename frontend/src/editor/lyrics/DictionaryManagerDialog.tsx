import { useCallback, useEffect, useRef, useState } from 'react';
import {
  defaultJapaneseDictStore,
  NAIST_JDIC_INFO,
  type DictCacheStatus,
  type DictDownloadProgress,
  type LocalDictFileInput,
} from '../phonetics/dict-store';
import { defaultJapaneseFuriganaService } from '../phonetics/japanese-furigana';
import { formatRubySegments, hasExplicitRubySeparator, splitExplicitRubySegments, splitJapaneseMora } from '../phonetics/mora-splitter';
import { previewRomajiInput } from '../phonetics/romaji-preview';
import { loadTimingPreferences, updateTimingPreferences } from '../phonetics/timing-preferences';
import {
  exportUserDictionaryText,
  loadUserDictionary,
  parseExternalUserDictionary,
  removeUserDictionaryEntry,
  saveUserDictionary,
  upsertUserDictionaryEntry,
  type UserDictionaryEntry,
} from '../phonetics/user-dictionary';
import { Button, IconButton } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import { confirmAction } from '../ui/dialogs';
import { saveBlob } from '../ui/download';
import { toast } from '../ui/feedback';
import { TextField } from '../ui/fields';
import { Icon } from '../ui/Icon';
import { ProgressBar, Tag } from '../ui/indicators';
import { Tabs } from '../ui/Tabs';

import { clearEnglish, getEnglish, installEnglish } from '../phonetics/english';

type DictDialogTab = 'dictionary' | 'userDict' | 'english';

function formatBytes(bytes: number | undefined): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function phaseLabel(phase: DictDownloadProgress['phase']): string {
  switch (phase) {
    case 'manifest':
      return '正在获取词典清单…';
    case 'downloading':
      return '正在下载词典分片…';
    case 'verifying':
      return '正在校验 SHA-256…';
    case 'saving':
      return '正在写入本地持久缓存…';
    case 'importing':
      return '正在解包本地词典…';
  }
}

function backendLabel(kind: DictCacheStatus['backend']): string {
  switch (kind) {
    case 'opfs':
      return 'OPFS（本地持久文件系统）';
    case 'indexeddb':
      return 'IndexedDB（本地持久存储）';
    case 'memory':
      return '内存缓存（仅当前会话）';
    default:
      return '未缓存';
  }
}

/**
 * 日语词典管理与首次按需下载确认弹窗：
 * - 未缓存时明确告知词典名称（NAIST-jdic 0.6.3b）、开源许可（BSD-3-Clause）、预估体积（约 14~16 MB）与离线持久化策略；
 * - 提供「开始下载」、「从本地导入词典包（.zip / 目录）」与「暂不下载」三个入口；
 * - 支持下载进度、取消、镜像地址配置、重试与一键清理缓存；
 * - 第二个页签提供本地用户读音词典（最高优先级覆盖）CRUD 及 StrangeUtaGame / RL 格式导入导出。
 */
export function DictionaryManagerDialog(props: {
  englishPrompt: boolean;
  requiredDicts?: readonly ('japanese' | 'english')[];
  open: boolean;
  onClose: () => void;
  /** 首次因点击自动注音触发时传入的引导说明。 */
  promptReason?: string | undefined;
  /** 词典状态发生变化（下载完成、导入完成、清理缓存）时通知上层刷新徽标。 */
  onStatusChange?: (status: DictCacheStatus) => void;
  /** 英文词典状态发生变化时通知上层刷新预览。 */
  onEnglishStatusChange?: (ready: boolean) => void;
  /** 自定义读音变化时通知上层刷新预览。 */
  onUserDictChange?: () => void;
  /** 当因触发自动注音而弹出，且词典成功就绪后的后续动作（例如继续自动注音）。 */
  onReadyAction?: (() => void) | undefined;
  readyActionLabel?: string | undefined;
}) {
  const [tab, setTab] = useState<DictDialogTab>('dictionary');
  const [englishReady, setEnglishReady] = useState(false);
  const cmuInput = useRef<HTMLInputElement>(null);
  async function updateEnglish(file?: File | 'remove') {
    setBusy(true);
    setError(null);
    try {
      if (file === 'remove') await clearEnglish();
      else await installEnglish(file);
      const nextReady = file !== 'remove';
      setEnglishReady(nextReady);
      props.onEnglishStatusChange?.(nextReady);
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  }
  const [status, setStatus] = useState<DictCacheStatus>({ installed: false, backend: 'none' });
  const [loadingStatus, setLoadingStatus] = useState(false);
  const [progress, setProgress] = useState<DictDownloadProgress | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mirrorUrl, setMirrorUrl] = useState(() => loadTimingPreferences().dictMirrorUrl);
  const [showMirror, setShowMirror] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const zipInputRef = useRef<HTMLInputElement>(null);
  const dirInputRef = useRef<HTMLInputElement>(null);
  const userDictImportRef = useRef<HTMLInputElement>(null);

  // User dictionary state
  const [userEntries, setUserEntries] = useState<UserDictionaryEntry[]>(() => loadUserDictionary());
  const [surfaceInput, setSurfaceInput] = useState('');
  const [readingInput, setReadingInput] = useState('');
  const [noteInput, setNoteInput] = useState('');
  const [userSearch, setUserSearch] = useState('');

  const onStatusChangeRef = useRef(props.onStatusChange);
  onStatusChangeRef.current = props.onStatusChange;
  const onEnglishStatusChangeRef = useRef(props.onEnglishStatusChange);
  onEnglishStatusChangeRef.current = props.onEnglishStatusChange;

  const refreshStatus = useCallback(async () => {
    setLoadingStatus(true);
    try {
      const next = await defaultJapaneseDictStore.getStatus();
      setStatus(next);
      onStatusChangeRef.current?.(next);
    } finally {
      setLoadingStatus(false);
    }
  }, []);

  useEffect(() => {
    if (!props.open) return;
    let cancelled = false;
    setError(null);
    setTab(props.englishPrompt ? 'english' : 'dictionary');
    setUserEntries(loadUserDictionary());
    setMirrorUrl(loadTimingPreferences().dictMirrorUrl);
    void refreshStatus();
    void getEnglish()
      .then((d) => {
        if (cancelled) return;
        const ready = !!d;
        setEnglishReady(ready);
        onEnglishStatusChangeRef.current?.(ready);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [props.open, props.englishPrompt, refreshStatus]);

  useEffect(() => {
    if (tab === 'english' && props.open) void getEnglish().then(d => setEnglishReady(!!d)).catch(err => setError(String(err)));
  }, [tab, props.open]);

  const startDownload = async () => {
    if (busy) return;
    setError(null);
    setBusy(true);
    setProgress(null);
    const controller = new AbortController();
    abortRef.current = controller;
    updateTimingPreferences({ dictMirrorUrl: mirrorUrl });
    try {
      const next = await defaultJapaneseDictStore.downloadFromUrl(mirrorUrl || undefined, {
        signal: controller.signal,
        onProgress: (p) => setProgress(p),
      });
      await defaultJapaneseFuriganaService.reset();
      setStatus(next);
      props.onStatusChange?.(next);
      toast('日语词典已就绪');
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        setError('已取消词典下载。');
      } else {
        setError(err instanceof Error ? err.message : String(err));
        setShowMirror(true);
      }
    } finally {
      abortRef.current = null;
      setBusy(false);
      setProgress(null);
    }
  };

  const cancelDownload = () => {
    abortRef.current?.abort();
  };

  const importFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0 || busy) return;
    setError(null);
    setBusy(true);
    setProgress(null);
    try {
      const inputs: LocalDictFileInput[] = Array.from(fileList).map((file) => ({
        name: file.webkitRelativePath || file.name,
        bytes: async () => new Uint8Array(await file.arrayBuffer()),
      }));
      const next = await defaultJapaneseDictStore.importLocalFiles(inputs, (p) => setProgress(p));
      await defaultJapaneseFuriganaService.reset();
      setStatus(next);
      props.onStatusChange?.(next);
      toast('已导入日语词典');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
      setProgress(null);
    }
  };

  const clearCache = async () => {
    const ok = await confirmAction({
      headline: '清理本地日语词典缓存？',
      description: '删除已下载的日语词典，自定义读音不受影响。之后使用自动注音需重新下载或导入。',
      confirmText: '清理缓存',
      danger: true,
    });
    if (!ok) return;
    setBusy(true);
    try {
      await defaultJapaneseDictStore.clearCache();
      await defaultJapaneseFuriganaService.reset();
      const next = await defaultJapaneseDictStore.getStatus();
      setStatus(next);
      props.onStatusChange?.(next);
      toast('已清理本地日语词典缓存');
    } finally {
      setBusy(false);
    }
  };

  // User dictionary handlers (unified with current singing rules)
  const singingRules = loadTimingPreferences().singing;
  const readingPreview = previewRomajiInput(readingInput, { singing: singingRules, isKanjiBase: true });
  const resolvedNewSegments = readingInput.trim()
    ? readingPreview.hasLatin
      ? readingPreview.kanaSegments
      : hasExplicitRubySeparator(readingInput)
        ? splitExplicitRubySegments(readingInput)
        : splitJapaneseMora(readingInput, { singing: singingRules, isKanjiBase: true })
    : [];

  const addUserEntry = () => {
    const surface = surfaceInput.trim();
    if (!surface || resolvedNewSegments.length === 0) return;
    const next = upsertUserDictionaryEntry({
      surface,
      segments: resolvedNewSegments,
      ...(noteInput.trim() ? { note: noteInput.trim() } : {}),
    });
    setUserEntries(next);
    props.onUserDictChange?.();
    setSurfaceInput('');
    setReadingInput('');
    setNoteInput('');
    toast(`已保存自定义读音：${surface} → ${formatRubySegments(resolvedNewSegments)}`);
  };

  const deleteUserEntry = (surface: string) => {
    setUserEntries(removeUserDictionaryEntry(surface));
    props.onUserDictChange?.();
  };

  const importUserDictFile = async (file: File | null) => {
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = parseExternalUserDictionary(text, { singing: singingRules });
      if (parsed.length === 0) {
        toast('文件里没有有效的词条');
        return;
      }
      const merged = saveUserDictionary([...userEntries, ...parsed]);
      setUserEntries(merged);
      props.onUserDictChange?.();
      toast(`已导入 ${parsed.length} 条读音，共 ${merged.length} 条`);
    } catch (err) {
      toast(`导入失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const exportUserDict = () => {
    const text = exportUserDictionaryText(userEntries);
    saveBlob(new Blob([text], { type: 'text/plain;charset=utf-8' }), 'mako-user-phonetics.txt');
    toast(`已导出 ${userEntries.length} 条读音`);
  };

  const filteredUserEntries = userSearch.trim()
    ? userEntries.filter(
        (e) =>
          e.surface.includes(userSearch.trim()) ||
          e.segments.join('').includes(userSearch.trim()) ||
          (e.note?.includes(userSearch.trim()) ?? false),
      )
    : userEntries;

  return (
    <Dialog
      open={props.open}
      onClose={() => {
        if (!busy) props.onClose();
      }}
      dismissable={!busy}
      title="发音词典管理"
      description={props.promptReason ?? '日语自动注音与英文音节切分'}
      className="dict-manager-dialog"
      actions={
        (props.requiredDicts?.length
          ? props.requiredDicts.every((d) => (d === 'english' ? englishReady : status.installed))
          : props.englishPrompt
            ? englishReady
            : status.installed) && props.onReadyAction ? (
          <>
            <Button variant="text" onPress={props.onClose}>
              关闭
            </Button>
            <Button
              variant="filled"
              icon="wand_stars"
              onPress={() => {
                props.onClose();
                props.onReadyAction?.();
              }}
            >
              {props.readyActionLabel ?? '继续日语自动注音'}
            </Button>
          </>
        ) : (
          <Button variant="text" isDisabled={busy} onPress={props.onClose}>
            {tab === 'english' || status.installed ? '关闭' : '暂不下载'}
          </Button>
        )
      }
    >
      {/* Hidden file inputs for local dictionary import */}
      <input
        ref={zipInputRef}
        type="file"
        accept=".zip"
        hidden
        aria-label="从本地导入词典压缩包"
        onChange={(e) => {
          void importFiles(e.currentTarget.files);
          e.currentTarget.value = '';
        }}
      />
      <input
        ref={dirInputRef}
        type="file"
        multiple
        // @ts-expect-error webkitdirectory is supported in Chromium/Electron/Firefox/Safari
        webkitdirectory=""
        hidden
        aria-label="从本地导入词典目录"
        onChange={(e) => {
          void importFiles(e.currentTarget.files);
          e.currentTarget.value = '';
        }}
      />
      <input
        ref={userDictImportRef}
        type="file"
        accept=".txt,.tsv,.dict,.json"
        hidden
        aria-label="导入外部用户读音词典"
        onChange={(e) => {
          void importUserDictFile(e.currentTarget.files?.[0] ?? null);
          e.currentTarget.value = '';
        }}
      />

      <Tabs
        label="词典管理页签"
        value={tab}
        onChange={setTab}
        options={[
          {
            value: 'dictionary',
            label: '日语分词',
            icon: 'library_books',
            badge: status.installed ? '已就绪' : '未下载',
          },
          {
            value: 'userDict',
            label: '自定义读音',
            icon: 'translate',
            badge: userEntries.length > 0 ? String(userEntries.length) : undefined,
          },
          { value: 'english', label: '英文发音' },
        ]}
      >
        {(activeTab) =>
          activeTab === 'english' ? (
            <div className="dict-tab-body">
              <strong>CMUdict · {englishReady ? '已就绪' : '未安装'}</strong>
              <p>Carnegie Mellon University · 美式英语 · 约 3.5 MB</p>
              <input hidden type="file" ref={cmuInput} accept=".dict,.txt" onChange={e => {
                const file = e.target.files?.[0];
                if (file) void updateEnglish(file);
                e.target.value = '';
              }} />
              <Button icon="download" isDisabled={busy} onPress={() => void updateEnglish()}>下载 CMUdict</Button>
              <Button icon="upload_file" variant="outlined" isDisabled={busy} onPress={() => cmuInput.current?.click()}>导入 cmudict.dict</Button>
              {englishReady && <Button variant="text" isDisabled={busy} onPress={() => void updateEnglish('remove')}>清除英文词典</Button>}
              {error && <p role="alert">{error}</p>}
            </div>
          ) : activeTab === 'dictionary' ? (
            <div className="dict-tab-body">
              {status.installed ? (
                <div className="dict-card installed">
                  <div className="dict-card-head">
                    <Tag tone="ok" icon="check_circle">
                      词典已就绪
                    </Tag>
                    <span className="spacer" />
                    <span className="faint small tnum">{formatBytes(status.totalBytes)}</span>
                  </div>
                  <dl className="dict-meta">
                    <div>
                      <dt>词典名称</dt>
                      <dd>{status.name ?? NAIST_JDIC_INFO.name}</dd>
                    </div>
                    <div>
                      <dt>开源许可</dt>
                      <dd>{status.license ?? NAIST_JDIC_INFO.license}</dd>
                    </div>
                    <div>
                      <dt>缓存位置</dt>
                      <dd>{backendLabel(status.backend)}</dd>
                    </div>
                    {status.version && (
                      <div>
                        <dt>版本标识</dt>
                        <dd className="tnum">{status.version}</dd>
                      </div>
                    )}
                  </dl>
                  <div className="dict-actions-row">
                    <Button variant="outlined" size="sm" icon="upload_file" isDisabled={busy} onPress={() => zipInputRef.current?.click()}>
                      从本地 .zip 重新导入
                    </Button>
                    <Button variant="outlined" size="sm" icon="folder_open" isDisabled={busy} onPress={() => dirInputRef.current?.click()}>
                      从本地目录导入
                    </Button>
                    <span className="spacer" />
                    <Button variant="tonal" size="sm" danger icon="delete" isDisabled={busy} onPress={() => void clearCache()}>
                      清理缓存
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="dict-card">
                  <div className="dict-card-head">
                    <Icon name="info" className="dict-lead-ic" />
                    <strong>日语自动注音需要先获取词典</strong>
                  </div>
                  <p className="dict-notice-text">
                    只需下载一次，之后保存在本地，无需联网。可随时在此清理。
                  </p>
                  <dl className="dict-meta">
                    <div>
                      <dt>词典名称</dt>
                      <dd>{NAIST_JDIC_INFO.name}</dd>
                    </div>
                    <div>
                      <dt>开源许可</dt>
                      <dd>{NAIST_JDIC_INFO.license}</dd>
                    </div>
                    <div>
                      <dt>预估体积</dt>
                      <dd>{NAIST_JDIC_INFO.estimatedSizeLabel}</dd>
                    </div>
                    <div>
                      <dt>本地存储</dt>
                      <dd>{backendLabel(status.backend)}</dd>
                    </div>
                  </dl>

                  {!busy && (
                    <div className="dict-actions-row">
                      <Button variant="filled" icon="download" isDisabled={loadingStatus} onPress={() => void startDownload()}>
                        开始下载（{NAIST_JDIC_INFO.estimatedSizeLabel}）
                      </Button>
                      <Button variant="tonal" icon="upload_file" onPress={() => zipInputRef.current?.click()}>
                        导入本地词典包 (.zip)
                      </Button>
                      <Button variant="outlined" icon="folder_open" onPress={() => dirInputRef.current?.click()}>
                        选择本地词典目录…
                      </Button>
                    </div>
                  )}
                </div>
              )}

              {busy && (
                <div className="dict-progress-box">
                  <ProgressBar
                    label={progress ? phaseLabel(progress.phase) : '正在准备…'}
                    value={progress ? progress.percent : undefined}
                    showLabel
                  />
                  <div className="dict-progress-detail">
                    <span className="faint small">
                      {progress?.currentFile ? `${progress.currentFile} · ` : ''}
                      {progress && progress.totalBytes > 0
                        ? `${formatBytes(progress.loadedBytes)} / ${formatBytes(progress.totalBytes)}`
                        : '连接中…'}
                    </span>
                    <span className="spacer" />
                    {abortRef.current && (
                      <Button variant="text" size="sm" danger onPress={cancelDownload}>
                        取消下载
                      </Button>
                    )}
                  </div>
                </div>
              )}

              {error && (
                <div className="dict-error-box" role="alert">
                  <Icon name="warning" />
                  <span>{error}</span>
                  <span className="spacer" />
                  <Button variant="tonal" size="sm" icon="refresh" isDisabled={busy} onPress={() => void startDownload()}>
                    重试
                  </Button>
                </div>
              )}

              <div className="dict-mirror-row">
                <Button variant="text" size="sm" onPress={() => setShowMirror((v) => !v)}>
                  {showMirror ? '隐藏镜像地址' : '下载失败？使用镜像地址'}
                </Button>
                {showMirror && (
                  <TextField
                    label="镜像地址（留空使用默认地址）"
                    placeholder={NAIST_JDIC_INFO.defaultBaseUrl}
                    value={mirrorUrl}
                    onChange={setMirrorUrl}
                    disabled={busy}
                    helper="目录下需包含 manifest.json 和 12 个 .dat.gz 文件。"
                  />
                )}
              </div>
            </div>
          ) : (
            <div className="dict-tab-body">
              <p className="faint small dict-user-hint">
                自定义读音优先于词典，适合人名、特殊读法和专有名词。用「・」或「,」分拍，也可输入罗马音。
              </p>
              <div className="dict-user-form">
                <TextField
                  label="表层词"
                  placeholder="例如：二人 / 刹那"
                  size="sm"
                  value={surfaceInput}
                  onChange={setSurfaceInput}
                  onEnter={addUserEntry}
                />
                <TextField
                  label="分拍读音（・或 , 分隔，支持罗马音）"
                  placeholder="例如：ふ・た・り 或 fu,ta,ri"
                  size="sm"
                  value={readingInput}
                  onChange={setReadingInput}
                  onEnter={addUserEntry}
                  {...(resolvedNewSegments.length > 0
                    ? { helper: `预览分拍：${formatRubySegments(resolvedNewSegments)}（${resolvedNewSegments.length} 拍）` }
                    : {})}
                />
                <TextField
                  label="备注（可选）"
                  placeholder="例如：歌名特读"
                  size="sm"
                  value={noteInput}
                  onChange={setNoteInput}
                  onEnter={addUserEntry}
                />
                <Button
                  variant="filled"
                  size="sm"
                  icon="add"
                  isDisabled={!surfaceInput.trim() || resolvedNewSegments.length === 0}
                  onPress={addUserEntry}
                >
                  添加
                </Button>
              </div>

              <div className="dict-user-toolbar">
                <TextField
                  label="筛选词条"
                  labelPlacement="none"
                  size="sm"
                  icon="search"
                  placeholder="搜索表层词或读音…"
                  value={userSearch}
                  onChange={setUserSearch}
                  className="dict-user-search"
                />
                <span className="spacer" />
                <Button variant="outlined" size="sm" icon="upload_file" onPress={() => userDictImportRef.current?.click()}>
                  导入（StrangeUtaGame / RL / JSON）
                </Button>
                <Button variant="outlined" size="sm" icon="download" isDisabled={userEntries.length === 0} onPress={exportUserDict}>
                  导出文本
                </Button>
              </div>

              <div className="dict-user-list" role="region" aria-label="用户读音词典列表">
                {filteredUserEntries.length === 0 ? (
                  <p className="faint small dict-user-empty">
                    {userEntries.length === 0 ? '还没有自定义读音。' : '没有匹配的词条。'}
                  </p>
                ) : (
                  filteredUserEntries.map((entry) => (
                    <div key={entry.surface} className="dict-user-row">
                      <span className="dict-user-surface" lang="ja">
                        {entry.surface}
                      </span>
                      <span className="dict-user-segs" lang="ja">
                        {entry.segments.map((seg, i) => (
                          <span key={i} className="dict-seg-chip">
                            {seg}
                          </span>
                        ))}
                      </span>
                      <span className="dict-user-note faint small">{entry.note ?? ''}</span>
                      <IconButton icon="delete" label={`删除 ${entry.surface}`} size="sm" onPress={() => deleteUserEntry(entry.surface)} />
                    </div>
                  ))
                )}
              </div>
            </div>
          )
        }
      </Tabs>
    </Dialog>
  );
}
