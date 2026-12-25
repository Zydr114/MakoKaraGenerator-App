// 标签、进度条与加载圈（界面改版 §2.4）。

import type { AriaRole, CSSProperties, ReactNode } from 'react';
import { Button as AriaButton, ProgressBar as AriaProgressBar, ToggleButton } from 'react-aria-components';
import { cls, defined } from './cls';
import { Icon, type IconName } from './Icon';
import './controls.css';

export type TagTone = 'neutral' | 'accent' | 'ok' | 'warn' | 'error';

export function Tag(props: {
  children: ReactNode;
  tone?: TagTone;
  icon?: IconName;
  iconFilled?: boolean;
  /** 前置状态圆点：true 使用当前语义色，字符串则使用自定义 CSS 色值（如演唱者色点）。 */
  dot?: boolean | string;
  /** 状态圆点是否带呼吸脉冲（如实时录制中）。 */
  dotPulse?: boolean;
  role?: AriaRole;
  className?: string;
  title?: string;
}) {
  const customDot = typeof props.dot === 'string';
  return (
    <span
      className={cls('tag', props.tone && props.tone !== 'neutral' && props.tone, props.className)}
      title={props.title}
      role={props.role}
    >
      {props.dot && (
        <span
          className={cls('tag-dot', customDot && 'is-custom', props.dotPulse && 'is-pulse')}
          style={customDot ? ({ background: props.dot } as CSSProperties) : undefined}
          aria-hidden
        />
      )}
      {props.icon && <Icon name={props.icon} filled={!!props.iconFilled} />}
      {props.children}
    </span>
  );
}

export interface FilterChipProps {
  children: ReactNode;
  /** 选中态：配合 onPress 作为可切换筛选芯片（带 aria-pressed）；与 onRemove 配合时表示已激活条件芯片。 */
  selected?: boolean;
  /** 点击或切换选中态回调。 */
  onPress?: () => void;
  /** 移除回调：传入时显示关闭图标；若未同时传入 onPress，则整块芯片点击即触发移除。 */
  onRemove?: () => void;
  /** 可选前置色点（CSS 颜色值）。 */
  dotColor?: string;
  /** 可选前置图标。 */
  icon?: IconName;
  /** 可选右侧等宽数字计数。 */
  count?: number | string;
  disabled?: boolean;
  'aria-label'?: string;
  title?: string;
  className?: string;
}

/** 可交互筛选芯片：统一采用 6px 圆角、显式描边、悬停态、焦点环与可选移除动作。 */
export function FilterChip(props: FilterChipProps) {
  const content = (
    <>
      {props.dotColor && (
        <span className="filter-chip-dot" style={{ background: props.dotColor } as CSSProperties} aria-hidden />
      )}
      {props.icon && <Icon name={props.icon} />}
      <span className="filter-chip-label">{props.children}</span>
      {props.count !== undefined && <small className="filter-chip-count">{props.count}</small>}
    </>
  );

  const ariaLabel = defined({ 'aria-label': props['aria-label'] });

  if (props.onRemove && !props.onPress) {
    return (
      <AriaButton
        className={cls('filter-chip', props.selected && 'is-selected', 'is-removable', props.className)}
        isDisabled={!!props.disabled}
        {...ariaLabel}
        onPress={props.onRemove}
      >
        {content}
        <Icon name="close" className="filter-chip-remove" />
      </AriaButton>
    );
  }

  if (props.onRemove && props.onPress) {
    return (
      <span className={cls('filter-chip-group', props.selected && 'is-selected', props.className)} title={props.title}>
        <ToggleButton
          className="filter-chip-main"
          isSelected={!!props.selected}
          isDisabled={!!props.disabled}
          {...ariaLabel}
          onChange={() => props.onPress?.()}
        >
          {content}
        </ToggleButton>
        <AriaButton
          className="filter-chip-close"
          isDisabled={!!props.disabled}
          aria-label={props['aria-label'] ? `移除 ${props['aria-label']}` : '移除筛选条件'}
          onPress={props.onRemove}
        >
          <Icon name="close" className="filter-chip-remove" />
        </AriaButton>
      </span>
    );
  }

  if (props.selected !== undefined) {
    return (
      <ToggleButton
        className={cls('filter-chip', props.className)}
        isSelected={props.selected}
        isDisabled={!!props.disabled}
        {...ariaLabel}
        onChange={() => props.onPress?.()}
      >
        {content}
      </ToggleButton>
    );
  }

  return (
    <AriaButton
      className={cls('filter-chip', props.className)}
      isDisabled={!!props.disabled}
      {...ariaLabel}
      {...defined({ onPress: props.onPress })}
    >
      {content}
    </AriaButton>
  );
}

/** 线性进度：给出 value（0～100）是确定进度，不给是不确定进度。 */
export function ProgressBar(props: { label: string; value?: number | undefined; className?: string; showLabel?: boolean }) {
  return (
    <AriaProgressBar
      className={cls('progress', props.value === undefined && 'indeterminate', props.className)}
      aria-label={props.label}
      {...(props.value === undefined ? { isIndeterminate: true } : { value: props.value })}
    >
      {({ percentage, valueText, isIndeterminate }) => (
        <>
          {props.showLabel && (
            <span className="progress-label">
              <span>{props.label}</span>
              {!isIndeterminate && <span className="tnum">{valueText}</span>}
            </span>
          )}
          <span className="progress-track" style={{ '--v': `${isIndeterminate ? 0 : (percentage ?? 0)}%` } as React.CSSProperties}>
            <span className="progress-fill" />
          </span>
        </>
      )}
    </AriaProgressBar>
  );
}

/** 环形加载圈：只表示“正在进行”，用于按钮和小块区域。 */
export function Spinner(props: { label?: string; className?: string }) {
  return (
    <AriaProgressBar className={cls('spinner', props.className)} aria-label={props.label ?? '正在加载'} isIndeterminate>
      <svg viewBox="0 0 24 24" aria-hidden>
        <circle cx="12" cy="12" r="9" />
      </svg>
    </AriaProgressBar>
  );
}
