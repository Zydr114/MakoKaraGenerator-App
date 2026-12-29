import { createContext, useContext, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { micros, type PreviewSize, type StyleColor } from '../../protocol';
import type { AudioController } from '../audio/audio-controller';
import { staticDefinition } from '../model/full-template';
import { isTimed } from '../model/lyrics';
import { applicationsOn } from '../model/preset-applications';
import { renderBackendField } from '../model/render-device';
import { parseColor } from '../model/settings';
import { formatTime } from '../model/time';
import type { PreviewReplacement } from '../preview/PreviewPanel';
import type { AppearanceStore, SelectionStyleState } from './appearance-store';
import { appearanceTemplate } from './appearance-style';

export type FillPath = 'sung.fill' | 'unsung.fill';
type Display = { styles: SelectionStyleState; path: FillPath; replacement?: PreviewReplacement };

export const FillPreview = createContext<{
  size: PreviewSize;
  playing: boolean;
  active: FillPath | undefined;
  publish: (frame: Display | undefined) => void;
} | null>(null);

let draftSequence = 0;
const idle = () => () => {};

/** 固定时刻的试调只在暂停时替换成片画布。用户播放、取消、离开目标或修改工程时立即归还画布。 */
export function useFillPreview(store: AppearanceStore, audio: AudioController | null, size: PreviewSize) {
  const [display, publish] = useState<Display>();
  const playing = useSyncExternalStore(display && audio ? audio.state$.subscribe : idle, () => !!audio?.playing);
  const active = display && store.hasFreshStyles(display.styles) ? display : undefined;
  return { context: { size, playing, active: active?.path, publish }, replacement: !playing ? active?.replacement : undefined };
}

/**
 * 候选模板只带一个属性。同层局部值会盖住候选，已有分配则可能被替换；
 * 两种情况都只能比较色样。绝不临时编辑工程再撤销。
 */
export function fillCandidate(store: AppearanceStore, styles: SelectionStyleState, path: FillPath, color: StyleColor) {
  const target = store.state.targets[0];
  if (store.state.targets.length !== 1 || (target?.kind !== 'line' && target?.kind !== 'token')) return '单选有时间的句子或字可看试调帧';
  if (!store.canTrial || !store.hasFreshStyles(styles) || !styles.resolved || !styles.local) return '当前连接不支持试调帧';
  if (styles.selection?.local.has(path)) return '本层已有独立颜色，会盖住试调帧';
  const apps = store.state.applications;
  if (styles.local.hasPresetApplications && (!apps?.index || apps.status !== 'ready' || apps.revision !== styles.revision)) return '本层模板尚未核对';
  if (apps?.index && applicationsOn(apps.index, [target]).length) return '为保留本层模板，仅比较色样';
  const line = store.sourceContext.linesByBranch[target.branchId]?.find(l => l.id === target.lineId);
  const sample = target.kind === 'token' ? line?.tokens.find(t => t.id === target.tokenId) : line;
  if (!sample || !isTimed(sample) || sample.endUs <= sample.startUs) return '目标还没有完整时间';
  const side = path === 'sung.fill' ? 'sung' : 'unsung';
  if (styles.resolved.definition[side].fill.kind !== 'solid') return '动态材质或渐变仅比较色样';
  const timeUs = Math.floor(sample.startUs + (sample.endUs - sample.startUs) * (side === 'sung' ? 0.8 : 0.2));
  const definition = staticDefinition(appearanceTemplate('颜色试调', target.kind, styles.resolved, []));
  if (!definition) return '含包材质的目标仅比较色样';
  definition.properties = [path];
  definition.style = {
    ...definition.style,
    [side]: { ...definition.style[side], fill: { kind: 'solid', color } },
  };
  return { target, timeUs, definition, session: styles.resolved.projectSessionId };
}

export function useTrialFrame(store: AppearanceStore, styles: SelectionStyleState, path: FillPath, hex: string, initial: string) {
  const context = useContext(FillPreview);
  const publish = context?.publish;
  const size = context?.size;
  const playing = context?.playing;
  const owner = useMemo(() => ({ styles, path }), [styles, path]);
  const sequence = useRef(0);
  const [note, setNote] = useState('');
  const available = store.canTrial;
  const apps = store.state.applications;
  useLayoutEffect(() => {
    if (!publish) return;
    publish(owner);
  }, [publish, owner]);
  useLayoutEffect(() => {
    if (!publish || !size) return;
    const request = ++sequence.current;
    const parsed = parseColor(hex);
    if (!parsed.ok || !store.hasFreshStyles(styles)) {
      setNote('请输入有效的颜色。');
      return;
    }
    if (hex === initial) {
      setNote('选择颜色后比较。取消或切换目标会丢弃试调。');
      return;
    }
    if (playing) {
      setNote('播放中显示原成片，暂停后查看试调。');
      return;
    }
    const candidate = fillCandidate(store, styles, path, parsed.value);
    if (typeof candidate === 'string') {
      setNote(candidate + '。应用后看成片预览。');
      return;
    }
    const { target, timeUs, definition, session } = candidate;
    const abort = new AbortController();
    let url: string | undefined;
    setNote('正在生成试调帧，尚未应用。');
    const timer = setTimeout(async () => {
      try {
        if (!store.hasFreshStyles(styles)) return;
        const frame = await store.client.preview.renderCandidateStill(session, {
          expectedProjectRevision: styles.revision, targets: [target],
          source: { kind: 'draft', draftRevision: `fill-${++draftSequence}`, definition },
          timeUs: micros(timeUs), size, signal: abort.signal, ...renderBackendField(store.device),
        });
        if (abort.signal.aborted || request !== sequence.current || !store.hasFreshStyles(styles)
          || styles.resolved?.projectSessionId !== session) return;
        url = URL.createObjectURL(frame.blob);
        const label = path === 'sung.fill' ? '已唱色' : '未唱色';
        publish({ ...owner, replacement: {
          title: `试调${label} · ${hex} · ${formatTime(timeUs)} · 未应用`,
          imageUrl: url, placeholder: '正在载入试调帧',
          hint: '本句的固定时刻，播放头未移动。播放时显示原成片。',
        } });
        setNote('画布显示试调帧，应用后写入工程。');
      } catch {
        if (!abort.signal.aborted) setNote('未能生成试调帧。仅比较色样，应用后看成片。');
      }
    }, 240);
    return () => {
      clearTimeout(timer);
      abort.abort();
      if (url) {
        publish(owner);
        URL.revokeObjectURL(url);
      }
    };
  }, [publish, size, styles, path, hex, store, playing, available, apps, initial, owner]);
  // 清除已显示的 URL 后再释放所有权，避免旧清理函数重新占用画布。
  useLayoutEffect(() => () => publish?.(undefined), [publish, owner]);
  return note;
}
