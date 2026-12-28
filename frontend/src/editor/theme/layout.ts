/** 皮肤只声明排布。页面提供内容，尺寸约束、断点和交互由工作区统一处理。 */
export type LayoutPage = 'lyrics' | 'orchestration' | 'appearance' | 'library';

export interface WorkspaceLayout {
  /** 拼接画布、独立通栏，或让常驻右栏占满高度。 */
  dock?: 'joined' | 'separate' | 'beforeRight';
  /** 默认栏宽，仅在没有本机记录或用户双击恢复时使用。 */
  leftWidth?: number;
  rightWidth?: number;
}

export interface SkinLayout {
  workspace?: WorkspaceLayout;
  pages?: Partial<Record<LayoutPage, WorkspaceLayout>>;
}

export function workspaceLayout(layout: SkinLayout, page: LayoutPage): WorkspaceLayout {
  return { ...layout.workspace, ...layout.pages?.[page] };
}
