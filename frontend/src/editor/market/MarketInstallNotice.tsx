import type { ComponentLibraryStore } from '../library/component-library-store';
import { Note, ReadError } from '../workspace/panel';

export function MarketInstallNotice({ components, available, incompatibility, busy }: {
  components: ComponentLibraryStore;
  available: boolean | undefined;
  incompatibility: string | undefined;
  busy: boolean;
}) {
  const { status, notice } = components.state;
  if (incompatibility) return <Note>{incompatibility}</Note>;
  if (available === false) return <Note>当前服务未提供效果组件库，仍可浏览和收藏。</Note>;
  if (available === undefined || status === 'idle' || status === 'loading') return <Note>正在读取效果组件库…</Note>;
  if (status === 'failed') {
    return <ReadError error={notice?.message ?? '读取效果组件库失败。'} onRetry={() => void components.load()} />;
  }
  return busy ? <Note>效果组件库正在处理其他操作，请稍候。</Note> : null;
}
