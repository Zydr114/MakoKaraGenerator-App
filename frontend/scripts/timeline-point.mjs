import { ui } from './ui-query.mjs';

// 编排、外观和注音冒烟共用 12 秒全曲视图，当前轨为主歌词。
// 片段和前奏是独立参考轨，等刷新后的对象可操作再按该轨自己的画布取点。
const canvases = {
  ruler: '.timeline-stage-base',
  lines: '.timeline-stage-base',
  clips: '.timeline-branch-row[data-track-id^="clip:"] .timeline-branch-canvas',
  leadIns: '.timeline-branch-row[data-track-id^="prelude:"] .timeline-branch-canvas',
};

export async function timelinePoint(page, seconds, lane = 'ruler') {
  if (!Object.hasOwn(canvases, lane)) throw new Error(`未知时间轴轨道 ${lane}`);
  return page.waitFor(`(() => {
    if (document.querySelector('.timeline-span')?.textContent !== '12s'
        || !document.querySelector('.timeline-current[data-track-id^="branch:"]')) return null;
    const canvas = document.querySelector(${JSON.stringify(canvases[lane])});
    if (!canvas) return null;
    const row = canvas.closest('.timeline-branch-row');
    if (row) {
      if (!row.querySelector('.timeline-reference-key')) return null;
      canvas.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
    const rect = canvas.getBoundingClientRect();
    const x = rect.x + rect.width * (${seconds} / 12);
    // 两种密度下标尺取 10px、第一行歌词取 34px，参考轨取所在行中点。
    const y = rect.y + (row ? rect.height / 2 : ${lane === 'lines' ? 34 : 10});
    return document.elementFromPoint(x, y) === canvas ? { x, y } : null;
  })()`, `全曲视图中 ${lane} 轨的 ${seconds} 秒位置可点击`, 10_000);
}

export async function clickTimeline(page, seconds, lane = 'ruler', modifiers = 0) {
  if (await ui.exists(page, 'button', '关闭提示')) await ui.click(page, 'button', '关闭提示', { timeout: 3_000 }).catch(() => undefined);
  await page.waitFor(`!document.querySelector('.toast-region .toast')`, '提示条消失', 10_000);
  const point = await timelinePoint(page, seconds, lane);
  for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
    await page.send('Input.dispatchMouseEvent', {
      type, ...point, button: type === 'mouseMoved' ? 'none' : 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1, modifiers,
    });
  }
}
