import { useState } from 'react';
import type { TimingActionId, TimingPreferences } from '../phonetics/timing-preferences';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import { Select } from '../ui/fields';
import { DEFAULT_KEYMAP, timingBindings, timingKeyLabel, timingKeyLabels } from './timing-keymap';
import './timing-key-settings.css';

type Overrides = TimingPreferences['keymapOverrides'];
const fields = [
  ['strikeBeat', 0, '打拍键 1'], ['strikeBeat', 1, '打拍键 2'],
  ['closeBeat', 0, '收尾／编辑停顿'], ['togglePlay', 0, '播放／暂停'],
  ['undoBeat', 0, '撤回一拍'], ['undoBeat', 1, '备用撤回键'],
] as const;
type Action = typeof fields[number][0];
const reserved: Record<Exclude<TimingActionId, Action>, string> = {
  speedDown: '减速', speedUp: '加速', seekBack: '快退', seekForward: '快进',
  openRubyPopover: '编辑注音', clearLineTiming: '清除本行时间', prevLine: '上一行', nextLine: '下一行',
  prevToken: '上一个文本单元', nextToken: '下一个文本单元', prevBeat: '上一拍', nextBeat: '下一拍',
};
const letters = Array.from('abcdefghijklmnopqrstuvwxyz');
const unset = '未设置';

function reservedKeys(overrides: Overrides) {
  const occupied = new Map<string, string>();
  for (const action of Object.keys(reserved) as (keyof typeof reserved)[]) {
    for (const key of timingKeyLabels(action, overrides)) occupied.set(key, reserved[action]);
  }
  // 历史偏好可能给同一操作保存更多按键，不能被新选择覆盖。
  for (const [action, index, name] of fields) {
    if (index !== 0) continue;
    const slots = fields.filter(([target]) => action === target).length;
    for (const key of timingBindings(action, overrides).slice(slots)) occupied.set(timingKeyLabel(key), name);
  }
  return occupied;
}

export function TimingKeySettings({ overrides, onApply, onClose }: {
  overrides: Overrides;
  onApply: (overrides: Overrides) => void;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState(overrides);
  const occupied = reservedKeys(draft);
  const conflict = (action: Action, label: string) =>
    label === 'J' && (action === 'togglePlay' || action === 'closeBeat') ? '编辑模式菜单' : occupied.get(label);

  // 允许在草稿里交换两键，冲突消除前不提交。
  const used = new Map<string, string>();
  let error = '';
  for (const [action, index, name] of fields) {
    const value = timingBindings(action, draft)[index];
    if (!value) continue;
    const key = timingKeyLabel(value);
    const owner = conflict(action, key) ?? used.get(key);
    if (owner) {
      error = `${key} 已用于“${owner}”，请为“${name}”换一个键。`;
      break;
    }
    used.set(key, name);
  }

  function update(action: Action, index: number, value: string) {
    const keys = [...timingBindings(action, draft)];
    if (value === unset) keys.splice(index, 1);
    else keys[index] = value;
    const next = { ...draft, [action]: keys };
    if (keys.length === DEFAULT_KEYMAP[action].length && keys.every((key, i) => key === DEFAULT_KEYMAP[action][i])) {
      delete next[action];
    }
    setDraft(next);
  }

  function reset() {
    const next = { ...draft };
    for (const [action] of fields) delete next[action];
    setDraft(next);
  }

  return (
    <Dialog open onClose={onClose} title="自定义打轴快捷键"
      description="只在本机生效，首页练习同步使用。收尾键在歌词编辑模式下切换停顿标记。"
      actions={<>
        <Button className="dialog-secondary-action" variant="text" onPress={reset}>恢复默认</Button>
        <Button variant="text" onPress={onClose}>取消</Button>
        <Button variant="filled" isDisabled={!!error} onPress={() => onApply(draft)}>应用</Button>
      </>}>
      <div className="timing-key-fields">
        {fields.map(([action, index, name]) => {
          const current = timingBindings(action, draft)[index] ?? unset;
          const currentLabel = timingKeyLabel(current);
          const keys = [...letters];
          if (action === 'undoBeat') keys.unshift('backspace');
          if (action === 'togglePlay') keys.unshift(' ');
          if (index) keys.unshift(unset);
          const options = keys.map(value => {
            const label = value === unset ? unset : timingKeyLabel(value);
            const reason = conflict(action, label);
            return {
              value: label === currentLabel ? current : value,
              label,
              ...(reason ? { disabled: true, description: `已用于${reason}` } : {}),
            };
          });
          if (!options.some(option => option.value === current)) options.unshift({ value: current, label: currentLabel });
          return <Select key={name} label={name} value={current} options={options} onChange={value => update(action, index, value)} />;
        })}
      </div>
      {error
        ? <div className="banner error" role="alert">{error}</div>
        : <span className="help">“恢复默认”仅重置以上按键。点击“应用”后生效。</span>}
    </Dialog>
  );
}
