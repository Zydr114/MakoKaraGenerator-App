import { useEffect, useState } from 'react';
import { formatBytes } from '../../client';
import type { ComponentLibraryStore } from '../library/component-library-store';
import { errorText } from '../session/editor-session';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import { toast } from '../ui/feedback';
import { useObservable } from '../ui/hooks';
import { ProgressBar, Tag } from '../ui/indicators';
import { Note, ReadError, Row } from '../workspace/panel';
import { MarketInstallNotice } from './MarketInstallNotice';
import { marketPackageIncompatibility } from './market-compatibility';
import { installMarketPackage, loadDeepLinkPackage, type MarketInstallResult } from './market-installer';
import { isOfficialCatalogUrl } from './market-sources';
import type { MarketDeepLinkInstallRequest, MarketPackageSummary } from './market-types';
import '../theme/market.css';

type CatalogRead = { status: 'loading' } | { status: 'failed'; error: string } | { status: 'ready'; pkg: MarketPackageSummary };

export function DeepLinkInstallDialog(props: {
  request: MarketDeepLinkInstallRequest | null;
  components: ComponentLibraryStore;
  componentsAvailable: boolean | undefined;
  marketInstalling: boolean;
  onClose: () => void;
  onInstalled: (result: MarketInstallResult) => void;
}) {
  const { request, components, componentsAvailable, marketInstalling, onClose, onInstalled } = props;
  const componentState = useObservable(components.state$);
  const [read, setRead] = useState<CatalogRead>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [installing, setInstalling] = useState(false);
  const [installError, setInstallError] = useState<string>();

  useEffect(() => {
    if (!request) return;
    const controller = new AbortController();
    setRead({ status: 'loading' });
    loadDeepLinkPackage(request, { signal: controller.signal }).then(
      (pkg) => {
        if (!controller.signal.aborted) setRead({ status: 'ready', pkg });
      },
      (error: unknown) => {
        if (!controller.signal.aborted) setRead({ status: 'failed', error: `读取市场效果包失败：${errorText(error)}` });
      },
    );
    return () => controller.abort();
  }, [request, attempt]);

  if (!request) return null;
  const official = isOfficialCatalogUrl(request.catalogUrl);
  const pkg = read.status === 'ready' ? read.pkg : undefined;
  const alreadyInstalled = pkg && componentState.configurations?.some(({ packageId }) => packageId === pkg.packageId);
  const incompatibility = pkg && marketPackageIncompatibility(pkg);
  const busy = componentState.busy || marketInstalling;
  const canInstall = !!pkg && !incompatibility && componentsAvailable && componentState.status === 'ready' && !busy;
  const close = () => {
    if (!installing) onClose();
  };
  const install = async () => {
    if (!pkg || !canInstall || installing) return;
    setInstalling(true);
    setInstallError(undefined);
    try {
      const result = await installMarketPackage(pkg, components);
      if (result.createdCount === 0) {
        setInstallError(components.state.notice?.message ?? '没有导入效果组件，请重试。');
        return;
      }
      toast(`已从“${pkg.name}”导入 ${result.createdCount} 个效果组件`);
      onClose();
      onInstalled(result);
    } catch (error) {
      setInstallError(`安装失败：${errorText(error)}`);
    } finally {
      setInstalling(false);
    }
  };

  return (
    <Dialog open title="安装市场效果包" onClose={close} dismissable={!installing} className="market-install-dialog"
      actions={
        <>
          <Button variant="text" isDisabled={installing} onPress={close}>关闭</Button>
          <Button variant="filled" icon="download" isPending={installing}
            isDisabled={!installing && !canInstall} onPress={() => void install()}>
            {installError ? '重试安装' : '确认安装'}
          </Button>
        </>
      }
    >
      {official ? (
        <div className="market-tags"><Tag tone="accent">官方市场</Tag></div>
      ) : (
        <Note className="market-source-warning">来自第三方市场源：<strong>{new URL(request.catalogUrl).hostname}</strong>，请确认信任此来源后再安装。</Note>
      )}
      {read.status === 'loading' && <ProgressBar label="正在读取市场效果包" showLabel />}
      {read.status === 'failed' && <ReadError error={read.error} onRetry={() => setAttempt((value) => value + 1)} />}
      {pkg && (
        <>
          <div className="market-install-summary">
            <h3>{pkg.name}</h3>
            <p className="market-description">{pkg.summary}</p>
          </div>
          <dl className="market-facts">
            <Row label="版本" value={pkg.version} />
            <Row label="作者" value={pkg.author.name} />
            <Row label="归档大小" value={formatBytes(pkg.archive.sizeBytes)} />
            <div><dt>packageId</dt><dd><code>{pkg.packageId}</code></dd></div>
            <div><dt>SHA-256</dt><dd><code title={pkg.archive.sha256}>{pkg.archive.sha256.slice(0, 16)}…</code></dd></div>
          </dl>
          {alreadyInstalled && <Note>效果组件库中已有同包组件，继续安装会导入新组件。</Note>}
          {!installing && <MarketInstallNotice components={components} available={componentsAvailable}
            incompatibility={incompatibility} busy={busy} />}
        </>
      )}
      {installError && <Note error>{installError}</Note>}
    </Dialog>
  );
}
