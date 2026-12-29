import { createContext, useContext, useEffect, useState, type CSSProperties } from 'react';
import { clearRecentColors, recentColors, type Swatch } from '../model/color-palette';
import type { CaptureFrame } from '../model/frame-sample';
import { MATERIAL_COLOR_SAMPLES } from '../model/style-text';
import { Button } from './Button';

export interface ColorSources {
  identity: string;
  performers: Swatch[];
  capture: CaptureFrame;
  project?: (signal: AbortSignal) => Promise<Swatch[]>;
}
export const ProjectColors = createContext<ColorSources | null>(null);
export const StyleColors = createContext<readonly Swatch[]>([]);

export function ColorPalette({ value, rgbOnly, select }: { value: string; rgbOnly: boolean; select: (hex: string) => void }) {
  const context = useContext(ProjectColors);
  const style = useContext(StyleColors);
  const [group, setGroup] = useState('');
  const [recent, setRecent] = useState(recentColors);
  const [palette, setPalette] = useState<Swatch[]>();
  const [error, setError] = useState(false);
  const load = context?.project;
  useEffect(() => {
    if (group !== '工程' || !load) return;
    const abort = new AbortController();
    setError(false);
    load(abort.signal).then(colors => {
      if (!abort.signal.aborted) setPalette(colors);
    }, () => {
      if (!abort.signal.aborted) setError(true);
    });
    return () => abort.abort();
  }, [group, load]);

  const groups = new Map<string, readonly Swatch[]>();
  if (style.length) groups.set('样式', style);
  if (context?.performers.length) groups.set('演唱者', context.performers);
  if (load) groups.set('工程', palette ?? []);
  groups.set('最近', recent.map(hex => ({ name: '最近使用', hex })));
  groups.set('常用', MATERIAL_COLOR_SAMPLES.map(([name, hex]) => ({ name, hex })));
  const colors = groups.get(group);
  const [limit, setLimit] = useState(64);
  return <div className="picker-palettes">
    <div className="picker-groups" role="group" aria-label="色板">
      {[...groups.keys()].map(name => <Button size="sm" key={name} variant={group === name ? 'tonal' : 'ghost'}
        aria-expanded={group === name} onPress={() => { setGroup(group === name ? '' : name); setLimit(64); }}>{name}</Button>)}
    </div>
    {colors && <div role="group" className="picker-swatches" aria-label={group}>
      {!colors.length && <span className="hint" role="status">{group === '工程' && !palette
        ? error ? '读取失败，请收起后重试。' : '正在读取工程色板…' : '暂无颜色'}</span>}
      {colors.slice(0, limit).map(({ name, hex }, i) =>
        <Button size="sm" key={i} variant="ghost" aria-pressed={value === (rgbOnly ? hex.slice(0, 7) : hex)}
          aria-label={name + ' ' + hex} onPress={() => select(hex)}>
          <span title={name + ' ' + hex} className="color-picker-swatch" style={{ '--picker-color': hex } as CSSProperties} />
        </Button>)}
      {colors.length > limit && <Button size="sm" variant="text" onPress={() => setLimit(limit + 64)}>更多</Button>}
      {group === '最近' && !!colors.length && <Button size="sm" variant="text"
        onPress={() => { clearRecentColors(); setRecent([]); }}>清空</Button>}
    </div>}
  </div>;
}
