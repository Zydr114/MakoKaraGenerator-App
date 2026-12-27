// 仅供连接真实 Vite + Server 的 Web 冒烟测试创建短样本。浏览器没有桌面文件桥，
// 通过编辑器正在使用的 MakoClient 上传并建工程，再用首页的“接回”进入同一会话。
import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { shell, ui } from './ui-query.mjs';

async function sample(path) {
  return { fileName: basename(path), data: await readFile(path, 'base64') };
}

export async function createWebProject(page, { audio, lyrics, name }) {
  await page.waitFor(`${shell.connected} && !!document.querySelector('.home')`, 'Web 工程首页');
  if (await page.eval(`!!window.makoDesktopFiles || !!document.querySelector('.project-name, [role=dialog], [role=alertdialog]')`)) {
    throw new Error('创建 Web 测试样本前请打开独立 Vite 首页并关闭工程与弹窗。');
  }
  const files = await Promise.all([sample(audio), sample(lyrics)]);
  const id = await page.eval(`(async () => {
    // 用实际加载的 URL 保留 Vite 版本参数，避免重复初始化 client。
    const source = performance.getEntriesByType('resource').findLast(({ name }) => {
      const url = new URL(name);
      return url.origin === location.origin && url.pathname === '/src/editor/connection.ts';
    });
    if (!source) throw new Error('未找到 Vite 加载的编辑器连接模块。');
    const { client } = await import(source.name);
    const upload = async ({ fileName, data }) => {
      const bytes = Uint8Array.from(atob(data), c => c.charCodeAt(0));
      return (await client.assets.upload(new Blob([bytes]), { fileName })).assetId;
    };
    const [audioAssetId, lyricsAssetId] = await Promise.all(${JSON.stringify(files)}.map(upload));
    return (await client.projects.create({ name: ${JSON.stringify(name)}, audioAssetId, lyricsAssetId })).projectSessionId;
  })()`);
  await page.send('Page.reload');
  const scope = `.home .session-row[data-session-id=${JSON.stringify(id)}]`;
  await page.waitFor(`${shell.connected} && document.querySelector(${JSON.stringify(scope + ' .session-name')})?.textContent === ${JSON.stringify(name)}`, '首页列出测试工程');
  await ui.click(page, 'button', '接回', { scope });
  await page.waitFor(`${shell.projectOpen} && document.querySelector('.app-bar .project-name')?.textContent === ${JSON.stringify(name)}`, '接回 Web 测试工程');
  return id;
}
