import { InputState, ManeuverEvent, PumpType, SurfskateController } from '../physics/SurfskateController';

export const FIRST_RUN_DRILL_DONE_KEY = 'surfsk8.firstRunDrillDone.v1';

export type DrillControlMode = 'arrows' | 'wasd';

export interface FirstRunDrillOptions {
  getControlMode?: () => DrillControlMode;
  isTouchDevice?: () => boolean;
  onPumpTick?: (count: number, target: number) => void;
  onStep1Complete?: () => void;
  onComplete?: () => void;
  onSkip?: () => void;
}

const STEP1_TARGET_PUMPS = 3;
const STEP1_MASTERED_DURATION_SEC = 1.05;
const CELEBRATE_DURATION_SEC = 2.2;
const FADE_OUT_MS = 260;

/**
 * Issue #112: Ultra-Compact 2-Step First-Run Pump & Compression Drill (Skippable).
 * - Non-blocking compact pill positioned top-center below the session bar.
 * - Step 1/2: PUMPING (0/3) with live pulsing ← → rhythm cue.
 * - Step 2/2: COMPRESSION (0/1) with live green downslope cue & mobile Compress glow.
 * - Persisted via localStorage key `surfsk8.firstRunDrillDone.v1`.
 */
export class FirstRunDrill {
  private rootEl: HTMLElement | null;
  private stepBadgeEl: HTMLElement | null;
  private dotsEl: HTMLElement | null;
  private counterEl: HTMLElement | null;
  private skipBtnEl: HTMLButtonElement | null;
  private textEl: HTMLElement | null;

  private active = false;
  private paused = false;
  private step: 1 | 2 = 1;
  private pumpProgress = 0;
  private step1Mastered = false;
  private step1TransitionTimer = 0;
  private celebrating = false;
  private celebrateTimer = 0;
  private downslopeCompressHold = 0;
  private isDownslopeHighlighted = false;
  private fadeTimeoutId: number | null = null;
  private lastRenderSignature = '';

  /** Optional QA hook to preview the live downslope cue deterministically. */
  public debugForceDownslope = false;

