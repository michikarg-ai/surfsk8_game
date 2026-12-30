import type { EffectiveQuality, GraphicsPreset } from '../main';

/** One setting the governor can choose: resolution first, the quality level only when that is used up. */
export interface Rung {
  quality: EffectiveQuality;
  /** Canvas pixels per CSS pixel, capped by the display. */
  ratio: number;
}

const rungs = (quality: EffectiveQuality, ...ratios: number[]): Rung[] => ratios.map((ratio) => ({ quality, ratio }));

/** Best first. */
const PHONE: Record<GraphicsPreset, Rung[]> = {
  auto: [...rungs('high', 1.5, 1.35, 1.2, 1.1, 1.0, 0.9, 0.8), ...rungs('medium', 0.8), ...rungs('low', 0.75)],
  high: rungs('high', 1.5, 1.35, 1.2, 1.1, 1.0),
  medium: rungs('medium', 1.0, 0.9, 0.8),
  low: rungs('low', 0.85, 0.75),
};
const DESKTOP: Record<GraphicsPreset, Rung[]> = {
  auto: [...rungs('high', 1.5, 1.25, 1.0, 0.9), ...rungs('medium', 1.0, 0.85), ...rungs('low', 0.85)],
  high: rungs('high', 1.5, 1.25, 1.0, 0.9),
  medium: rungs('medium', 1.0, 0.9),
  low: rungs('low', 0.85),
};
/** Phones begin a little below the top and climb between rides. */
const PHONE_START = 2;

const STORE_KEY = 'surfsk8.perf.v2';
const WINDOW = 45;
const SETTLE_FRAMES = 12;
/** A longer gap is a hitch, a load or a hidden tab, not the speed of the device. */
const HITCH_MS = 120;
const SLOW_MS = (1000 / 60) * 1.35;
const BAD_MEAN_MS = 18.2;
/** So slow that even a quality change, which costs a visible hitch, is worth it in the middle of a ride. */
const UNPLAYABLE_MEAN_MS = 40;
const TARGET_MEAN_MS = 14;
/** Bad windows in a row before anything changes; many more for a quality level. */
const PATIENCE = 4;
const PATIENCE_QUALITY = 10;
/** At most one change in this time, so one at the most on the way down the Farol road. */
const MIN_GAP_MS = 60000;
/** After a step down, this many good rides in a row are needed to try the better picture again. */
const RIDES_TO_CLIMB_AGAIN = 3;
const GOOD_RIDE_MS = 20000;
/** Bad again sooner than this after a step down: the step is what is being judged, not a new load. */
const JUDGE_WITHIN_MS = 9000;

interface Known {
  index: number;
  /** Best rung this device can hold here; a rung above it has been tried and was too slow. */
  ceiling: number;
}
type Store = Partial<Pick<Storage, 'getItem' | 'setItem'>>;

/**
 * Keeps the game at 60 frames per second by choosing a rung of a ladder. Pure logic (no DOM, no three.js).
 *
 * Every change makes the browser reallocate the picture, which is a visible hitch on a phone. So during a ride it only
 * ever goes down, straight to the resolution that should fit, and at most once a minute. What is still missing then,
 * and everything upwards, waits for `quietMoment` (start of a ride): one rung after a good ride. A rung that turned out too slow is never tried again, so a
 * device settles after a few rides and nothing changes any more.
 */
export class AutoQualityGovernor {
  public fps = 60;

  private ladder: Rung[];
  private index = 0;
  private ceiling = 0;
  private preset: GraphicsPreset = 'auto';
  private park = '';

  private frames = 0;
  private sum = 0;
  private slow = 0;
  private settle = SETTLE_FRAMES;
  private badWindows = 0;

  /** Good rides still needed before the next step up. */
  private ridesToClimb = 1;
  /** Still too slow after the last step down: goes on at the next quiet moment. */
  private stillSlow = 0;
  private goodMs = 0;
  private rideMs = 0;
  /** The present rung is a step up nobody knows to be safe yet. */
  private onTrial = false;
  /** Rung and frame time before the last step down in resolution, to see whether it helped. */
  private before: { index: number; mean: number } | null = null;
  private sinceStep = Infinity;
  /** Frame time at which fewer pixels did not help (30 Hz battery saver, slow processor): leave the picture alone. */
  private notThePixels = 0;
  private wantsLowerQuality = false;

  private readonly isPhone: boolean;
  private readonly maxRatio: () => number;
  private readonly store: Store;

  constructor(isPhone: boolean, maxRatio: () => number, store: Store = {}) {
    this.isPhone = isPhone;
    this.maxRatio = maxRatio;
    this.store = store;
    this.ladder = this.buildLadder();
    this.recall();
  }

  public get current(): Rung {
    return this.ladder[this.index];
  }

  /** New park or preset: starts from what worked there last time on this device. */
  public setContext(park: string, preset: GraphicsPreset): void {
    if (park === this.park && preset === this.preset) return;
    this.park = park;
    this.preset = preset;
    this.ladder = this.buildLadder();
    this.recall();
    this.notThePixels = 0;
    this.ridesToClimb = 1;
    this.startRide();
  }

