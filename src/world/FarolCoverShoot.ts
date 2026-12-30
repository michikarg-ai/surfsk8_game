import * as THREE from 'three';
import type { SkaterVisuals } from '../entities/SkaterVisuals';
import type { ManeuverEvent, SurfskateController, TrickId } from '../physics/SurfskateController';
import { TrickPhoto, type TrickPhotoPixels, type TrickPhotoShot } from '../render/TrickPhoto';
import { t } from '../i18n/i18n';
import { COVER_FRAMES, loadCoverFonts, MagazineCover, type CoverStory } from '../ui/MagazineCover';
import type { FarolCoverChallengeId } from './FarolEventsAndQuest';
import { FAROL_FEATURES, roadBankY, roadGradeY, roadToWorld, worldToRoad } from './FarolRoad';

export interface FarolCoverShootDeps {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  rider: SkaterVisuals;
  liveCamera: THREE.PerspectiveCamera;
  controller: SurfskateController;
  groundAt: (x: number, z: number) => number;
  overlayParent: HTMLElement;
  getFlashLight: () => THREE.PointLight | null;
  getMood: () => 'golden_hour' | 'night';
  /** Detail levels and visible people for the photo camera (see TrickPhotoDeps). */
  adaptDetail: (camera: THREE.PerspectiveCamera, height: number) => void;
  getQuality: () => 'high' | 'medium' | 'low';
  getRiderName: () => string;
  isSwellRush: () => boolean;
  /** True while the photographer explains the challenge. */
  isBriefing: () => boolean;
  isSessionOver: () => boolean;
  /** False while another overlay is in front. */
  canOpen: () => boolean;
  onOpen: () => void;
  onClose: () => void;
}

type Phase = 'idle' | 'briefing' | 'shooting' | 'finishing' | 'pending' | 'open';
type ShotKind = TrickId | 'GRIND' | 'AIR';

/** One air or one trick, from its first frame to its last. */
interface Episode {
  kind: ShotKind;
  time: number;
  shot: boolean;
  /** Trick name as scored by the physics; the photo only counts once it is known. */
  name: string | null;
}

interface Candidate {
  name: string;
  value: number;
  speedKmh: number;
  /** Which air it belongs to; a new jump always replaces an older one. */
  air: number;
}

const FLASH_BEAT_SEC = 1.15;
const LANDED_BEAT_SEC = 0.5;
/** Someone who keeps hopping or crashing still gets the cover at the next touch of the ground. */
const MAX_WAIT_SEC = 5;
const MIN_POOL_AIR_SEC = 0.25;

const LANDMARK = new THREE.Vector3(-3.4, 12, 79.5); // lighthouse
const POOL = { x: 0, z: 65.5, rx: 8.4, rz: 7.4 };

/** Helpers of the game that must never be in the picture. */
const HIDDEN_GROUPS = [
  'FarolEventsAndQuest',
  'Farol_DownhillRace',
  'Farol_LoopPad',
  'FlowLineChallenge',
  'FlowLineGhostSkater',
  'HotSpotZoneGroup',
  'PretzelCollectibles',
  'SunLensFlareRig',
] as const;

const TRICK_VALUE: Record<TrickId | 'GRIND', number> = {
  INDYGRAB: 1900,
  REVERSE360: 1500,
  LAYBACK: 1300,
  BERTSLIDE: 1250,
  GRIND: 1100,
  SNAP: 1000,
};

const JUMP_NAME: Record<FarolCoverChallengeId, string> = {
  CAB_ROOF_JUMP: 'CAB ROOF AIR',
  FORT_POOL_TRICKS: 'FORT POOL AIR',
  RESCUE_GAP: 'RESCUE GAP AIR',
};

