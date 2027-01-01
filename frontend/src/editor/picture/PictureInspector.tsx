import { useImperativeHandle, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from 'react';
import { Icon } from '../ui/Icon';
import '../theme/picture-inspector.css';

export interface SectionHandle { open(): void }

/** 对象路径常驻。换对象回到常用字段，工程修订或同一对象的试看不重置滚动和草稿。 */
export function PictureInspector({ target, header, children }: {
  target: string;
  header?: ReactNode;
  children: ReactNode;
}) {
  const body = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (body.current) body.current.scrollTop = 0;
  }, [target]);
  return (
    <div className="picture-inspector">
      {header && <div className="picture-heading">{header}</div>}
      <div ref={body} className="appearance-inspector picture-scroll" role="region" aria-label="画面属性">
        {children}
      </div>
    </div>
  );
}

/** 首次展开再读取效果和材质参数。收起后保留同一对象的未提交输入与来源返回路径。 */
export function PictureSection({ title, hint, ref, children }: {
  title: string;
  hint?: string | undefined;
  ref?: Ref<SectionHandle> | undefined;
  children: ReactNode;
}) {
  const [state, setState] = useState<'initial' | 'open' | 'closed'>('initial');
  const button = useRef<HTMLButtonElement>(null);
  const expanded = state === 'open';
  useImperativeHandle(ref, () => ({
    open() {
      setState('open');
      button.current?.focus({ preventScroll: true });
      requestAnimationFrame(() => button.current?.scrollIntoView?.({ block: 'start' }));
    },
  }), []);
  return (
    <section className="picture-section" aria-label={title}>
      <button type="button" className="picture-section-toggle" ref={button} aria-expanded={expanded}
        onClick={() => setState(expanded ? 'closed' : 'open')}>
        <Icon name="chevron_right" />{title}
        {hint && <span title={hint}>{hint}</span>}
      </button>
      {state !== 'initial' && <div hidden={!expanded}>{children}</div>}
    </section>
  );
}
