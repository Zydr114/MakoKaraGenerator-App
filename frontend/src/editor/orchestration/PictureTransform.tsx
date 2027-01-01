import type { ReactNode } from 'react';
import { roundTo } from '../model/orchestration-properties';
import { Note } from '../workspace/panel';

/** 画面页将偏移留在字号旁。折叠时仍显示变换值，调整单项时沿用原有的整组提交。 */
export function PictureTransform(props: {
  title: string;
  position: ReactNode;
  more: ReactNode;
  rotationDegrees: number;
  scale: number;
  block: string | undefined;
  anchor?: boolean;
}) {
  return (
    <section className="picture-position" aria-label={props.title}>
      {props.position}
      {props.block && <Note className="property-block">{props.block}</Note>}
      <details className="picture-section">
        <summary>
          {props.anchor ? '旋转、缩放与锚点' : '旋转与缩放'}
          <span>{roundTo(props.rotationDegrees, 2)}° · {roundTo(props.scale, 3)}×</span>
        </summary>
        <div className="grp">{props.more}</div>
      </details>
    </section>
  );
}
