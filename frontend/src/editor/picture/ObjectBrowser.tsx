import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Button } from '../ui/Button';
import { isEditing } from '../ui/is-editing';
import { Menu, MenuItem, MenuTrigger } from '../ui/Menu';
import { useWorkSide, type WorkLayoutProps } from '../workspace/WorkLayout';
import type { PictureSelection } from './picture-selection';

interface ObjectBrowserProps {
  initialView: PictureSelection['openingView'];
  revealSideRef: NonNullable<WorkLayoutProps['revealSideRef']>;
  lyrics: ReactNode;
  structure: ReactNode;
  assignment: ReactNode;
}

/** 视图只决定浏览方式，不改变主选区。三个列表保持挂载，保留搜索、展开和滚动位置。 */
export function ObjectBrowser({ initialView, revealSideRef, lyrics, structure, assignment }: ObjectBrowserProps) {
  const [view, setView] = useState(initialView);
  const header = useRef<HTMLElement>(null);
  const side = useWorkSide();
  // 从歌词页查看所属布局或跟随已选色带时，窄屏也应能看到明确请求的对象。
  useEffect(() => {
    if (initialView !== 'lyrics') revealSideRef.current?.('left');
  }, [initialView, revealSideRef]);

  return (
    <div className="picture-browser" onKeyDown={event => {
      if (event.key !== 'Escape' || event.defaultPrevented || isEditing(event.nativeEvent)) return;
      const overlay = event.currentTarget.closest('.work-side.left.overlay');
      if (!overlay) return;
      event.preventDefault();
      side?.hide();
      document.querySelector<HTMLElement>(`[aria-controls="${overlay.id}"]`)?.focus();
    }}>
      <header ref={header} className="pane-head">
        {view === 'lyrics' ? <h3>歌词</h3> : (
          <Button icon="arrow_back" size="sm" variant="text" onPress={() => {
            setView('lyrics');
            header.current?.querySelector<HTMLElement>('[aria-haspopup]')?.focus();
          }}>返回歌词</Button>
        )}
        <MenuTrigger>
          <Button variant="ghost" size="sm" trailingIcon="arrow_drop_down">高级</Button>
          <Menu label="高级视图" placement="bottom end" onAction={key => {
            if (key === 'structure' || key === 'assignment') setView(key);
          }}>
            <MenuItem id="structure" icon="layers" description="管理容器、槽位和文本块">画面结构</MenuItem>
            <MenuItem id="assignment" icon="view_quilt" description="管理片段、前奏和默认容器">歌词分配</MenuItem>
          </Menu>
        </MenuTrigger>
      </header>
      {/* 只在列表中单击选中时收起抽屉。连选、结构编辑和来自右侧的选择应能继续操作。 */}
      <div hidden={view !== 'lyrics'} onClick={event => {
        if (event.shiftKey || event.ctrlKey || event.metaKey) return;
        if (event.target instanceof Element && event.target.closest('[role="treeitem"]')) side?.hide();
      }}>{lyrics}</div>
      <div hidden={view !== 'structure'}>{structure}</div>
      <div hidden={view !== 'assignment'}>{assignment}</div>
    </div>
  );
}
