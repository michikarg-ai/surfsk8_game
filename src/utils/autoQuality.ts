import type { EffectiveQuality } from '../main';

const HISTORY_SIZE = 60;
const CHANGE_COOLDOWN_SEC = 3.5;
const STEP_UP_FPS = 57;
const STEP_UP_WAIT_SEC = 10;
const STEP_UP_PROBATION_SEC = 15;
const MAX_FAILED_STEP_UPS = 3;

/**
 * Frame-rate watchdog for the 'auto' graphics preset. Pure logic (no DOM / three.js).
 * Steps down when hardware struggles and back up after sustained headroom. A step-down
 * shortly after a step-up counts as a failed attempt: the next wait doubles, and after
 * three failures it stays down for the rest of the session.
 */
export class AutoQualityGovernor {
  public fps = 60;

  private frameTimes: number[] = [];
  private sinceChange = 0;
  private sinceStepUp = Infinity;
  private goodFor = 0;
  private stepUpWait = STEP_UP_WAIT_SEC;
  private failedStepUps = 0;

  /** Discard the frame history (tab return, quality change); no judging until it refills. */
  public reset(): void {
    this.frameTimes = [];
    this.goodFor = 0;
  }

  /** A manual preset choice ends any running step-up probation. */
  public clearProbation(): void {
    this.sinceStepUp = Infinity;
  }

  /** Record one frame. Returns the new quality level if it should change, else null. */
  public update(dt: number, quality: EffectiveQuality, isAuto: boolean): EffectiveQuality | null {
    this.frameTimes.push(dt);
    if (this.frameTimes.length > HISTORY_SIZE) {
      this.frameTimes.shift();
    }
    const avgDt = this.frameTimes.reduce((acc, v) => acc + v, 0) / this.frameTimes.length;
    this.fps = Math.round(1.0 / Math.max(0.001, avgDt));

    if (!isAuto) return null;
    this.sinceChange += dt;
    this.sinceStepUp += dt;
    if (this.frameTimes.length < HISTORY_SIZE) return null;
    this.goodFor = this.fps >= STEP_UP_FPS ? this.goodFor + dt : 0;
    if (this.sinceChange <= CHANGE_COOLDOWN_SEC) return null;

    if (quality === 'high' && this.fps < 46) return this.stepDown('medium');
    if (quality === 'medium' && this.fps < 40) return this.stepDown('low');

    if (
      quality !== 'high' &&
      this.failedStepUps < MAX_FAILED_STEP_UPS &&
      this.goodFor >= this.stepUpWait
    ) {
      this.sinceStepUp = 0;
      return this.change(quality === 'low' ? 'medium' : 'high');
    }
    return null;
  }

  private stepDown(to: EffectiveQuality): EffectiveQuality {
    if (this.sinceStepUp <= STEP_UP_PROBATION_SEC) {
      this.failedStepUps++;
      this.stepUpWait *= 2;
    }
    this.sinceStepUp = Infinity;
    return this.change(to);
  }

  private change(to: EffectiveQuality): EffectiveQuality {
    this.sinceChange = 0;
    this.reset();
    return to;
  }
}
