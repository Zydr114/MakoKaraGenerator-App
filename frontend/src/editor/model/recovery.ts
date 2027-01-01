// 从备份恢复（W5 设计 §2.3）：候选按保存时间倒序、按工程名搜索、本地时间的简短写法。纯函数，不依赖 React。

import type { RecoveryCandidate } from '../../protocol';
import { tModel, type Locale } from './locale';

/** 按保存时间倒序；query 非空时只留工程名包含它的（不分大小写）。 */
export function sortCandidates(candidates: readonly RecoveryCandidate[], query = ''): RecoveryCandidate[] {
  const q = query.trim().toLocaleLowerCase();
  return candidates
    .filter((c) => !q || c.projectName.toLocaleLowerCase().includes(q))
    .sort((a, b) => Date.parse(b.savedAtUtc) - Date.parse(a.savedAtUtc));
}

const pad = (n: number) => String(n).padStart(2, '0');

/** “今天 14:20”“昨天 09:05”“10月17日 18:26”，不是今年时加年份。时间按本地时区，文案随当前 UI locale 变化。 */
export function formatSavedAt(savedAtUtc: string, now: Date = new Date(), locale?: Locale): string {
  const at = new Date(savedAtUtc);
  if (Number.isNaN(at.getTime())) return savedAtUtc;
  const time = `${pad(at.getHours())}:${pad(at.getMinutes())}`;
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((day(now) - day(at)) / 86_400_000);
  if (days === 0) return tModel('model.recovery.today', { time }, locale);
  if (days === 1) return tModel('model.recovery.yesterday', { time }, locale);
  const month = at.getMonth() + 1;
  const dateOfMonth = at.getDate();
  if (at.getFullYear() === now.getFullYear()) {
    return tModel('model.recovery.monthDay', { month, day: dateOfMonth, time }, locale);
  }
  return tModel('model.recovery.yearMonthDay', { year: at.getFullYear(), month, day: dateOfMonth, time }, locale);
}

/** 仅按宿主生成的恢复标识区分，工程名可能恰好包含 [MCP R…]。 */
export function isAgentCheckpoint(candidate: RecoveryCandidate): boolean {
  return candidate.recoveryId.startsWith('recovery-mcp-');
}

export function candidateDescription(candidate: RecoveryCandidate, now?: Date, locale?: Locale): string {
  const saved = formatSavedAt(candidate.savedAtUtc, now, locale);
  if (isAgentCheckpoint(candidate)) return `${saved} · ${tModel('model.recovery.agentCheckpoint', undefined, locale)}`;
  const pathText = candidate.hasOriginalPath
    ? tModel('model.recovery.hasOriginalPath', undefined, locale)
    : tModel('model.recovery.noOriginalPath', undefined, locale);
  return `${saved} · ${pathText}`;
}
