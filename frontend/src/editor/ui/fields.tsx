import { useCommitDraftScope, type CommitDraft } from './commit-drafts';
// 输入类控件（界面改版 §2.4）：填充式输入框、提交式输入框、数值、颜色、下拉选择、文件。
// 标签有四种摆法：top 在框上方（对话框、表单），side 在左边一列（外观检查器），inside 在框内左边（编排检查器的紧凑网格），
// none 不显示（工具栏，只作可访问名称）。

import { useEffect, useId, useRef, useState, type CSSProperties, type DragEvent, type KeyboardEvent, type ReactNode } from 'react';
import {
  Button as AriaButton,
  FieldError,
  Input,
  Label,
  ListBox,
  ListBoxItem,
  Popover,
  Select as AriaSelect,
  SelectValue,
  Text,
  TextArea,
  TextField as AriaTextField,
} from 'react-aria-components';
import { useI18n } from '../i18n';
import { rememberColor } from '../model/color-palette';
import { acceptsFile } from '../model/media';
import { formatColor, parseColor, type Rgba } from '../model/settings';
import { Button, IconButton, type ButtonVariant } from './Button';
import { ColorPickerPopover } from './ColorPickerPopover';
export { ColorPickerPopover };
import { cls, defined } from './cls';
import { isImeKey } from './is-editing';
import { Icon, type IconName } from './Icon';
import { useNumericScrub, type NumericScrub } from './numeric-scrub';

export type { NumericScrub };

export type LabelPlacement = 'top' | 'side' | 'inside' | 'none';

interface FieldLayout {
  labelPlacement?: LabelPlacement;
  /** sm 是 28 高的紧凑输入框。 */
  size?: 'sm' | 'md';
  className?: string;
  style?: CSSProperties;
}

export interface TextFieldProps extends FieldLayout {
  label: string;
  value: string;
  onChange: (value: string) => void;
  onEnter?: () => void;
  onEscape?: () => void;
  onBlur?: (event: React.FocusEvent) => void;
  helper?: string;
  error?: string | undefined;
  disabled?: boolean;
  readOnly?: boolean;
  placeholder?: string;
  /** 可访问名称与可见标签不同时给出。 */
  ariaLabel?: string;
  /** 给出行数时是多行输入框（Enter 换行，不要同时给 onEnter）。 */
  rows?: number;
  /** 框内左侧的图标（例如搜索）。 */
  icon?: IconName;
  /** 框内左侧的其他内容（例如颜色色块）。 */
  lead?: ReactNode;
  /** 框内右侧的单位。 */
  suffix?: string;
  autoFocus?: boolean;
}

export function TextField(props: TextFieldProps & { gesture?: ReturnType<typeof useNumericScrub> }) {
  const placement = props.labelPlacement ?? 'top';
  const onKeyDown = (event: KeyboardEvent) => {
    if (isImeKey(event.nativeEvent)) return;
    if (event.key === 'Enter' && props.onEnter) {
      event.preventDefault();
      props.onEnter();
    } else if (event.key === 'Escape' && props.onEscape) {
      event.preventDefault();
      props.onEscape();
    }
  };
  // 键盘处理挂在原生输入元素上：React Aria 的 onKeyDown 会阻止冒泡，全局快捷键（保存等）就收不到了。
  const inputProps = { placeholder: props.placeholder ?? '', onKeyDown, ...(props.onBlur ? { onBlur: props.onBlur } : {}) };
  return (
    <AriaTextField
      value={props.gesture?.value ?? props.value}
      onChange={props.onChange}
      isDisabled={!!props.disabled}
      isReadOnly={!!props.readOnly}
      isInvalid={!!props.error}
      autoFocus={!!props.autoFocus}
      className={cls('tf', placement, props.className)}
      {...defined({ style: props.style })}
      {...(placement === 'none' || props.ariaLabel ? { 'aria-label': props.ariaLabel ?? props.label } : {})}
    >
      {(placement === 'top' || placement === 'side') && <Label className="lbl">{props.label}</Label>}
      <div className={cls('field', props.size === 'sm' && 'sm', !!props.rows && 'multi')}>
        {placement === 'inside' && <Label className="in-lbl">{props.label}</Label>}
        {props.icon && <Icon name={props.icon} className="lead" />}
        {props.lead}
        {props.rows ? <TextArea rows={props.rows} {...inputProps} /> : <Input {...inputProps} {...props.gesture?.input} />}
        {props.suffix && <em className="unit">{props.suffix}</em>}
      </div>
      {props.error ? (
        <FieldError className="help err">{props.error}</FieldError>
      ) : (
        props.helper && (
          <Text slot="description" className="help">
            {props.helper}
          </Text>
        )
      )}
    </AriaTextField>
  );
}

