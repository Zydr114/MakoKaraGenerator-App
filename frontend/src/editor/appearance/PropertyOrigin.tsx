import { useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { StyleColor, StyleMaterial, StylePropertyPath } from '../../protocol';
import { targetKey, type AppearanceTarget } from '../model/appearance-targets';
import { rememberColor } from '../model/color-palette';
import { deepEqual } from '../model/json-text';
import { applicationsOn } from '../model/preset-applications';
import { formatColor, parseColor } from '../model/settings';
import { parseSourcePath, sourceTarget, sourceText } from '../model/style-sources';
import { MATERIAL_COLOR_SAMPLES, materialCss, materialText } from '../model/style-text';
import { Button } from '../ui/Button';
import { isImeKey } from '../ui/is-editing';
import { ColorPickerPopover, TextField } from '../ui/fields';
import type { AppearanceStore, SelectionStyleState } from './appearance-store';
import { propertyValue } from './appearance-style';
import { PictureActions, useAppearancePick } from './picture-actions';
import { FillPreview, useTrialFrame, type FillPath } from './fill-preview';

/** 只滚动检查器，给顶端固定的范围留出空间。离开页面或换了目标就不追焦。 */
function revealField(field: HTMLElement | null, focus: HTMLElement | null) {
  const panel = field?.closest<HTMLElement>('.appearance-inspector');
  if (!field || !field.isConnected || !panel) return;
  focus?.focus({ preventScroll: true });
  const bounds = panel.getBoundingClientRect();
  const head = panel.querySelector('.picture-heading, .ihead')?.getBoundingClientRect();
  const top = Math.max(head?.bottom ?? 0, bounds.top) + 8;
  const bottom = bounds.bottom - 8;
  const box = field.getBoundingClientRect();
  if (box.top < top || box.height > bottom - top) panel.scrollTop += box.top - top;
  else if (box.bottom > bottom) panel.scrollTop += box.bottom - bottom;
}

function returnToField(button: Element) {
  const field = button.closest<HTMLElement>('.basic-property');
  if (!field) return;
  requestAnimationFrame(() => {
    if (document.activeElement !== document.body && !field.contains(document.activeElement)) return;
    revealField(field, field);
  });
}

export function paintLabel(paint: StyleMaterial): string {
  const label = materialText(paint);
  const preset = MATERIAL_COLOR_SAMPLES.find(([, hex]) => hex === label);
  return preset ? `${preset[0]} ${label}` : label;
}

/** 只解释后端已解析的这一项，不从目标树反推继承结果。 */
export function originInfo(store: AppearanceStore, styles: SelectionStyleState, path: StylePropertyPath) {
  const target = store.state.targets[0]!;
  const raw = styles.resolved?.sources.find(s => s.property === path);
  if (!raw) return { label: '来源待核对' };
  const ctx = store.sourceContext;
  const source = parseSourcePath(raw.sourcePath);
  const parent = sourceTarget(source, ctx);
  const local = targetKey(target) === (parent && targetKey(parent));
  const details = sourceText(source, ctx);
  if (source.kind === 'default') return { label: '内置默认样式', details, parent };
  if (source.kind === 'application') {
    const app = ctx.applications?.get(source.applicationId);
    if (!app) return { label: '模板来源待核对' };
    return { label: `${local ? '本层模板' : '跟随模板'}「${app.snapshot.name}」`, details, parent: local ? undefined : parent };
  }
  if (local) return { label: '本层单独设置', details };
  if (source.kind === 'unknown') return { label: '未知来源', details };
  const layer = source.kind === 'line' && target.kind === 'token' ? '本句'
    : source.kind === 'branch' ? ctx.branches?.find(t => t.id === source.branchId)?.name
    : details.replace(/的直接覆盖$/, '');
  return { label: layer ? `跟随${layer}` : '上层来源待核对', details, parent };
}

/** 仅说明移除本层覆写的后果。本层还有覆盖该属性的模板时不会跳过模板。 */
export function resetLabel(store: AppearanceStore, target: AppearanceTarget, path: FillPath) {
  const apps = store.state.applications;
  if (apps && (apps.status !== 'ready' || apps.revision !== store.state.styles?.revision)) return '移除本层设置，重新解析';
  const backing = apps?.index && applicationsOn(apps.index, [target])
    .filter(a => a.targetValid && a.enabled && a.snapshot.properties.includes(path));
  if (backing?.length) return backing.length === 1 ? `恢复模板「${backing[0]!.snapshot.name}」` : '恢复本层模板设置';
  if (!apps?.index && store.state.styles?.local?.hasPresetApplications !== false) return '移除本层设置，重新解析';
  if (target.kind === 'project') return '恢复内置默认值';
  return target.kind === 'token' ? '恢复跟随本句' : '恢复跟随上层';
}

function ColorTrial({ store, styles, path, color, close }: {
  store: AppearanceStore; styles: SelectionStyleState; path: FillPath; color: StyleColor; close: () => void;
}) {
  const initial = formatColor(color);
  const [text, setText] = useState(initial);
  const [preview, setPreview] = useState<string>();
  const parsed = parseColor(preview ?? text);
  const next = parsed.ok ? formatColor(parsed.value) : initial;
  const label = path === 'sung.fill' ? '已唱色' : '未唱色';
  const note = useTrialFrame(store, styles, path, parsed.ok ? next : '', initial);
  const ref = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const trial = ref.current;
    if (trial) revealField(trial, trial);
  }, []);
  return <section className="color-trial" aria-label={`试调${label}`} ref={ref} tabIndex={-1}
    onKeyDown={e => {
      if (e.key === 'Escape' && !isImeKey(e.nativeEvent) && !e.defaultPrevented && e.currentTarget.contains(e.target as Node)) {
        e.stopPropagation();
        returnToField(e.currentTarget);
        close();
      }
    }}>
    <div className="trial-pair">
      <span><i style={{ background: initial }} />原色 {initial}</span>
      <span><i style={{ background: next }} />试调 {next}</span>
    </div>
    <TextField label={`试调${label}色值`} labelPlacement="none" size="sm" value={preview ?? text} onChange={setText}
      {...(!parsed.ok && { error: parsed.error })}
      lead={<ColorPickerPopover label="选择试调颜色" value={text && parseColor(text).ok ? text : initial} inputText={text} onChange={setPreview} onCommit={setText} />} />
    <div className="trial-palette" role="group" aria-label="常用色">
      {MATERIAL_COLOR_SAMPLES.map(([name, hex]) => <Button key={hex} size="sm" variant={next === hex ? 'tonal' : 'ghost'}
        aria-pressed={next === hex} onPress={() => setText(hex)}><i style={{ background: hex }} />{name}</Button>)}
    </div>
    <span className="small" role="status">{note || "仅比较色样。应用后在成片预览中查看实际效果。"}</span>
    <div className="btnrow">
      <Button size="sm" variant="text" onPress={e => { returnToField(e.target); close(); }}>取消试调</Button>
      <Button size="sm" variant="filled" isDisabled={!store.canPatchStyles || !parsed.ok || next === initial}
        onPress={e => {
          if (!parsed.ok || !store.hasFreshStyles(styles)) return;
          returnToField(e.target);
          void store.patchStyles([{ property: path, value: { kind: 'solid', color: parsed.value } }], { feedback: `已应用${label} ${next}` })
            .then(ok => { if (ok) rememberColor(next); });
        }}>应用{label}</Button>
    </div>
  </section>;
}

