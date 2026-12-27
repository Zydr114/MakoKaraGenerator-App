import { confirmAction } from '../ui/dialogs';
import type { TemplateLibraryStore } from './template-library-store';

/** 离开有未保存草稿的模板前确认（切换模板、离开页面共用）。 */
export async function confirmDiscardTemplate(store: TemplateLibraryStore): Promise<boolean> {
  if (!store.isDirty) return true;
  return confirmAction({ headline: '放弃未保存的模板修改？', description: '离开后，未保存的修改会丢失。', confirmText: '放弃修改', danger: true });
}
