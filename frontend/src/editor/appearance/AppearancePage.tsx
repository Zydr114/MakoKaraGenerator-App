import { memo, useCallback, useEffect, useMemo, useRef, useState, type ComponentProps, type CSSProperties, type MouseEvent, type ReactNode } from 'react';
import type { LyricBranchSummary } from '../../protocol';
import type { AudioController } from '../audio/audio-controller';
import { NoAudioBar } from '../audio/NoAudioBar';
import { Transport } from '../audio/Transport';
import type { TemplateLibraryStore } from '../library/template-library-store';
import type { TemplateThumbnails } from '../library/template-thumbnails';
import {
  clipTarget,
  describeTargets,
  lineTarget,
  MAX_TARGETS,
  nodeKindText,
  pickTarget,
  PROJECT_TARGET,
  rangeTargets,
  reconcileTargets,
  sampleKeyOf,
  TARGET_KIND_TEXT,
  targetCountText,
  targetKey,
  targetsSignature,
  tokenTarget,
  type AppearanceTarget,
  type NodeTarget,
} from '../model/appearance-targets';
import { BRANCH_ROLE_TEXT } from '../model/branches';
import { isTimed, stepToken, type EditorLine, type Selection } from '../model/lyrics';
import { clipName, clipsOf, lineRange, lineRangeText, nodeName, programOfNode, roleText, structureSections, type OrchestrationModel } from '../model/orchestration';
import { applicationNames, type ApplicationIndex, applicationsOn, nodeScopeOf } from '../model/preset-applications';
import { Tabs } from '../ui/Tabs';
import { MaterialParamsTab } from './MaterialParamsTab';
import { EffectParamsTab } from './EffectParamsTab';
import { formatColor } from '../model/settings';
import { AppearanceScope, LocateSelectedLines } from './AppearanceScope';
import { StyleColors } from '../ui/ColorPalette';
import { stylePalette } from '../model/color-palette';
import { FillPreview, useFillPreview } from './fill-preview';
import { BasicStyleTab, PictureStyleFields } from './BasicStyleTab';
import { PictureActions } from './picture-actions';
import { QuickStylePanel } from './QuickStylePanel';
import { linkedStyleGroups, type LinkedStylePanel } from './appearance-style';
import { useLinkedQuickPanel } from '../theme/SkinProvider';
import { TemplateCopyDialog, type CopyOrigin } from './TemplateCopyDialog';
import { SaveAppearanceTemplate } from './SaveAppearanceTemplate';
import { sourceGroups, sourceTarget, sourceText, STYLE_PROPERTY_TEXT, type SourceContext } from '../model/style-sources';
import { clipBands, clipColors } from '../orchestration/clip-bands';
import type { OrchestrationState, OrchestrationStore } from '../orchestration/orchestration-store';
import { nodeIcon } from '../orchestration/StructurePane';
import { PreviewPanel, previewTimeUs } from '../preview/PreviewPanel';
import { fitPreviewSize } from '../preview/preview-controller';
import type { EditorSession, EditorState } from '../session/editor-session';
import { Timeline, type TimelineTrack } from '../timeline/Timeline';
import { Button, IconButton } from '../ui/Button';
import { Segmented, Switch } from '../ui/choices';
import { cls } from '../ui/cls';
import { undoAfter } from '../session/undo-action';
import { toast } from '../ui/feedback';
import { TextField } from '../ui/fields';
import { useObservable } from '../ui/hooks';
import { Icon, type IconName } from '../ui/Icon';
import { ProgressBar } from '../ui/indicators';
import { Group, Note, ReadError } from '../workspace/panel';
import { StatusBar } from '../workspace/StatusBar';
import { WorkLayout } from '../workspace/WorkLayout';
import { isEditing } from '../ui/is-editing';
import { ApplicationsPanel, updateBlocked, updateProjectSnapshot, type ApplicationActions } from './ApplicationsPanel';
import { templateTrialKey, type AppearanceState, type AppearanceStore } from './appearance-store';
import { PictureTemplatePicker, TemplatePicker, type TemplateChoice } from './TemplatePicker';
import '../theme/appearance.css';
import '../theme/picture-inspector.css';

const PRESETS_WARNING = '预览暂不支持模板分配，工程中有分配时预览会失败。';
type InspectorTab = 'basic' | 'material' | 'effect' | 'layout';

/** 在样式库中编辑副本（W7 设计 §2.7）：复制好之后跳到样式库，带上回来时要恢复的目标。 */
export interface EditCopyRequest {
  targets: readonly AppearanceTarget[];
  /** 返回栏上的目标路径：“主歌词 / 第 2 行”。 */
  targetText: string;
  templateId: string;
}

/** 从样式库“保存并返回试看”回来：恢复目标，打开选择器选中这个个人模板。 */
export interface ReturnTrial {
  projectSessionId: string;
  templateRevision: string;
  targets: readonly AppearanceTarget[];
  templateId: string;
}

export interface AppearancePageProps {
  session: EditorSession;
  store: AppearanceStore;
  /** 编排状态：编排对象目标从这里取结构树和片段。 */
  orchestration: OrchestrationStore;
  library: TemplateLibraryStore;
  thumbnails: TemplateThumbnails;
  audio: AudioController | null;
  onUndo: () => void;
  onRedo: () => void;
  onSave: () => void;
  /** 复制好副本后去样式库。 */
  onEditCopy: (request: EditCopyRequest) => void;
  /** 从样式库返回试看；处理后调用 onReturnTrialDone。 */
  returnTrial: ReturnTrial | null;
  onReturnTrialDone: () => void;
}

interface PictureAppearanceOptions {
  onTargets: (targets: readonly AppearanceTarget[], anchorKey?: string) => void;
  position: ReactNode;
  layout: ReactNode;
  effectRequest?: number;
  enabled: boolean;
  showingTrial: boolean;
  onShowTrial: (show: boolean) => void;
}

/** 两页共用同一套目标浏览、属性编辑、分配与模板副本处理。画面页自行管理选区、画布和时间轴。 */
export function usePictureAppearance(props: AppearancePageProps, options: PictureAppearanceOptions) {
  return useAppearancePanels(props, options);
}

