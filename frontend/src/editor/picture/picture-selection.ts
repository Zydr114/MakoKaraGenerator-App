import { ObservableValue, type Unsubscribe } from '../../client';
import type { AppearanceStore } from '../appearance/appearance-store';
import {
  clipTarget, MAX_TARGETS, PROJECT_TARGET, reconcileTargets,
  targetKey, targetsSignature, type AppearanceTarget, type ClipTarget,
} from '../model/appearance-targets';
import { linePlacement } from '../model/line-placement';
import { lineRange, normalizeLineSelection, programOfNode } from '../model/orchestration';
import { boxTimelineTargets, pickTimelineTargets } from '../model/timeline-targets';
import { nodeScopeOf } from '../model/preset-applications';
import type { OrchestrationFocus, OrchestrationStore } from '../orchestration/orchestration-store';
import type { TimelineBandFocus } from '../timeline/track-navigation';
import type { EditorSession } from '../session/editor-session';

export type PictureFocus =
  | { kind: 'targets'; targets: readonly AppearanceTarget[]; anchor: string }
  | { kind: 'leadIn'; branchId: string; id: string }
  | { kind: 'leadInStyle'; branchId: string }
  | { kind: 'reselect'; message: string; missingClip?: ClipTarget };

type LyricEntry = { branchId: string; lineId: string } & (
  | { kind: 'lines'; lineIds?: readonly string[] }
  | { kind: 'lineLeadIn' }
  | { kind: 'layout' }
);

export type PictureEntry = LyricEntry | { kind: 'band'; target: TimelineBandFocus };
type SelectionEntry = PictureEntry | { kind: 'legacy'; focus: PictureFocus };

const MISSING = '原选区有对象已不存在。请重新选择，不会修改剩余对象或父级。';
const TOO_MANY = `一次最多选择 ${MAX_TARGETS} 个对象，请缩小选区。`;
type Modifiers = { additive: boolean; extend?: boolean };

/** 每个工程保留一份画面选区。只在挂载期间接管命令回执，模型或光标刷新不能反向选中关联对象。 */
export class PictureSelection {
  readonly state$ = new ObservableValue<PictureFocus>({ kind: 'reselect', message: '请在左侧选择对象。' });
  private cursor: EditorSession['navigationRange'] | EditorSession['navigationCursor'];
  private initialized = false;
  private entry: SelectionEntry | undefined;

  /** 歌词分割或快编守卫放行后再登记，实际选中时按稳定 ID 重新找对象。 */
  request(entry: PictureEntry) {
    this.entry = entry;
  }

  /** 关闭旧版界面时沿用实际检查器目标，片段和前奏关联的行不作为新选区。 */
  requestFromLegacy(page: 'appearance' | 'orchestration') {
    if (page === 'appearance') {
      const { targets, anchorKey, reselect } = this.appearance.state;
      if (reselect || !targets.length) this.entry = { kind: 'legacy', focus: { kind: 'reselect', message: reselect ?? MISSING } };
      else this.entry = { kind: 'legacy', focus: { kind: 'targets', targets, anchor: anchorKey ?? targetKey(targets[0]!) } };
      return;
    }
    const { branchId, selectedLeadInId, leadInStyleFocus, selectedClipId, lineFocus, lineIds, lineAnchor, selectedId, rangeWarning } = this.orchestration.state;
    if (leadInStyleFocus) this.entry = { kind: 'legacy', focus: { kind: 'leadInStyle', branchId } };
    else if (selectedLeadInId) this.request({ kind: 'band', target: { kind: 'leadIn', id: selectedLeadInId, branchId } });
    else if (selectedClipId) this.request({ kind: 'band', target: { kind: 'clip', id: selectedClipId, branchId } });
    else if (rangeWarning) this.entry = { kind: 'legacy', focus: { kind: 'reselect', message: rangeWarning } };
    else if (lineFocus && lineIds?.length) this.request({ kind: 'lines', branchId, lineId: lineAnchor ?? lineIds[0]!, lineIds });
    else if (selectedId) this.request({ kind: 'band', target: { kind: 'node', id: selectedId, branchId } });
  }