export interface CommitFieldProps extends FieldLayout {
  label: string;
  value: string;
  onCommit: (value: string) => unknown;
  disabled?: boolean;
  placeholder?: string;
  helper?: string;
  icon?: IconName;
  lead?: ReactNode;
  suffix?: string;
  /** 原文可无损表示为数值时，允许未聚焦的输入框通过横拖调整。 */
  scrub?: NumericScrub | undefined;
  colorLead?: (text: string, reset: () => void) => ReactNode;
  previewText?: string | undefined;
  /** 返回错误文案时就地显示，且不提交。只校验与权威值不同的草稿。 */
  validate?: (value: string) => string | undefined;
}

/**
 * 提交式输入框（整体设计 §5.2 正文编辑）：草稿留在本地，Enter 或离开输入框时提交，Esc 撤回。
 * 工程字段在同一项被外部改动时保留原文，必须由用户按 Enter 确认覆盖。
 */
export function CommitField({ value, onCommit, validate, scrub, colorLead, previewText, ...rest }: CommitFieldProps) {
  const { t } = useI18n();
  const scope = useCommitDraftScope();
  const key = scope ? `${scope.prefix}/${rest.label}` : '';
  const held = scope?.entries[key];
  const [draft, setDraft] = useState(value);
  const current = useRef(scope ? held?.text ?? value : draft);
  const sent = useRef<string | CommitDraft | null>(null);
  const [failed, setFailed] = useState<CommitDraft>();
  const shown = scope ? held?.text ?? value : draft;
  current.current = shown;
  useEffect(() => {
    setDraft(value);
    // 候选 held 原文由独立模型持有；metadata 到达、取消/重开都不能覆盖。
    current.current = scope?.entries[key]?.text ?? value;
    if (typeof sent.current === 'string') sent.current = null;
  }, [value]);
  const conflict = !!scope?.accept && !!held && held.text !== value && held.base !== value;
  const retry = !!held && failed === held;
  useEffect(() => {
    if (held?.text === value) scope?.accept?.(key, held);
  }, [value, held, key, scope]);
  const error = shown !== value ? validate?.(shown) ?? (conflict
    ? t('ui.field.commit.conflict')
    : retry ? t('ui.field.commit.retry') : undefined) : undefined;
  const change = (text: string) => {
    if (scope?.accept) sent.current = null;
    current.current = text;
    setDraft(text);
    if (scope) {
      const problem = validate?.(text);
      const base = scope.accept ? held?.base ?? value : value;
      scope.set(key, text === value ? undefined : { text, base, ...(problem ? { problem } : {}) });
    }
  };
  const submit = (text: string) => {
    // 草稿对象区分内容相同的两次输入，过期回执不能改变新输入的重试状态。
    const attempt = scope?.accept && held ? held : text;
    if (text === value || attempt === sent.current || validate?.(text)) return;
    current.current = text;
    setDraft(text);
    sent.current = attempt;
    const result = onCommit(text);
    if (scope?.accept && held && !colorLead && result instanceof Promise) {
      setFailed(undefined);
      const reject = () => {
        if (sent.current !== held) return;
        sent.current = null;
        setFailed(held);
      };
      void result.then(ok => {
        if (ok === false) reject();
        else scope.accept?.(key, held);
      }, reject);
      return;
    }
    // 颜色输入由 ColorField 独立保留在途值。清空原文和发送标记，失败后允许重试相同颜色。
    if (colorLead) escape();
    else scope?.set(key, undefined);
  };
  const commit = (event?: React.FocusEvent) => {
    if (rest.disabled || (event && (conflict || retry))) return;
    if (colorLead && event?.relatedTarget instanceof Element && event.relatedTarget.matches('.color-picker-trigger')
      && event.currentTarget.parentElement?.contains(event.relatedTarget)) return;
    submit(current.current);
  };
  const gesture = useNumericScrub(value, !rest.disabled && !held && shown === value ? scrub : undefined, submit);
  const escape = () => { current.current = value; setDraft(value); sent.current = null; scope?.set(key, undefined); };
  return <TextField {...rest} value={previewText ?? shown} gesture={gesture} lead={colorLead?.(shown, escape) ?? rest.lead}
    onChange={change} onEnter={commit} onBlur={commit} onEscape={escape} error={error} />;
}

