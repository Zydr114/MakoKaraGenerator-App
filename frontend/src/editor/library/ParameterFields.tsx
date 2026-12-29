// 效果包参数控件（W7 设计 §2.4）：按导出的参数表生成，材质页签、效果页签和作者草稿的配置页签共用。
// 取值以 JSON 原文为准；输入框只拦格式不对的输入，越界等问题照常写进草稿，由本地校验写在控件旁并停用“保存”。
// 曲线用图形编辑，图片从包里 role=image 的文件里选（W8 设计 §2.9）。

import { useMemo } from 'react';
import type { EffectPackageFile, EffectPackageSchema, EffectPackageParameter } from '../../protocol';
import {
  colorFromJson,
  colorToJson,
  exportParameters,
  imageFiles,
  isOverridden,
  microsToMillis,
  millisToMicros,
  parameterRaw,
  rangeText,
  withoutParameter,
  withParameter,
} from '../model/effect-params';
import { compareJsonNumbers, isJsonInteger, isJsonNumber, parseObjectEntries } from '../model/json-text';
import { parameterRows, type ParameterPanel } from '../theme/layout';
import { useSkin } from '../theme/SkinProvider';
import { Button, IconButton } from '../ui/Button';
import { SliderField, Switch } from '../ui/choices';
import { cls } from '../ui/cls';
import { CommitDraftGroup } from '../ui/commit-drafts';
import { DialField } from '../ui/DialField';
import { ColorField, CommitField, Select } from '../ui/fields';
import { Note } from '../workspace/panel';
import { CurveField } from './CurveField';
import '../theme/parameters.css';

/** 各面板复用同一棵参数控件树，切换排布不会卸载输入草稿。 */
export function ParameterFields(props: {
  panel?: ParameterPanel;
  pkg: EffectPackageSchema;
  exportId: string;
  parametersJson: string;
  onChange: (parametersJson: string) => void;
  /** 这一项（材质部位、配方或草稿配置）的问题；带 parameterId 的显示在对应参数下面。 */
  issues: readonly { parameterId?: string | undefined; message: string }[];
  disabled: boolean;
}) {
  const { pkg, exportId, parametersJson, disabled } = props;
  const { layout } = useSkin();
  const rows = parameterRows(layout, props.panel ?? 'library');
  const controls = layout.inspector?.parameterControls;
  const exp = pkg.exports.find((e) => e.id === exportId);
  const parameters = useMemo(() => (exp ? exportParameters(pkg, exp) : []), [pkg, exp]);
  const extra = useMemo(() => {
    try {
      return [...parseObjectEntries(parametersJson).keys()].filter((id) => !exp?.parameterIds.includes(id));
    } catch {
      return [];
    }
  }, [parametersJson, exp]);
  if (!exp) return null;
  if (parameters.length === 0 && extra.length === 0) return <Note>这个导出没有参数。</Note>;
  const problems = (id: string) => props.issues.filter((i) => i.parameterId === id);
  return (
    <div className="param-fields" data-rows={rows} data-groups={layout.inspector?.groupStyle} data-controls={controls}>
      {parameters.map((parameter) => {
        const range = rangeText(parameter);
        const unit = parameter.type === 'duration' ? '毫秒' : parameter.unit;
        const raw = parameterRaw(parametersJson, parameter);
        const adjustment = parameterAdjustment(parameter, raw, controls === 'rack');
        return (
          <CommitDraftGroup key={parameter.id} name={`parameter/${parameter.id}`}><div
            className={cls('prm', 'param-row', parameter.type === 'curve' && 'top', adjustment?.dial && 'param-dial')}
            data-param={parameter.id}>
            <span className="prm-lbl" title={[parameter.label, unit && `单位 ${unit}`, range && `范围 ${range}`].filter(Boolean).join('，')}>
              {parameter.label}
            </span>
            <ParameterControl
              parameter={parameter}
              files={pkg.files}
              raw={raw}
              adjustment={adjustment}
              onCommit={(raw) => props.onChange(withParameter(parametersJson, parameter, raw))}
              disabled={disabled}
            />
            <IconButton
              icon="settings_backup_restore"
              label={`${parameter.label}恢复默认`}
              tooltip="恢复默认"
              size="sm"
              className="param-reset"
              isDisabled={disabled || !isOverridden(parametersJson, parameter.id)}
              onPress={() => props.onChange(withParameter(parametersJson, parameter, undefined))}
            />
            {problems(parameter.id).map((issue) => (
              <Note key={issue.message} error className="param-problem">
                {issue.message}
              </Note>
            ))}
          </div></CommitDraftGroup>
        );
      })}
      {extra.map((id) => (
        <div key={id} className="prm param-row" data-param={id} data-unknown>
          <span className="prm-lbl faint">{id}</span>
          <span className="param-unknown wide">
            包里没有参数 <code>{id}</code>（可能来自旧版本的包）
          </span>
          <Button variant="text" size="sm" isDisabled={disabled} onPress={() => props.onChange(withoutParameter(parametersJson, id))}>
            删除
          </Button>
        </div>
      ))}
    </div>
  );
}

