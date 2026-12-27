import { isNewerRevision, type LyricBeatTarget, type ProjectCommandResponse, type Revision } from '../../protocol';
import type { Selection } from '../model/lyrics';
import { formatTime, toMicros } from '../model/time';
import type { EditorSession } from '../session/editor-session';
import { resolveBeatStep, sameBeatTarget } from './timing-keymap';

interface Open {
  target: LyricBeatTarget;
  start: number;
}
interface Entry extends Open {
  selection: Selection;
  prior: Open | undefined;
  closed: boolean;
}

export interface RecoveringState {
  target: LyricBeatTarget;
  readyAtUs: number;
  hasPrior: boolean;
  /** 从本次撤回实际跳到的位置重新回听。前导关闭时不提供。 */
  replayStartUs?: number;
}

type Playback = { state: { rate: number; playing?: boolean }; seek(us: number): void };

/** 光标同步推进；只有已确认的历史才进入 entries。队列内再次检查修订，防止别的写入插队。 */
export class BeatRecorder {
  private entries: Entry[] = [];
  private open?: Open | undefined;
  private head?: ProjectCommandResponse | undefined;
  private revision: Revision;
  private generation = 0;
  private pending = 0;
  private rewinding = 0;
  private replay?: number | undefined;
  private tail = Promise.resolve();
  private recovering = false;

  constructor(
    private session: EditorSession,
    private publish: (target: LyricBeatTarget | null) => void,
    private publishRecovering?: (state: RecoveringState | null) => void,
    private publishFinished?: (lineId: string | null) => void,
  ) {
    this.revision = session.latestRevision;
  }

  get undoableCount(): number {
    return this.entries.length;
  }

  get currentOpen(): Readonly<Open> | undefined {
    return this.open;
  }

  clear = () => {
    this.open = undefined;
    this.recovering = false;
    this.publish(null);
    this.publishRecovering?.(null);
  };

  reset = () => {
    this.generation++;
    this.entries.length = 0;
    this.head = undefined;
    this.replay = undefined;
    this.publishFinished?.(null);
    this.revision = this.session.latestRevision;
    this.clear();
  };

  observe = () => {
    if (!this.pending && this.session.latestRevision !== this.revision) this.reset();
  };

  private enqueue(work: (guard: (rev: Revision) => boolean) => Promise<void>) {
    const epoch = this.generation;
    const branch = this.session.state.branchId;
    const valid = () => epoch === this.generation && branch === this.session.state.branchId;
    this.pending++;
    this.tail = this.tail.then(async () => {
      if (valid()) await work(rev => valid() && rev === this.revision);
    }).catch(() => this.stop('操作未确认，请核对工程。')).finally(() => {
      this.pending--;
      this.observe();
    });
    return this.tail;
  }

  private async stop(message: string) {
    this.reset();
    await this.session.refresh();
    this.session.notify({ level: 'warning', message });
  }

  private accept(res: ProjectCommandResponse | undefined) {
    if (!res?.changed || res.previousRevision !== this.revision || !isNewerRevision(res.projectRevision, this.revision)
      || this.session.latestRevision !== res.projectRevision) return false;
    this.head = res;
    this.revision = res.projectRevision;
    return true;
  }

