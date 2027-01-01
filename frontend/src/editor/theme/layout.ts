/** 皮肤只声明排布。页面提供内容，尺寸约束、断点和交互由工作区统一处理。 */
export type LayoutPage = 'lyrics' | 'orchestration' | 'appearance' | 'picture' | 'library';

export interface WorkspaceLayout {
  /** 拼接画布、独立通栏，或让常驻右栏占满高度。 */
  dock?: 'joined' | 'separate' | 'beforeRight';
  /** 默认栏宽，仅在没有本机记录或用户双击恢复时使用。 */
  leftWidth?: number;
  rightWidth?: number;
  /** 启用浮动/停靠切换并指定首次打开的状态。默认固定分栏，页面可用 false 关闭全局设置。 */
  floatingInspector?: 'floating' | 'docked' | false;
  /** 允许将右栏取消固定、临时覆盖或收为窄条。已启用浮窗时优先使用浮窗。 */
  pinnableInspector?: boolean;
  /** bottom 在画布下方和右栏间切换，persistent 独立开合右栏，linked 让快捷区与常驻右栏联动。 */
  quickPanel?: 'bottom' | 'persistent' | 'linked' | false;
}

export type ParameterPanel = 'appearance' | 'library';

export interface InspectorLayout {
  /** 基础样式分组的排版，默认沿用连续列表。 */
  groupStyle?: 'list' | 'table' | 'cards';
  /** 数值框直接输入，或额外允许横向拖动微调。 */
  numberControl?: 'field' | 'scrub';
  /** rack 将有界参数排成旋钮和推子，保留精确数值输入。 */
  parameterControls?: 'standard' | 'rack';
  /** 排在前面的常用组。未列出的保留原顺序，不改变可见范围和展开状态。 */
  commonGroupOrder?: readonly ('text' | 'fill' | 'strokes' | 'ruby' | 'position')[];
  /** 效果包参数的标签与控件同排或上下排。外观默认上下排，样式库（含作者草稿）默认同排。 */
  parameterRows?: Partial<Record<ParameterPanel, 'inline' | 'stacked'>>;
}

export interface SkinLayout {
  workspace?: WorkspaceLayout;
  pages?: Partial<Record<LayoutPage, WorkspaceLayout>>;
  inspector?: InspectorLayout;
  /** 仅影响未手调时的时间轴画布高度，所有编辑页使用同一预设。 */
  timelineHeight?: 'standard' | 'compact';
  /** 扩展播控增加句间定位和停止键。 */
  transport?: 'compact' | 'expanded';
  /** 在成片预览旁显示渲染、预览和音频状态。 */
  previewIndicators?: boolean;
}

export function workspaceLayout(layout: SkinLayout, page: LayoutPage): WorkspaceLayout {
  const merged = { ...layout.workspace, ...layout.pages?.[page] };
  // 画面页的波形独占底部整行，切换检查器的停靠方式不会改变时间尺宽度。
  if (page === 'picture') merged.dock ??= 'separate';
  // 页面和工作区必须看到同一有效模式，避免右栏被浮窗或固定栏接管后页面仍只显示单组参数。
  if (merged.quickPanel && (merged.floatingInspector || merged.pinnableInspector)) merged.quickPanel = false;
  return merged;
}

export function parameterRows(layout: SkinLayout, panel: ParameterPanel) {
  return layout.inspector?.parameterRows?.[panel] ?? (panel === 'appearance' ? 'stacked' : 'inline');
}

/** 只对可见的组排序。优先级取首次出现的位置，默认“填充”优先，其余保持声明顺序。 */
export function orderCommonGroups<T extends { id: string }>(layout: SkinLayout, groups: readonly T[]): T[] {
  const order = [...(layout.inspector?.commonGroupOrder ?? []), 'fill'];
  const rank = ({ id }: T) => {
    const index = order.indexOf(id);
    return index < 0 ? order.length : index;
  };
  return groups.toSorted((a, b) => rank(a) - rank(b));
}
