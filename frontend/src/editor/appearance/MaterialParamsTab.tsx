import { useCallback } from 'react';
import type { CanonicalStyle, Revision } from '../../protocol';
import { STYLE_PROPERTY_TEXT } from '../model/style-sources';
import { Button } from '../ui/Button';
import { Note, ReadError } from '../workspace/panel';
import { AppearanceParameterFields, useParameterRead } from './AppearanceParameterFields';
import { materialParameterChange, packageMaterialSlots, type MaterialSlot } from './appearance-parameters';
import type { AppearanceStore } from './appearance-store';

export function MaterialParamsTab({ store }: { store: AppearanceStore }) {
  const { targets, styles } = store.state;
  if (targets.length !== 1) return <Note>选中单个目标以调节包材质参数。</Note>;
  if (styles?.status === 'loading') return <Note>正在读取目标样式…</Note>;
  if (styles?.status === 'error') return <ReadError error={styles.error} onRetry={() => store.reloadStyles()} />;
  if (!styles?.resolved) return <Note>当前连接无法读取目标的有效样式。</Note>;
  const { style } = styles.resolved;
  const { slots, sungFollows } = packageMaterialSlots(style);
  if (!slots.length) return <Note>当前目标未使用效果包材质。</Note>;
  return <div className="appearance-parameters">
    {slots.map(slot => <MaterialSlotFields key={JSON.stringify([styles.key, slot.property, slot.material.packageId, slot.material.revision, slot.material.exportId])}
      slot={slot} style={style} store={store} revision={styles.revision} />)}
    {sungFollows && <Note>已唱描边跟随未唱。</Note>}
  </div>;
}

function MaterialSlotFields({ store, style, revision, slot }: {
  store: AppearanceStore; style: CanonicalStyle; revision: Revision; slot: MaterialSlot;
}) {
  const { property, material } = slot;
  const load = useCallback(() => store.inspectMaterial(material.packageId, material.revision, revision),
    [store, material.packageId, material.revision, revision]);
  const { data, error, retry } = useParameterRead(load);
  const local = store.state.styles?.local?.local.some(c => c.property === property);
  return <section className="basic-group basic-fields">
    <div className="basic-toolbar"><strong>{STYLE_PROPERTY_TEXT[property]}{property.endsWith('strokes') && ' · 最内层'}</strong>
      <small>{local === undefined ? '本层状态未知' : local ? '本层已覆写' : '继承'}</small>
      <Button size="sm" variant="text" isDisabled={!local || !store.canRestoreStyles}
        onPress={() => void store.restoreStyles([property])}>恢复继承</Button>
    </div>
    {error !== undefined ? <ReadError error={error} onRetry={retry} /> : data ?
      <AppearanceParameterFields key={material.parametersJson} pkg={data} exportId={material.exportId} parametersJson={material.parametersJson}
        disabled={!store.canPatchStyles} onCommit={next => store.patchStyles([materialParameterChange(style, slot, next)])} />
      : <Note>正在读取材质参数…</Note>}
  </section>;
}