function useAppearancePanels(props: AppearancePageProps, picture?: PictureAppearanceOptions) {
  const { session, store, audio, library } = props;
  const state = useObservable(session.state$);
  const view = useObservable(store.state$);
  const [selectedTab, setTab] = useState<InspectorTab>('basic');
  const tab = selectedTab === 'layout' && !picture?.layout ? 'basic' : selectedTab;
  const enabled = picture?.enabled ?? true;
  const onTargets = picture?.onTargets ?? ((targets: readonly AppearanceTarget[], anchor?: string) => store.setTargets(targets, anchor));
  const [groupId, setGroupId] = useState('text');
  const inspector = useRef<HTMLDivElement>(null);
  const orchestration = useObservable(props.orchestration.state$);
  const model = orchestration.model;
  const selected = view.targets[0];
  const kind = selected?.kind === 'node' && model?.byId.get(selected.nodeId)?.textBlock ? 'textBlock' : selected?.kind;
  const linked = useLinkedQuickPanel(picture ? 'picture' : 'appearance');
  const groups = useMemo(() => linked && kind ? linkedStyleGroups(kind) : [], [linked, kind]);
  // 文本单元没有文字组，临时显示填充，不覆盖切回整句时的选择。
  const active = groups.find(g => g.id === groupId) ?? groups[0];
  const panel: LinkedStylePanel | undefined = active && {
    groups, active,
    select: id => {
      setGroupId(id);
      setTab('basic');
      if (inspector.current) inspector.current.scrollTop = 0;
    },
  };
  const libraries = useObservable(library.state$);
  const [picking, setPicking] = useState(false);
  /** 选择器打开时先选中的模板（从样式库返回时）。 */
  const [pickInitial, setPickInitial] = useState<(TemplateChoice & ReturnTrial) | null>(null);
  const canApply = session.supportsCommand('presetApplications.apply') && !state.summary.isReadOnly;
  const canvasWidth = state.settings?.canvasWidth;
  const canvasHeight = state.settings?.canvasHeight;
  const previewSize = useMemo(() => fitPreviewSize(canvasWidth, canvasHeight), [canvasWidth, canvasHeight]);
  const fill = useFillPreview(store, audio, previewSize);
  const currentStyle = view.styles?.selection?.first;
  const colors = useMemo(() => currentStyle ? stylePalette(currentStyle) : [], [currentStyle]);
  const branches = useProjectBranches(state);

  const ownsSelection = !picture;
  useEffect(() => { if (ownsSelection) store.followCurrentLine(); }, [store, ownsSelection]);
  useEffect(() => { if (ownsSelection) store.setOrchestration(model); }, [store, model, ownsSelection]);
  useEffect(() => {
    if (!enabled) {
      store.endTrial();
      setPickInitial(null);
    }
  }, [enabled, store]);
  // “更新”要知道模板现在在哪个库里：进页面时读一次两个库，更新前再重读。
  useEffect(() => {
    if (!library.state.personal || !library.state.builtin) void library.load();
  }, [library]);

  const mountedSession = useRef<EditorSession | null>(null);
  const updating = useRef(false);
  const [updatingId, setUpdatingId] = useState<string | null>(null);
  useEffect(() => {
    mountedSession.current = session;
    return () => { mountedSession.current = null; };
  }, [session]);
  const actions = useMemo((): ApplicationActions => ({
    setEnabled: (app, enabled) => void store.setEnabled(app, enabled),
    remove: (apps, text) => {
      const before = session.latestRevision;
      void store.remove(apps.map((a) => a.applicationId)).then((ok) => ok && toast(`已移除${text}`, undoAfter(session, before)));
    },
    updatingId,
    update: (app) => {
      if (updating.current) return;
      updating.current = true;
      setUpdatingId(app.applicationId);
      void updateProjectSnapshot(session, store, library, app, () => mountedSession.current === session).finally(() => {
        updating.current = false;
        setUpdatingId(null);
      });
    },
    updateBlocked: app => updateBlocked(library, app),
  }), [library, libraries, session, store, updatingId]);

  // 从样式库返回：原目标还在就恢复并打开选择器试看副本，不在了就请用户重新选择。
  const { returnTrial, onReturnTrialDone } = props;
  const restorePictureTargets = picture?.onTargets;
  const handledReturn = useRef<ReturnTrial | null>(null);
  useEffect(() => {
    if (!returnTrial || handledReturn.current === returnTrial) return;
    handledReturn.current = returnTrial;
    onReturnTrialDone();
    const { targets } = returnTrial;
    const { linesByBranch, branches, branchId } = session.state;
    const valid = returnTrial.projectSessionId === session.projectSessionId && targets.length > 0 &&
      (restorePictureTargets
        ? reconcileTargets(targets, branches?.map(b => b.id) ?? [branchId], linesByBranch, model) === targets
        : store.restoreTargets(targets));
    if (!valid) {
      session.notify({ level: 'warning', message: '原来的目标已经不存在。请重新选择目标，再试看模板。' });
      return;
    }
    restorePictureTargets?.(targets);
    setPickInitial({ ...returnTrial, libraryId: 'personal' });
    setPicking(true);
  }, [returnTrial, onReturnTrialDone, store, session, restorePictureTargets, model]);
  const stillOnTarget = () => !pickInitial || (pickInitial.projectSessionId === session.projectSessionId &&
    pickInitial.targets.length === store.state.targets.length &&
    pickInitial.targets.every((target, i) => targetKey(target) === targetKey(store.state.targets[i]!)));
  const lostTarget = !stillOnTarget();
  useEffect(() => {
    if (!lostTarget) return;
    store.endTrial();
    setPicking(false);
    setPickInitial(null);
    session.notify({ level: 'warning', message: '原试看目标已变化，未应用副本。请重新选择目标。' });
  }, [lostTarget, session, store]);

  // 只展示当前分配。复制哪一份定义由用户在弹窗确认，找不到库模板时仍能复制工程快照。
  const [copyOrigin, setCopyOrigin] = useState<CopyOrigin | null>(null);
  const direct = view.targets.length === 1 && view.applications?.index ? applicationsOn(view.applications.index, view.targets) : [];
  const copyDisabled = view.applications?.status !== 'ready' || view.applications.revision !== session.latestRevision ||
    state.syncing || !!state.pendingCommands || !!view.applying || !!view.writingStyle || libraries.busy;
  const editCopy = () => {
    if (copyDisabled || !direct.length || view.targets !== store.state.targets) return;
    setCopyOrigin({
      projectSessionId: session.projectSessionId, revision: session.latestRevision, targets: view.targets,
      targetText: describeTargets(view.targets, state.branches, state.linesByBranch, model), applications: direct,
    });
  };

  const selectedIndex = state.selection ? state.lines.findIndex((l) => l.id === state.selection!.lineId) : -1;
  const selectedLine = state.lines[selectedIndex];
  const target = view.targets.length === 1 ? view.targets[0] : undefined;
  const replay = selectedLine && isTimed(selectedLine) && selectedLine.status !== 'invalid' && selectedLine.endUs > selectedLine.startUs &&
    (target?.kind === 'line' || target?.kind === 'token') && target.lineId === selectedLine.id && target.branchId === selectedLine.branchId
    ? { key: targetKey(target), number: selectedIndex + 1, startUs: selectedLine.startUs, endUs: selectedLine.endUs } : undefined;
  const onNodeScope = (includeDescendants: boolean) => {
    if (!picture) store.setIncludeDescendants(includeDescendants);
    else if (selected?.kind === 'node') onTargets([{ ...selected, includeDescendants }]);
  };
  const picker: Omit<ComponentProps<typeof TemplatePicker>, 'open'> = {
    initialChoice: lostTarget ? null : pickInitial,
    targetKind: sampleKeyOf(selected, model),
    applyError: () => session.state.notice?.message,
    nodeScope: kind === 'node' && selected?.kind === 'node' ? selected.includeDescendants : undefined,
    onNodeScope,
    countText: targetCountText(view.targets, model),
    targetPath: describeTargets(view.targets, state.branches, state.linesByBranch, model),
    branches, library, thumbnails: props.thumbnails,
    busy: !!view.applying || (!!picture && !!fill.context.active),
    previewSize,
    canTrial: store.canTrial,
    applyBlocked: picture && fill.context.active ? '请先完成颜色试调。' : state.summary.isReadOnly ? '工程只读，不能应用模板。' : canApply ? undefined : '当前后端不支持应用模板。',
    trial: view.trial,
    onTrial: (libraryId, revision, template, branchInputs) => {
      if (!stillOnTarget() || (picture && (fill.context.active || view.targets !== store.state.targets))) return;
      if (picture) audio?.pause();
      store.trial(libraryId, revision, template, previewTimeUs(audio), previewSize, branchInputs);
    },
    onEndTrial: () => store.endTrial(),
    onApply: async (libraryId, revision, template, branchInputs) => {
      if (!canApply || !stillOnTarget() || (picture && fill.context.active)) return 'failed';
      const before = session.latestRevision;
      const key = templateTrialKey(libraryId, revision, template, targetsSignature(view.targets), branchInputs);
      const valid = () => mountedSession.current === session && !session.state.summary.isReadOnly &&
        !session.state.syncing && view.targets === store.state.targets && stillOnTarget() &&
        library.state[libraryId]?.revision === revision &&
        library.summary(libraryId, template.templateId)?.templateRevision === template.templateRevision &&
        (!picture || (session.latestRevision === before && (!store.canTrial ||
          (view.trial === store.state.trial && view.trial?.status === 'ready' &&
            view.trial.key === key && view.trial.revision === before))));
      if (picture && !valid()) return 'failed';
      const result = await store.apply(libraryId, revision, template, branchInputs, pickInitial || picture
        ? expected => expected === before && valid() : undefined);
      if (result === 'applied' && mountedSession.current === session) toast(`已应用“${template.name}”到 ${targetCountText(view.targets, model)}`, undoAfter(session, before));
      return result;
    },
    onClose: () => {
      setPicking(false);
      setPickInitial(null);
    },
  };

  const onShowTrial = picture?.onShowTrial;
  const beginFill = useCallback(() => {
    if (!store.state.trial) return;
    store.endTrial();
    onShowTrial?.(false);
  }, [store, onShowTrial]);
  const withColors = (children: ReactNode) => (
    <StyleColors value={colors}><FillPreview value={fill.context}>
      <PictureActions value={picture && { onTargets, beginFill }}>{children}</PictureActions>
    </FillPreview></StyleColors>
  );
  const browser = <TargetBrowser state={state} view={view} orchestration={orchestration} onTargets={onTargets}
    lyricsOnly={!!picture} inactive={!enabled} />;
  const quickPanel = enabled && !view.reselect && view.styles?.selection && !view.styles.evaluationFailures?.length &&
      view.styles.status !== 'error' && view.styles.status !== 'limited'
    ? withColors(<QuickStylePanel textBlock={kind === 'textBlock'} store={store} linked={panel} tab={tab} />) : null;
  const inspectorContent = enabled ? withColors(
    <div ref={inspector} className={cls('appearance-inspector', picture && 'picture-inspector')}>
      <Inspector
        picture={picture}
        picker={picture && <PictureTemplatePicker {...picker} targetSignature={targetsSignature(view.targets)}
          showingTrial={picture.showingTrial} onShowTrial={picture.onShowTrial} />}
        linked={panel}
        tab={tab}
        setTab={setTab}
        audio={audio}
        state={state}
        branches={branches}
        view={view}
        model={model}
        store={store}
        library={library}
        onIncludeDescendants={onNodeScope}
        canApply={canApply}
        canUndoApply={store.canUndoApply}
        actions={actions}
        onPick={() => setPicking(true)}
        onUndoApply={() => void store.undoApply()}
        onRetryApplications={() => store.reloadApplications()}
        canReadSources={store.canReadSources}
        onSourcesOpen={(open) => store.setSourcesOpen(open)}
        onRetrySources={() => store.reloadStyles()}
        onPickSource={target => onTargets([target])}
        copy={direct.length ? { disabled: copyDisabled, run: editCopy } : undefined}
      />
    </div>
  ) : null;
  const dialogs = (
    <>
      {copyOrigin && (
        <TemplateCopyDialog origin={copyOrigin} store={store} session={session} library={library}
          onEditCopy={props.onEditCopy} onClose={() => setCopyOrigin(null)} />
      )}
      {!picture && <TemplatePicker {...picker} open={picking && !lostTarget} />}
    </>
  );
  return {
    state, view, orchestration, browser, inspector: inspectorContent, quickPanel, dialogs,
    fillReplacement: enabled ? fill.replacement : undefined,
    fillActive: enabled && !!fill.context.active,
    replay: enabled ? replay : undefined,
    warning: view.presetsPreview === false ? PRESETS_WARNING : undefined,
  };
}

