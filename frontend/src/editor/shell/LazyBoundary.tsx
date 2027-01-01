import { Component, lazy, Suspense, type ComponentProps, type ComponentType, type ReactNode } from 'react';
import { t } from '../i18n';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import { Note, ReadError } from '../workspace/panel';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export interface RetryableLazy<T extends ComponentType<any>> {
  Component: ComponentType<ComponentProps<T>>;
  /** React.lazy 会记住失败的加载，重试前换一个新的。 */
  reload: () => void;
}

/** 可重试的懒加载包装：沿用 DraftSourceTab 的模式，用外层稳定组件委托给可重置的 React.lazy 实例。 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function retryableLazy<T extends ComponentType<any>>(factory: () => Promise<{ default: T }>): RetryableLazy<T> {
  let Inner = lazy(factory);
  const Component: ComponentType<ComponentProps<T>> = (props) => <Inner {...props} />;
  return {
    Component,
    reload() {
      Inner = lazy(factory);
    },
  };
}

interface PageBoundaryProps {
  resetKey: string;
  label: string;
  onRetry: () => void;
  children: ReactNode;
}

/** 懒加载页面边界：加载中展示轻量占位，分包拉取或渲染失败时展示错误态并支持重试。 */
export class LazyPageBoundary extends Component<PageBoundaryProps, { error?: unknown }> {
  override state: { error?: unknown } = {};

  static getDerivedStateFromError(error: unknown) {
    return { error };
  }

  override componentDidCatch() {
    this.props.onRetry();
  }

  override componentDidUpdate(prevProps: PageBoundaryProps) {
    if (this.state.error !== undefined && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ error: undefined });
    }
  }

  override render() {
    if (this.state.error !== undefined) {
      const detail = this.state.error instanceof Error ? this.state.error.message : String(this.state.error);
      return (
        <div className="lazy-page-state">
          <ReadError
            error={t('shell.lazy.pageFailed', { label: this.props.label, detail })}
            onRetry={() => {
              this.props.onRetry();
              this.setState({ error: undefined });
            }}
          />
        </div>
      );
    }
    return (
      <Suspense fallback={<div className="lazy-page-state"><Note>{t('shell.lazy.loading', { label: this.props.label })}</Note></div>}>
        {this.props.children}
      </Suspense>
    );
  }
}

interface DialogBoundaryProps {
  label: string;
  onClose: () => void;
  onRetry: () => void;
  children: ReactNode;
}

/** 懒加载弹窗边界：加载中展示轻量占位，加载失败时给出可重试且可关闭的提示框。 */
export class LazyDialogBoundary extends Component<DialogBoundaryProps, { error?: unknown }> {
  override state: { error?: unknown } = {};

  static getDerivedStateFromError(error: unknown) {
    return { error };
  }

  override componentDidCatch() {
    this.props.onRetry();
  }

  override render() {
    if (this.state.error !== undefined) {
      const detail = this.state.error instanceof Error ? this.state.error.message : String(this.state.error);
      return (
        <Dialog
          open
          onClose={this.props.onClose}
          title={t('shell.lazy.dialogFailed', { label: this.props.label })}
          actions={
            <>
              <Button variant="text" onPress={this.props.onClose}>{t('shell.lazy.close')}</Button>
              <Button
                variant="tonal"
                onPress={() => {
                  this.props.onRetry();
                  this.setState({ error: undefined });
                }}
              >
                {t('shell.lazy.retry')}
              </Button>
            </>
          }
        >
          <Note error>{detail}</Note>
        </Dialog>
      );
    }
    return (
      <Suspense
        fallback={
          <Dialog open onClose={this.props.onClose} title={this.props.label}>
            <Note>{t('shell.lazy.loading', { label: this.props.label })}</Note>
          </Dialog>
        }
      >
        {this.props.children}
      </Suspense>
    );
  }
}
