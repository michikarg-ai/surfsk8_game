import * as THREE from 'three';
import { SurfskateController } from '../physics/SurfskateController';

/** A turn the other way counts once the board has come round by this much. */
const MIN_SWING = 0.1;
/** Longer than this in one direction is carving, not pumping. */
const MAX_HALF_CYCLE_SEC = 1.15;
/** Up to this swing the camera holds the line completely, at WIDE_SWING only partly. */
const FULL_SWING = 1.4;
const WIDE_SWING = 2.8;
const WIDE_STRENGTH = 0.45;

/**
 * Finds the direction of travel of a skater who pumps left and right: the middle between the last two turning points
 * of the board. Everything that is no regular left-right rhythm gives the board's own heading.
 */
export class PumpLine {
  /** Board heading without jumps at +-180 degrees. */
  private heading = 0;
  /** Furthest point of the present half cycle, and which way it goes. */
  private peak = 0;
  private dir = 0;
  private lastTurn = 0;
  /** Between the last two turning points. */
  private middle = 0;
  private swing = 0;
  private halfCycle = 0;
  private sinceTurn = 0;
  private turns = 0;
  /** 0 = follow the board, 1 = follow the line. */
  private hold = 0;

  public reset(heading: number): void {
    this.heading = this.peak = this.lastTurn = this.middle = heading;
    this.dir = this.turns = this.swing = this.hold = 0;
    this.halfCycle = this.sinceTurn = 0;
  }

  /** The heading the camera should follow. */
  public update(dt: number, ctrl: SurfskateController): number {
    const step = ctrl.heading - this.heading;
    this.heading += Math.atan2(Math.sin(step), Math.cos(step));
    this.sinceTurn += dt;

    if (ctrl.isBailing || ctrl.snapActive || ctrl.laybackActive || ctrl.bertSlideActive || ctrl.reverseActive) {
      this.reset(this.heading);
      return this.heading;
    }

    if (this.dir === 0) {
      if (Math.abs(this.heading - this.peak) > MIN_SWING) this.dir = Math.sign(this.heading - this.peak);
    } else if ((this.heading - this.peak) * this.dir > 0) {
      this.peak = this.heading;
    } else if ((this.peak - this.heading) * this.dir > MIN_SWING) {
      this.turnAround();
    }

    const inRhythm =
      this.turns >= 2 &&
      this.sinceTurn < Math.min(MAX_HALF_CYCLE_SEC, this.halfCycle * 1.4 + 0.12) &&
      Math.abs(this.heading - this.lastTurn) < this.swing * 1.35 + 0.1;
    if (!inRhythm && this.turns >= 2) this.turns = 0;
    const strength = THREE.MathUtils.mapLinear(
      THREE.MathUtils.clamp(this.swing, FULL_SWING, WIDE_SWING),
      FULL_SWING,
      WIDE_SWING,
      1,
      WIDE_STRENGTH
    );
    this.hold += ((inRhythm ? strength : 0) - this.hold) * Math.min(1, (inRhythm ? 6 : 9) * dt);
    return THREE.MathUtils.lerp(this.heading, this.middle, this.hold);
  }

  private turnAround(): void {
    const swing = Math.abs(this.peak - this.lastTurn);
    this.turns = this.sinceTurn < MAX_HALF_CYCLE_SEC ? this.turns + 1 : 1;
    this.middle = (this.peak + this.lastTurn) / 2;
    this.swing = swing;
    this.halfCycle = this.sinceTurn;
    this.lastTurn = this.peak;
    this.sinceTurn = 0;
    this.dir = -this.dir;
    this.peak = this.heading;
  }
}
