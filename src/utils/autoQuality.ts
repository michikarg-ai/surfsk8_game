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
/** Phones begin a little below the top: climbing is not noticed, stuttering is. */
const PHONE_START = 2;

const STORE_KEY = 'surfsk8.perf.v1';
const WINDOW = 45;
const SETTLE_FRAMES = 12;
/** A longer gap is a hitch, a load or a hidden tab, not the speed of the device. */
const HITCH_MS = 120;
const BUDGET_MS = 1000 / 60;
const SLOW_MS = BUDGET_MS * 1.35;
const BAD_MEAN_MS = 18.2;
const VERY_BAD_MEAN_MS = 25;
const UP_AFTER_MS = 8000;
const PROBATION_MS = 10000;
const REMEMBER_AFTER_MS = 12000;
const MAX_FAILED_UPS = 3;

type Store = Partial<Pick<Storage, 'getItem' | 'setItem'>>;

/**
 * Keeps the game at 60 frames per second by choosing a rung of a ladder. Pure logic (no DOM, no three.js).
 *
 * Down after two bad windows of 45 frames, up after eight good seconds. A step up that has to be taken back within
 * ten seconds doubles the next wait, and after three of them the governor stays where it is, so it cannot oscillate.
 * If giving up resolution gains nothing (battery saver caps at 30, slow processor), the picture is given back.
 */
export class AutoQualityGovernor {
  public fps = 60;

  private ladder: Rung[];
  private index = 0;
  private preset: GraphicsPreset = 'auto';
  private park = '';

  private frames = 0;
  private sum = 0;
  private slow = 0;
  private settle = SETTLE_FRAMES;
  private badWindows = 0;
  private goodMs = 0;
  private sinceChange = 0;
  private sinceUp = Infinity;
  private upWait = UP_AFTER_MS;
  private failedUps = 0;
  private remembered = false;
  /** Where the present descent began and how fast it was there. */
  private descent: { index: number; mean: number } | null = null;
  private givenUp = false;

  private readonly isPhone: boolean;
  private readonly maxRatio: () => number;
  private readonly store: Store;

  constructor(isPhone: boolean, maxRatio: () => number, store: Store = {}) {
    this.isPhone = isPhone;
    this.maxRatio = maxRatio;
    this.store = store;
    this.ladder = this.buildLadder();
    this.index = this.startIndex();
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
    this.index = this.startIndex();
    this.failedUps = 0;
    this.upWait = UP_AFTER_MS;
    this.sinceUp = Infinity;
    this.descent = null;
    this.givenUp = false;
    this.changed();
  }

  /** Discard the frame history (tab return, resize, garage); no judging until it refills. */
  public reset(): void {
    this.frames = this.sum = this.slow = 0;
    this.badWindows = 0;
    this.goodMs = 0;
    this.settle = SETTLE_FRAMES;
  }

  /** Record the time between two drawn frames. Returns true if `current` has changed. */
  public update(ms: number): boolean {
    if (!(ms > 0) || ms > HITCH_MS) {
      this.settle = Math.max(this.settle, 3);
      return false;
    }
    this.sinceChange += ms;
    this.sinceUp += ms;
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
    const spent = this.sum;
    this.frames = this.sum = this.slow = 0;
    this.fps = Math.round(1000 / mean);

    const bad = slowShare > 0.2 || mean > BAD_MEAN_MS;
    const good = slowShare < 0.04 && mean < 17.6;
    this.badWindows = bad ? this.badWindows + 1 : 0;
    this.goodMs = good ? this.goodMs + spent : bad ? 0 : Math.max(0, this.goodMs - spent);

    if (good) this.descent = null;
    if (this.badWindows >= 2) return this.stepDown(mean);
    if (this.goodMs >= this.upWait && this.index > 0 && this.failedUps < MAX_FAILED_UPS) {
      this.index--;
      this.sinceUp = 0;
      this.changed();
      return true;
    }
    if (!this.remembered && !bad && this.sinceChange > REMEMBER_AFTER_MS) this.remember();
    return false;
  }

  private stepDown(mean: number): boolean {
    if (this.givenUp) return false;
    if (this.sinceUp <= PROBATION_MS) {
      this.failedUps++;
      this.upWait *= 2;
    }
    this.sinceUp = Infinity;
    this.descent ??= { index: this.index, mean };
    if (this.index === this.ladder.length - 1) {
      // At the bottom and no faster than at the top of this descent: resolution is not the problem
      this.givenUp = true;
      if (mean < this.descent.mean * 0.9 || this.descent.index === this.index) return false;
      this.index = this.descent.index;
      this.changed();
      return true;
    }
    const steps = mean > VERY_BAD_MEAN_MS && this.ladder[this.index + 2]?.quality === this.current.quality ? 2 : 1;
    this.index += steps;
    this.changed();
    return true;
  }

  private changed(): void {
    this.sinceChange = 0;
    this.remembered = false;
    this.reset();
  }

  /** Rungs above the display's own resolution would all look the same. */
  private buildLadder(): Rung[] {
    const all = (this.isPhone ? PHONE : DESKTOP)[this.preset];
    const max = this.maxRatio();
    return all
      .map((r) => ({ ...r, ratio: Math.min(r.ratio, max) }))
      .filter((r, i, list) => i === 0 || r.ratio !== list[i - 1].ratio || r.quality !== list[i - 1].quality);
  }

  private startIndex(): number {
    const saved = this.readStore()[`${this.park}/${this.preset}`];
    if (typeof saved === 'number' && this.ladder[saved]) return saved;
    return this.isPhone && (this.preset === 'auto' || this.preset === 'high')
      ? Math.min(PHONE_START, this.ladder.length - 1)
      : 0;
  }

  private remember(): void {
    this.remembered = true;
    if (!this.park) return;
    try {
      this.store.setItem?.(STORE_KEY, JSON.stringify({ ...this.readStore(), [`${this.park}/${this.preset}`]: this.index }));
    } catch {
      // Private mode or full storage: it just learns again next time
    }
  }

  private readStore(): Record<string, number> {
    try {
      return JSON.parse(this.store.getItem?.(STORE_KEY) ?? '{}') ?? {};
    } catch {
      return {};
    }
  }
}