  get openingView(): 'lyrics' | 'structure' | 'assignment' {
    const entry = this.entry;
    if (entry?.kind === 'legacy') {
      if (entry.focus.kind === 'leadInStyle') return 'assignment';
      return entry.focus.kind === 'targets' && entry.focus.targets[0]?.kind === 'node' ? 'structure' : 'lyrics';
    }
    if (entry?.kind === 'band') return entry.target.kind === 'node' ? 'structure' : entry.target.kind === 'clip' ? 'lyrics' : 'assignment';
    if (entry?.kind !== 'layout') return 'lyrics';
    const clips = this.orchestration.state.model?.programByBranch.get(entry.branchId)?.clips;
    return clips?.some(c => c.lineIds.includes(entry.lineId)) ? 'lyrics' : 'structure';
  }

  private openEntry(entry: LyricEntry) {
    const { branchId, lineId } = entry;
    if (entry.kind === 'lineLeadIn') {
      this.lines([lineId], lineId, branchId);
      if (this.focus.kind === 'targets') this.orchestration.requestLineLeadIn({ branchId, lineId });
      return;
    }
    if (entry.kind === 'lines') {
      if (entry.lineIds && entry.lineIds.length > MAX_TARGETS) return this.invalidate(TOO_MANY);
      return this.lines(entry.lineIds ?? [lineId], lineId, branchId);
    }
    const { model } = this.orchestration.state;
    const lines = this.session.linesOf(branchId);
    const line = lines.find(l => l.id === lineId);
    const found = model && line && linePlacement(model, line, lines);
    if (!found || (!found.clipId && !model?.byId.has(found.containerId))) return this.invalidate('无法定位这句歌词的布局。请在结构或分配中重新选择。');
    if (found.clipId) this.choose([clipTarget(branchId, found.clipId)]);
    else this.node(found.containerId);
  }

  constructor(
    private readonly session: EditorSession,
    private readonly appearance: AppearanceStore,
    private readonly orchestration: OrchestrationStore,
  ) {}

  get focus() { return this.state$.get(); }
  get targets() { return this.focus.kind === 'targets' ? this.focus.targets : []; }
  private get branchId() { return this.orchestration.state.branchId; }
  private get navigation() { return this.session.navigationRange ?? this.session.navigationCursor; }

  private restore(focus: PictureFocus) {
    if (focus.kind === 'targets') this.choose(focus.targets, focus.anchor, false);
    else if (focus.kind === 'reselect') this.invalidate(focus.message);
    else this.selectLeadIn(focus.kind === 'leadIn' ? focus.id : undefined, focus.branchId);
  }

  connect(): Unsubscribe {
    const { session, orchestration, appearance } = this;
    const unroute = orchestration.routeSelection(focus => this.fromOrchestration(focus));
    appearance.setOrchestration(orchestration.state.model);
    const cursor = this.navigation;
    const branch = session.state.branchId;
    const entry = this.entry;
    this.entry = undefined;
    if (entry?.kind === 'legacy') {
      this.restore(entry.focus);
    } else if (entry?.kind === 'band') {
      const { kind, id, branchId } = entry.target;
      if (kind === 'leadIn') this.selectLeadIn(id, branchId);
      else this.choose([kind === 'clip' ? clipTarget(branchId, id) : { kind, nodeId: id, includeDescendants: false }], undefined, false);
    } else if (entry) this.openEntry(entry);
    else if (cursor && cursor !== this.cursor) {
      if ('lineIds' in cursor) this.lines(cursor.lineIds, cursor.anchorId, branch, false);
      else this.choose([cursor.tokenId
        ? { kind: 'token', branchId: branch, lineId: cursor.lineId, tokenId: cursor.tokenId }
        : { kind: 'line', branchId: branch, lineId: cursor.lineId }], undefined, false);
    } else if (!this.initialized) {
      if (appearance.state.reselect) this.invalidate(appearance.state.reselect);
      else this.choose(appearance.state.targets, appearance.state.anchorKey, false);
    } else this.restore(this.focus);
    this.initialized = true;
    this.cursor = this.navigation;
    const unsession = session.state$.subscribe(() => this.check());
    const unmodel = orchestration.state$.subscribe(({ model }) => {
      if (model === appearance.orchestrationModel) return;
      appearance.setOrchestration(model);
      this.check();
    });
    return () => { unsession(); unmodel(); unroute(); appearance.endTrial(); appearance.pauseTargets(false); };
  }