/** 数值输入：提交式，按范围校验，不合法时写明原因且不提交；min／max 含端点，greaterThan 不含。单位写在框内。 */
export function NumberField(
  props: FieldLayout & {
    label: string;
    value: number;
    onCommit: (value: number) => unknown;
    min?: number;
    max?: number;
    greaterThan?: number;
    integer?: boolean;
    scrub?: NumericScrub | undefined;
    suffix?: string;
    disabled?: boolean;
    helper?: string;
    /** 范围之外的检查（例如安全区右边要大于左边）：返回原因时就地显示，不提交。 */
    check?: (value: number) => string | undefined;
  },
) {
  const { t } = useI18n();
  const { value, onCommit, min, max, greaterThan, integer, check, scrub, ...rest } = props;
  // 严格下限至少留一个步长。原值更小时，向左拖也不能反而把数值调大。
  const scrubMin = scrub && greaterThan !== undefined
    ? Math.max(min ?? scrub.min ?? -Infinity, Math.min(value, greaterThan + scrub.step))
    : min;
  const parse = (text: string): number | string => {
    const parsed = Number(text.trim());
    if (!text.trim() || !Number.isFinite(parsed)) return t('ui.field.number.invalid');
    if (integer && !Number.isInteger(parsed)) return t('ui.field.number.integer');
    if (greaterThan !== undefined && parsed <= greaterThan) return t('ui.field.number.greaterThan', { value: greaterThan });
    if (min !== undefined && parsed < min) return t('ui.field.number.min', { value: min });
    if (max !== undefined && parsed > max) return t('ui.field.number.max', { value: max });
    return check?.(parsed) ?? parsed;
  };
  return (
    <CommitField
      {...rest}
      scrub={scrub && { ...scrub, ...defined({ min: scrubMin, max, integer }) }}
      className={cls('num', rest.className)}
      value={String(value)}
      validate={(text) => {
        const parsed = parse(text);
        return typeof parsed === 'string' ? parsed : undefined;
      }}
      onCommit={(text) => {
        const parsed = parse(text);
        if (typeof parsed === 'number' && parsed !== value) return onCommit(parsed);
      }}
    />
  );
}

/** 外部文字在打开弹窗时仍属于原草稿域，取消保留原文，确认才替换。 */
export function ColorField(props: FieldLayout & { label: string; value: Rgba; onCommit: (color: Rgba) => unknown; disabled?: boolean; helper?: string;
  onPreview?: (color: Rgba | undefined) => void }) {
  const { t } = useI18n();
  const { value, onCommit, onPreview, ...rest } = props;
  const [preview, setPreview] = useState<string>();
  const base = formatColor(value);
  const [pending, setPending] = useState<{ base: string; text: string }>();
  const [failed, setFailed] = useState(false);
  // 只有真正写入的回执才记录最近色。模板、混合值等外层草稿回调没有回执。
  const submit = async (text: string) => {
    const parsed = parseColor(text);
    if (!parsed.ok || formatColor(parsed.value) === base || pending) return;
    setFailed(false);
    const next = formatColor(parsed.value);
    try {
      const result = onCommit(parsed.value);
      if (result instanceof Promise) setPending({ base, text: next });
      if (await result === true) rememberColor(next);
    } catch {
      setFailed(true);
    } finally {
      setPending(undefined);
    }
  };
  const shown = pending?.base === base ? pending.text : preview;
  return <CommitField {...rest} disabled={!!pending || !!props.disabled} {...(failed && { helper: t('ui.field.color.saveFailed') })}
    className={cls('color-input', rest.className)} value={base} previewText={shown}
    colorLead={(inputText, reset) => <ColorPickerPopover label={t('ui.field.color.pickLabel', { label: props.label })} value={pending?.base === base ? pending.text : base}
      inputText={inputText} isDisabled={!!props.disabled || !!pending} onChange={text => {
        setPreview(text);
        const color = text && parseColor(text);
        onPreview?.(color && color.ok ? color.value : undefined);
      }} onResetText={reset} onCommit={text => { reset(); void submit(text); }} />}
    validate={text => {
      const parsed = parseColor(text);
      return parsed.ok ? undefined : parsed.error;
    }}
    onCommit={submit} />;
}

export interface SelectOption<T extends string> {
  value: T;
  label: string;
  /** 列出但不能选（仍可作为当前值显示）。 */
  disabled?: boolean;
  description?: string;
}