/**
 * 外观页（整体设计 §5.4，W3 设计 §2.6、§2.7，W7 设计 §2.7）：左栏目标浏览器（歌词来源和编排对象），中栏成片预览，右栏检查器；
 * 底部是播放条与只读时间轴，点选或框选行、点选片段轨的片段同步目标。
 */
export function AppearancePage(props: AppearancePageProps) {
  const { session, store, audio } = props;
  const { state, view, orchestration, browser, inspector, quickPanel, dialogs, replay, fillReplacement, warning } = useAppearancePanels(props);
  const model = orchestration.model;
  const [loopLine, setLoopLine] = useState(false);
  const selectedLine = state.selection ? state.lines.find(l => l.id === state.selection!.lineId) : undefined;
  useAppearanceKeys(props);
  useEffect(() => {
    if (!audio) return;
    audio.setLoop(loopLine && selectedLine && isTimed(selectedLine) ? { startUs: selectedLine.startUs, endUs: selectedLine.endUs } : undefined);
  }, [audio, loopLine, selectedLine]);

  // 时间轴高亮：选中的行和文本单元；选中来源时高亮它的全部行，选中片段时高亮片段里的句子。
  const program = model?.programByBranch.get(state.branchId);
  const marked = useMemo(() => {
    const ids = new Set<string>();
    for (const t of view.targets) {
      if (t.kind === 'line') ids.add(t.lineId);
      else if (t.kind === 'token') ids.add(t.tokenId);
      else if (t.kind === 'branch' && t.branchId === state.branchId) for (const l of state.lines) ids.add(l.id);
      else if (t.kind === 'clip') for (const id of program?.clips?.find((c) => c.id === t.clipId)?.lineIds ?? []) ids.add(id);
    }
    return ids;
  }, [view.targets, state.branchId, state.lines, program]);

  // 只读的片段轨（W7 设计 §2.7）：当前来源的片段，选中的片段高亮；点选片段就选中它。
  const clips = useMemo(() => clipsOf(program, state.lines), [program, state.lines]);
  const tracks = useMemo((): TimelineTrack[] | undefined => {
    if (orchestration.status === 'unsupported') return undefined;
    const colors = model && program ? clipColors(model, program) : new Map<string, number>();
    const selected = new Set(view.targets.flatMap((t) => (t.kind === 'clip' ? [t.clipId] : [])));
    return [{ id: 'clips', empty: '没有片段', bands: clipBands(clips, state.lines, colors, selected) }];
  }, [orchestration.status, model, program, clips, state.lines, view.targets]);
  const selectBand = useCallback(
    (_track: string, clipId: string) => {
      const branchId = session.state.branchId;
      store.setTargets([clipTarget(branchId, clipId)]);
    },
    [session, store],
  );

  const selectFromTimeline = useCallback(
    (selection: Selection, options: { additive: boolean }) => {
      const line = session.state.lines.find((l) => l.id === selection.lineId);
      if (!line) return;
      const target = selection.tokenId ? tokenTarget(line, selection.tokenId) : lineTarget(line);
      store.setTargets(pickTarget(store.state.targets, target, options.additive));
    },
    [session, store],
  );

  const selectLines = useCallback(
    (lineIds: string[], options: { additive: boolean }) => {
      const lines = session.state.lines.filter((l) => lineIds.includes(l.id));
      const current = store.state.targets;
      const keep = options.additive && current[0]?.kind === 'line' ? current : [];
      const keys = new Set(keep.map(targetKey));
      const added = lines.map(lineTarget).filter((t) => !keys.has(targetKey(t)));
      store.setTargets([...keep, ...added].slice(0, MAX_TARGETS));
    },
    [session, store],
  );

  return (
    <WorkLayout
      page="appearance"
      className="appearance"
      stage="center"
      left={{
        label: '外观目标',
        content: browser,
      }}
      center={
        <section className="stage-canvas appearance-canvas">
          <PreviewPanel session={session} audio={audio} replay={replay} replacement={fillReplacement}
            titleAction={audio && view.targets.length > 1 && !view.reselect && (
              <LocateSelectedLines targets={view.targets} state={state} audio={audio} onLocate={timeUs => {
                if (store.state.targets === view.targets && session.state.linesByBranch === state.linesByBranch) audio.seek(timeUs);
              }} />
            )}
            warning={warning} />
        </section>
      }
      right={{ label: '外观检查器', quickPanel, content: inspector }}
      timeline={!!audio}
      dock={
        <>
          <NoAudioBar session={session} />
          {audio && (
            <Timeline
              key={state.summary.audioAssetId}
              audio={audio}
              lines={state.lines}
              selection={state.selection}
              frameRate={session.frameRate}
              marked={marked}
              onSelect={selectFromTimeline}
              onSelectLines={selectLines}
              tracks={tracks}
              onSelectBand={selectBand}
              leading={
                <Transport
                  audio={audio}
                  lines={state.lines}
                  loopLine={loopLine}
                  onLoopLine={setLoopLine}
                  loopAvailable={!!selectedLine && isTimed(selectedLine)}
                  help="空格 播放／暂停 · ↑↓ 选行 · ←→ 选文本单元"
                />
              }
            />
          )}
        </>
      }
      status={<StatusBar state={state} />}
    >
      {dialogs}
    </WorkLayout>
  );
}