type WordFills = Awaited<ReturnType<AppearanceStore['lineWordFills']>>;

function IndependentWords({ store, styles }: { store: AppearanceStore; styles: SelectionStyleState }) {
  const pick = useAppearancePick(store);
  const [result, setResult] = useState<WordFills>();
  const [all, setAll] = useState(false);
  useEffect(() => {
    const abort = new AbortController();
    const timer = setTimeout(() => {
      void store.lineWordFills(styles, abort.signal).then(data => {
        if (!abort.signal.aborted) setResult(data);
      });
    }, 160);
    return () => { clearTimeout(timer); abort.abort(); };
  }, [store, styles]);
  if (!result || !styles.resolved || !store.hasFreshStyles(styles)) return null;
  const parent = styles.resolved;
  const ctx = store.sourceContext;
  const parentSource = parent.sources.find(s => s.property === 'sung.fill')?.sourcePath;
  const words = result.entries.flatMap(({ index, text, resolved }) => {
    const raw = resolved.sources.find(s => s.property === 'sung.fill')!.sourcePath;
    const parsed = parseSourcePath(raw);
    const source = sourceTarget(parsed, ctx);
    const { branchId, lineId, tokenId } = resolved.context;
    if (!branchId || !lineId || !tokenId) return [];
    const target = { kind: 'token' as const, branchId, lineId, tokenId };
    const local = source && targetKey(source) === targetKey(target);
    const paint = resolved.style.sung.fill;
    if (!local && raw === parentSource && deepEqual(paint, parent.style.sung.fill)) return [];
    const direct = local && parsed.kind === 'token';
    const template = parsed.kind === 'application' && ctx.applications?.get(parsed.applicationId);
    const label = text.trim() || '空格';
    const definition = resolved.definition.sung.fill;
    const dynamic = definition.kind === 'expression' || (definition.kind === 'gradient' && definition.gradient.stopsExpression != null);
    const reason = direct ? '保留独立设置' : template ? `模板「${template.snapshot.name}」` : '颜色来源';
    const restore = resetLabel(store, target, 'sung.fill');
    return [<div key={tokenId} className="word-paint">
      <button className="origin-link" type="button" aria-label={`定位「${label}」，第 ${index + 1} 个文本单元`}
        onClick={() => { if (store.hasFreshStyles(styles)) pick(target); }}>「{label}」</button>
      <span title={sourceText(parsed, ctx)}>{reason}{dynamic ? ` · ${materialText(definition).replace(/^fx$/, 'MSE 表达式')}` : ''}</span>
      <i style={{ background: materialCss(paint) }} /> {paintLabel(paint)}
      {direct && <Button size="sm" variant="text" isDisabled={!store.canRestoreStyles}
        aria-label={`「${label}」${restore}，第 ${index + 1} 个文本单元`}
        onPress={e => { returnToField(e.target); void store.restoreWordFill(styles, resolved); }}>{restore === '恢复跟随本句' ? `让「${label}」跟随本句` : restore}</Button>}
    </div>];
  });
  if (!words.length && !result.unverified) return null;
  return <section className="independent-words" aria-label="本句的独立已唱色">
    {all ? words : words.slice(0, 3)}
    {words.length > 3 && <Button size="sm" variant="text" aria-expanded={all}
      onPress={() => setAll(!all)}>{all ? '收起' : `还有 ${words.length - 3} 处`}</Button>}
    {result.unverified > 0 && <span>另有 {result.unverified} 个文本单元的颜色未核对，可单独选择查看。</span>}
  </section>;
}

