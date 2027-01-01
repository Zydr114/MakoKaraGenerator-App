import { rememberColor } from '../model/color-palette';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { RadioButton, RadioField, RadioGroup, ToggleButton, ToggleButtonGroup } from 'react-aria-components';
import { timingKeyLabels } from '../lyrics/timing-keymap';
import { loadTimingPreferences, type TimingActionId } from '../phonetics/timing-preferences';
import { marketSourcesStore } from '../market/market-sources';
import { AgentSettings } from '../collaboration/AgentSettings';
import type { McpGrantStore } from '../collaboration/mcp-grants';
import { errorText, type EditorSession } from '../session/editor-session';
import { normalizeSeed, type ColorRole } from '../theme/colors';
import { schemeSwatches, skinPreview } from '../theme/scheme';
import { SKIN_IDS, SKINS, isSkinId } from '../theme/skin';
import { logoIcon } from '../theme/logo/logo';
import { themeStore, type ThemeMode } from '../theme/theme-store';
import { Button, IconButton } from '../ui/Button';
import { Segmented, Switch } from '../ui/choices';
import { Sheet } from '../ui/Dialog';
import { toast } from '../ui/feedback';
import { ColorPickerPopover, CommitField, TextField } from '../ui/fields';
import { useObservable } from '../ui/hooks';
import { Icon } from '../ui/Icon';
import { ProgressBar, Tag } from '../ui/indicators';
import { Tabs } from '../ui/Tabs';
import { cls } from '../ui/cls';
import { Note } from '../workspace/panel';

const MODES = [
  { value: 'auto', label: '跟随系统', icon: 'brightness_auto' },
  { value: 'light', label: '浅色', icon: 'light_mode' },
  { value: 'dark', label: '深色', icon: 'dark_mode' },
] as const;

const STRENGTHS = [
  { value: 'soft', label: '柔和' },
  { value: 'vivid', label: '鲜明' },
] as const;

function currentShortcuts(legacyEnabled: boolean) {
  const prefs = loadTimingPreferences();
  const keys = (...actions: TimingActionId[]) => actions.flatMap(action =>
    timingKeyLabels(action, prefs.keymapOverrides).map(binding => binding.split('+')));
  return [
    { keys: [['Ctrl', 'Z']], action: '撤销', scope: '工程页作用于工程，样式库作用于当前草稿' },
    { keys: [['Ctrl', 'Shift', 'Z'], ['Ctrl', 'Y']], action: '重做', scope: '工程页作用于工程，样式库作用于当前草稿' },
    { keys: [['Ctrl', 'S']], action: '保存', scope: '工程页保存工程，样式库保存模板' },
    { keys: keys('togglePlay'), action: '播放／暂停', scope: '歌词' },
    { keys: keys('strikeBeat'), action: '按一下打一拍', scope: prefs.holdToClose
      ? `歌词打轴 · 长按超过 ${prefs.holdThresholdMs} ms 后松开可收尾` : '歌词打轴 · 已关闭长按收尾' },
    { keys: keys('closeBeat'), action: '收尾', scope: '歌词打轴' },
    { keys: keys('undoBeat'), action: '撤回一拍', scope: '歌词打轴' },
    { keys: keys('clearLineTiming'), action: '清除本行全部时间', scope: '歌词打轴' },
    { keys: keys('prevBeat', 'nextBeat'), action: '上一拍／下一拍', scope: '歌词打轴' },
    { keys: keys('prevLine', 'nextLine'), action: '上一行／下一行', scope: '歌词打轴、编辑' },
    { keys: keys('openRubyPopover'), action: '编辑注音', scope: '歌词打轴、编辑' },
    { keys: keys('speedDown', 'speedUp'), action: '减速／加速', scope: '歌词打轴、编辑 · 按住 Shift 每次调 5%' },
    { keys: keys('seekBack', 'seekForward'), action: '快退 2 秒／快进 3 秒', scope: '歌词打轴、编辑' },
    { keys: keys('prevToken', 'nextToken'), action: '上一个／下一个文本单元', scope: '歌词编辑' },
    { keys: keys('closeBeat'), action: '切换停顿标记', scope: '歌词编辑' },
    { keys: [['Alt', '←'], ['Alt', '→']], action: '所选文本单元按帧微调', scope: '歌词编辑' },
    { keys: [['Backspace'], ['Delete']], action: '清除选中时间', scope: '歌词编辑' },
    { keys: [['空格']], action: '播放／暂停', scope: legacyEnabled ? '画面、编排、外观' : '画面' },
    { keys: [['←'], ['→'], ['↑'], ['↓']], action: '选择文本单元或行', scope: legacyEnabled ? '画面、外观' : '画面' },
    { keys: [['Delete']], action: '删除已聚焦的结构树或画布节点', scope: '画面' },
    ...(legacyEnabled ? [
      { keys: [['Delete']], action: '删除所选对象', scope: '编排' },
      { keys: [['方向键'], ['Shift', '方向键']], action: '画布聚焦时，所选容器移动 1 px，加 Shift 移动 10 px', scope: '编排' },
    ] : []),
    { keys: [['Esc']], action: '撤回输入、取消拖动、关闭弹层', scope: '全局' },
  ];
}

