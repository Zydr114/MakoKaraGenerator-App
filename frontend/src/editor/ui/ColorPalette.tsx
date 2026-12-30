import { createContext, useContext, useEffect, useState, type CSSProperties } from 'react';
import { useI18n } from '../i18n';
import { clearRecentColors, recentColors, type Swatch } from '../model/color-palette';
import type { CaptureFrame } from '../model/frame-sample';
import { MATERIAL_COLOR_SAMPLES } from '../model/style-text';
import { Button } from './Button';

type PaletteGroupId = 'style' | 'performers' | 'project' | 'recent' | 'common';

export interface ColorSources {
  identity: string;
  performers: Swatch[];
  capture: CaptureFrame;
  project?: (signal: AbortSignal) => Promise<Swatch[]>;
}
export const ProjectColors = createContext<ColorSources | null>(null);
export const StyleColors = createContext<readonly Swatch[]>([]);

export function ColorPalette({ value, rgbOnly, select }: { value: string; rgbOnly: boolean; select: (hex: string) => void }) {
  const { t } = useI18n();
  const context = useContext(ProjectColors);
  const style = useContext(StyleColors);
  const [group, setGroup] = useState<PaletteGroupId | ''>('');
  const [recent, setRecent] = useState(recentColors);
  const [palette, setPalette] = useState<Swatch[]>();
  const [error, setError] = useState(false);
  const load = context?.project;
  useEffect(() => {
    if (group !== 'project' || !load) return;
    const abort = new AbortController();
    setError(false);
    load(abort.signal).then(colors => {
      if (!abort.signal.aborted) setPalette(colors);
    }, () => {
      if (!abort.signal.aborted) setError(true);
    });
    return () => abort.abort();
  }, [group, load]);

  const groups = new Map<PaletteGroupId, { label: string; swatches: readonly Swatch[] }>();
  if (style.length) groups.set('style', { label: t('ui.colorPalette.group.style'), swatches: style });
  if (context?.performers.length) groups.set('performers', { label: t('ui.colorPalette.group.performers'), swatches: context.performers });
  if (load) groups.set('project', { label: t('ui.colorPalette.group.project'), swatches: palette ?? [] });
  groups.set('recent', { label: t('ui.colorPalette.group.recent'), swatches: recent.map(hex => ({ name: t('ui.colorPalette.recentSwatchName'), hex })) });
  groups.set('common', { label: t('ui.colorPalette.group.common'), swatches: MATERIAL_COLOR_SAMPLES.map(([name, hex]) => ({ name, hex })) });
  const activeGroup = group ? groups.get(group) : undefined;
  const colors = activeGroup?.swatches;
  const [limit, setLimit] = useState(64);
  return <div className="picker-palettes">
    <div className="picker-groups" role="group" aria-label={t('ui.colorPalette.ariaLabel')}>
      {[...groups.entries()].map(([id, entry]) => <Button size="sm" key={id} variant={group === id ? 'tonal' : 'ghost'}
        aria-expanded={group === id} onPress={() => { setGroup(group === id ? '' : id); setLimit(64); }}>{entry.label}</Button>)}
    </div>
    {colors && activeGroup && <div role="group" className="picker-swatches" aria-label={activeGroup.label}>
      {!colors.length && <span className="hint" role="status">{group === 'project' && !palette
        ? error ? t('ui.colorPalette.loadFailed') : t('ui.colorPalette.loadingProject') : t('ui.colorPalette.empty')}</span>}
      {colors.slice(0, limit).map(({ name, hex }, i) =>
        <Button size="sm" key={i} variant="ghost" aria-pressed={value === (rgbOnly ? hex.slice(0, 7) : hex)}
          aria-label={name + ' ' + hex} onPress={() => select(hex)}>
          <span title={name + ' ' + hex} className="color-picker-swatch" style={{ '--picker-color': hex } as CSSProperties} />
        </Button>)}
      {colors.length > limit && <Button size="sm" variant="text" onPress={() => setLimit(limit + 64)}>{t('ui.colorPalette.more')}</Button>}
      {group === 'recent' && !!colors.length && <Button size="sm" variant="text"
        onPress={() => { clearRecentColors(); setRecent([]); }}>{t('ui.colorPalette.clear')}</Button>}
    </div>}
  </div>;
}