  private valid(targets: readonly AppearanceTarget[]) {
    const { branches, branchId, linesByBranch } = this.session.state;
    return reconcileTargets(targets, branches?.map(b => b.id) ?? [branchId], linesByBranch, this.orchestration.state.model) === targets;
  }

  private check() {
    const focus = this.focus;
    if (focus.kind === 'targets' && !this.valid(focus.targets)) {
      const only = focus.targets.length === 1 && focus.targets[0];
      if (only && only.kind === 'clip') this.invalidate('原片段已不存在。请重新选择歌词或片段。', only);
      else this.invalidate(MISSING);
    }
    // 只在用户还没改选、原片段完整恢复时恢复焦点。不能把多选缩减为仍在的子集。
    if (focus.kind === 'reselect' && focus.missingClip) {
      const { model } = this.orchestration.state;
      if (model?.revision === this.session.latestRevision && this.valid([focus.missingClip])) {
        this.choose([focus.missingClip], undefined, false);
      }
    }
    if (focus.kind === 'leadIn' || focus.kind === 'leadInStyle') {
      const program = this.orchestration.state.model?.programByBranch.get(focus.branchId);
      if (!program || (focus.kind === 'leadIn' && !program.leadIns?.some(l => l.id === focus.id))) this.invalidate(MISSING);
    }
  }

  private invalidate(message: string, missingClip?: ClipTarget) {
    this.state$.set({ kind: 'reselect', message, ...(missingClip && { missingClip }) });
    this.appearance.pauseTargets(false);
    this.appearance.requireReselection(message);
    this.orchestration.projectSelection(this.session.state.branchId, { kind: 'none' });
  }

  // 不用首末行还原范围。非连续多选、同句的字与注音拍都必须原样保留。
  private share(targets: readonly AppearanceTarget[], branchId: string, geometry: OrchestrationFocus) {
    const first = targets[0]!;
    if (targets.every(t => !('branchId' in t) || t.branchId === branchId)) this.session.selectBranch(branchId);
    if (geometry.kind === 'lines' && geometry.ids.length > 1) {
      this.session.shareLineRange(geometry.ids, geometry.anchor);
    } else if (targets.length === 1 && (first.kind === 'line' || first.kind === 'token')) {
      const current = this.session.navigationCursor;
      if (current?.lineId !== first.lineId || (first.kind === 'token' && current.tokenId !== first.tokenId)) {
        this.session.select({ lineId: first.lineId, ...(first.kind === 'token' && { tokenId: first.tokenId }) });
      } else if (this.session.navigationRange) this.session.shareLineRange([]);
    }
  }