/** 包含 Int64 或高精度小数时保留原文输入，避免把近似的数值或端点交给拖动控件。 */
function exactNumber(raw: string | undefined) {
  if (!raw || !isJsonNumber(raw)) return NaN;
  const n = Number(raw);
  return Math.abs(n) <= Number.MAX_SAFE_INTEGER && compareJsonNumbers(raw, String(n)) === 0 ? n : NaN;
}

function parameterAdjustment(p: EffectPackageParameter, raw: string, rack: boolean) {
  if (p.type !== 'integer' && p.type !== 'number' && !(rack && p.type === 'duration')) return;
  if (p.minimumJson == null || p.maximumJson == null || !isJsonNumber(raw)) return;
  const number = rack ? exactNumber : Number;
  const min = number(p.minimumJson);
  const max = number(p.maximumJson);
  const value = number(raw);
  if (!Number.isFinite(min) || !Number.isFinite(max) || !(max > min)) return;
  const integer = p.type !== 'number';
  const step = integer ? 1 : (max - min) / 100;
  // 常规滑块保留越界草稿，滑块停在最近端点，允许拖回有效范围。
  if (!rack) return { min, max, value: Math.min(max, Math.max(min, value)), step, dial: false };
  if (!(value >= min && value <= max)) return;
  if (integer && ![min, max, value, max - min].every(Number.isSafeInteger)) return;
  // 连续推子的读写最多保留四位小数，更精细的范围交给原文输入。
  if (!integer && (step < 0.0001 || round(min) !== min || round(max) !== max || round(value) !== value)) return;
  return { min, max, value, step, dial: integer };
}