export type AppSettingsTab = 'appearance' | 'market' | 'agent' | 'shortcuts';

/**
 * 应用设置（界面改版 §2.5）：右侧面板，另有“关于”。改动立即生效，记在本机，不需要工程。
 * 外观：界面风格、主题模式、主题色（色板、自定义）、色彩强度，以及各颜色用在哪里。
 */
export function AppSettings(props: {
  open: boolean;
  session?: EditorSession | null;
  mcp?: McpGrantStore | null;
  initialTab?: AppSettingsTab | undefined;
  legacyEnabled: boolean;
  onLegacyChange: (enabled: boolean) => void;
  onClose: () => void;
  onAbout: () => void;
}) {
  const { open, initialTab } = props;
  const [tab, setTab] = useState<AppSettingsTab>(initialTab ?? 'appearance');
  useEffect(() => {
    if (open && initialTab) setTab(initialTab);
  }, [open, initialTab]);
  return (
    <Sheet
      open={open}
      onClose={props.onClose}
      title="设置"
      className="app-settings"
      toolbar={
        <div className="stabs">
          <Tabs
            label="设置分类"
            variant="pill"
            value={tab}
            onChange={setTab}
            options={[
              { value: 'appearance', label: '外观', icon: 'palette' },
              { value: 'market', label: '市场', icon: 'deployed_code' },
              { value: 'agent', label: 'Agent 连接', icon: 'link' },
              { value: 'shortcuts', label: '快捷键', icon: 'keyboard' },
            ]}
          />
          <Button variant="ghost" icon="info" onPress={props.onAbout}>
            关于
          </Button>
        </div>
      }
    >
      {tab === 'appearance' ? <>
        <AppearanceSettings />
        <section className="sset">
          <h4>编辑工作区</h4>
          <Switch label="启用旧版界面" checked={props.legacyEnabled} onChange={props.onLegacyChange}
            description="在「画面」旁显示独立的「编排」和「外观」页。关闭后，正在使用的旧版页面会切换到「画面」。" />
        </section>
      </> : tab === 'market' ? <MarketSettings /> : tab === 'agent' ? (
        props.session && props.mcp
          ? <AgentSettings key={props.session.projectSessionId} store={props.mcp} session={props.session} />
          : <section className="sset">
              <h4>本机 Agent</h4>
              <p>{!props.session ? '请先打开工程，再为本机 Agent 创建授权。'
                : props.session.supports('mcp.grants') ? '正在等待后端重新连接。' : '当前后端不支持 MCP 授权。'}</p>
            </section>
      ) : <Shortcuts legacyEnabled={props.legacyEnabled} />}
    </Sheet>
  );
}