export interface SelectProps<T extends string> extends FieldLayout {
  label: string;
  value: T;
  options: readonly SelectOption<T>[];
  onChange: (value: T) => void;
  disabled?: boolean;
  icon?: IconName;
  /** 工具栏里不显示标签时的提示。 */
  title?: string;
}

export function Select<T extends string>(props: SelectProps<T>) {
  const placement = props.labelPlacement ?? 'top';
  return (
    <AriaSelect
      value={props.value}
      onChange={(key) => {
        if (key !== null && key !== props.value) props.onChange(key as T);
      }}
      isDisabled={!!props.disabled}
      disabledKeys={props.options.filter((o) => o.disabled).map((o) => o.value)}
      className={cls('tf', placement, props.className)}
      {...defined({ style: props.style })}
      {...(placement === 'none' || placement === 'inside' ? { 'aria-label': props.label } : {})}
    >
      {(placement === 'top' || placement === 'side') && <Label className="lbl">{props.label}</Label>}
      <AriaButton className={cls('field', 'select', props.size === 'sm' && 'sm')} {...(props.title ? { 'aria-description': props.title } : {})}>
        {/* 按钮里不能放 label 元素：框内标签只是看的，可访问名称用上面的 aria-label */}
        {placement === 'inside' && (
          <b className="in-lbl" aria-hidden>
            {props.label}
          </b>
        )}
        {props.icon && <Icon name={props.icon} className="lead" />}
        <SelectValue className="select-value" />
        <Icon name="arrow_drop_down" className="arrow" />
      </AriaButton>
      <Popover className="popover" offset={4} placement="bottom start">
        <ListBox className="menu-list">
          {props.options.map((option) => (
            <ListBoxItem key={option.value} id={option.value} textValue={option.label} className="menu-item">
              {({ isSelected }) => (
                <>
                  <span className="menu-text">
                    {option.label}
                    {option.description && (
                      <Text slot="description" className="menu-desc">
                        {option.description}
                      </Text>
                    )}
                  </span>
                  {isSelected && <Icon name="check" className="menu-check" />}
                </>
              )}
            </ListBoxItem>
          ))}
        </ListBox>
      </Popover>
    </AriaSelect>
  );
}

/** 文件选择：按钮触发隐藏的原生 input，旁边写已选的文件名。clearable 时选了文件后可以移除。 */
export function FilePicker(props: {
  label: string;
  accept: string;
  file: File | null;
  onChange: (file: File | null) => void;
  disabled?: boolean;
  clearable?: boolean;
  /** 没选文件时的说明，缺省为“未选择”。 */
  emptyText?: string;
}) {
  const { t } = useI18n();
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="file-picker">
      <HiddenFileInput ref={input} label={props.label} accept={props.accept} onPick={props.onChange} />
      <Button variant="tonal" icon="upload_file" isDisabled={!!props.disabled} onPress={() => input.current?.click()}>
        {props.label}
      </Button>
      <span className={props.file ? 'file-name' : 'file-name muted'}>{props.file ? props.file.name : (props.emptyText ?? t('ui.field.file.notSelected'))}</span>
      {props.clearable && props.file && <IconButton icon="close" size="sm" label={t('ui.field.file.removeFile', { name: props.file.name })} isDisabled={!!props.disabled} onPress={() => props.onChange(null)} />}
    </div>
  );
}

/**
 * 文件框（稿件的新建工程）：输入框底色的一长条，写已选的文件名和说明，可以更换、移除，也可以把文件拖进来。
 * 隐藏的文件输入框的可访问名称是“选择＋标签”（例如“选择音频”）。
 */
