import { Button } from '../ui/Button';
import { Menu, MenuItem, MenuSeparator, MenuTrigger } from '../ui/Menu';
import { PLAIN_NAMES, PLAIN_PRESETS, type BlockPreset } from './draft';

const SUMMARY: Record<BlockPreset, string> = {
  corner: '左上角 · 全片',
  intro: '正中 · 首句出现前',
  credits: '正中 · 末句唱完后',
  blank: '自定义区间',
};

/** 菜单随编排页加载，选定用途后再加载文字编辑器。 */
export function AddTextMenu({ onOpen }: { onOpen: ((preset?: BlockPreset) => void) | undefined }) {
  return <MenuTrigger>
    <Button className="song-info-action" icon="add" trailingIcon="arrow_drop_down" size="sm" variant="tonal" isDisabled={!onOpen}>
      添加文字
    </Button>
    <Menu label="添加文字">
      {PLAIN_PRESETS.map(preset =>
        <MenuItem key={preset} id={preset} icon="text_fields" description={SUMMARY[preset]} onAction={() => onOpen?.(preset)}>
          {PLAIN_NAMES[preset]}
        </MenuItem>)}
      <MenuSeparator />
      <MenuItem id="song" icon="music_note" onAction={() => onOpen?.()}>歌曲信息与批量生成</MenuItem>
    </Menu>
  </MenuTrigger>;
}
