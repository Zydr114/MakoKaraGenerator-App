import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { ObservableValue } from '../../client';

export function useObservable<T>(source: ObservableValue<T>): T {
  return useSyncExternalStore(source.subscribe, source.get);
}

/** 只订阅状态里的一个值；select 要返回原始值或稳定引用，否则每次通知都会重新渲染。 */
export function useObservableSelector<T, S>(source: Pick<ObservableValue<T>, 'subscribe' | 'get'>, select: (value: T) => S): S {
  return useSyncExternalStore(source.subscribe, () => select(source.get()));
}

function shallowEqualRecord(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (let i = 0; i < keysA.length; i++) {
    const key = keysA[i]!;
    if (!Object.is(a[key], b[key])) return false;
  }
  return true;
}

/** 订阅状态对象的浅层切片：仅当选中字段引用/值变化时才返回新快照并触发重渲染。 */
export function useObservableShallow<T, S extends Record<string, unknown>>(
  source: Pick<ObservableValue<T>, 'subscribe' | 'get'>,
  select: (value: T) => S,
): S {
  const cacheRef = useRef<{ sourceValue: T; selected: S } | null>(null);
  return useSyncExternalStore(source.subscribe, () => {
    const current = source.get();
    const cached = cacheRef.current;
    if (cached && Object.is(cached.sourceValue, current)) {
      return cached.selected;
    }
    const next = select(current);
    if (cached && shallowEqualRecord(cached.selected, next)) {
      cached.sourceValue = current;
      return cached.selected;
    }
    cacheRef.current = { sourceValue: current, selected: next };
    return next;
  });
}

/** 为一段字节建 object URL，字节换了或组件卸载时释放。 */
export function useObjectUrl(blob: Blob | undefined): string | undefined {
  const [source, setSource] = useState<{ blob: Blob; url: string }>();
  useEffect(() => {
    if (!blob) {
      setSource(undefined);
      return;
    }
    const next = URL.createObjectURL(blob);
    setSource({ blob, url: next });
    return () => URL.revokeObjectURL(next);
  }, [blob]);
  // 新 Blob 与旧 URL 不能配对。试调、切换候选时连一帧也不显示过期画面。
  return source && source.blob === blob ? source.url : undefined;
}
