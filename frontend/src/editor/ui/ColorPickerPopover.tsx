import { createContext, useContext, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import {
  Button as AriaButton, ColorArea, ColorPicker, ColorSlider, ColorThumb, Dialog, DialogTrigger, Label,
  Popover, SliderTrack, type Color,
} from 'react-aria-components';
import { ColorPalette, ProjectColors } from './ColorPalette';
import { useI18n } from '../i18n';
import type { FrozenFrame } from '../model/frame-sample';
import { FrameSampler } from './FrameSampler';
import { Button } from './Button';
import { cls } from './cls';
import { channelValue, colorText, editInput, importColor, maxChannel, type Channel, type InputDraft } from './color-draft';
import { isImeKey } from './is-editing';

export const PickerFeedback = createContext<((value: string, initial: string) => ReactNode) | null>(null);

interface PickerProps {
  label: string;
  value: string;
  onChange?: (value: string | undefined) => void;
  onCommit: (value: string) => void;
  isDisabled?: boolean;
  className?: string;
  children?: ReactNode;
  outputFormat?: 'hex' | 'hexa';
  identity?: string;
  inputText?: string;
  onResetText?: () => void;
}

interface Edit {
  original: Color;
  color: Color;
  identity: string;
  input?: InputDraft;
}

export function ColorPickerPopover(props: PickerProps) {
  const { t } = useI18n();
  const rgbOnly = props.outputFormat === 'hex';
  const original = importColor(props.value, rgbOnly)!;
  const project = useContext(ProjectColors);
  const feedback = useContext(PickerFeedback);
  const identity = JSON.stringify([project?.identity, props.identity, props.label, rgbOnly, colorText(original)]);
  const [edit, setEdit] = useState<Edit>();
  const active = useRef(false);
  const outside = useRef(false);
  const preview = useRef(props.onChange);
  preview.current = props.onChange;
  const valid = !props.isDisabled && edit?.identity === identity;
  const color = valid ? edit.color : original;
  const text = colorText(color);
  const invalid = edit?.input?.error;
  const [sample, setSample] = useState<{ frame?: FrozenFrame; error?: string }>();
  const capture = useRef<AbortController | null>(null);
  const dropper = useRef<HTMLElement>(null);
  const [hsv, setHsv] = useState(false);

  const open = () => {
    if (active.current || props.isDisabled) return;
    active.current = true;
    outside.current = false;
    const input = props.inputText;
    setEdit({ original, color: original, identity, ...(input !== undefined && input !== props.value && editInput(original, 'HEX', input, rgbOnly)) });
  };
  const close = (apply: boolean) => {
    if (!active.current) return;
    active.current = false;
    capture.current?.abort();
    setSample(undefined);
    setEdit(undefined);
    preview.current?.(undefined);
    if (!apply || !valid || invalid) return;
    if (text !== colorText(edit.original)) props.onCommit(text);
    else if (props.inputText !== props.value) props.onResetText?.();
  };
  useLayoutEffect(() => {
    if (edit && !valid) close(false);
  });
  useLayoutEffect(() => () => {
    capture.current?.abort();
    if (active.current) preview.current?.(undefined);
    active.current = false;
  }, []);
  const change = (next: Color, input?: InputDraft) => {
    if (!valid || !active.current) return;
    setEdit({ original: edit.original, color: next, identity, ...(input !== undefined && { input }) });
    preview.current?.(colorText(next));
  };

  const startSample = async () => {
    if (!project || !valid) return;
    capture.current?.abort();
    const abort = capture.current = new AbortController();
    setSample({});
    try {
      const frame = await project.capture(abort.signal);
      if (!abort.signal.aborted) setSample({ frame });
    } catch (error) {
      if (!abort.signal.aborted) setSample({ error: error instanceof Error ? error.message : t('ui.colorPicker.noFrameAvailable') });
    }
  };
  const finishSample = (value?: string) => {
    capture.current?.abort();
    setSample(undefined);
    if (value) change(importColor(value, rgbOnly, color)!);
  };
  useLayoutEffect(() => {
    if (capture.current && !sample) {
      capture.current = null;
      if (active.current) dropper.current?.focus();
    }
  }, [sample]);

  const type = (field: InputDraft['field'], raw: string) => {
    const next = editInput(color, field, raw, rgbOnly);
    change(next.color, next.input);
  };
  const numeric = (field: Channel) => {
    const value = channelValue(color, field);
    const max = maxChannel(field);
    const unit = max === 100 ? '%' : field === 'H' ? '°' : '';
    return <label key={field} className="field sm">
      <span className="in-lbl">{field}</span>
      <input aria-label={field + unit} inputMode={max === 255 ? 'numeric' : 'decimal'}
        value={edit?.input?.field === field ? edit.input.text : value}
        aria-invalid={edit?.input?.field === field && !!invalid}
        onChange={e => type(field, e.target.value)}
        onKeyDown={e => {
          if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
          e.preventDefault();
          const step = (e.shiftKey ? 10 : 1) * (e.key === 'ArrowUp' ? 1 : -1);
          type(field, String(Math.max(0, Math.min(max, Number((value + step).toFixed(2))))));
        }} />
      {unit && <span className="unit">{unit}</span>}
    </label>;
  };
  return <DialogTrigger isOpen={!!valid} onOpenChange={show => show ? open() : sample ? finishSample() : close(outside.current)}>
    <AriaButton aria-label={props.label} className={cls('color-picker-trigger', props.className)}
      isDisabled={!!props.isDisabled} style={{ '--picker-color': text } as CSSProperties}>
      {props.children ?? <span className="color-picker-swatch" aria-hidden />}
    </AriaButton>
    <Popover className="popover color-popover" offset={6} placement="bottom start"
      shouldCloseOnInteractOutside={() => { outside.current = true; return true; }}>
      <Dialog aria-label={props.label} className="color-picker-dialog">
        {sample && <FrameSampler sample={sample} finish={finishSample} />}
        <div hidden={!!sample} className="picker-body" onKeyDownCapture={event => {
          if (isImeKey(event.nativeEvent)) { event.stopPropagation(); return; }
          if (event.key === 'Escape' || (event.key === 'Enter' && event.target instanceof HTMLInputElement)) {
            event.preventDefault();
            event.stopPropagation();
            if (event.key === 'Escape') close(false);
            else if (!invalid) close(true);
          }
        }}>
          <ColorPicker value={color} onChange={next => change(next)}>
            <ColorArea aria-label={t('ui.colorPicker.saturationBrightness')} colorSpace="hsb" xChannel="saturation" yChannel="brightness"
              className="color-picker-area" style={{ '--picker-hue': color.getChannelValue('hue') + 'deg' } as CSSProperties}>
              <ColorThumb className="color-picker-area-thumb" />
            </ColorArea>
            <ColorSlider channel="hue" colorSpace="hsb" className="color-picker-slider hue">
              <Label className="lbl">{t('ui.colorPicker.hue')}</Label>
              <SliderTrack><ColorThumb className="color-picker-slider-thumb" /></SliderTrack>
            </ColorSlider>
            {!rgbOnly && <ColorSlider channel="alpha" colorSpace="hsb" className="color-picker-slider alpha"
              style={{ '--alpha-color': color.toString('hex') } as CSSProperties}>
              <Label className="lbl">{t('ui.colorPicker.opacity')}</Label>
              <div className="picker-alpha-track">
                <SliderTrack><ColorThumb className="color-picker-slider-thumb" /></SliderTrack>
              </div>
            </ColorSlider>}
          </ColorPicker>
          <div className="picker-pair">
            <Button size="sm" variant="ghost" onPress={() => change(original)} aria-label={t('ui.colorPicker.restoreOriginalAria')}>
              <span className="color-picker-swatch" style={{ '--picker-color': colorText(original) } as CSSProperties} />{t('ui.colorPicker.original')}
            </Button>
            <span><span className="color-picker-swatch" style={{ '--picker-color': text } as CSSProperties} />{t('ui.colorPicker.current')}</span>
            {project && <Button variant="tonal" size="sm" icon="colorize" onPress={event => { dropper.current = event.target as HTMLElement; void startSample(); }}>{t('ui.colorPicker.eyedropper')}</Button>}
          </div>
          <div className="picker-inputs">
            <label className="field sm"><span className="in-lbl">HEX</span>
              <input aria-label="HEX" value={edit?.input?.field === 'HEX' ? edit.input.text : text}
                aria-invalid={edit?.input?.field === 'HEX' && !!invalid} spellCheck={false}
                onChange={e => type('HEX', e.target.value)}
                onBlur={() => {
                  if (rgbOnly && edit?.input?.field === 'HEX' && !invalid && active.current)
                    setEdit({ original: edit.original, color, identity });
                }} />
            </label>
            {!rgbOnly && numeric('A')}
          </div>
          <div className="picker-channels">
            <Button variant="tonal" size="sm" aria-label={t('ui.colorPicker.toggleRgbHsv')} isDisabled={!!invalid}
              onPress={() => setHsv(!hsv)}>{hsv ? 'HSV' : 'RGB'}</Button>
            {(hsv ? ['H', 'S', 'V'] as const : ['R', 'G', 'B'] as const).map(numeric)}
          </div>
          {invalid && <span className="help err" role="alert">{invalid}</span>}
          {valid && <ColorPalette value={text} rgbOnly={rgbOnly} select={hex => change(importColor(hex, rgbOnly, color)!)} />}
          {valid && feedback?.(invalid ? '' : text, colorText(edit.original))}
          <div className="picker-actions">
            <Button size="sm" variant="text" onPress={() => close(false)}>{t('ui.colorPicker.cancel')}</Button>
            <Button size="sm" variant="filled" isDisabled={!!invalid} onPress={() => close(true)}>{t('ui.colorPicker.apply')}</Button>
          </div>
        </div>
      </Dialog>
    </Popover>
  </DialogTrigger>;
}
