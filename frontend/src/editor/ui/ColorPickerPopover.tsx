import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import {
  Button as AriaButton, ColorArea, ColorPicker, ColorSlider, ColorThumb, Dialog, DialogTrigger, Label,
  Popover, SliderTrack, type Color,
} from 'react-aria-components';
import { Button } from './Button';
import { cls } from './cls';
import { colorText, importColor } from './color-draft';
import { isImeKey } from './is-editing';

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
}

interface Edit {
  original: Color;
  color: Color;
  identity: string;
  input?: string;
}

export function ColorPickerPopover(props: PickerProps) {
  const rgbOnly = props.outputFormat === 'hex';
  const original = importColor(props.value, rgbOnly)!;
  const identity = JSON.stringify([props.identity, props.label, rgbOnly, colorText(original)]);
  const [edit, setEdit] = useState<Edit>();
  const active = useRef(false);
  const outside = useRef(false);
  const preview = useRef(props.onChange);
  preview.current = props.onChange;
  const valid = !props.isDisabled && edit?.identity === identity;
  const color = valid ? edit.color : original;
  const text = colorText(color);
  const invalid = edit?.input !== undefined && !importColor(edit.input, rgbOnly);

  const open = () => {
    if (active.current || props.isDisabled) return;
    active.current = true;
    outside.current = false;
    const input = props.inputText;
    const initial = input !== undefined ? importColor(input, rgbOnly, original) : undefined;
    setEdit({ original, color: initial ?? original, identity, ...(input !== undefined && { input }) });
  };
  const close = (apply: boolean) => {
    if (!active.current) return;
    active.current = false;
    setEdit(undefined);
    preview.current?.(undefined);
    if (apply && valid && !invalid && text !== colorText(edit.original)) props.onCommit(text);
  };
  useLayoutEffect(() => {
    if (edit && !valid) close(false);
  });
  useLayoutEffect(() => () => {
    if (active.current) preview.current?.(undefined);
    active.current = false;
  }, []);
  const change = (next: Color, input?: string) => {
    if (!valid || !active.current) return;
    setEdit({ original: edit.original, color: next, identity, ...(input !== undefined && { input }) });
    preview.current?.(colorText(next));
  };

  return <DialogTrigger isOpen={!!valid} onOpenChange={show => show ? open() : close(outside.current)}>
    <AriaButton aria-label={props.label} className={cls('color-picker-trigger', props.className)}
      isDisabled={!!props.isDisabled} style={{ '--picker-color': text } as CSSProperties}>
      {props.children ?? <span className="color-picker-swatch" aria-hidden />}
    </AriaButton>
    <Popover className="popover color-popover" offset={6} placement="bottom start"
      shouldCloseOnInteractOutside={() => { outside.current = true; return true; }}>
      <Dialog aria-label={props.label} className="color-picker-dialog">
        <div className="picker-body" onKeyDownCapture={event => {
          if (isImeKey(event.nativeEvent)) { event.stopPropagation(); return; }
          if (event.key === 'Escape' || (event.key === 'Enter' && event.target instanceof HTMLInputElement)) {
            event.preventDefault();
            event.stopPropagation();
            if (event.key === 'Escape') close(false);
            else if (!invalid) close(true);
          }
        }}>
          <ColorPicker value={color} onChange={next => change(next)}>
            <ColorArea aria-label="饱和度和亮度" colorSpace="hsb" xChannel="saturation" yChannel="brightness"
              className="color-picker-area" style={{ '--picker-hue': color.getChannelValue('hue') + 'deg' } as CSSProperties}>
              <ColorThumb className="color-picker-area-thumb" />
            </ColorArea>
            <ColorSlider channel="hue" colorSpace="hsb" className="color-picker-slider hue">
              <Label className="lbl">色相</Label>
              <SliderTrack><ColorThumb className="color-picker-slider-thumb" /></SliderTrack>
            </ColorSlider>
            {!rgbOnly && <ColorSlider channel="alpha" colorSpace="hsb" className="color-picker-slider alpha"
              style={{ '--alpha-color': color.toString('hex') } as CSSProperties}>
              <Label className="lbl">不透明度</Label>
              <SliderTrack><ColorThumb className="color-picker-slider-thumb" /></SliderTrack>
            </ColorSlider>}
          </ColorPicker>
          <label className="field sm"><span className="in-lbl">HEX</span>
            <input aria-label="HEX" value={edit?.input ?? text} aria-invalid={!!invalid} spellCheck={false}
              onChange={e => change(importColor(e.target.value, rgbOnly, color) ?? color, e.target.value)} />
          </label>
          {invalid && <span className="help err" role="alert">请输入 3、6 或 8 位十六进制颜色。</span>}
          <div className="btnrow">
            <Button size="sm" variant="text" onPress={() => close(false)}>取消</Button>
            <Button size="sm" variant="filled" isDisabled={!!invalid} onPress={() => close(true)}>应用</Button>
          </div>
        </div>
      </Dialog>
    </Popover>
  </DialogTrigger>;
}
