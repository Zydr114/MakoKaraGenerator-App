import type { ReactNode } from 'react';
import { Tabs } from '../ui/Tabs';

export type PictureTab = 'layout' | 'basic' | 'effect';

export function PictureInspectorTabs(props: {
  value: PictureTab;
  onChange: (tab: PictureTab) => void;
  header?: ReactNode;
  canArrange?: boolean;
  canEditParams?: boolean;
  keepAppearance?: boolean;
  children: (tab: PictureTab) => ReactNode;
}) {
  return (
    <Tabs<PictureTab> label="画面属性" className="picture-tabs" panelClassName="appearance-inspector"
      value={props.value} onChange={props.onChange} header={props.header}
      options={[
        { value: 'layout', label: '编排', disabled: props.canArrange === false },
        { value: 'basic', label: '外观', keepMounted: !!props.keepAppearance },
        { value: 'effect', label: '材质与效果', disabled: props.canEditParams === false },
      ]}>
      {props.children}
    </Tabs>
  );
}