/** 工程里的来源；后端没有开放来源列表时只有当前来源。 */
function useProjectBranches(state: EditorState): readonly LyricBranchSummary[] {
  return useMemo(
    () => state.branches ?? [{ id: state.branchId, name: '歌词', role: 'primary' as const, timingMode: 'independent' as const, lineCount: state.lines.length }],
    [state.branches, state.branchId, state.lines.length],
  );
}

// ── 目标浏览器 ──

const BRANCH_ICON: Record<LyricBranchSummary['role'], IconName> = { primary: 'lyrics', translation: 'translate', annotation: 'text_fields', custom: 'description' };

/**
 * 左栏（稿件 #appearance）：上面是工程默认、各来源和它们的行（展开的行下面是文本单元），可以搜索行；
 * 下面一块浅底是编排对象，在“结构”和“片段”之间切换。
 */
function TargetBrowser(props: {
  lyricsOnly: boolean;
  inactive: boolean;
  state: EditorState;
  view: AppearanceState;
  orchestration: OrchestrationState;
  onTargets: (targets: AppearanceTarget[], anchorKey?: string) => void;
}) {
  const { state, view } = props;
  const model = props.orchestration.model;
  const branches = useProjectBranches(state);
  const [query, setQuery] = useState('');
  const [openBranches, setOpenBranches] = useState<ReadonlySet<string>>(() => new Set([state.branchId]));
  const [openLines, setOpenLines] = useState<ReadonlySet<string>>(() => new Set());
  const [openObjects, setOpenObjects] = useState<ReadonlySet<string>>(() => new Set([state.branchId, '']));
  const [objectView, setObjectView] = useState<ObjectView>('structure');
  const selected = useMemo(() => new Set(props.inactive ? [] : view.targets.map(targetKey)), [view.targets, props.inactive]);
  const assigned = view.applications?.index;
  const root = useRef<HTMLDivElement>(null);

  // 选中的行、文本单元、片段或节点所在的来源和行自动展开（片段、节点切到对应的显示），并滚进视野。
  const only = !props.inactive && view.targets.length === 1 ? view.targets[0] : undefined;
  useEffect(() => {
    if (!only || only.kind === 'project' || only.kind === 'branch') return;
    if (only.kind === 'line' || only.kind === 'token') {
      setOpenBranches((open) => (open.has(only.branchId) ? open : new Set([...open, only.branchId])));
      if (only.kind === 'token') setOpenLines((open) => (open.has(only.lineId) ? open : new Set([...open, only.lineId])));
    } else {
      if (props.lyricsOnly) return;
      setObjectView(only.kind === 'clip' ? 'clips' : 'structure');
      const branchId = only.kind === 'clip' ? only.branchId : (model && programOfNode(model, only.nodeId)?.branchId) ?? '';
      setOpenObjects((open) => (open.has(branchId) ? open : new Set([...open, branchId])));
    }
    requestAnimationFrame(() => root.current?.querySelector(`[data-target-key="${CSS.escape(targetKey(only))}"]`)?.scrollIntoView({ block: 'nearest' }));
  }, [only, model, props.lyricsOnly]);

  const pick = (event: MouseEvent, target: AppearanceTarget, siblings: () => AppearanceTarget[]) => {
    // 画面页统一校验选区上限，避免在左栏静默截断后向部分对象写入。
    const limit = props.lyricsOnly ? Infinity : MAX_TARGETS;
    const anchor = props.inactive ? undefined : view.anchorKey;
    if (event.shiftKey && target.kind !== 'project' && target.kind !== 'node') {
      props.onTargets(rangeTargets(siblings(), anchor, target, limit), anchor);
      return;
    }
    props.onTargets(pickTarget(props.inactive ? [] : view.targets, target, event.ctrlKey || event.metaKey, limit));
  };

  const q = query.trim().toLowerCase();
  const branchTargets = () => branches.map((b): AppearanceTarget => ({ kind: 'branch', branchId: b.id }));
  const invalid = assigned?.invalid.length ?? 0;

  return (
    <div className="appearance-targets" ref={root}>
      {!props.lyricsOnly && <div className="pane-head">
        <h3>外观目标</h3>
        <span className="spacer" />
        <span className="faint">Ctrl 加选，Shift 连选</span>
      </div>}
      <div className="tsearch">
        <TextField label="搜索行" labelPlacement="none" icon="search" placeholder="搜索行" size="sm" value={query} onChange={setQuery} onEscape={() => setQuery('')} />
      </div>
      <div className="atree" role="tree" aria-label="外观目标" aria-multiselectable>
        <TreeRow
          level={1}
          icon="home"
          label="工程默认"
          title="所有歌词的基础外观"
          sub={invalid > 0 ? `${invalid} 个失效分配` : undefined}
          warn={invalid > 0}
          assigned={assigned}
          target={PROJECT_TARGET}
          selected={selected.has('project')}
          onPick={(e) => pick(e, PROJECT_TARGET, () => [])}
        />
        {branches.map((branch) => {
          const lines = state.linesByBranch[branch.id] ?? [];
          const visible = q ? lines.filter((l) => l.text.toLowerCase().includes(q)) : lines;
          const open = q ? visible.length > 0 : openBranches.has(branch.id);
          const target: AppearanceTarget = { kind: 'branch', branchId: branch.id };
          const lineTargets = () => lines.map(lineTarget);
          return (
            <div key={branch.id} role="group">
              <TreeRow
                level={1}
                icon={BRANCH_ICON[branch.role]}
                label={branch.name || branch.id}
                title={BRANCH_ROLE_TEXT[branch.role]}
                sub={`${lines.length} 行`}
                assigned={assigned}
                target={target}
                selected={selected.has(targetKey(target))}
                expanded={open}
                onToggle={() => setOpenBranches((s) => toggled(s, branch.id))}
                onPick={(e) => pick(e, target, branchTargets)}
              />
              {open &&
                visible.map((line) => (
                  <LineRows
                    key={line.id}
                    line={line}
                    number={lines.indexOf(line) + 1}
                    selected={selected}
                    assigned={assigned}
                    open={openLines.has(line.id)}
                    onToggle={() => setOpenLines((s) => toggled(s, line.id))}
                    onPick={(e, t) => pick(e, t, t.kind === 'line' ? lineTargets : () => line.tokens.map((k) => tokenTarget(line, k.id)))}
                  />
                ))}
            </div>
          );
        })}
        {q && branches.every((b) => !(state.linesByBranch[b.id] ?? []).some((l) => l.text.toLowerCase().includes(q))) && (
          <Note className="target-empty">没有匹配的行。</Note>
        )}
      </div>
      {!props.lyricsOnly && !q && (
        <ObjectSections
          orchestration={props.orchestration}
          branches={branches}
          linesByBranch={state.linesByBranch}
          selected={selected}
          assigned={assigned}
          open={openObjects}
          view={objectView}
          onView={setObjectView}
          onToggle={(branchId) => setOpenObjects((s) => toggled(s, branchId))}
          onPick={pick}
        />
      )}
    </div>
  );
}

