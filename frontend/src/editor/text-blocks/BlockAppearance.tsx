import type { StyleChange } from '../../protocol';
import { StaticTextFields } from '../appearance/CountdownAppearanceEditor';
import { STYLE_PROPERTY_TEXT } from '../model/style-overrides';
import { cssColor } from '../model/style-text';
import { Button } from '../ui/Button';
import { Group, Note } from '../workspace/panel';
import { mergeStyle, patchStyle, resolveStyle, type TextBlockStyle } from './styles';

const COLORS = [
  ['白色', 255, 255, 255], ['浅蓝', 153, 222, 255], ['暖黄', 255, 218, 134],
  ['珊瑚粉', 255, 167, 182], ['薄荷绿', 179, 237, 193], ['深蓝', 21, 33, 52],
] as const;

export interface StyleTarget {
  label: string;
  hint?: string;
  parent: TextBlockStyle;
  style: StyleChange[];
  onChange: (next: StyleChange[]) => void;
}

export function BlockAppearance({ target }: { target: StyleTarget }) {
  const current = resolveStyle(target.parent, target.style);
  const fill = current.unsung.fill;
  const presets = fill.kind === 'solid' && <div className="tb-colors" role="group" aria-label="常用填充颜色">
    {COLORS.map(([name, red, green, blue]) => {
      const color = { red, green, blue, alpha: fill.color.alpha };
      const selected = red === fill.color.red && green === fill.color.green && blue === fill.color.blue;
      return <button type="button" key={name} aria-label={name} aria-pressed={selected} title={name}
        onClick={() => !selected && target.onChange(mergeStyle(target.style, [{ property: 'unsung.fill', value: { kind: 'solid', color } }]))}>
        <span style={{ backgroundColor: cssColor({ ...color, alpha: 255 }) }} />
      </button>;
    })}
  </div>;
  return <>
    <Group title={target.label + '外观'} hint={target.hint} extra={
      <Button size="sm" variant="text" isDisabled={!target.style.length} onPress={() => target.onChange([])}>
        全部恢复
      </Button>}>
      <Note>这里只修改选中范围的外观。保存后，前往「外观 → 编排对象 → 结构」选中字幕，即可更换模板或调整 MKFX 效果。</Note>
      {target.style.length > 0 && <details className="tb-overrides">
        <summary>本层已设 {target.style.length} 项，展开可逐项恢复</summary>
        <div className="tb-actions">
          {target.style.map(item => {
            const name = (STYLE_PROPERTY_TEXT[item.property as keyof typeof STYLE_PROPERTY_TEXT] ?? item.property).replace(/^未唱/, '');
            return <Button key={item.property} size="sm" icon="undo" variant="text" aria-label={'恢复' + name}
              onPress={() => target.onChange(target.style.filter(value => value.property !== item.property))}>{name}</Button>;
          })}
        </div>
      </details>}
    </Group>
    <StaticTextFields appearance={{ typography: current.typography, pending: current.unsung, opacity: current.opacity }}
      disabled={false} fillPresets={presets} onChange={({ typography, pending, opacity }) =>
        target.onChange(patchStyle(target.style, current, { typography, unsung: pending, opacity }))} />
  </>;
}