  /** Start of a ride, where a hitch is not seen: the only place to go up. Returns true if `current` has changed. */
  public quietMoment(): boolean {
    const was = this.index;
    const wentWell = this.goodMs >= GOOD_RIDE_MS && this.goodMs > this.rideMs * 0.9;
    if (this.rideMs >= GOOD_RIDE_MS) this.ridesToClimb = wentWell ? this.ridesToClimb - 1 : Math.max(this.ridesToClimb, 1);
    if (this.wantsLowerQuality) {
      this.index = this.ceiling = this.nextQuality();
    } else if (this.notThePixels && this.before) {
      this.index = this.before.index;
    } else if (this.stillSlow) {
      this.index = this.fittingRung(this.stillSlow) ?? this.nextQuality();
      this.ridesToClimb = RIDES_TO_CLIMB_AGAIN;
    } else if (wentWell && this.ridesToClimb <= 0 && this.index > this.ceiling) {
      this.index--;
      this.ridesToClimb = 1;
    }
    this.startRide();
    this.onTrial = this.index < was;
    this.remember();
    return this.index !== was;
  }

  /** Discard the frame history (tab return, resize, garage); no judging until it refills. */
  public reset(): void {
    this.frames = this.sum = this.slow = 0;
    this.badWindows = 0;
    this.settle = SETTLE_FRAMES;
  }

  /** Record the time between two drawn frames. Returns true if `current` has changed. */
  public update(ms: number): boolean {
    if (!(ms > 0) || ms > HITCH_MS) {
      this.settle = Math.max(this.settle, 3);
      return false;
    }
    if (this.settle > 0) {
      this.settle--;
      return false;
    }
    this.frames++;
    this.sum += ms;
    if (ms > SLOW_MS) this.slow++;
    if (this.frames < WINDOW) return false;

    const mean = this.sum / this.frames;
    const slowShare = this.slow / this.frames;
    this.rideMs += this.sum;
    this.sinceStep += this.sum;
    this.frames = this.sum = this.slow = 0;
    this.fps = Math.round(1000 / mean);

    if (slowShare < 0.04 && mean < 17.6) this.goodMs += mean * WINDOW;
    const bad = slowShare > 0.2 || (mean > BAD_MEAN_MS && slowShare > 0.1);
    this.badWindows = bad ? this.badWindows + 1 : 0;
    if (this.badWindows < PATIENCE) return false;
    return this.stepDown(mean);
  }

  private stepDown(mean: number): boolean {
    if (mean < this.notThePixels * 1.12) return false;
    if (this.before && this.sinceStep < JUDGE_WITHIN_MS && mean > this.before.mean * 0.93) {
      this.notThePixels = mean;
      return false;
    }
    if (this.sinceStep < MIN_GAP_MS) {
      this.stillSlow = mean;
      return false;
    }
    let next = this.fittingRung(mean);
    if (next === null) {
      if (this.index === this.ladder.length - 1) return false;
      this.wantsLowerQuality = true;
      if (mean < UNPLAYABLE_MEAN_MS || this.badWindows < PATIENCE_QUALITY) return false;
      next = this.nextQuality();
    }
    this.before = this.wantsLowerQuality ? null : { index: this.index, mean };
    this.sinceStep = this.notThePixels = this.stillSlow = 0;
    this.index = next;
    this.ridesToClimb = RIDES_TO_CLIMB_AGAIN;
    if (this.wantsLowerQuality) this.ceiling = next;
    else if (this.onTrial) this.ceiling = Math.max(this.ceiling, next);
    this.wantsLowerQuality = this.onTrial = false;
    this.reset();
    this.remember();
    return true;
  }

  private startRide(): void {
    this.goodMs = this.rideMs = this.stillSlow = 0;
    this.sinceStep = Infinity;
    this.before = null;
    this.wantsLowerQuality = this.onTrial = false;
    this.reset();
  }

  /** The rung of the present quality level whose resolution should reach 60 fps; null if there is none below. */
  private fittingRung(mean: number): number | null {
    const { quality, ratio } = this.current;
    let next = this.index + 1;
    if (this.ladder[next]?.quality !== quality) return null;
    const fitting = ratio * Math.sqrt(TARGET_MEAN_MS / mean);
    while (this.ladder[next].ratio > fitting && this.ladder[next + 1]?.quality === quality) next++;
    return next;
  }

  private nextQuality(): number {
    const { quality } = this.current;
    const next = this.ladder.findIndex((r, i) => i > this.index && r.quality !== quality);
    return next < 0 ? this.index : next;
  }

  /** Rungs above the display's own resolution would all look the same. */
  private buildLadder(): Rung[] {
    const all = (this.isPhone ? PHONE : DESKTOP)[this.preset];
    const max = this.maxRatio();
    return all
      .map((r) => ({ ...r, ratio: Math.min(r.ratio, max) }))
      .filter((r, i, list) => i === 0 || r.ratio !== list[i - 1].ratio || r.quality !== list[i - 1].quality);
  }

  private recall(): void {
    const known = this.readStore()[`${this.park}/${this.preset}`];
    if (known && this.ladder[known.index]) {
      this.index = known.index;
      this.ceiling = Math.min(known.ceiling, known.index);
      return;
    }
    this.ceiling = 0;
    this.index =
      this.isPhone && (this.preset === 'auto' || this.preset === 'high') ? Math.min(PHONE_START, this.ladder.length - 1) : 0;
  }

  private remember(): void {
    if (!this.park) return;
    const known: Known = { index: this.index, ceiling: this.ceiling };
    try {
      this.store.setItem?.(STORE_KEY, JSON.stringify({ ...this.readStore(), [`${this.park}/${this.preset}`]: known }));
    } catch {
      // Private mode or full storage: it just learns again next time
    }
  }

  private readStore(): Record<string, Known> {
    try {
      return JSON.parse(this.store.getItem?.(STORE_KEY) ?? '{}') ?? {};
    } catch {
      return {};
    }
  }
}