export function PropertyOrigin({ store, styles, path }: { store: AppearanceStore; styles: SelectionStyleState; path: StylePropertyPath }) {
  const pick = useAppearancePick(store);
  const picture = useContext(PictureActions);
  const [trial, setTrial] = useState(false);
  const active = useContext(FillPreview)?.active;
  if (store.state.targets.length !== 1 || !store.hasFreshStyles(styles) || !styles.resolved) return null;
  const target = store.state.targets[0]!;
  const origin = originInfo(store, styles, path);
  const source = origin.parent
    ? <button type="button" className="origin-link" title={origin.details}
        onClick={() => { if (store.hasFreshStyles(styles)) pick(origin.parent!); }}>{origin.label}</button>
    : <span title={origin.details}>{origin.label}</span>;
  if (path !== 'sung.fill' && path !== 'unsung.fill') return <div className="property-origin simple">{source}</div>;
  const local = styles.selection!.local.has(path);
  const paint = propertyValue(styles.resolved.style, path) as StyleMaterial;
  const definition = propertyValue(styles.resolved.definition, path) as StyleMaterial;
  const expression = definition.kind === 'expression' || (definition.kind === 'gradient' && definition.gradient.stopsExpression != null);
  const subject = path === 'sung.fill' ? '已唱色' : '未唱色';
  const explanation = expression ? materialText(definition) : undefined;
  const restore = resetLabel(store, target, path);
  return <div className="property-origin">
    <div className="origin-value">
      <i style={{ background: materialCss(paint) }} />
      <b>{paintLabel(paint)}</b> · {source}
    </div>
    {expression && <div>{explanation === 'fx' ? 'MSE 表达式' : explanation} · {styles.resolved.evaluationDiagnostics.some(d => d.propertyPath.startsWith(path)) ? '回退值' : '当前求值'}</div>}
    {definition.kind === 'package' && <div>颜色由包材质生成，实际结果见成片预览。</div>}
    {path === 'sung.fill' && target.kind === 'line' && <IndependentWords store={store} styles={styles} />}
    {trial && definition.kind === 'solid'
      ? <ColorTrial store={store} styles={styles} path={path} color={definition.color} close={() => setTrial(false)} />
      : <div className="origin-actions">
          {definition.kind === 'solid' && <Button size="sm" variant="tonal" isDisabled={!store.canPatchStyles || !!active}
            onPress={() => { picture?.beginFill(); setTrial(true); }}>试调{subject}</Button>}
          {local ? <Button size="sm" variant="text" isDisabled={!store.canRestoreStyles}
            onPress={() => { if (store.hasFreshStyles(styles)) void store.restoreStyles([path], `已移除本层${subject}设置`); }}>{restore}</Button>
            : definition.kind === 'solid' && <Button size="sm" variant="text" isDisabled={!store.canPatchStyles}
              onPress={() => {
                if (store.hasFreshStyles(styles)) void store.patchStyles([{ property: path, value: definition }], {
                  explicit: true, feedback: `已单独设置${subject}，上层变化不会改变此色`,
                });
              }}>在此固定当前色</Button>}
        </div>}
  </div>;
}
