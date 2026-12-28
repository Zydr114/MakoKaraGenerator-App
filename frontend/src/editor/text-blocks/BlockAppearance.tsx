import { useEffect, useState } from 'react';
import type { FullTemplateDefinition, StyleChange } from '../../protocol';
import { StaticTextFields, type StaticTextStyle } from '../appearance/CountdownAppearanceEditor';
import { client } from '../connection';
import type { TemplateLibraryStore } from '../library/template-library-store';
import { STYLE_PROPERTY_TEXT } from '../model/style-overrides';
import { cssColor } from '../model/style-text';
import { errorText } from '../session/editor-session';
import { Button } from '../ui/Button';
import { Select } from '../ui/fields';
import { useObservable } from '../ui/hooks';
import { Group, Note } from '../workspace/panel';
import { mergeStyle, patchStyle, resolveStyle, templateStyle } from './styles';

const COLORS = [
  ['白色', 255, 255, 255], ['浅蓝', 153, 222, 255], ['暖黄', 255, 218, 134],
  ['珊瑚粉', 255, 167, 182], ['薄荷绿', 179, 237, 193], ['深蓝', 21, 33, 52],
] as const;

export interface StyleTarget {
  label: string;
  hint?: string;
  parent: StaticTextStyle;
  style: StyleChange[];
  onChange: (next: StyleChange[]) => void;
}

/** 读取完整定义但不改样式库的选中项或未保存草稿。 */
export function BlockAppearance({ target, library }: { target: StyleTarget; library: TemplateLibraryStore }) {
  const lib = useObservable(library.state$);
  const [selected, setSelected] = useState('');
  const [detail, setDetail] = useState<FullTemplateDefinition>();
  const [error, setError] = useState<string>();
  const options = (['builtin', 'personal'] as const).flatMap(libraryId => {
    const source = lib[libraryId];
    if (!source) return [];
    return source.templates.filter(item => item.properties.some(p => p.startsWith('typography.') || p.startsWith('unsung.') || p === 'opacity'))
      .map(item => ({
        label: (libraryId === 'builtin' ? '内置 · ' : '个人 · ') + item.name,
        value: JSON.stringify([libraryId, source.revision, item.templateId]),
        libraryId, revision: source.revision, templateId: item.templateId,
      }));
  });
  const option = options.find(item => item.value === selected);
  const { libraryId, revision, templateId } = option ?? {};
  useEffect(() => {
    if (!lib.builtin && !lib.personal) void library.load();
  }, [library]);
  useEffect(() => {
    let live = true;
    setError(undefined);
    setDetail(undefined);
    if (libraryId && revision && templateId) {
      void client.templates.fullDetail(libraryId, templateId, revision).then(result => {
        if (live) setDetail(result.definition);
      }, reason => { if (live) setError(errorText(reason)); });
    }
    return () => { live = false; };
  }, [libraryId, revision, templateId]);

  const current = resolveStyle(target.parent, target.style);
  const patch = detail ? templateStyle(detail, current) : [];
  const fill = current.pending.fill;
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
      <div className="tb-line">
        <Select label="样式库" labelPlacement="none" size="sm" value={option?.value ?? ''}
          options={[{ label: '从样式库选择…', value: '' }, ...options]} onChange={setSelected} />
        <Button size="sm" variant="tonal" isDisabled={!patch.length}
          onPress={() => { target.onChange(mergeStyle(target.style, patch)); setSelected(''); }}>套用</Button>
      </div>
      {option && <Note>只复制模板勾选的静态文字外观，跳过动画、表达式和包材质。</Note>}
      {(error || lib.personalError || lib.builtinError) && <Note error>{error ?? lib.personalError ?? lib.builtinError}</Note>}
      {detail && !patch.length && <Note error>此模板没有适用于文本块的静态属性。</Note>}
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
    <StaticTextFields appearance={current} disabled={false} fillPresets={presets}
      onChange={next => target.onChange(patchStyle(target.style, current, next))} />
  </>;
}
