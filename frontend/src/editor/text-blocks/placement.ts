import { PLACEMENT_ANCHORS, type PlacementAnchor, type StackAlignment, type TextBlockEdit } from '../../protocol';

const ANCHORS: Record<PlacementAnchor, [number, number]> = {
  TopLeft: [0, 0], TopCenter: [.5, 0], LeftCenter: [0, .5], Center: [.5, .5],
  RightCenter: [1, .5], BottomRight: [1, 1],
};

export const FRACTION = { Start: 0, Center: .5, End: 1 } as const;
export const TEXT_EDGE_INSET = .02;
const AXIS = ['Start', 'Center', 'End'] as const;

/** 与角标预设共用边距。位置按照旋转后的外接框计算。 */
function axis(length: number, occupied: number) {
  const start = length * TEXT_EDGE_INSET + occupied / 2;
  const centers = { Start: start, Center: length / 2, End: length - start };
  return {
    centers,
    match: (value: number, preferred: StackAlignment) =>
      [preferred, ...AXIS].find(key => Math.abs(centers[key] - value) < length * 1e-7),
  };
}

/** 画面与普通组都在父级局部像素中排版。与 SceneTreeGeometry 一致，先缩放旋转，再定位锚点。 */
export function textFrame(block: TextBlockEdit, canvasWidth: number, canvasHeight: number) {
  const { placement, referenceRect, textBlock } = block;
  const width = canvasWidth * referenceRect.widthRatio * placement.scale;
  const height = canvasHeight * referenceRect.heightRatio * placement.scale;
  const radians = placement.rotationDegrees * Math.PI / 180;
  const cos = Math.cos(radians), sin = Math.sin(radians);
  const horizontal = axis(canvasWidth, Math.abs(cos) * width + Math.abs(sin) * height);
  const vertical = axis(canvasHeight, Math.abs(sin) * width + Math.abs(cos) * height);
  const offset = (anchor: PlacementAnchor) => {
    const [ax, ay] = ANCHORS[anchor];
    const dx = (ax - .5) * width, dy = (ay - .5) * height;
    return { x: cos * dx - sin * dy, y: sin * dx + cos * dy };
  };
  const pivot = offset(PLACEMENT_ANCHORS.find(key => key === placement.anchor) ?? 'Center');
  const cx = placement.x * canvasWidth - pivot.x;
  const cy = placement.y * canvasHeight - pivot.y;
  return {
    width, height, cx, cy,
    horizontal: horizontal.match(cx, textBlock.layout.crossAlign),
    vertical: vertical.match(cy, textBlock.layout.mainAlign),
    snap(crossAlign: StackAlignment, mainAlign: StackAlignment): TextBlockEdit {
      // 右上、左下和底部居中没有对应的协议锚点，改用中心锚点定位，保留缩放和旋转。
      const anchor = PLACEMENT_ANCHORS.find(key =>
        ANCHORS[key][0] === FRACTION[crossAlign] && ANCHORS[key][1] === FRACTION[mainAlign]) ?? 'Center';
      const delta = offset(anchor);
      const x = (horizontal.centers[crossAlign] + delta.x) / canvasWidth;
      const y = (vertical.centers[mainAlign] + delta.y) / canvasHeight;
      return {
        ...block,
        placement: { ...placement, anchor, x, y },
        textBlock: { ...textBlock, layout: { ...textBlock.layout, crossAlign, mainAlign } },
      };
    },
  };
}