function toggled(set: ReadonlySet<string>, id: string): ReadonlySet<string> {
  const next = new Set(set);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
}

type ObjectView = 'structure' | 'clips';

/**
 * 编排对象（W7 设计 §2.7）：按来源分节（只有一个来源时不写来源行），“结构”是结构树形状的容器、组、槽位，
 * “片段”是片段的名称和句子范围。节点一次只选一个；片段可以在同一来源里加选、连选。
 */
function ObjectSections(props: {
  orchestration: OrchestrationState;
  branches: readonly LyricBranchSummary[];
  linesByBranch: Readonly<Record<string, readonly EditorLine[]>>;
  selected: ReadonlySet<string>;
  assigned: ApplicationIndex | undefined;
  open: ReadonlySet<string>;
  view: ObjectView;
  onView: (view: ObjectView) => void;
  onToggle: (branchId: string) => void;
  onPick: (event: MouseEvent, target: AppearanceTarget, siblings: () => AppearanceTarget[]) => void;
}) {
  const { orchestration, assigned } = props;
  const model = orchestration.model;
  // 独立字幕没有歌词来源。保留完整结构，只在浏览歌词片段时跳过无来源的分节。
  const structure = useMemo(() => model ? structureSections(model, props.branches) : [], [model, props.branches]);
  if (orchestration.status === 'unsupported') return null;
  const sections = props.view === 'structure' ? structure : structure.filter(section => section.branchId);
  const clipsBy = new Map(sections.map(s => [s.key, s.branchId ? clipsOf(s.program, props.linesByBranch[s.branchId] ?? []) : []]));
  const clipCount = [...clipsBy.values()].reduce((n, clips) => n + clips.length, 0);
  const several = sections.length > 1;
  return (
    <section className="sect target-objects" aria-label="编排对象">
      <header>
        <h4>编排对象</h4>
        <span className="spacer" />
        {model && (
          <Segmented
            label="编排对象的显示"
            size="sm"
            value={props.view}
            options={[
              { value: 'structure', label: '结构' },
              { value: 'clips', label: `片段 ${clipCount}` },
            ]}
            onChange={props.onView}
          />
        )}
      </header>
      {!model ? (
        <Note error={orchestration.status === 'error'} className="target-empty">
          {orchestration.status === 'error' ? orchestration.error : '正在读取编排结构…'}
        </Note>
      ) : (
        <div className="atree" role="tree" aria-label="编排对象">
          {sections.map((section) => {
            const branchId = section.branchId ?? '';
            const lines = props.linesByBranch[branchId] ?? [];
            const clips = clipsBy.get(section.key) ?? [];
            const open = !several || props.open.has(branchId);
            const clipTargets = () => clips.map((c) => clipTarget(branchId, c.id));
            const empty = props.view === 'structure' ? (section.rows.length === 0 ? '没有编排结构' : undefined) : clips.length === 0 ? '没有片段' : undefined;
            const indent = several ? 1 : 0;
            return (
              <div key={section.key} role="group" data-object-branch={branchId}>
                {several && (
                  <div role="treeitem" aria-level={1} aria-expanded={open} aria-selected={false} className="at object-section" onClick={() => props.onToggle(branchId)}>
                    <Icon name={open ? 'keyboard_arrow_down' : 'chevron_right'} className="car" />
                    <span className="tx">{section.title}</span>
                    <span className="sub">{props.view === 'structure' ? `${section.rows.length} 个对象` : `${clips.length} 个片段`}</span>
                  </div>
                )}
                {open && empty && <Note className="target-empty">{empty}</Note>}
                {open &&
                  props.view === 'structure' &&
                  section.rows.map(({ node, depth }) => {
                    const target: NodeTarget = { kind: 'node', nodeId: node.id, includeDescendants: !node.textBlock && (nodeScopeOf(assigned, node.id) ?? true) };
                    return (
                      <TreeRow
                        key={node.id}
                        level={1 + indent + depth}
                        depth={indent + depth}
                        icon={nodeIcon(model, node)}
                        label={nodeName(model, node)}
                        title={roleText(model, node)}
                        rowClass="object-row"
                        assigned={assigned}
                        target={target}
                        selected={props.selected.has(targetKey(target))}
                        onPick={(e) => props.onPick(e, target, () => [])}
                      />
                    );
                  })}
                {open &&
                  props.view === 'clips' &&
                  clips.map((clip, i) => {
                    const target = clipTarget(branchId, clip.id);
                    const range = lineRange(lines, clip.lineIds);
                    return (
                      <TreeRow
                        key={clip.id}
                        level={1 + indent}
                        depth={indent}
                        icon="view_quilt"
                        label={clipName(clip, i + 1)}
                        sub={range ? lineRangeText(range) : '没有句子'}
                        rowClass="object-row clip-row"
                        assigned={assigned}
                        target={target}
                        selected={props.selected.has(targetKey(target))}
                        onPick={(e) => props.onPick(e, target, clipTargets)}
                      />
                    );
                  })}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

const LineRows = memo(function LineRows(props: {
  line: EditorLine;
  number: number;
  selected: ReadonlySet<string>;
  assigned: ApplicationIndex | undefined;
  open: boolean;
  onToggle: () => void;
  onPick: (event: MouseEvent, target: AppearanceTarget) => void;
}) {
  const { line, assigned } = props;
  const target = lineTarget(line);
  return (
    <>
      <TreeRow
        level={2}
        depth={1}
        rowClass="line-row"
        label={line.text || '（空行）'}
        index={String(props.number)}
        assigned={assigned}
        target={target}
        selected={props.selected.has(targetKey(target))}
        expanded={line.tokens.length > 0 ? props.open : undefined}
        onToggle={props.onToggle}
        onPick={(e) => props.onPick(e, target)}
      />
      {props.open && line.tokens.length > 0 && (
        <div className="tokchips" role="group">
          {line.tokens.map((token) => {
            const t = tokenTarget(line, token.id);
            const key = targetKey(t);
            const template = templateText(assigned, t);
            return (
              <button
                key={token.id}
                type="button"
                role="treeitem"
                aria-level={3}
                aria-selected={props.selected.has(key)}
                data-target-key={key}
                className={cls('tok', props.selected.has(key) && 'sel', !!template && 'has-template')}
                title={template ? `模板：${template}` : undefined}
                onMouseDown={(e) => e.shiftKey && e.preventDefault()}
                onClick={(e) => props.onPick(e, t)}
              >
                {token.text || '␣'}
              </button>
            );
          })}
        </div>
      )}
    </>
  );
});

/** 目标的一行：展开钮、图标或行号、名称、说明，右边是直接分配的模板名。 */
function TreeRow(props: {
  level: number;
  /** 缩进的层数，缺省按 level - 1。 */
  depth?: number;
  rowClass?: string;
  icon?: IconName;
  index?: string;
  label: string;
  /** 悬停时的说明（例如来源的角色、节点的种类）。 */
  title?: string;
  /** 名称后面的浅色说明。 */
  sub?: string | undefined;
  warn?: boolean;
  assigned: ApplicationIndex | undefined;
  target: AppearanceTarget;
  selected: boolean;
  /** undefined 表示不能展开。 */
  expanded?: boolean | undefined;
  onToggle?: () => void;
  onPick: (event: MouseEvent) => void;
}) {
  const key = targetKey(props.target);
  const apps = props.assigned?.byTarget.get(key);
  const template = applicationNames(apps);
  const off = !!apps && apps.length > 0 && apps.every((a) => !a.enabled);
  return (
    <div
      role="treeitem"
      aria-level={props.level}
      aria-selected={props.selected}
      aria-expanded={props.expanded}
      data-target-key={key}
      className={cls('at', props.rowClass, props.selected && 'sel')}
      style={{ '--d': props.depth ?? props.level - 1 } as CSSProperties}
      title={props.title}
      onMouseDown={(e) => e.shiftKey && e.preventDefault()}
      onClick={props.onPick}
    >
      {props.expanded === undefined ? (
        <span className="car none" />
      ) : (
        <button
          type="button"
          className="car"
          aria-label={props.expanded ? '收起' : '展开'}
          onClick={(e) => {
            e.stopPropagation();
            props.onToggle?.();
          }}
        >
          <Icon name={props.expanded ? 'keyboard_arrow_down' : 'chevron_right'} />
        </button>
      )}
      {props.icon && <Icon name={props.icon} className="ti" />}
      {props.index && <span className="n">{props.index}</span>}
      <span className="tx">{props.label}</span>
      {props.sub && <span className={cls('sub', props.warn && 'warn')}>{props.sub}</span>}
      {template && (
        <span className={cls('asg', off && 'off')} title={`模板：${template}`}>
          <i />
          <span>{template}</span>
        </span>
      )}
    </div>
  );
}

function templateText(index: ApplicationIndex | undefined, target: AppearanceTarget): string | undefined {
  return index ? applicationNames(index.byTarget.get(targetKey(target))) : undefined;
}

// ── 检查器 ──

/** 检查器的标题：单选一行时名称是这行的文字，其余按目标路径拆成位置和名称。 */
function inspectorHead(targets: readonly AppearanceTarget[], state: EditorState, model: OrchestrationModel | undefined): { crumbs: string[]; title: string; kind?: string } {
  const first = targets[0];
  if (!first || first.kind === 'project') return { crumbs: [], title: '工程默认' };
  const path = describeTargets(targets, state.branches, state.linesByBranch, model);
  const node = first.kind === 'node' && targets.length === 1 ? model?.byId.get(first.nodeId) : undefined;
  const kindText = node && model ? nodeKindText(model, node) : TARGET_KIND_TEXT[first.kind];
  const kind = targets.length > 1 ? `${kindText} · ${targets.length} 个` : kindText;
  if (targets.length === 1 && first.kind === 'line') {
    const line = state.linesByBranch[first.branchId]?.find((l) => l.id === first.lineId);
    if (line) return { crumbs: path.split(' / '), title: line.text || '（空行）', kind };
  }
  if (path.includes('；')) return { crumbs: [], title: path, kind };
  const parts = path.split(' / ');
  return { crumbs: parts.slice(0, -1), title: parts.at(-1) ?? path, kind };
}

function Inspector(props: {
  picture: PictureAppearanceOptions | undefined;
  picker: ReactNode;
  linked: LinkedStylePanel | undefined;
  tab: InspectorTab;
  setTab: (tab: InspectorTab) => void;
  audio: AudioController | null;
  state: EditorState;
  branches: readonly LyricBranchSummary[];
  view: AppearanceState;
  model: OrchestrationModel | undefined;
  store: AppearanceStore;
  library: TemplateLibraryStore;
  canApply: boolean;
  canUndoApply: boolean;
  actions: ApplicationActions;
  onPick: () => void;
  onUndoApply: () => void;
  onRetryApplications: () => void;
  onIncludeDescendants: (value: boolean) => void;
  canReadSources: boolean;
  onSourcesOpen: (open: boolean) => void;
  onRetrySources: () => void;
  onPickSource: (target: AppearanceTarget) => void;
  /** “在样式库中编辑副本”；目标上没有直接分配时没有。 */
  copy: { disabled: boolean; run: () => void } | undefined;
}) {
  const { state, view, model } = props;
  const targets = view.targets;
  const first = targets[0];
  const { tab, setTab, linked, picture } = props;
  const [showAssignments, setShowAssignments] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const scrollDetails = () => {
    const container = panel.current?.parentElement;
    const heading = panel.current?.querySelector('.picture-heading');
    const details = panel.current?.querySelector('.appearance-tabs');
    if (container && heading && details) {
      container.scrollTop += details.getBoundingClientRect().top - heading.getBoundingClientRect().bottom;
    }
  };
  const effectRequest = picture?.effectRequest;
  const previousRequest = useRef(effectRequest);
  useEffect(() => {
    if (!effectRequest || previousRequest.current === effectRequest) return;
    previousRequest.current = effectRequest;
    setTab('effect');
    const frame = requestAnimationFrame(scrollDetails);
    return () => cancelAnimationFrame(frame);
  }, [effectRequest, setTab]);
  const index = view.applications?.index;
  const direct = index ? applicationsOn(index, targets) : [];
  const node = first?.kind === 'node' && targets.length === 1 ? model?.byId.get(first.nodeId) : undefined;
  const head = inspectorHead(targets, state, model);
  const busy = !props.canApply || !!view.applying;
  const localCount = view.styles?.selection?.local.size ?? 0;
  const hasLayout = !!picture?.layout;
  const combined = !!picture;
  const tabOptions = useMemo(() => [
    ...(hasLayout ? [{ value: 'layout' as const, label: '布局' }] : []),
    { value: 'basic' as const, label: combined ? '样式' : '基础样式', ...(localCount > 0 ? { badge: localCount } : {}) },
    { value: 'material' as const, label: combined ? '材质' : '材质参数' },
    { value: 'effect' as const, label: combined ? '效果' : '效果参数' },
  ], [localCount, hasLayout, combined]);

  if (view.reselect) return (
    <div className="appearance-reselect" role="status">
      <div>{view.reselect}</div>
      <Button variant="tonal" size="sm" onPress={() => picture ? picture.onTargets(targets) : props.store.setTargets(targets)}>
        {first?.kind === 'line' ? `改选${head.crumbs.at(-1) ?? '所在句'}` : '选择工程默认'}
      </Button>
    </div>
  );

  const details = <>
    <StyleSources view={view}
      context={{ branches: props.branches, linesByBranch: state.linesByBranch, applications: index?.byId, model }}
      canRead={props.canReadSources} onOpen={props.onSourcesOpen} onRetry={props.onRetrySources} onPick={props.onPickSource} />
    <div className="appearance-foot">
      <SaveAppearanceTemplate store={props.store} library={props.library} direct={direct}
        targetText={describeTargets(targets, state.branches, state.linesByBranch, model)} />
    </div>
  </>;
  const applied = view.lastApplied && props.canUndoApply && (
    <div className="applied-banner" role="status">
      <Icon name="check_circle" />
      <span>
        已应用“{view.lastApplied.templateName}”到 {view.lastApplied.targetText}
      </span>
      <Button variant="text" size="sm" onPress={props.onUndoApply}>
        撤销
      </Button>
    </div>
  );
  const assignments = (
    <section aria-label="模板" className={cls('template-grp', direct.length > 0 && 'assigned')}>
      <ApplicationsPanel
        view={view}
        targets={targets}
        branches={props.branches}
        busy={busy}
        actions={props.actions}
        onRetry={props.onRetryApplications}
      />
      {(!picture || props.copy) && <div className="template-actions">
        {!picture && <Button variant={direct.length ? 'tonal' : 'ghost'} size="sm" icon={direct.length > 0 ? 'swap_horiz' : 'style'} isDisabled={busy} onPress={props.onPick}>
          {direct.length > 0 ? '换模板…' : '选择模板…'}
        </Button>}
        {props.copy && (
          <Button variant="text" size="sm" icon="edit" isDisabled={props.copy.disabled} onPress={props.copy.run}>
            在样式库中编辑副本
          </Button>
        )}
      </div>}
      {!picture && direct.length > 0 && first?.kind === 'node' && node && !node.textBlock && (
        <ScopeSwitch includeDescendants={first.includeDescendants} disabled={busy} onChange={props.onIncludeDescendants} />
      )}
      {node?.textBlock && <Note>文本块支持未唱样式、包材质、组、整行和逐字效果。需要演唱进度或注音的效果可能不显示。{!picture && '行内排版在编排页编辑。'}</Note>}
      {picture ? details : applied}
    </section>
  );

  const scope = <AppearanceScope head={head} state={state} audio={props.audio} targets={targets}
    picture={!!picture} onPick={props.onPickSource} />;
  const containerId = first?.kind === 'branch' && targets.length === 1 && model?.programByBranch.get(first.branchId)?.defaultContainerId;
  const templateName = applicationNames(direct) ?? (!view.applications ? '无法读取分配'
    : view.applications.status === 'error' ? '分配读取失败'
    : !index ? '正在读取分配…' : first?.kind === 'project' ? '未分配模板' : '未分配模板 · 查看继承来源');
  return (
    <div ref={panel} className="insp appearance-insp">
      {picture ? (
        <div className="picture-heading">
          {scope}
          {containerId && model?.byId.has(containerId) && (
            <Button variant="text" size="sm" icon="layers"
              onPress={() => props.onPickSource({ kind: 'node', nodeId: containerId, includeDescendants: nodeScopeOf(index, containerId) ?? true })}>
              选中默认容器
            </Button>
          )}
          {picture.position}
          <button type="button" className="picture-template-summary" aria-expanded={showAssignments}
            title={templateName} onClick={() => {
              if (panel.current?.parentElement) panel.current.parentElement.scrollTop = 0;
              setShowAssignments(!showAssignments);
            }}>
            <Icon name="chevron_right" className="chev" />
            <span>本层</span><strong>{templateName}</strong>
            <span>{showAssignments ? '收起' : '管理'}</span>
          </button>
        </div>
      ) : scope}
      {picture && showAssignments && assignments}
      {props.picker}
      {picture && applied}
      {targets.length === 1 && (first?.kind === 'line' || first?.kind === 'token') && view.styles?.status === 'ready'
        && (view.styles.resolved?.effectivePerformers?.length || view.styles.resolved?.hasExpressions) ? (
        <div className="appearance-performers" aria-label="有效演唱者">
          {view.styles.resolved.effectivePerformers.map(p => <span key={p.id}><i style={{ background: formatColor(p.color) }} />{p.name}</span>)}
          {!view.styles.resolved.effectivePerformers.length && <span>无标注</span>}
          {view.styles.resolved.hasExpressions && <span title="当前目标的样式使用表达式">fx</span>}
        </div>
      ) : null}
      {view.styles?.evaluationFailures?.map(({ target, diagnostics }) => (
        <div key={targetKey(target)} role="status" className="appearance-pane-note">
          <strong>表达式求值失败，预览已使用回退颜色</strong>
          {targets.length > 1 && <span> · {describeTargets([target], state.branches, state.linesByBranch, model)}</span>}
          <ul>{diagnostics.map(({ propertyPath, code, message }) => (
            <li key={propertyPath + code}><code>{propertyPath}</code> · {message}（{code}）</li>
          ))}</ul>
        </div>
      ))}
      {!picture && assignments}
      {picture && <PictureStyleFields store={props.store} performers={state.performers} textBlock={!!node?.textBlock}
        onOpenMaterial={() => { setTab('material'); requestAnimationFrame(scrollDetails); }} />}
      <Tabs label="外观属性" value={tab} options={tabOptions} onChange={setTab} className="appearance-tabs">
        {page => page === 'layout' ? picture?.layout : page === 'basic' ? (
          <div className="appearance-tab-body">
            <BasicStyleTab picture={!!picture} textBlock={!!node?.textBlock} client={props.store.client} performers={state.performers} store={props.store} linked={linked}
              onOpenMaterial={() => setTab('material')} />
            {!picture && details}
          </div>
        ) : page === 'material' ? (
          <div className="appearance-tab-body">
            <MaterialParamsTab textBlock={!!node?.textBlock} store={props.store} />
          </div>
        ) : (
          <div className="appearance-tab-body">
            <EffectParamsTab store={props.store} state={state} model={model} />
          </div>
        )}
      </Tabs>
    </div>
  );
}

function StyleSources(props: {
  view: AppearanceState;
  context: SourceContext;
  canRead: boolean;
  onOpen: (open: boolean) => void;
  onRetry: () => void;
  onPick: (target: AppearanceTarget) => void;
}) {
  const { view, context } = props;
  const open = !!view.sourcesOpen;
  const only = view.targets.length === 1 ? view.targets[0] : undefined;
  const styles = view.styles;
  const resolved = styles?.resolved;
  const groups = useMemo(() => (resolved ? sourceGroups(resolved) : []), [resolved]);
  return (
    <Group
      title="外观来源"
      className="style-sources"
      extra={
        <IconButton
          icon={open ? 'keyboard_arrow_up' : 'keyboard_arrow_down'}
          size="sm"
          label={open ? '收起外观来源' : '展开外观来源'}
          aria-expanded={open}
          className="section-toggle"
          onPress={() => props.onOpen(!open)}
        />
      }
    >
      {open &&
        (!only ? (
          <Note>选中一个目标后显示。</Note>
        ) : !props.canRead ? (
          <Note>暂时无法读取外观来源。</Note>
        ) : styles?.status === 'error' ? (
          <ReadError error={styles.error} onRetry={props.onRetry} />
        ) : !resolved ? (
          <ProgressBar label="正在读取外观来源" />
        ) : (
          <>
            <dl className="srcs">
              {groups.map((group) => (
                <div key={group.id} className="source-group">
                  <dt>{group.label}</dt>
                  <dd className="v">
                    {group.value.swatch && <i className="swatch" style={{ background: group.value.swatch }} />}
                    <span>{group.value.text}</span>
                  </dd>
                  <dd className="from">
                    {group.rows.map((row) => {
                      const text = `${row.property && group.rows.length > 1 ? `${STYLE_PROPERTY_TEXT[row.property]}：` : ''}${sourceText(row.source, context)}`;
                      const title = `${row.property ? `${STYLE_PROPERTY_TEXT[row.property]} · ` : ''}来自 ${sourceText(row.source, context)}（${row.path}）`;
                      const target = sourceTarget(row.source, context);
                      return target ? (
                        <button key={row.property ?? 'all'} type="button" className="source-row" title={title} onClick={() => props.onPick(target)}>
                          {text}
                        </button>
                      ) : (
                        <span key={row.property ?? 'all'} className="source-row" title={title}>
                          {text}
                        </span>
                      );
                    })}
                  </dd>
                </div>
              ))}
            </dl>
            <Note>只显示静态样式，不含动画和效果。点击来源可选中对应目标。</Note>
          </>
        ))}
    </Group>
  );
}

/**
 * 节点的应用范围（W7 设计 §2.7）：默认包括里面的句子；关掉时分配只作用于节点本身。
 * 只影响下一次试看和应用，已有的分配在上面写明它的范围。
 */
function ScopeSwitch(props: { includeDescendants: boolean; disabled: boolean; onChange: (value: boolean) => void }) {
  return (
    <div className="scope-switch">
      <Switch label="包括里面的句子" checked={props.includeDescendants} disabled={props.disabled} onChange={props.onChange} />
      {!props.includeDescendants && <Note>只作用于容器本身，不影响里面的歌词文字。</Note>}
    </div>
  );
}

// ── 快捷键 ──

/** 外观页快捷键（整体设计 §4）：空格播放，↑↓ 选行，←→ 选文本单元，Ctrl／⌘+Z、Shift+Z、Y、S。焦点在输入框里时让给输入框。 */
function useAppearanceKeys(options: {
  session: EditorSession;
  store: AppearanceStore;
  audio: AudioController | null;
  onUndo: () => void;
  onRedo: () => void;
  onSave: () => void;
}) {
  const latest = useRef(options);
  latest.current = options;

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isEditing(event)) return;
      const { session, store, audio } = latest.current;
      const mod = event.ctrlKey || event.metaKey;
      const key = event.key.toLowerCase();
      if (mod && key === 'z') {
        event.preventDefault();
        if (event.shiftKey) latest.current.onRedo();
        else latest.current.onUndo();
        return;
      }
      if (mod && key === 'y') {
        event.preventDefault();
        latest.current.onRedo();
        return;
      }
      if (mod && key === 's') {
        event.preventDefault();
        latest.current.onSave();
        return;
      }
      if (mod) return;
      if (event.key === ' ') {
        if (event.target instanceof Element && event.target.closest('button:focus-visible, [role="tab"]:focus-visible, [role="switch"], input')) return;
        event.preventDefault();
        if (document.activeElement instanceof HTMLElement && document.activeElement !== document.body) document.activeElement.blur();
        audio?.toggle();
        return;
      }

      const { lines } = session.state;
      const only = store.state.targets.length === 1 ? store.state.targets[0]! : undefined;
      const current = only?.kind === 'line' || only?.kind === 'token' ? lines.find((l) => l.id === only.lineId) : undefined;
      if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
        event.preventDefault();
        const index = current ? lines.indexOf(current) + (event.key === 'ArrowDown' ? 1 : -1) : 0;
        const line = lines[index];
        if (line) store.setTargets([lineTarget(line)]);
      } else if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && current) {
        event.preventDefault();
        const delta = event.key === 'ArrowRight' ? 1 : -1;
        const next = only?.kind === 'token' ? stepToken(lines, only.tokenId, delta) : current.tokens[0];
        const line = next && lines.find((l) => l.id === next.lineId);
        if (next && line) store.setTargets([tokenTarget(line, next.id)]);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);
}