/** Banner text to printable trick name; null for score events that are no trick. */
function printableTrick(ev: ManeuverEvent): string | null {
  if (/wipeout|overdrive/i.test(ev.name)) return null;
  if (/pump/i.test(ev.name)) return 'WALL PUMP';
  const name = ev.name
    .replace(/\(.*?\)/g, '')
    .replace(/[^\p{L}\p{N}°\- ]/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase();
  return name || null;
}

/**
 * Photographs the player during a cover shot challenge, picks the best moment and shows the finished
 * magazine cover once the skater is back on the ground.
 */
export class FarolCoverShoot {
  private readonly photo: TrickPhoto;
  private readonly cover: MagazineCover;

  private phase: Phase = 'idle';
  private challenge: FarolCoverChallengeId = 'CAB_ROOF_JUMP';
  private episode: Episode | null = null;
  private scratch: Candidate | null = null;
  private best: Candidate | null = null;
  private wantsShot: string | null = null;
  private tricks: string[] = [];
  /** Most valuable trick landed, photographed or not. */
  private topTrick: { name: string; value: number } | null = null;
  /** The throwaway picture that brings all allocations and shaders is still to be taken. */
  private cold = true;
  /** Tricks scored on their first frame, before the episode is known. */
  private announced: { kind: ShotKind; name: string } | null = null;
  private airCount = 0;
  private airSec = 0;
  private airNamed = false;
  private topSpeed = 0;
  private topAir = 0;
  private rewardPts = 0;
  private bailed = false;
  private swellRush = false;
  private night = false;
  private sincePhase = 0;
  private sinceFlash = 0;
  private sinceLanding = 0;
  private wasGrounded = true;
  private pixels: TrickPhotoPixels | null = null;
  /** Raised by every reset, so late async results are dropped. */
  private run = 0;
  private readonly road = { s: 0, d: 0 };
  private readonly travel = new THREE.Vector3();

  constructor(private readonly deps: FarolCoverShootDeps) {
    const phone = Boolean(window.matchMedia?.('(pointer: coarse)').matches) || /Android|iPhone|iPad/i.test(navigator.userAgent);
    this.photo = new TrickPhoto(
      {
        renderer: deps.renderer,
        scene: deps.scene,
        rider: deps.rider,
        liveCamera: deps.liveCamera,
        groundAt: deps.groundAt,
        hiddenGroups: HIDDEN_GROUPS,
        adaptDetail: deps.adaptDetail,
        getFlashLight: deps.getFlashLight,
      },
      phone ? { width: 960, height: 1280 } : { width: 1500, height: 2000 }
    );
    this.cover = new MagazineCover(deps.overlayParent, phone ? 1200 : 1500, () => this.onCoverClosed());
  }

  // --- Challenge hooks -----------------------------------------------------------------------

  /** The briefing opens: get everything ready while the player reads. */
  public prepare(challenge: FarolCoverChallengeId): void {
    this.reset();
    this.challenge = challenge;
    this.phase = 'briefing';
    this.cold = true;
    try {
      this.photo.prepare(this.spotOf(challenge));
    } catch (err) {
      this.fail(err);
    }
  }

  public start(challenge: FarolCoverChallengeId): void {
    if (this.phase !== 'briefing' || this.challenge !== challenge) this.prepare(challenge);
    if (this.phase !== 'briefing') return; // failed
    this.phase = 'shooting';
    this.wasGrounded = this.deps.controller.isGrounded;
  }

  /** One frame of preparation: first the surroundings in slices, then the throwaway picture. */
  private warmUp(): void {
    const known = this.photo.tick();
    if (!this.cold || !known || this.episode || this.scratch || this.best) return;
    this.cold = false;
    this.shoot();
    this.photo.keep();
    this.scratch = null;
  }

  public complete(challenge: FarolCoverChallengeId, rewardPts: number): void {
    if (this.phase !== 'shooting' || challenge !== this.challenge) return;
    this.phase = 'finishing';
    // A photo from an earlier attempt must not stand in for the jump that counted
    const rolling = this.deps.controller.isGrounded && this.sinceLanding > 0.3;
    if (challenge === 'CAB_ROOF_JUMP' && (rolling || this.best?.air !== this.airCount)) this.best = null;
    this.sincePhase = 0;
    this.sinceFlash = 0;
    this.rewardPts = rewardPts;
    this.swellRush = this.deps.isSwellRush();
  }

  /** Time is up or the quest was dropped. */
  public cancel(): void {
    if (this.phase === 'shooting') this.reset();
  }

  public notifyManeuver(ev: ManeuverEvent): void {
    if (this.phase !== 'shooting' && this.phase !== 'finishing') return;
    if (!this.inZone() || ev.points <= 0) return;
    const name = printableTrick(ev);
    if (!name) return;
    const ep = this.episode;
    const kind: ShotKind | null = ev.trick ?? (/grind/i.test(ev.name) ? 'GRIND' : /\bair\b/i.test(ev.name) ? 'AIR' : null);
    if (name !== 'WALL PUMP') {
      this.tricks.push(name);
      const value = !kind ? 500 : kind === 'AIR' ? 900 : TRICK_VALUE[kind];
      if (!this.topTrick || value >= this.topTrick.value) this.topTrick = { name, value };
    }
    if (kind === 'INDYGRAB' || kind === 'AIR') this.airNamed = true;
    if (kind && ep && ep.kind === kind) {
      ep.name = name;
      if (ep.shot) this.confirm(name);
    } else if (kind) {
      this.announced = { kind, name };
    } else if (!kind && !this.best && !this.scratch && this.challenge === 'FORT_POOL_TRICKS') {
      this.wantsShot = name;
    }
  }

  /** Drops everything: restart, garage, other park. */
  public reset(): void {
    this.run++;
    this.phase = 'idle';
    this.cover.close(true);
    this.photo.release();
    this.pixels = null;
    this.episode = null;
    this.scratch = null;
    this.best = null;
    this.wantsShot = null;
    this.announced = null;
    this.tricks = [];
    this.topTrick = null;
    this.topSpeed = 0;
    this.topAir = 0;
    this.bailed = false;
    this.sinceLanding = 0;
  }

  // --- Queries for the game loop -------------------------------------------------------------

  public isOpen(): boolean {
    return this.phase === 'open';
  }

  /** True while a cover is on its way or on screen: the session summary has to wait. */
  public holdsSummary(): boolean {
    return this.phase === 'finishing' || this.phase === 'pending' || this.phase === 'open';
  }

  public handleKeyDown(e: KeyboardEvent): boolean {
    return this.phase === 'open' && this.cover.handleKeyDown(e);
  }

  // --- Frame ---------------------------------------------------------------------------------

  /** Call after the frame is drawn. Costs nothing unless a challenge is running. */
  public update(dt: number, gameDt: number): void {
    if (this.phase === 'idle' || this.phase === 'open') return;
    if (this.phase === 'briefing') {
      if (!this.deps.isBriefing()) return this.reset(); // rolled away without accepting
      try {
        this.warmUp();
      } catch (err) {
        this.fail(err);
      }
      return;
    }
    const c = this.deps.controller;
    this.sincePhase += dt;
    if (this.phase !== 'shooting') this.sinceFlash += dt;
    const landed = c.isGrounded && !this.wasGrounded;
    if (!c.isGrounded && this.wasGrounded) {
      this.airCount++;
      this.airNamed = this.announced?.kind === 'AIR';
    }
    if (!c.isGrounded) {
      this.airSec = c.airTime;
      if (this.phase !== 'shooting' ? this.airCount === this.best?.air : this.inZone()) {
        this.topAir = Math.max(this.topAir, c.airTime);
      }
    }
    this.wasGrounded = c.isGrounded;
    this.sinceLanding = c.isGrounded && !c.isBailing ? this.sinceLanding + dt : 0;

    try {
      if (this.phase === 'pending') {
        if (c.isBailing) this.bailed = true;
        this.tryOpen();
        return;
      }
      this.warmUp();
      if (this.inZone()) this.topSpeed = Math.max(this.topSpeed, c.speed * 3.6);
      this.follow(landed, gameDt);
      if (this.phase === 'finishing') this.finishWhenDone();
    } catch (err) {
      this.fail(err);
    }
  }

  private inZone(): boolean {
    const { x, y, z } = this.deps.controller.position;
    if (this.challenge === 'FORT_POOL_TRICKS') {
      return ((x - POOL.x) / POOL.rx) ** 2 + ((z - POOL.z) / POOL.rz) ** 2 <= 1;
    }
    const { s, d } = worldToRoad(x, z, this.road);
    if (this.challenge === 'CAB_ROOF_JUMP') {
      const above = y - roadGradeY(s) - roadBankY(s, d);
      return Math.abs(d - FAROL_FEATURES.truck.d) <= 2.2 && s >= -50.5 && s <= -39 && above >= 0.5;
    }
    return Math.abs(d - FAROL_FEATURES.rescueGap.d) <= 2.6 && s >= -16.5 && s <= -2;
  }

  private spotOf(challenge: FarolCoverChallengeId): THREE.Vector3 {
    if (challenge === 'FORT_POOL_TRICKS') {
      return new THREE.Vector3(POOL.x, this.deps.groundAt(POOL.x, POOL.z) + 1.4, POOL.z);
    }
    const [s, d] =
      challenge === 'CAB_ROOF_JUMP' ? [-46, FAROL_FEATURES.truck.d] : [-11.5, FAROL_FEATURES.rescueGap.d];
    const p = roadToWorld(s, d);
    return new THREE.Vector3(p.x, roadGradeY(s) + 1, p.z);
  }

  private currentKind(): ShotKind | null {
    const c = this.deps.controller;
    if (c.isBailing || !this.inZone()) return null;
    if (!c.isGrounded) return c.indyGrabActive ? 'INDYGRAB' : 'AIR';
    if (this.challenge !== 'FORT_POOL_TRICKS') return null;
    if (c.laybackActive) return 'LAYBACK';
    if (c.bertSlideActive) return 'BERTSLIDE';
    if (c.reverseActive) return 'REVERSE360';
    if (c.snapActive) return 'SNAP';
    if (c.isGrinding) return 'GRIND';
    return null;
  }

  /** The moment that sells the trick. */
  private atPeak(ep: Episode): boolean {
    const c = this.deps.controller;
    switch (ep.kind) {
      case 'AIR':
        return c.velocity.y <= 0.25 && c.airTime > 0.1 && c.position.y - c.currentSurface.height > 0.25 && this.clearOfLip();
      case 'INDYGRAB':
        // The physics scores the grab after 0.26 s; a quick one has to be shot by then
        return c.indyGrabAmount > 0.86 && (c.indyGrabHold > 0.24 || (c.velocity.y <= 0.5 && this.clearOfLip()));
      case 'LAYBACK':
        return c.laybackAmount > 0.84;
      case 'BERTSLIDE':
        return c.bertSlideAmount > 0.86;
      case 'REVERSE360':
        return Math.abs(c.boardYawOffset) > 1.75;
      case 'SNAP':
        return ep.time > 0.14;
      case 'GRIND':
        return ep.time > 0.15;
    }
  }

  /** Road jumps: past the take-off, so that the picture shows what is being jumped. */
  private clearOfLip(): boolean {
    if (this.challenge === 'FORT_POOL_TRICKS') return true;
    const { s } = worldToRoad(this.deps.controller.position.x, this.deps.controller.position.z, this.road);
    return s > (this.challenge === 'CAB_ROOF_JUMP' ? FAROL_FEATURES.truck.cabDeckS1 + 0.7 : FAROL_FEATURES.rescueGap.takeoffS1 + 2.2);
  }

  private follow(landed: boolean, gameDt: number): void {
    const c = this.deps.controller;
    if (c.isBailing) {
      this.bailed = this.phase === 'finishing';
      this.episode = null;
      if (!this.bailed) this.scratch = null; // that one did not count
      return;
    }
    const kind = this.currentKind();
    const ep = this.episode;
    if (ep && ep.kind !== kind) {
      if (ep.kind === 'AIR' && landed && ep.shot && this.challenge === 'FORT_POOL_TRICKS') {
        if (this.airSec >= MIN_POOL_AIR_SEC) {
          if (!this.airNamed) this.tricks.push(JUMP_NAME.FORT_POOL_TRICKS);
          this.confirm(ep.name ?? JUMP_NAME.FORT_POOL_TRICKS);
        }
      } else if (ep.kind !== 'AIR' && ep.name && !ep.shot) {
        // Scored but over before its peak: better its last moment than none
        this.shoot(ep.kind);
        this.confirm(ep.name);
      }
      this.episode = null;
    }
    if (kind && !this.episode) {
      const name = this.announced?.kind === kind ? this.announced.name : null;
      this.episode = { kind, time: 0, shot: false, name };
      this.scratch = null;
    }
    this.announced = null;
    const now = this.episode;
    if (now) {
      now.time += gameDt;
      if (!now.shot && this.atPeak(now)) {
        now.shot = true;
        this.shoot();
        if (now.name) this.confirm(now.name);
        else if (now.kind === 'AIR' && this.challenge !== 'FORT_POOL_TRICKS') this.confirm(JUMP_NAME[this.challenge]);
      }
    }
    if (this.wantsShot && !this.best && !this.episode) {
      this.shoot();
      this.confirm(this.wantsShot);
    }
    this.wantsShot = null;
  }

  private finishWhenDone(): void {
    const c = this.deps.controller;
    const ep = this.episode;
    const moreToCome =
      !c.isBailing &&
      this.sincePhase < 1.6 &&
      // Still inside the trick, or rolling over the cab towards the jump
      ((ep !== null && !ep.shot) || (this.challenge === 'CAB_ROOF_JUMP' && !this.best && this.inZone()));
    if (moreToCome) return;
    if (!this.best) {
      const name = this.scratch ? this.nameOfMoment() : (this.shoot(), this.nameOfMoment());
      this.confirm(name);
    }
    this.phase = 'pending';
    this.sincePhase = 0;
    this.night = this.deps.getMood() === 'night';
    const run = this.run;
    void Promise.all([this.photo.read(), loadCoverFonts()])
      .then(([pixels]) => {
        if (run !== this.run) return;
        this.pixels = pixels;
        this.photo.release();
      })
      .catch((err) => {
        if (run === this.run) this.fail(err);
      });
  }

  private nameOfMoment(): string {
    return this.tricks[this.tricks.length - 1] ?? JUMP_NAME[this.challenge];
  }

  private shoot(kind: ShotKind | undefined = this.episode?.kind): void {
    const c = this.deps.controller;
    this.travel.set(c.velocity.x, 0, c.velocity.z);
    if (c.isGrounded || this.travel.lengthSq() < 0.5) this.travel.set(-Math.sin(c.heading), 0, -Math.cos(c.heading));
    this.travel.normalize();
    const mood = this.deps.getMood();
    const shot: TrickPhotoShot = {
      travel: this.travel,
      frame: COVER_FRAMES[this.challenge],
      night: mood === 'night',
      landmark: LANDMARK,
    };
    const ok = this.photo.capture(shot, { parkId: 'nazare_farol', mood, quality: this.deps.getQuality() });
    if (!ok) throw new Error('capture failed');
    this.scratch = {
      name: '',
      value: !kind ? 100 : kind === 'AIR' ? 900 + Math.min(700, c.maxAirHeight * 400) : TRICK_VALUE[kind],
      speedKmh: c.speed * 3.6,
      air: this.airCount,
    };
  }

  private confirm(name: string): void {
    const cand = this.scratch;
    if (!cand) return;
    this.scratch = null;
    cand.name = name;
    // The jump that completes the challenge is always the newest one
    const sameContest = this.challenge === 'FORT_POOL_TRICKS' || this.best?.air === cand.air;
    if (this.best && sameContest && cand.value < this.best.value) return;
    this.photo.keep();
    this.best = cand;
  }

  private fail(err: unknown): void {
    console.warn('Cover photo skipped:', err);
    this.reset();
  }

  // --- Cover ---------------------------------------------------------------------------------

  private tryOpen(): void {
    if (!this.pixels || !this.best || !this.deps.canOpen()) return;
    const c = this.deps.controller;
    if (!c.isGrounded || this.sinceFlash < FLASH_BEAT_SEC) return;
    if (this.sinceFlash < MAX_WAIT_SEC && (c.isBailing || this.sinceLanding < LANDED_BEAT_SEC)) return;
    const busy = c.snapActive || c.laybackActive || c.bertSlideActive || c.reverseActive || c.isGrinding;
    if (busy && this.sincePhase < 4) return;
    this.open();
  }

  private open(): void {
    const pixels = this.pixels;
    const best = this.best;
    if (!pixels || !best) return;
    const story: CoverStory = {
      challenge: this.challenge,
      trick: this.headline(best.name),
      tricks: this.tricks,
      speedKmh: Math.round(this.challenge === 'FORT_POOL_TRICKS' ? this.topSpeed : best.speedKmh),
      airSec: this.topAir >= 0.2 ? this.topAir : null,
      rewardPts: this.rewardPts,
      rider: this.deps.getRiderName(),
      night: this.night,
      swellRush: this.swellRush,
      bailed: this.bailed,
      date: new Date(),
    };
    this.cover.open(pixels, story, this.deps.isSessionOver());
    this.pixels = null;
    this.phase = 'open';
    this.deps.onOpen();
  }

  /** A pump is only the story when nothing else was landed. */
  private headline(name: string): string {
    if (name !== 'WALL PUMP') return name;
    return this.topTrick?.name ?? t('cover.pumpHead');
  }

  private onCoverClosed(): void {
    if (this.phase !== 'open') return;
    this.phase = 'idle';
    this.best = null;
    this.tricks = [];
    this.deps.onClose();
  }

  /**
   * Console: `surfskateGame.coverShoot.showTestCover('RESCUE_GAP', 'INDY GRAB')`.
   * Photographs the skater as they stand right now and opens the cover.
   */
  public async showTestCover(challenge: FarolCoverChallengeId = 'CAB_ROOF_JUMP', trick?: string): Promise<string> {
    this.start(challenge);
    this.shoot();
    this.confirm(trick ?? JUMP_NAME[challenge]);
    if (!this.best) return 'no photo';
    this.tricks = [this.best.name];
    this.rewardPts = 2500;
    this.night = this.deps.getMood() === 'night';
    const run = this.run;
    const [pixels] = await Promise.all([this.photo.read(), loadCoverFonts()]);
    if (run !== this.run) return 'cancelled';
    this.photo.release();
    this.pixels = pixels;
    this.open();
    return `${this.photo.lastAngle}, ${this.photo.lastCaptureMs.toFixed(1)} ms`;
  }
}
