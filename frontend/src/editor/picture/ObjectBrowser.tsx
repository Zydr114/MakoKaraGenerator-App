import { useEffect, useImperativeHandle, useState, type ReactNode, type Ref } from 'react';
import { Button } from '../ui/Button';
import { Segmented } from '../ui/choices';
import { isEditing } from '../ui/is-editing';
import { useWorkSide, type WorkLayoutProps } from '../workspace/WorkLayout';
import type { PictureSelection } from './picture-selection';

type BrowserView = PictureSelection['openingView'];
export type RevealView = (view: BrowserView) => void;

interface ObjectBrowserProps {
  initialView: BrowserView;
  revealSideRef: NonNullable<WorkLayoutProps['revealSideRef']>;
  revealViewRef?: Ref<RevealView>;
  lyrics: ReactNode;
  structure: ReactNode;
  assignment: ReactNode;
}

/** 浏览不改变主选区。保留已挂载的列表、搜索、展开状态和滚动位置。 */
export function ObjectBrowser({ initialView, revealSideRef, revealViewRef, lyrics, structure, assignment }: ObjectBrowserProps) {
  const [view, setView] = useState(initialView);
  const side = useWorkSide();
  useImperativeHandle(revealViewRef, () => next => {
    setView(next);
    revealSideRef.current?.('left');
  }, [revealSideRef]);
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
      <header className="pane-head">
        <Segmented<'lyrics' | 'structure'> label="浏览画面对象" size="sm" stretch
          value={view === 'lyrics' ? 'lyrics' : 'structure'}
          options={[{ value: 'lyrics', label: '歌词' }, { value: 'structure', label: '画面结构' }]}
          onChange={setView} />
      </header>
      <div hidden={view !== 'lyrics'} onClick={event => {
        if (event.shiftKey || event.ctrlKey || event.metaKey) return;
        if (event.target instanceof Element && event.target.closest('[role="treeitem"]')) side?.hide();
      }}>{lyrics}</div>
      <div hidden={view !== 'structure'}>
        {structure}
        <Button variant="text" size="sm" icon="view_quilt" onPress={() => setView('assignment')}>歌词分配</Button>
      </div>
      <div hidden={view !== 'assignment'}>
        <Button variant="text" size="sm" icon="arrow_back" onPress={() => setView('structure')}>返回结构树</Button>
        {assignment}
      </div>
    </div>
  );
}