  choose(targets: readonly AppearanceTarget[], anchorKey?: string, navigate = true) {
    const first = targets[0];
    if (!first) return;
    if (targets.length > MAX_TARGETS) {
      if (!navigate || !this.initialized) this.invalidate(TOO_MANY);
      else this.session.notify({ level: 'warning', message: TOO_MANY });
      return;
    }
    if (!this.valid(targets)) return this.invalidate(MISSING);
    const { orchestration, appearance } = this;
    const { model } = orchestration.state;
    const anchor = anchorKey && targets.some(t => targetKey(t) === anchorKey) ? anchorKey : targetKey(targets.at(-1)!);
    const sameBranch = 'branchId' in first && targets.every(t => 'branchId' in t && t.branchId === first.branchId);
    let branch = sameBranch ? first.branchId : this.session.state.branchId;
    let geometry: OrchestrationFocus = { kind: 'none' };
    if (first.kind === 'node') {
      branch = (model && programOfNode(model, first.nodeId)?.branchId) ?? branch;
      geometry = { kind: 'node', id: first.nodeId };
    } else if (first.kind === 'clip' && targets.length === 1) {
      geometry = { kind: 'clip', id: first.clipId };
    } else if (sameBranch && targets.every(t => t.kind === 'line')) {
      const ids = lineRange(this.session.linesOf(branch), targets.map(t => t.lineId))!.lineIds;
      geometry = { kind: 'lines', ids, anchor: targets.find(t => targetKey(t) === anchor)?.lineId };
    }

    const changed = targetsSignature(this.targets) !== targetsSignature(targets);
    if (changed) appearance.endTrial();
    if (navigate) this.share(targets, branch, geometry);
    this.cursor = this.navigation;
    this.state$.set({ kind: 'targets', targets, anchor });
    appearance.pauseTargets(false);
    appearance.projectTargets(targets, anchor);
    orchestration.projectSelection(branch, geometry);
  }

  node(id: string) {
    const node = this.orchestration.state.model?.byId.get(id);
    if (!node) return;
    const current = this.targets[0];
    if (current?.kind === 'node' && current.nodeId === id && this.appearance.state.targets === this.targets && this.orchestration.state.selectedId === id) return;
    this.choose([{ kind: 'node', nodeId: id,
      includeDescendants: !node.textBlock && (nodeScopeOf(this.appearance.state.applications?.index, id) ?? true) }]);
  }

  selectLeadIn(id?: string, branchId = this.branchId) {
    this.appearance.pauseTargets(true);
    const focus = id ? { kind: 'leadIn', branchId, id } as const : { kind: 'leadInStyle', branchId } as const;
    this.state$.set(focus);
    this.orchestration.projectSelection(branchId, focus);
    this.check();
  }

  lines(ids: readonly string[], anchor?: string, branchId = this.branchId, navigate = true) {
    const targets = ids.map(lineId => ({ kind: 'line', branchId, lineId } as const));
    this.choose(targets, anchor && targetKey({ kind: 'line', branchId, lineId: anchor }), navigate);
  }

  clearLines() {
    const range = this.session.navigationRange;
    if (this.focus.kind !== 'targets' || this.targets[0]?.kind !== 'line') {
      if (range?.branchId === this.branchId) return this.lines(range.lineIds, range.anchorId, range.branchId, false);
    } else if (range) this.session.shareLineRange([]);
    this.choose([this.branchId ? { kind: 'branch', branchId: this.branchId } : PROJECT_TARGET]);
  }

  box(ids: readonly string[], additive: boolean, branchId = this.branchId) {
    const selected = normalizeLineSelection(this.session.linesOf(branchId), ids);
    if (!selected.length) return;
    const { targets, anchor } = boxTimelineTargets(this.timelineSelection, branchId, selected, additive, Infinity);
    this.choose(targets, anchor ?? targetKey(targets[0]!));
  }

  private get timelineSelection() {
    return this.focus.kind === 'targets' ? this.focus : { targets: [] };
  }

  pick(target: AppearanceTarget, options: Modifiers = { additive: false }) {
    const branchId = 'branchId' in target ? target.branchId : this.branchId;
    const { targets, anchor } = pickTimelineTargets(this.timelineSelection, target, options,
      this.session.linesOf(branchId), this.orchestration.state.model, Infinity);
    this.choose(targets, anchor);
  }

  private fromOrchestration(focus: OrchestrationFocus) {
    switch (focus.kind) {
      case 'node': return this.node(focus.id);
      case 'clip': return this.choose([clipTarget(this.branchId, focus.id)]);
      case 'lines': return this.lines(focus.ids, focus.anchor);
      case 'leadIn': return this.selectLeadIn(focus.id);
      case 'leadInStyle': return this.selectLeadIn();
      case 'none': return this.clearLines();
    }
  }
}
