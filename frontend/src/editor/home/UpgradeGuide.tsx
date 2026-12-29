import { useEffect, useState } from 'react';
import { openMarketExternalUrl } from '../market/market-client';
import { MARKET_SDK_MINOR } from '../market/market-compatibility';
import { Button, IconButton } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import { Icon } from '../ui/Icon';

type DesktopFiles = NonNullable<Window['makoDesktopFiles']>;
type DesktopDataDirectories = Awaited<ReturnType<NonNullable<DesktopFiles['dataDirectories']>>>;

const NOTICE_KEY = 'mako.upgrade.0.127.dismissed';
const PREVIOUS_RELEASE = 'https://github.com/Zydr114/MakoKaraGenerator-App/releases/tag/v0.126.0';

export function useUpgradeNotice() {
  const [dismissed, setDismissed] = useState(() => {
    try { return localStorage.getItem(NOTICE_KEY) === 'true'; } catch { return false; }
  });
  function dismiss() {
    setDismissed(true);
    try { localStorage.setItem(NOTICE_KEY, 'true'); } catch { /* 本页仍可关闭提示。 */ }
  }
  return { dismissed, dismiss };
}

export function UpgradeNotice({ onOpen, onDismiss }: { onOpen: () => void; onDismiss: () => void }) {
  return (
    <div className="home-banners">
      <div className="banner warn" role="status">
        <Icon name="info" />
        <span><strong>从旧版升级？</strong> 0.127.0 改用便携数据目录，旧工程和个人模板库无法直接沿用。</span>
        <Button size="sm" variant="tonal" onPress={onOpen}>查看旧数据位置</Button>
        <IconButton size="sm" icon="close" label="关闭升级提示" onPress={onDismiss} />
      </div>
    </div>
  );
}

export function UpgradeGuide({ onClose }: { onClose: () => void }) {
  const [locations, setLocations] = useState<DesktopDataDirectories | null>();
  const [message, setMessage] = useState('');
  useEffect(() => {
    let active = true;
    const request = window.makoDesktopFiles?.dataDirectories?.();
    if (!request) setLocations(null);
    else request.then(result => active && setLocations(result), () => active && setLocations(null));
    return () => { active = false; };
  }, []);

  async function reveal(displayPath: string) {
    setMessage('');
    try {
      if (await window.makoDesktopFiles?.revealInFolder({ displayPath })) return;
      setMessage('未找到这个目录。若已清理过，或旧版使用了其他位置，无需创建。');
    } catch {
      setMessage('无法定位目录，请复制上方路径，在文件管理器中查看。');
    }
  }

  return (
    <Dialog
      open
      onClose={onClose}
      title="0.127.0 升级说明"
      className="upgrade-guide"
      actions={
        <>
          <Button variant="ghost" icon="open_in_new" onPress={() => openMarketExternalUrl(PREVIOUS_RELEASE)}>下载 0.126.0</Button>
          <Button variant="filled" onPress={onClose}>知道了</Button>
        </>
      }
    >
      <section className="sset">
        <h4>桌面版数据位置</h4>
        <p>便携版默认在程序或 AppImage 旁创建 MakoKaraGenerator.Data，不会自动搬移或删除旧数据。</p>
        {locations === undefined && <p role="status">正在读取目录位置…</p>}
        {locations && (
          <>
            <dl className="dl">
              <div><dt>旧版位置（推算）</dt><dd>{locations.previous}</dd></div>
              <div><dt>当前使用</dt><dd>{locations.current}</dd></div>
            </dl>
            <div className="btnrow">
              <Button size="sm" icon="folder_open" onPress={() => void reveal(locations.previous)}>定位旧版目录</Button>
              <Button size="sm" icon="folder_open" onPress={() => void reveal(locations.current)}>定位当前目录</Button>
            </div>
            {message && <p role="status">{message}</p>}
          </>
        )}
        <details open={locations === null}>
          <summary>旧版默认路径与自定义位置</summary>
          <dl className="dl">
            <div><dt>Windows</dt><dd>%LOCALAPPDATA%\makokara-generator</dd></div>
            <div><dt>Linux</dt><dd>~/.local/share/makokara-generator</dd></div>
            <div><dt>Linux 自定义</dt><dd>若 XDG_DATA_HOME 是绝对路径，旧版使用 $XDG_DATA_HOME/makokara-generator。</dd></div>
            <div><dt>Windows 自定义</dt><dd>若设置了 MAKO_RUNTIME_HOME，新旧版均使用 %MAKO_RUNTIME_HOME%\makokara-generator，请保留该目录。</dd></div>
          </dl>
        </details>
      </section>
      <section className="sset">
        <h4>先用旧版保存工程</h4>
        <p>请用旧版恢复并保存未完成的工程。检查系统「文档」、旧目录下的 profile/projects/ 和自行选择的保存位置。把工程和素材备份到旧目录之外。</p>
        <p>新版只支持 Schema 43。Schema 42 及更早的工程请用对应旧版打开，包括 0.126.0 的 Schema 38 工程。要转移歌词和计时，可在旧版工程菜单导出「TTML（整个工程）」再导入新版。画面编排和特效需重新设置。</p>
      </section>
      <section className="sset">
        <h4>重新安装模板与效果</h4>
        <p>旧版的个人模板库和组件库无法直接沿用。请将旧目录下的 profile/state/libraries/ 和 profile/state/script-configurations-v2/ 另行备份，勿覆盖新库。新版只接受 SDK {MARKET_SDK_MINOR}.x 的 MKFX 包，可从效果市场重新安装。</p>
      </section>
      {locations?.overlap ? (
        <div className="banner warn"><Icon name="info" /><span>当前目录与旧版目录重叠。为保护正在使用的数据，请保留两个目录及其内容。</span></div>
      ) : locations && (
        <div className="banner warn"><Icon name="info" /><span>退出旧版，确认备份可用、无需回退且新版未使用旧目录后，建议直接手动删除旧版的 <strong>makokara-generator</strong> 文件夹。请保留父目录、当前数据目录和个人文件。</span></div>
      )}
    </Dialog>
  );
}
