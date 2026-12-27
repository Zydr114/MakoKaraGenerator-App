import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { SKIN_ID } from './src/editor/theme/active-skin.ts';
import { checkBootstrapRequest, makoBootstrapPlugin } from './scripts/vite-bootstrap-plugin.ts';

const requireFromConfig = createRequire(import.meta.url);
type ProxyHandler = (req: IncomingMessage, res: ServerResponse) => Promise<void>;
const dictProxy = requireFromConfig('../desktop/runtime/dict-proxy.cjs') as {
  handleDictProxyRequest: ProxyHandler;
};
const marketProxy = requireFromConfig('../desktop/runtime/market-proxy.cjs') as {
  handleMarketProxyRequest: ProxyHandler;
};

/** 开发服务器同源下载代理，与生产 web-server.cjs 使用同一套代理处理器。 */
function makoProxyPlugin(kind: 'dict' | 'market', allowedHosts: readonly string[], handle: ProxyHandler): Plugin {
  return {
    name: `mako-dev-${kind}-proxy`,
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use(`/__mako/${kind}-proxy`, (req, res) => {
        const header = (name: string) => {
          const v = req.headers[name];
          return Array.isArray(v) ? v[0] : v;
        };
        const rejected = checkBootstrapRequest(
          {
            method: kind === 'market' && req.method === 'HEAD' ? 'GET' : req.method,
            remoteAddress: req.socket.remoteAddress,
            host: header('host'),
            origin: header('origin'),
            secFetchSite: header('sec-fetch-site'),
          },
          allowedHosts,
        );
        if (rejected) {
          res.statusCode = rejected.status;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.end(JSON.stringify({ error: rejected.reason }));
          return;
        }
        void handle(req, res);
      });
    },
  };
}

/**
 * AGPL v3 合规门禁：禁止将 @patdx/kuromoji 自带的 IPADIC 词典资产（dict/*.dat.gz）
 * 打入 Web 构建产物或桌面安装包；运行时仅消费用户按需下载/导入的 BSD-3-Clause NAIST-jdic 词典。
 */
function excludeKuromojiIpadicPlugin(): Plugin {
  const FORBIDDEN_IMPORT = /@patdx\/kuromoji\/dict(\/|$)/i;
  const FORBIDDEN_OUTPUT = /(?:^|[/\\])(?:kuromoji[/\\]dict|ipadic|.*\.dat\.gz$)/i;
  let outDir = fileURLToPath(new URL('./dist', import.meta.url));

  function assertNoIpadicInDir(dir: string): void {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) {
        assertNoIpadicInDir(full);
      } else if (FORBIDDEN_OUTPUT.test(full)) {
        throw new Error(`构建产物违规包含 IPADIC/词典二进制资产：${full}`);
      }
    }
  }

  return {
    name: 'mako-exclude-kuromoji-ipadic',
    configResolved(config) {
      outDir = join(config.root, config.build.outDir);
    },
    resolveId(source) {
      if (FORBIDDEN_IMPORT.test(source)) {
        throw new Error(`禁止静态引用 @patdx/kuromoji/dict（IPADIC）：${source}`);
      }
      return null;
    },
    closeBundle() {
      assertNoIpadicInDir(outDir);
    },
  };
}

/**
 * SIL OFL-1.1 合规分发：构建时将 docs/third-party/fonts/ 中的版权声明与许可证原文
 * 同步输出至 dist/licenses/fonts/，确保 Web 构建产物、AppImage 与 Windows 便携包均随包附带许可文本。
 */
function bundleThirdPartyFontLicensesPlugin(): Plugin {
  const sourceDir = fileURLToPath(new URL('../docs/third-party/fonts', import.meta.url));
  const REQUIRED_FILES = [
    'README.md',
    'RobotoFlex-OFL.txt',
    'NotoSansSC-OFL.txt',
    'NotoSansJP-OFL.txt',
    'MapleMono-OFL.txt',
  ];
  let outDir = fileURLToPath(new URL('./dist', import.meta.url));

  return {
    name: 'mako-bundle-font-licenses',
    apply: 'build',
    configResolved(config) {
      outDir = join(config.root, config.build.outDir);
    },
    closeBundle() {
      const targetDir = join(outDir, 'licenses', 'fonts');
      mkdirSync(targetDir, { recursive: true });
      for (const file of REQUIRED_FILES) {
        const src = join(sourceDir, file);
        if (!existsSync(src)) {
          throw new Error(`缺少必需的内置字体许可证文件：${src}`);
        }
        copyFileSync(src, join(targetDir, file));
      }
    },
  };
}

// 开发服务器固定为 localhost:5173：dev-backend 会把这个 origin（及 127.0.0.1:5173）交给 Server 的 Origin 白名单。
// 页面直接跨源访问 Server，不使用 Vite proxy：开发期间就走真实的 CORS 预检与 Origin 校验，SSE 也不受代理缓冲影响。
// 开发用 bootstrap 插件只在 vite dev 中启用，见 docs/web-client-w0-design.md §4.2。
const appPort = Number(process.env.MAKO_APP_PORT ?? 5173);
const DEV_HOSTS = [`localhost:${appPort}`, `127.0.0.1:${appPort}`];

export default defineConfig({
  plugins: [
    react(),
    excludeKuromojiIpadicPlugin(),
    bundleThirdPartyFontLicensesPlugin(),
    {
      name: 'mako-bundle-stretch-license',
      apply: 'build',
      generateBundle() {
        this.emitFile({
          type: 'asset',
          fileName: 'licenses/audio/signalsmith-stretch-MIT.txt',
          source: readFileSync(new URL('../docs/third-party/audio/signalsmith-stretch-MIT.txt', import.meta.url)),
        });
      },
    },
    makoBootstrapPlugin({
      file: process.env.MAKO_APP_BOOTSTRAP_FILE ?? fileURLToPath(new URL('./.dev/backend.json', import.meta.url)),
      allowedHosts: DEV_HOSTS,
    }),
    makoProxyPlugin('dict', DEV_HOSTS, dictProxy.handleDictProxyRequest),
    makoProxyPlugin('market', DEV_HOSTS, marketProxy.handleMarketProxyRequest),
  ],
  // 各页面按原来的加载时机引入同一风格目录下的样式，缺失文件在构建时直接报错。
  resolve: {
    alias: { '@skin': fileURLToPath(new URL(`./src/editor/theme/skins/${SKIN_ID}`, import.meta.url)) },
  },
  optimizeDeps: {
    exclude: ['@patdx/kuromoji/dict'],
  },
  server: {
    host: 'localhost',
    port: appPort,
    strictPort: true,
  },
  // 两个页面：/ 是编辑器，/console.html 是 W0 协议控制台（调试工具）。
  build: {
    rolldownOptions: {
      input: {
        editor: fileURLToPath(new URL('./index.html', import.meta.url)),
        console: fileURLToPath(new URL('./console.html', import.meta.url)),
      },
    },
  },
  test: {
    environment: 'node',
    // material-color-utilities 0.4 的 ESM 里有不带扩展名的相对导入，Node 直接加载会失败，交给 Vite 处理。
    server: { deps: { inline: ['@material/material-color-utilities'] } },
  },
});