export function FileBox(props: {
  label: string;
  accept: string;
  file: File | null;
  onChange: (file: File | null) => void;
  icon: IconName;
  /** 没选文件时的说明。 */
  emptyText: string;
  /** 文件名后面的说明（大小等）。 */
  detail?: string | undefined;
  /** 拖进来的文件不符合 accept 时的说明。 */
  rejectText: (file: File) => string;
  rejected: string | undefined;
  onRejected: (message: string | undefined) => void;
  optional?: boolean;
  disabled?: boolean;
}) {
  const { t } = useI18n();
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const { rejected, onRejected } = props;
  const labelId = useId();
  const disabled = !!props.disabled;
  const pick = (file: File | null) => {
    if (disabled) return;
    onRejected(undefined);
    props.onChange(file);
  };
  const onDrop = (event: DragEvent) => {
    event.preventDefault();
    event.stopPropagation();
    setOver(false);
    const file = event.dataTransfer.files[0];
    if (!file || disabled) return;
    if (event.dataTransfer.files.length > 1) onRejected(t('ui.field.file.singleOnly'));
    else if (acceptsFile(file, props.accept)) pick(file);
    else onRejected(props.rejectText(file));
  };
  return (
    <div className="tf">
      <span className="lbl" id={labelId}>
        {props.label}
      </span>
      <div
        role="group"
        aria-labelledby={labelId}
        className={cls('filebox', over && 'over', disabled && 'disabled')}
        onDragOver={(event) => {
          if (disabled || !event.dataTransfer.types.includes('Files')) return;
          event.preventDefault();
          event.stopPropagation();
          event.dataTransfer.dropEffect = 'copy';
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={onDrop}
      >
        <HiddenFileInput ref={input} label={t('ui.field.file.selectLabel', { label: props.label })} accept={props.accept} onPick={(file) => file && pick(file)} />
        <Icon name={props.icon} />
        {props.file ? (
          <span className="filebox-text">
            <b className="file-name">{props.file.name}</b>
            {props.detail && <span className="filebox-detail">{props.detail}</span>}
          </span>
        ) : (
          <span className="filebox-text filebox-empty">{props.emptyText}</span>
        )}
        <Button variant="ghost" size="sm" aria-label={props.file ? t('ui.field.file.replaceLabel', { label: props.label }) : t('ui.field.file.selectLabel', { label: props.label })}
          isDisabled={disabled} onPress={() => input.current?.click()}>
          {props.file ? t('ui.field.file.replace') : t('ui.field.file.select')}
        </Button>
        {props.file && <IconButton icon="close" size="sm" label={t('ui.field.file.removeLabel', { label: props.label })} isDisabled={disabled} onPress={() => pick(null)} />}
      </div>
      {rejected && (
        <div className="filebox-error">
          <span className="help err" role="alert">{rejected}{props.file && t('ui.field.file.originalKept')}</span>
          {(props.file || props.optional) && (
            <Button variant="text" size="sm" isDisabled={disabled} onPress={() => onRejected(undefined)}>
              {props.file ? t('ui.field.file.keepOriginal') : t('ui.field.file.skipForNow')}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

/** 只是一个按钮：点了选文件，选好就回调，不显示文件名（替换音频、选择背景等）。 */
export function FileButton(props: { label: string; accept: string; onPick: (file: File) => void; disabled?: boolean; variant?: ButtonVariant; icon?: IconName; size?: 'sm' | 'md' }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <HiddenFileInput ref={input} label={props.label} accept={props.accept} onPick={(file) => file && props.onPick(file)} />
      <Button variant={props.variant ?? 'tonal'} size={props.size ?? 'md'} isDisabled={!!props.disabled} onPress={() => input.current?.click()} {...(props.icon ? { icon: props.icon } : {})}>
        {props.label}
      </Button>
    </>
  );
}

export function MultiFileButton(props: { label: string; accept: string; onPick: (files: File[]) => void; disabled?: boolean; variant?: ButtonVariant; icon?: IconName; size?: 'sm' | 'md' }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        ref={input}
        type="file"
        multiple
        accept={props.accept}
        hidden
        aria-label={props.label}
        onChange={(event) => {
          const files = Array.from(event.currentTarget.files ?? []);
          event.currentTarget.value = '';
          if (files.length > 0) props.onPick(files);
        }}
      />
      <Button variant={props.variant ?? 'tonal'} size={props.size ?? 'md'} isDisabled={!!props.disabled} onPress={() => input.current?.click()} {...(props.icon ? { icon: props.icon } : {})}>
        {props.label}
      </Button>
    </>
  );
}

function HiddenFileInput(props: { ref: React.Ref<HTMLInputElement>; label: string; accept: string; onPick: (file: File | null) => void }) {
  return (
    <input
      ref={props.ref}
      type="file"
      accept={props.accept}
      hidden
      aria-label={props.label}
      onChange={(event) => {
        props.onPick(event.currentTarget.files?.[0] ?? null);
        // 清空 value：移除后再选同一个文件也会触发 change。
        event.currentTarget.value = '';
      }}
    />
  );
}

/** 只读的一行说明加右侧操作，常用在检查器里（例如“外观来源”）。 */
export function FieldNote(props: { icon?: IconName; children: ReactNode; action?: ReactNode }) {
  return (
    <div className="field-note">
      {props.icon && <Icon name={props.icon} />}
      <span>{props.children}</span>
      {props.action}
    </div>
  );
}