  tap(kind: 'strike' | 'close', timestamp: number): boolean {
    if (this.rewinding || !this.session.supportsCommand(kind === 'strike' ? 'lyrics.strikeBeat' : 'lyrics.closeBeat')) return false;
    this.observe();
    const { lines, selection, branchId } = this.session.state;
    const { current: beat, next: nextBeat } = resolveBeatStep(lines, selection);
    const prior = this.open;
    const target = kind === 'close' ? prior?.target ?? (beat?.startUs !== undefined ? beat.target : undefined) : beat?.target;
    if (!target || !beat) return false;
    if (prior && this.recovering && timestamp <= prior.start) {
      this.session.notify({ level: 'info', message: '仍在回听，请等上一拍开始后再打。' });
      return false;
    }
    const start = prior && timestamp <= prior.start ? prior.start + 1000 : timestamp;
    const playheadUs = toMicros(start);
    this.recovering = false;
    this.publishRecovering?.(null);
    this.open = kind === 'strike' ? { target, start } : undefined;
    this.publish(this.open?.target ?? null);
    if (kind === 'strike') this.session.select(nextBeat?.selection ?? beat.selection);
    const epoch = this.generation;
    void this.enqueue(async guard => {
      const res = await this.session.command(kind === 'close' ? { type: 'lyrics.closeBeat', target, playheadUs } : {
        type: 'lyrics.strikeBeat', branchId, playheadUs, openTarget: target,
        ...(prior && !sameBeatTarget(prior.target, target) && { closeTarget: prior.target }),
      }, { guard });
      if (epoch !== this.generation) return;
      if (res && !res.changed && res.projectRevision === this.revision && res.previousRevision === this.revision) return;
      if (!this.accept(res)) {
        if (kind === 'strike') this.session.select(beat.selection);
        return this.stop('打拍未确认，已停止后续连打，请核对当前时间。');
      }
      if (kind === 'strike') {
        if (prior && prior.target.lineId !== target.lineId) this.publishFinished?.(prior.target.lineId);
        this.entries.push({ target, start, selection: beat.selection, prior, closed: false });
        if (res?.timingResult?.closeGuardApplied) this.session.notify({ level: 'info', message: '上一句已自动截断，可在波形上微调。' });
      } else {
        this.publishFinished?.(target.lineId);
        const last = this.entries.at(-1);
        if (last && !last.closed && prior && sameBeatTarget(last.target, target)) last.closed = true;
        else this.entries.length = 0;
      }
    });
    return true;
  }

  /** 仅当当前未收尾拍仍是指定目标且播放头已前进时才收尾，供长按松手使用，避免误关下一拍或产生 1ms 零时长拍。 */
  closeOpen(target: LyricBeatTarget, timestamp: number): boolean {
    if (this.rewinding || !this.session.supportsCommand('lyrics.closeBeat')) return false;
    this.observe();
    if (!this.open || !sameBeatTarget(this.open.target, target) || timestamp <= this.open.start) return false;
    return this.tap('close', timestamp);
  }

  async undo(audio: Playback | null, lead: number) {
    this.rewinding++;
    const epoch = this.generation;
    await this.enqueue(async guard => {
      const entry = this.entries.at(-1);
      if (!entry) {
        this.session.notify({ level: 'info', message: '本次连打无可撤回拍；如需撤销更早操作请按 Ctrl+Z。' });
        return;
      }
      let partial = false;
      for (const name of entry.closed ? ['beat.close', 'beat.strike'] : ['beat.strike']) {
        const matches = (rev: Revision) => guard(rev) && this.head?.canUndo === true && this.head.undoName === name;
        const result = matches(this.session.latestRevision) ? await this.session.undo({ guard: matches }) : undefined;
        if (epoch !== this.generation) return;
        if (!this.accept(result)) return this.stop(partial ? '已撤回收尾，开拍撤回未确认。' : '无法确认整拍撤回，已停止。');
        partial = true;
      }
      this.entries.pop();
      this.publishFinished?.(null);
      this.open = entry.prior;
      this.recovering = true;
      this.publish(this.open?.target ?? null);
      this.replay = audio && lead > 0 ? Math.max(0, entry.start - Math.round(lead * 1000 * audio.state.rate)) : undefined;
      this.publishRecovering?.({
        target: entry.target,
        readyAtUs: entry.prior?.start ?? entry.start,
        hasPrior: !!entry.prior,
        ...(this.replay !== undefined && { replayStartUs: this.replay }),
      });
      this.session.select(entry.selection);
    });
    if (--this.rewinding === 0 && this.replay !== undefined) {
      if (audio && lead > 0) {
        const start = this.replay;
        audio.seek(start);
        if (audio.state.playing === false) {
          this.session.notify({ level: 'info', message: `已撤回一拍，回听起点 ${formatTime(start)}。` });
        }
      }
      this.replay = undefined;
    }
  }
}
