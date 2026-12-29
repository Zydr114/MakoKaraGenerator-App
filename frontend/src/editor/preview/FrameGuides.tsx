import { useState } from 'react';
import { IconButton } from '../ui/Button';
import { Menu, MenuItem, MenuSection, MenuTrigger } from '../ui/Menu';

const KEY = 'mako.preview.guides';
const GUIDES = ['center', 'safe5', 'safe10'] as const;

function loadGuides() {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    if (Array.isArray(saved)) return GUIDES.filter(id => saved.includes(id));
  } catch {
    // 本机偏好不可用时，默认不显示辅助线。
  }
  return [];
}

/** 只叠在预览的图片或画布上方，不进入工程、取色源及导出帧。 */
export function useFrameGuides() {
  const [active, setActive] = useState(loadGuides);
  const menu = (
    <MenuTrigger>
      <IconButton className="preview-guides-button" icon="straighten" size="sm" label="画面辅助线"
        variant={active.length ? 'tonal' : 'standard'} tooltip="画面辅助线 · 仅在预览中显示" />
      <Menu label="画面辅助线" placement="bottom end" selectionMode="multiple" selectedKeys={active}
        onSelectionChange={keys => {
          const next = GUIDES.filter(id => keys === 'all' || keys.has(id));
          setActive(next);
          try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* 本次预览仍可用。 */ }
        }}>
        <MenuSection title="仅在预览中显示">
          <MenuItem id="center">中心线</MenuItem>
          <MenuItem id="safe5">5% 安全区</MenuItem>
          <MenuItem id="safe10">10% 安全区</MenuItem>
        </MenuSection>
      </Menu>
    </MenuTrigger>
  );

  const overlay = active.length ? (
    <svg className="preview-guides" aria-hidden="true">
      {active.includes('center') && <>
        <line x1="50%" y1="0" x2="50%" y2="100%" />
        <line x1="0" y1="50%" x2="100%" y2="50%" />
      </>}
      {active.includes('safe5') && <rect x="5%" y="5%" width="90%" height="90%" />}
      {active.includes('safe10') && <rect className="inner" x="10%" y="10%" width="80%" height="80%" />}
    </svg>
  ) : null;
  return { menu, overlay };
}
