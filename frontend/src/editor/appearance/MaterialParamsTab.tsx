import { useCallback } from 'react';
import type { ProjectResolvedStyleResponse } from '../../protocol';
import { STYLE_PROPERTY_TEXT } from '../model/style-sources';
import { Button } from '../ui/Button';
import { Tag } from '../ui/indicators';
import { Note, ReadError } from '../workspace/panel';
import { AppearanceParameterFields, useParameterRead } from './AppearanceParameterFields';
import { materialParameterChange, packageMaterialSlots, type MaterialSlot } from './appearance-parameters';
import type { AppearanceStore, SelectionStyleState } from './appearance-store';

export function MaterialParamsTab({ store }: { store: AppearanceStore }) {
  const { targets, styles } = store.state;
  if (targets.length !== 1) return <Note className="appearance-pane-note">选中单个目标以调节包材质参数。</Note>;
  if (styles?.status === 'error') return <ReadError error={styles.error} onRetry={() => store.reloadStyles()} />;
  if (!styles?.resolved) {
    return styles?.status === 'loading'
      ? <Note className="appearance-pane-note">正在读取目标样式…</Note>
      : <Note className="appearance-pane-note">当前连接无法读取目标的有效样式。</Note>;
  }
  const { resolved } = styles;
  const { slots, sungFollows } = packageMaterialSlots(resolved.definition);
  if (!slots.length) return <Note className="appearance-pane-note">当前目标未使用效果包材质。</Note>;
  const dataKey = styles.dataKey ?? styles.key;
  return (
    <div className="appearance-parameters">
      {slots.map(slot => (
        <MaterialSlotFields
          key={JSON.stringify([dataKey, slot.property, slot.material.packageId, slot.material.revision, slot.material.exportId])}
          slot={slot}
          resolved={resolved}
          store={store}
          styles={styles}
        />
      ))}
      {sungFollows && <Note className="appearance-pane-note">已唱描边当前跟随未唱，请直接调节未唱描边材质参数。</Note>}
    </div>
  );
}

function MaterialSlotFields({ store, resolved, styles, slot }: {
  store: AppearanceStore; resolved: ProjectResolvedStyleResponse; styles: SelectionStyleState; slot: MaterialSlot;
}) {
  const { property, material } = slot;
  const { revision } = styles;
  const cached = store.peekMaterial(material.packageId, material.revision);
  const load = useCallback(() => store.inspectMaterial(material.packageId, material.revision, revision),
    [store, material.packageId, material.revision, revision]);
  const { data, error, retry } = useParameterRead(load, cached);
  const local = styles.local?.local.some(c => c.property === property);
  return (
    <section className="grp param-section">
      <h4 className="param-section-head">
        <span className="grp-title">
          {STYLE_PROPERTY_TEXT[property]}
          {property.endsWith('strokes') && <span className="grp-hint">最内层</span>}
        </span>
        {local !== undefined && <Tag tone={local ? 'accent' : 'neutral'}>{local ? '本层已覆写' : '继承'}</Tag>}
        <Button
          size="sm"
          variant="text"
          icon="settings_backup_restore"
          isDisabled={!local || !store.canRestoreStyles}
          onPress={() => { if (store.hasFreshStyles(styles)) void store.restoreStyles([property]); }}
        >
          恢复继承
        </Button>
      </h4>
      {error !== undefined ? (
        <ReadError error={error} onRetry={retry} />
      ) : data ? (
        <AppearanceParameterFields
          key={material.parametersJson}
          pkg={data}
          exportId={material.exportId}
          parametersJson={material.parametersJson}
          disabled={!store.canPatchStyles}
          onCommit={next => store.hasFreshStyles(styles)
            ? store.patchStyles([materialParameterChange(resolved, slot, next)]) : Promise.resolve(false)}
        />
      ) : (
        <Note>正在读取材质参数…</Note>
      )}
    </section>
  );
}