function MarketSettings() {
  const store = marketSourcesStore();
  const sources = useObservable(store.state$);
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [error, setError] = useState<string>();
  const bridge = window.makoDesktopMarket;
  return (
    <>
      <section className="sset">
        <h4>市场源</h4>
        <ul className="market-source-settings">
          {sources.map((source) => (
            <li key={source.id}>
              <div className="market-source-info">
                <div>
                  <b>{source.name}</b>
                  {source.official && <Tag tone="accent">官方</Tag>}
                </div>
                <span className="faint">{source.catalogUrl}</span>
              </div>
              {!source.official && <IconButton icon="delete" size="sm" label={`删除市场源 ${source.name}`} onPress={() => store.remove(source.id)} />}
            </li>
          ))}
        </ul>
        <form className="market-source-form" onSubmit={(event) => {
          event.preventDefault();
          try {
            store.add(url, name);
            setName('');
            setUrl('');
            setError(undefined);
          } catch (error) {
            setError(errorText(error));
          }
        }}>
          <TextField label="名称（可选）" size="sm" value={name} onChange={setName} />
          <TextField label="市场地址" size="sm" value={url} placeholder="https://…" onChange={(value) => { setUrl(value); setError(undefined); }} />
          {error && <Note error>{error}</Note>}
          <Button type="submit" size="sm" variant="tonal" icon="add" isDisabled={!url.trim()}>添加</Button>
        </form>
      </section>
      {bridge && <MarketProtocolSettings bridge={bridge} />}
    </>
  );
}

type MarketBridge = NonNullable<Window['makoDesktopMarket']>;
type ProtocolStatus = Awaited<ReturnType<MarketBridge['getProtocolStatus']>>;

function MarketProtocolSettings({ bridge }: { bridge: MarketBridge }) {
  const [status, setStatus] = useState<ProtocolStatus>();
  const [operation, setOperation] = useState<'detect' | 'register' | null>(null);
  const [error, setError] = useState<string>();
  const updateStatus = useCallback(async (operation: 'detect' | 'register') => {
    setOperation(operation);
    setError(undefined);
    try {
      const next = await (operation === 'register' ? bridge.registerProtocol() : bridge.getProtocolStatus());
      setStatus(next);
      if (operation === 'register') toast(next.registered ? '已注册 makokara:// 协议' : next.detail);
    } catch (error) {
      const message = operation === 'register' ? `注册协议失败：${errorText(error)}` : `检测协议失败：${errorText(error)}`;
      setError(message);
      if (operation === 'register') toast(message);
    } finally {
      setOperation(null);
    }
  }, [bridge]);

  useEffect(() => { void updateStatus('detect'); }, [updateStatus]);

  return (
    <section className="sset">
      <h4>浏览器唤起协议（makokara://）</h4>
      {status ? (
        <div className="market-protocol-status">
          <Tag tone={status.registered ? 'ok' : 'warn'}>{status.registered ? '已注册' : '未注册'}</Tag>
          <Note>{status.detail}</Note>
          {status.targetPath && <Note>目标路径 <code>{status.targetPath}</code></Note>}
        </div>
      ) : operation === 'detect' && <ProgressBar label="正在检测协议" showLabel />}
      {error && <Note error>{error}</Note>}
      <div className="market-protocol-actions">
        <Button variant="tonal" size="sm" icon="link" isDisabled={!status?.canRegister || operation === 'detect'} isPending={operation === 'register'}
          onPress={() => void updateStatus('register')}>
          {status?.registered ? '重新注册' : '注册协议'}
        </Button>
        <Button variant="ghost" size="sm" icon="refresh" isDisabled={operation === 'register'} isPending={operation === 'detect'}
          onPress={() => void updateStatus('detect')}>
          重新检测
        </Button>
      </div>
    </section>
  );
}