  constructor(private options: FirstRunDrillOptions = {}) {
    this.rootEl = document.getElementById('first-run-drill');
    this.stepBadgeEl = document.getElementById('drill-step-badge');
    this.dotsEl = document.getElementById('drill-dots');
    this.counterEl = document.getElementById('drill-counter');
    this.skipBtnEl = document.getElementById('first-run-drill-skip') as HTMLButtonElement | null;
    this.textEl = document.getElementById('drill-instruction');

    this.skipBtnEl?.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.skip();
    });
  }

  public isDone(): boolean {
    try {
      return localStorage.getItem(FIRST_RUN_DRILL_DONE_KEY) === '1';
    } catch {
      return false;
    }
  }

  public markDone(): void {
    try {
      localStorage.setItem(FIRST_RUN_DRILL_DONE_KEY, '1');
    } catch {
      // Ignore private-browsing / storage quota errors
    }
  }

  public shouldAutoStart(): boolean {
    return !this.isDone();
  }

  public isActive(): boolean {
    return this.active;
  }

  /** The session clock stays paused while the drill runs, but not during the closing cheer. */
  public isHoldingTimer(): boolean {
    return this.active && !this.celebrating;
  }

  public isVisible(): boolean {
    return this.active && !this.paused;
  }

  public getStep(): 1 | 2 {
    return this.step;
  }

  public getPumpProgress(): number {
    return this.pumpProgress;
  }

  private isTouchView(): boolean {
    if (this.options.isTouchDevice) {
      return this.options.isTouchDevice();
    }
    return (
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(pointer: coarse)').matches
    );
  }

  private clearFadeTimeout(): void {
    if (this.fadeTimeoutId !== null) {
      window.clearTimeout(this.fadeTimeoutId);
      this.fadeTimeoutId = null;
    }
  }

  private syncBodyClasses(): void {
    const highlightMobileCompress =
      this.active && !this.paused && this.step === 2 && !this.celebrating;
    document.body.classList.toggle('drill-step2-compress', highlightMobileCompress);
  }

  public start(_isReplay = false): void {
    if (!this.rootEl) return;
    this.clearFadeTimeout();
    this.active = true;
    this.paused = false;
    this.step = 1;
    this.pumpProgress = 0;
    this.step1Mastered = false;
    this.step1TransitionTimer = 0;
    this.celebrating = false;
    this.celebrateTimer = 0;
    this.downslopeCompressHold = 0;
    this.isDownslopeHighlighted = false;
    this.debugForceDownslope = false;
    this.lastRenderSignature = '';

    this.rootEl.classList.remove(
      'hidden',
      'is-fading-out',
      'is-paused',
      'is-step2',
      'is-mastered',
      'is-celebrating',
      'is-downslope'
    );
    this.render(true);
    this.syncBodyClasses();
  }

  public skip(): void {
    if (!this.active) return;
    this.markDone();
    this.fadeOutAndHide();
    this.options.onSkip?.();
  }

  /** Cleanly hide and reset when returning to Landing Page / Garage. */
  public hideForLanding(): void {
    this.clearFadeTimeout();
    this.active = false;
    this.paused = false;
    this.step1Mastered = false;
    this.celebrating = false;
    this.isDownslopeHighlighted = false;
    this.debugForceDownslope = false;
    this.downslopeCompressHold = 0;
    this.rootEl?.classList.add('hidden');
    this.rootEl?.classList.remove(
      'is-fading-out',
      'is-paused',
      'is-step2',
      'is-mastered',
      'is-celebrating',
      'is-downslope'
    );
    this.syncBodyClasses();
  }

  /** Temporarily hide while Chef Mateo, Coach Kai, 5-step tutorial, or Help modal is open. */
  public setPaused(paused: boolean): void {
    if (this.paused === paused) return;
    this.paused = paused;
    if (this.rootEl) {
      this.rootEl.classList.toggle('is-paused', paused);
    }
    this.syncBodyClasses();
  }

  public refresh(): void {
    if (!this.active) return;
    this.lastRenderSignature = '';
    this.render(true);
  }

  /** Hooked directly to SurfskateController pump events in main.ts. */
  public notifyPump(pumpType: PumpType): void {
    if (!this.active || this.paused || this.celebrating) return;

    if (this.step === 1 && !this.step1Mastered) {
      if (pumpType === 'none') return;
      this.pumpProgress = Math.min(STEP1_TARGET_PUMPS, this.pumpProgress + 1);
      this.options.onPumpTick?.(this.pumpProgress, STEP1_TARGET_PUMPS);

      if (this.pumpProgress >= STEP1_TARGET_PUMPS) {
        this.step1Mastered = true;
        this.step1TransitionTimer = STEP1_MASTERED_DURATION_SEC;
        this.options.onStep1Complete?.();
      }
      this.render(true);
      return;
    }

    if (this.step === 2 && pumpType === 'wall') {
      this.completeStep2();
    }
  }

  /** Hooked to SurfskateController maneuver events in main.ts. */
  public notifyManeuver(ev: ManeuverEvent): void {
    if (!this.active || this.paused || this.celebrating || this.step !== 2) return;
    if (/WALL PUMP|PERFECT PUMP/i.test(ev.name)) {
      this.completeStep2();
    }
  }

  /** Advances timers and live downslope cue each frame. */
  public update(dt: number, controller: SurfskateController, input: InputState): void {
    if (!this.active || this.paused || !this.rootEl) return;

    if (this.celebrating) {
      this.celebrateTimer -= dt;
      if (this.celebrateTimer <= 0) {
        this.fadeOutAndHide();
      }
      return;
    }

    if (this.step === 1 && this.step1Mastered) {
      this.step1TransitionTimer -= dt;
      if (this.step1TransitionTimer <= 0) {
        this.step = 2;
        this.step1Mastered = false;
        this.downslopeCompressHold = 0;
        this.isDownslopeHighlighted = false;
        this.rootEl.classList.remove('is-mastered');
        this.rootEl.classList.add('is-step2');
        this.render(true);
        this.syncBodyClasses();
      }
      return;
    }

    // Re-render only if touch/control mode changed
    this.render(false);

    if (this.step === 2) {
      const downslope = controller.isRollingDownslope || this.debugForceDownslope;
      if (downslope !== this.isDownslopeHighlighted) {
        this.isDownslopeHighlighted = downslope;
        this.rootEl.classList.toggle('is-downslope', downslope);
        const holdBadge = document.getElementById('drill-hold-badge');
        if (holdBadge) {
          holdBadge.classList.toggle('downslope-active', downslope);
        }
      }

      // Continuous downhill compression boost fallback (e.g. holding ↓ down a bowl wall or roller)
      if (
        controller.isRollingDownslope &&
        input.compressCrouch &&
        controller.compression > 0.42 &&
        controller.speed >= 1.2
      ) {
        this.downslopeCompressHold += dt;
        if (this.downslopeCompressHold >= 0.22) {
          this.completeStep2();
        }
      } else {
        this.downslopeCompressHold = Math.max(0, this.downslopeCompressHold - dt * 1.5);
      }
    }
  }

  private completeStep2(): void {
    if (this.celebrating) return;
    this.celebrating = true;
    this.celebrateTimer = CELEBRATE_DURATION_SEC;
    this.isDownslopeHighlighted = false;
    this.markDone();
    this.syncBodyClasses();
    if (this.rootEl) {
      this.rootEl.classList.remove('is-downslope', 'is-mastered');
      this.rootEl.classList.add('is-celebrating');
    }
    this.render(true);
    this.options.onComplete?.();
  }

  private fadeOutAndHide(): void {
    this.clearFadeTimeout();
    this.active = false;
    this.paused = false;
    this.step1Mastered = false;
    this.celebrating = false;
    this.isDownslopeHighlighted = false;
    this.debugForceDownslope = false;
    this.syncBodyClasses();

    if (!this.rootEl) return;
    this.rootEl.classList.add('is-fading-out');
    this.fadeTimeoutId = window.setTimeout(() => {
      this.fadeTimeoutId = null;
      this.rootEl?.classList.add('hidden');
      this.rootEl?.classList.remove(
        'is-fading-out',
        'is-paused',
        'is-step2',
        'is-mastered',
        'is-celebrating',
        'is-downslope'
      );
    }, FADE_OUT_MS);
  }

  private render(force: boolean): void {
    if (!this.rootEl || !this.stepBadgeEl || !this.dotsEl || !this.counterEl || !this.textEl) return;

    const isTouch = this.isTouchView();
    const mode: DrillControlMode = this.options.getControlMode?.() ?? 'arrows';
    const sig = `${this.step}|${this.pumpProgress}|${this.step1Mastered ? 1 : 0}|${this.celebrating ? 1 : 0}|${isTouch ? 1 : 0}|${mode}|${this.isDownslopeHighlighted ? 1 : 0}`;
    if (!force && sig === this.lastRenderSignature) return;
    this.lastRenderSignature = sig;

    if (this.celebrating) {
      this.stepBadgeEl.textContent = 'DRILL COMPLETE';
      this.dotsEl.innerHTML = '<span class="drill-dot done">✓</span><span class="drill-dot done">✓</span>';
      this.counterEl.textContent = '';
      this.textEl.innerHTML =
        '<span class="drill-celebrate-text">🏄 READY TO SHRED! <span class="drill-bonus-pill">+500 PTS</span></span>';
      if (this.skipBtnEl) this.skipBtnEl.style.display = 'none';
      return;
    }

    if (this.skipBtnEl) this.skipBtnEl.style.display = '';

    if (this.step === 1) {
      this.rootEl.classList.toggle('is-mastered', this.step1Mastered);
      this.stepBadgeEl.textContent = 'STEP 1/2 • PUMPING';
      this.counterEl.textContent = `(${this.pumpProgress}/${STEP1_TARGET_PUMPS})`;

      let dotsHtml = '';
      for (let i = 0; i < STEP1_TARGET_PUMPS; i++) {
        const done = i < this.pumpProgress;
        dotsHtml += `<span class="drill-dot${done ? ' done' : ''}">${done ? '✓' : '○'}</span>`;
      }
      this.dotsEl.innerHTML = dotsHtml;

      if (this.step1Mastered) {
        this.textEl.innerHTML = '<span class="drill-mastered-text">✓ PUMPING MASTERED!</span>';
      } else if (isTouch) {
        this.textEl.innerHTML =
          'Tap <span class="drill-pill-tag">PUSH</span> once, then steer ' +
          '<span class="drill-rhythm-cue"><kbd class="drill-kbd rhythm-left">◀</kbd><span class="rhythm-wave">⇄</span><kbd class="drill-kbd rhythm-right">▶</kbd></span> ' +
          'in rhythm to gain speed';
      } else {
        const pushKey = mode === 'arrows' ? '↑' : 'W';
        const leftKey = mode === 'arrows' ? '←' : 'A';
        const rightKey = mode === 'arrows' ? '→' : 'D';
        this.textEl.innerHTML =
          `Push off with <kbd class="drill-kbd">${pushKey}</kbd>, then alternate ` +
          `<span class="drill-rhythm-cue"><kbd class="drill-kbd rhythm-left">${leftKey}</kbd><span class="rhythm-wave">⇄</span><kbd class="drill-kbd rhythm-right">${rightKey}</kbd></span> ` +
          'in rhythm to gain speed';
      }
      return;
    }

    // Step 2 / 2: COMPRESSION
    this.stepBadgeEl.textContent = 'STEP 2/2 • COMPRESSION';
    this.counterEl.textContent = '(0/1)';
    this.dotsEl.innerHTML = '<span class="drill-dot">○</span>';
    const downCls = this.isDownslopeHighlighted ? ' downslope-active' : '';

    if (isTouch) {
      this.textEl.innerHTML =
        `Ride into a bowl or roller &amp; <span class="drill-hold-badge${downCls}" id="drill-hold-badge">HOLD COMPRESS</span> going downhill!`;
    } else {
      const compressKey = mode === 'arrows' ? '↓' : 'S';
      this.textEl.innerHTML =
        `Ride into a bowl or roller &amp; <span class="drill-hold-badge${downCls}" id="drill-hold-badge">HOLD ${compressKey}</span> going downhill for a speed boost!`;
    }
  }
}