function ParameterControl(props: {
  parameter: EffectPackageParameter;
  files: readonly EffectPackageFile[];
  raw: string;
  adjustment: ReturnType<typeof parameterAdjustment>;
  onCommit: (raw: string) => void;
  disabled: boolean;
}) {
  const { parameter: p, raw, disabled, adjustment } = props;
  const scrub = useSkin().layout.inspector?.numberControl === 'scrub';
  const label = p.label;
  const unit = p.type === 'duration' ? 'ms' : p.unit;
  const compact = { labelPlacement: 'none', size: 'sm' } as const;
  switch (p.type) {
    case 'number':
    case 'integer':
    case 'duration': {
      const integer = p.type === 'integer';
      const duration = p.type === 'duration';
      const min = p.minimumJson == null ? NaN : Number(p.minimumJson);
      const max = p.maximumJson == null ? NaN : Number(p.maximumJson);
      const drag = scrub && !duration && !(min >= max) ? {
        integer,
        step: integer ? 1 : adjustment ? Number(adjustment.step.toPrecision(6)) : 0.1,
        ...(Number.isFinite(min) ? { min } : {}),
        ...(Number.isFinite(max) ? { max } : {}),
      } : undefined;
      // 保持原文输入框在相同的 React 位置，切换旋钮、推子或纯输入时保留草稿和焦点。
      const Control = adjustment?.dial ? DialField : SliderField;
      const serialize = (v: number) => String(duration || integer ? Math.round(v) : round(v));
      const format = (v: number) => duration ? microsToMillis(serialize(v)) : serialize(v);
      return (
        <>
          {adjustment && <Control
            label={label} hideLabel
            value={adjustment.value} min={adjustment.min} max={adjustment.max} step={adjustment.step}
            format={v => unit ? `${format(v)} ${unit}` : format(v)}
            onCommit={v => props.onCommit(serialize(v))}
            disabled={disabled}
          />}
          <CommitField
            {...compact}
            label={duration ? `${label}（毫秒）` : label}
            className={cls('param-number', !adjustment && 'wide')}
            scrub={drag}
            value={duration ? microsToMillis(raw) : raw}
            {...(unit ? { suffix: unit } : {})}
            validate={duration
              ? v => millisToMicros(v) === undefined ? '请输入毫秒数，最多 3 位小数。' : undefined
              : v => !isJsonNumber(v) ? '请输入数字。' : integer && !isJsonInteger(v) ? '请输入整数。' : undefined}
            onCommit={v => props.onCommit(duration ? millisToMicros(v)! : v.trim())}
            disabled={disabled}
          />
        </>
      );
    }
    case 'boolean':
      return <Switch label={label} hideLabel className="wide" checked={raw.trim() === 'true'} onChange={(on) => props.onCommit(String(on))} disabled={disabled} />;
    case 'enum': {
      const value = parseString(raw) ?? '';
      const options = p.options.map((o) => ({ value: o.value, label: o.label }));
      if (!options.some((o) => o.value === value)) options.push({ value, label: `${value}（不在选项里）` });
      return <Select {...compact} label={label} className="wide" value={value} options={options} onChange={(v) => props.onCommit(JSON.stringify(v))} disabled={disabled} />;
    }
    case 'text':
      return <CommitField {...compact} label={label} className="wide" value={parseString(raw) ?? raw} onCommit={(v) => props.onCommit(JSON.stringify(v))} disabled={disabled} />;
    case 'color':
      return (
        <ColorField
          {...compact}
          label={label}
          className="wide"
          value={colorFromJson(raw) ?? { red: 0, green: 0, blue: 0, alpha: 255 }}
          onCommit={(color) => props.onCommit(colorToJson(color))}
          disabled={disabled}
        />
      );
    case 'curve':
      return <CurveField label={label} raw={raw} onCommit={props.onCommit} disabled={disabled} />;
    case 'asset': {
      // 后端没有读取包内图片的接口，所以只列路径和大小，不显示缩略图。
      const value = parseString(raw) ?? raw;
      const options = imageFiles(props.files).map((f) => ({ value: f.path, label: `${f.path}（${sizeText(f.size)}）` }));
      if (!options.some((o) => o.value === value)) options.push({ value, label: `${value}（包里没有这个图片）` });
      return (
        <Select {...compact} label={`${label}（包内图片）`} className="wide" value={value} options={options} onChange={(v) => props.onCommit(JSON.stringify(v))} disabled={disabled} />
      );
    }
  }
}

function sizeText(bytes: number): string {
  return bytes < 1024 ? `${bytes} 字节` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function parseString(raw: string): string | undefined {
  try {
    const value: unknown = JSON.parse(raw);
    return typeof value === 'string' ? value : undefined;
  } catch {
    return undefined;
  }
}

/** 滑块的取值留 4 位小数，避免 0.30000000000000004 这类尾数写进参数。 */
function round(value: number): number {
  return Math.round(value * 10000) / 10000;
}