function AppearanceSettings() {
  const theme = themeStore();
  const state = useObservable(theme.state$);
  const { skin, seed, seeds, dark, vivid } = state;
  const [previewSeed, setPreviewSeed] = useState<string>();
  const previews = useMemo(() => SKIN_IDS.map(id => ({
    id,
    name: SKINS[id].name,
    style: skinPreview(id, seeds[id], dark, vivid),
  })), [seeds, dark, vivid]);
  const { palette, logoSeed } = SKINS[skin];
  const preset = palette.presets.some(([hex]) => hex === seed);
  const dots = useMemo(() => schemeSwatches({ skin, seed, dark, vivid }), [skin, seed, dark, vivid]);

  return (
    <>
      <section className="sset">
        <h4>界面风格</h4>
        <RadioGroup
          className="skin-picker"
          aria-label="界面风格"
          value={skin}
          onChange={(value) => { if (isSkinId(value)) theme.set({ skin: value }); }}
        >
          {previews.map(({ id, name, style }) => (
            <RadioField key={id} value={id} className="skin-option">
              <RadioButton className="skin-choice">
                <span aria-hidden className="skin-sample" data-preview={id} style={style}>
                  <span className="sample-pane" />
                  <span className="sample-body" />
                </span>
                {name}
                {id === skin && <Icon name="check" />}
              </RadioButton>
            </RadioField>
          ))}
        </RadioGroup>
      </section>
      <section className="sset">
        <h4>主题模式</h4>
        <Segmented label="主题模式" value={state.mode} options={MODES} onChange={(mode: ThemeMode) => theme.set({ mode })} />
      </section>
      <section className="sset">
        <h4>主题色</h4>
        <p>每种风格单独保存主题色。点选首个色块可恢复{palette.presets[0]?.[1]}。</p>
        <ToggleButtonGroup
          aria-label="主题色"
          selectionMode="single"
          selectedKeys={preset ? [seed] : []}
          onSelectionChange={(keys) => {
            const [key] = [...keys];
            if (typeof key === 'string') theme.set({ seed: key });
          }}
          className="swatches"
        >
          {palette.presets.map(([hex, name]) => (
            <ToggleButton key={hex} id={hex} aria-label={hex === palette.defaultSeed ? `${name}（默认）` : name} className={cls('sw', logoSeed && hex === palette.defaultSeed && 'logo')}>
              {logoSeed && hex === palette.defaultSeed && <img src={logoIcon} alt="" />}
              <span className="swatch-dot" style={dots.get(hex)} />
              {hex === seed && <Icon name="check" className="sw-tick" />}
            </ToggleButton>
          ))}
          <ColorPickerPopover
            label="自定义主题色"
            value={seed}
            outputFormat="hex"
            className={cls('sw', 'custom', !preset && 'on')}
            identity={skin}
            onChange={value => { setPreviewSeed(value?.toUpperCase()); theme.preview(value); }}
            onCommit={value => { theme.set({ seed: value }); rememberColor(value); }}
          >
            <span className="swatch-dot" style={dots.get(seed)} />
            <Icon name="colorize" />
            {!preset && <Icon name="check" className="sw-tick" />}
          </ColorPickerPopover>
        </ToggleButtonGroup>
        <CommitField
          key={skin}
          label="当前"
          labelPlacement="side"
          size="sm"
          className="seedline"
          previewText={previewSeed}
          value={seed}
          validate={(text) => (normalizeSeed(text) ? undefined : '格式是 #RRGGBB')}
          onCommit={(text) => theme.set({ seed: text })}
        />
      </section>
      <section className="sset">
        <h4>色彩强度</h4>
        <Segmented label="色彩强度" value={vivid ? 'vivid' : 'soft'} options={STRENGTHS} onChange={(value) => theme.set({ vivid: value === 'vivid' })} />
      </section>
      <section className="sset">
        <h4>颜色用在哪里</h4>
        <div className="roles">
          <Role role="primary" name="主色" use="主要操作、选中、焦点" />
          <Role role="secondary-container" name="辅助色" use="选中的行、当前页、开关按钮" />
          <Role role="tertiary" name="第三色" use="播放、播放头、逐字填充" />
          <Role role="stage" name="幕后底色" use="预览和时间轴所在的区域" />
        </div>
        <p>渲染画面的颜色由样式模板决定，不随界面主题变化。</p>
      </section>
    </>
  );
}

function Role(props: { role: ColorRole; name: string; use: string }) {
  return (
    <div>
      <i data-role={props.role} />
      <b>{props.name}</b>
      <span>{props.use}</span>
    </div>
  );
}

function Shortcuts({ legacyEnabled }: { legacyEnabled: boolean }) {
  const shortcuts = currentShortcuts(legacyEnabled);
  return (
    <section className="sset">
      <p>在歌词页的“打轴设置”中可自定义打拍、收尾、撤回和播放键。输入文字时，按键用于输入。</p>
      <table className="shortcuts">
        <tbody>
          {shortcuts.map((s) => (
            <tr key={s.scope + s.action}>
              <th scope="row">
                {s.keys.map((combo, i) => (
                  <span key={i} className="combo">
                    {i > 0 && <span className="or">/</span>}
                    {combo.map((k) => (
                      <kbd key={k}>{k}</kbd>
                    ))}
                  </span>
                ))}
              </th>
              <td>
                {s.action}
                <span className="faint">{s.scope}</span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
