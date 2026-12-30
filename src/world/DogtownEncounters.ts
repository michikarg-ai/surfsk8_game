import * as THREE from 'three';
import type { DogtownDogActor } from './DogtownDog';
import { DOG_FLAP, DogtownDust, DogtownFenceFlap, DogtownSaucer, DogtownSprinkler, DogtownYardOverlay } from './DogtownEffects';
import type { DogtownKnockables } from './DogtownKnockables';

/**
 * The surprises of the backyard. A scheduler decides which one comes when; each encounter is a small state
 * machine that moves its own things and reports what happened through `EncounterHost`.
 */

export type EncounterId = 'dog' | 'quake' | 'ufo' | 'sprinkler';
export const ENCOUNTER_IDS: readonly EncounterId[] = ['dog', 'quake', 'ufo', 'sprinkler'];

export const DOGTOWN_ENCOUNTER = {
  dogSec: 30,
  dogPoints: 2000,
  dogRepeatPoints: 1000,
  quakePoints: 800,
  quakeRepeatPoints: 200,
  quakePumpPoints: 400,
  ufoSec: 24,
  ufoHoldSec: 6,
  ufoPoints: 2000,
  ufoFloatSec: 8,
  sprinklerSec: 24,
  sprinklerPoints: 500,
  sprinklerRepeatPoints: 150,
  sprinklerMax: 4,
  /** Per session every encounter pays in full once; later ones pay half */
  repeatScale: 0.5,
} as const;

// ---------------------------------------------------------------------------
// When does what happen?
// ---------------------------------------------------------------------------

export interface SchedulerInput {
  /** The session runs and the player rides */
  active: boolean;
  /** Tutorial, neighbour, bail: not now */
  blocked: boolean;
  night: boolean;
  /** Seconds left in a timed jam, null in Free Surf */
  timeLeft: number | null;
}

const JAM_FROM = 35;
const JAM_TO = 80;
const JAM_KEEP_FREE = 25;
const ZEN_FROM = 90;
const ZEN_TO = 180;
const UFO_CHANCE = 0.25;
const AFTER_ABORT_SEC = 15;

export class EncounterScheduler {
  public current: EncounterId | null = null;
  private due = Infinity;
  private clock = 0;
  private zen = false;
  private last: EncounterId | null = null;

  constructor(
    private readonly rng: () => number,
    private readonly seen: Set<EncounterId>,
    private readonly onSeen: (id: EncounterId) => void = () => {}
  ) {}

  public start(zen: boolean): void {
    this.zen = zen;
    this.clock = 0;
    this.current = null;
    // The very first one comes a little earlier, so nobody misses that the yard is alive
    const from = zen ? (this.seen.size === 0 ? 40 : ZEN_FROM) : JAM_FROM;
    const to = zen ? (this.seen.size === 0 ? 70 : ZEN_TO) : this.seen.size === 0 ? 55 : JAM_TO;
    this.due = from + this.rng() * (to - from);
  }

  public update(dt: number, input: SchedulerInput): EncounterId | null {
    if (!input.active || this.current) return null;
    this.clock += dt;
    if (this.clock < this.due || input.blocked) return null;
    if (input.timeLeft !== null && input.timeLeft < JAM_KEEP_FREE) return null;
    return this.begin(this.pick(input.night));
  }

  public begin(id: EncounterId): EncounterId {
    this.current = id;
    this.last = id;
    this.due = Infinity;
    if (!this.seen.has(id)) {
      this.seen.add(id);
      this.onSeen(id);
    }
    return id;
  }

  /** The encounter is over. In Free Surf the next one is planned. */
  public finish(): void {
    if (!this.current) return;
    this.current = null;
    this.due = this.zen ? this.clock + ZEN_FROM + this.rng() * (ZEN_TO - ZEN_FROM) : Infinity;
  }

  /** Cut short by the garage: another one may come later. */
  public abort(): void {
    if (!this.current) return;
    this.current = null;
    this.due = this.clock + AFTER_ABORT_SEC + this.rng() * 20;
  }

  private pick(night: boolean): EncounterId {
    if (!this.seen.has('dog')) return 'dog';
    if (night && this.last !== 'ufo' && this.rng() < UFO_CHANCE) return 'ufo';
    const pool: EncounterId[] = night ? ['dog', 'quake'] : ['dog', 'quake', 'sprinkler'];
    const choice = pool.filter((id) => id !== this.last);
    const weight = (id: EncounterId): number => (this.seen.has(id) ? 1 : 3) * (id === 'dog' ? 1.3 : 1);
    let r = this.rng() * choice.reduce((s, id) => s + weight(id), 0);
    for (const id of choice) {
      r -= weight(id);
      if (r <= 0) return id;
    }
    return choice[choice.length - 1];
  }
}

// ---------------------------------------------------------------------------
// What the encounters need from the game
// ---------------------------------------------------------------------------

export interface SkaterView {
  position: THREE.Vector3;
  vx: number;
  vz: number;
  speed: number;
  grounded: boolean;
  bailing: boolean;
  /** Pumped in this frame */
  pumped: boolean;
}

export type EncounterCue =
  | 'fenceRattle' | 'fenceBurst' | 'bark' | 'happyBark' | 'gnomeGrab' | 'pant'
  | 'rumble' | 'wave' | 'saucerHum' | 'saucerZip' | 'beamTick' | 'hiss' | 'splash';

export type EncounterResult =
  | 'dogStart' | 'dogSteal' | 'dogCaught' | 'dogEscaped'
  | 'quakeStart' | 'quakeRide' | 'quakePump' | 'quakeEnd'
  | 'ufoStart' | 'ufoDone' | 'ufoGone'
  | 'sprinklerStart' | 'sprinklerWet' | 'sprinklerEnd';

export interface EncounterHost {
  readonly groundY: (x: number, z: number) => number;
  readonly dust: DogtownDust;
  readonly knockables: DogtownKnockables;
  readonly skater: SkaterView;
  cue(cue: EncounterCue, level?: number): void;
  report(result: EncounterResult, n?: number): void;
  /** Speed for the rider, metres per second */
  boost(amount: number): void;
  rumble(level: number): void;
}

const clamp = THREE.MathUtils.clamp;
const wrap = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));

// ---------------------------------------------------------------------------
// The gnome thief
// ---------------------------------------------------------------------------

/** Things a dog walks round: [x, z, radius] */
const DOG_AVOID: ReadonlyArray<readonly [number, number, number]> = [
  [4.6, -11.3, 2.0], [6.4, -11.6, 2.4], [8.3, -11.3, 2.0], [-12.4, -10.2, 2.7], [-3.9, -12.6, 1.8], [-2.5, -12.6, 1.8],
  [-12.6, 0.5, 1.5], [19.5, -11.0, 1.7], [16.35, -3.6, 1.7], [16.35, -1.8, 1.9], [16.35, 0.0, 1.7], [-18.8, -14.6, 1.6],
  [-18.4, 13.2, 2.4], [-19.4, 5.0, 1.0],
];

/** Round the yard, across the deck, through both ends of the pool and over the planter bank */
const DOG_ROUTE: ReadonlyArray<readonly [number, number]> = [
  [13.6, -6.0], [9.4, -6.6], [2.2, -7.4], [-3.6, -8.4], [-5.2, -3.6], [-5.0, 2.6], [-3.4, 8.7], [2.6, 9.4], [5.6, 6.4], [6.0, 1.6],
  [7.4, -5.6], [12.9, -1.6], [13.0, 4.4], [8.6, 9.6], [3.0, 12.6], [-4.6, 12.4], [-9.6, 9.2], [-13.6, 5.4], [-14.0, -3.6],
  [-9.4, -8.2], [-2.6, -8.0], [0.6, -4.4], [0.3, 1.2], [4.8, 4.6], [11.8, 6.4], [13.4, 0.6],
];

const DOG_LOUNGE: ReadonlyArray<readonly [number, number]> = [
  [0.4, -7.6], [13.3, 2.6], [0.6, 9.3], [-13.4, 6.8], [-9.8, -8.4], [12.4, -4.0],
];

type DogState = 'hidden' | 'rustle' | 'enter' | 'fetch' | 'flee' | 'exit' | 'caught' | 'friend';

export const DOG_TUNING = {
  start: 4.7,
  end: 2.1,
  /** Seconds of being chased until it is out of breath */
  tireSec: 21,
  dodgeRange: 2.3,
  dodgeEvery: 4.2,
  catchRadius: 1.4,
  teaseFrom: 8.5,
} as const;

export class DogEncounter {
  public state: DogState = 'hidden';
  public timeLeft = 0;
  public caughtCount = 0;
  private t = 0;
  private gnome = -1;
  private route = 0;
  private tired = 0;
  private dodge = 0;
  private dodgeSide = 1;
  private dodgeCd = 0;
  private barkCd = 0;
  private teasing = false;
  private lounge = 0;
  private stay = 0;
  private stuck = 0;
  private stepDust = 0;
  private readonly gnomeMesh = new THREE.Mesh();
  private readonly prev = new THREE.Vector3();
  private readonly drop = new THREE.Vector3();

  constructor(
    private readonly dog: DogtownDogActor,
    private readonly flap: DogtownFenceFlap,
    private readonly host: EncounterHost
  ) {
    dog.group.visible = false;
    this.gnomeMesh.castShadow = true;
  }

  /** Shows the dog with a gnome once, so that both are ready on the graphics card. */
  public warmUp(on: boolean): void {
    if (on) {
      const g = this.host.knockables.gnomeModel();
      this.gnomeMesh.geometry = g.geometry;
      this.gnomeMesh.material = g.material;
      this.dog.take(this.gnomeMesh, g.height);
    } else if (!this.isRunning && this.dog.carrying) {
      this.dog.release(this.drop);
    }
  }

  public get isRunning(): boolean {
    return this.state !== 'hidden' && this.state !== 'friend';
  }

  public get fleeing(): boolean {
    return this.state === 'flee' || this.state === 'exit';
  }

  public start(): void {
    this.timeLeft = DOGTOWN_ENCOUNTER.dogSec;
    this.tired = this.dodge = this.dodgeCd = this.t = 0;
    this.barkCd = 1.2;
    this.teasing = false;
    if (this.state === 'friend') {
      // Already here: it just cannot resist the next gnome
      this.state = 'fetch';
      this.pickGnome();
      this.host.cue('bark');
      this.dog.barkTimer = 0.3;
    } else {
      this.state = 'rustle';
      this.host.cue('fenceRattle');
      this.flap.knock(0.45);
    }
    this.host.report('dogStart');
  }

  public reset(): void {
    this.letGo(false);
    this.state = 'hidden';
    this.caughtCount = 0;
    this.dog.group.visible = false;
  }

  /** Stops the chase; a dog that is already a friend stays one. */
  public abort(): void {
    this.letGo(true);
    if (this.caughtCount > 0) this.beFriend();
    else {
      this.state = 'hidden';
      this.dog.group.visible = false;
    }
  }

  private letGo(onGround: boolean): void {
    if (this.dog.carrying) {
      this.dog.release(this.drop);
      if (onGround) this.host.knockables.dropGnome(this.gnome, this.drop, 0, 0);
    }
    this.gnome = -1;
  }

  private pickGnome(): void {
    const { x, z } = this.dog.position;
    this.gnome = this.host.knockables.findGnome(x, z);
  }

  private beFriend(): void {
    this.state = 'friend';
    this.stay = 6;
    this.t = 0;
    this.nearestLounge();
  }

  private nearestLounge(): void {
    let best = Infinity;
    DOG_LOUNGE.forEach(([x, z], i) => {
      const d = Math.hypot(x - this.dog.position.x, z - this.dog.position.z);
      if (d < best) {
        best = d;
        this.lounge = i;
      }
    });
  }

  private bark(seconds = 0.3): void {
    this.dog.barkTimer = seconds;
    this.host.cue('bark');
  }

  /**
   * Turns and moves the dog towards a point, round obstacles and away from the rider.
   * `shy` 0..1 is how much it minds the rider.
   */
  private run(dt: number, tx: number, tz: number, speed: number, shy: number, turnRate = 5.2): void {
    const d = this.dog;
    const { x, z } = d.position;
    const s = this.host.skater.position;
    const goal = Math.atan2(tx - x, tz - z);
    const sd = Math.hypot(s.x - x, s.z - z);
    const toSkater = Math.atan2(s.x - x, s.z - z);
    let best = -Infinity;
    let want = goal;
    for (let i = 0; i < 16; i++) {
      const a = goal + (i % 2 === 0 ? 1 : -1) * Math.ceil(i / 2) * 0.39;
      const sin = Math.sin(a);
      const cos = Math.cos(a);
      let score = Math.cos(a - goal) + 0.25 * Math.cos(a - d.heading);
      if (shy > 0) score -= shy * 1.7 * Math.max(0, 1 - sd / 6) * Math.max(0, Math.cos(a - toSkater) + 0.25);
      for (const reach of [0.9, 1.9]) {
        const px = x + sin * reach;
        const pz = z + cos * reach;
        for (const [ox, oz, or] of DOG_AVOID) {
          const o = Math.hypot(px - ox, pz - oz);
          if (o < or + 0.35) score -= ((or + 0.35 - o) / or) * (reach < 1 ? 5 : 2.4);
        }
        const out = Math.max(Math.abs(px) - 19.4, Math.abs(pz) - 17.4, 0);
        if (out > 0) score -= out * 3;
      }
      if (score > best) {
        best = score;
        want = a;
      }
    }
    const turn = clamp(wrap(want - d.heading), -turnRate * dt, turnRate * dt);
    d.heading += turn;
    const slow = 1 - 0.45 * Math.min(1, Math.abs(wrap(want - d.heading)) / 1.6);
    const target = speed * slow;
    d.speed += clamp(target - d.speed, -9 * dt, 7 * dt);
    this.advance(dt);
  }

  private advance(dt: number): void {
    const d = this.dog;
    const nx = d.position.x + Math.sin(d.heading) * d.speed * dt;
    const nz = d.position.z + Math.cos(d.heading) * d.speed * dt;
    // Steep walls take way along the slope, not over the ground plan
    const rise = Math.abs(this.host.groundY(nx, nz) - this.host.groundY(d.position.x, d.position.z));
    const plan = Math.hypot(nx - d.position.x, nz - d.position.z);
    const k = plan > 1e-5 ? plan / Math.hypot(plan, rise) : 1;
    d.position.x += (nx - d.position.x) * k;
    d.position.z += (nz - d.position.z) * k;
    // Never inside the furniture, whatever pushed it there
    for (const [ox, oz, or] of DOG_AVOID) {
      const ex = d.position.x - ox;
      const ez = d.position.z - oz;
      const e = Math.hypot(ex, ez);
      if (e < or && e > 1e-3) {
        const f = Math.min(or - e, 3 * dt) / e;
        d.position.x += ex * f;
        d.position.z += ez * f;
      }
    }
  }

  private stand(dt: number): void {
    this.dog.speed = Math.max(0, this.dog.speed - 11 * dt);
    if (this.dog.speed > 0) this.advance(dt);
  }

  private faceTo(dt: number, x: number, z: number, rate: number): void {
    const want = Math.atan2(x - this.dog.position.x, z - this.dog.position.z);
    this.dog.heading += clamp(wrap(want - this.dog.heading), -rate * dt, rate * dt);
  }

  public update(dt: number): void {
    this.flap.update(dt);
    if (this.state === 'hidden') return;
    const { dog, host } = this;
    const s = host.skater;
    this.t += dt;
    this.dodgeCd -= dt;
    this.barkCd -= dt;
    this.prev.copy(dog.position);
    const dist = Math.hypot(s.position.x - dog.position.x, s.position.z - dog.position.z);
    dog.looks = false;
    dog.sit = dog.bow = dog.wag = dog.pant = 0;

    switch (this.state) {
      case 'rustle': {
        if (this.t > 0.55 && this.t - dt <= 0.55) {
          this.flap.knock(0.7);
          host.cue('fenceRattle');
          host.cue('bark');
          host.dust.puff(DOG_FLAP.x - 0.1, 0.2, DOG_FLAP.z, 5, 0.5, 0.35);
        }
        if (this.t < 1.15) break;
        this.state = 'enter';
        this.t = 0;
        dog.teleport(21.5, DOG_FLAP.z, -Math.PI / 2);
        dog.speed = 4.4;
        dog.hop = 0.42;
        dog.group.visible = true;
        host.cue('fenceBurst');
        this.flap.knock(1.5);
        host.dust.puff(DOG_FLAP.x - 0.25, 0.25, DOG_FLAP.z, 16, 1.2, 0.5);
        break;
      }
      case 'enter': {
        dog.speed = Math.max(3, dog.speed - 1.5 * dt);
        this.advance(dt);
        if (dog.position.x > 19.9) this.flap.hold(1.45);
        if (dog.position.x < 18.4) {
          this.state = 'fetch';
          this.t = 0;
          this.pickGnome();
        }
        break;
      }
      case 'fetch': {
        const body = host.knockables.bodies[this.gnome];
        if (!body) {
          this.beginFlee();
          break;
        }
        const gd = Math.hypot(body.pos.x - dog.position.x, body.pos.z - dog.position.z);
        const slow = clamp(gd * 2.2, 1.2, 4.6);
        this.run(dt, body.pos.x, body.pos.z, slow, 0, 7);
        dog.looks = true;
        dog.lookAt.copy(body.pos);
        dog.wag = 0.7;
        if (gd < 0.72 || this.t > 9) {
          const g = host.knockables.takeGnome(this.gnome);
          this.gnomeMesh.geometry = g.geometry;
          this.gnomeMesh.material = g.material;
          dog.take(this.gnomeMesh, g.height);
          host.cue('gnomeGrab');
          this.beginFlee();
        }
        break;
      }
      case 'flee': {
        this.timeLeft -= dt;
        this.flee(dt, dist);
        if (this.tryCatch(dist)) break;
        if (this.timeLeft <= 0) {
          this.state = 'exit';
          this.t = 0;
        }
        break;
      }
      case 'exit': {
        const gx = 19.0;
        const near = Math.hypot(gx - dog.position.x, DOG_FLAP.z - dog.position.z);
        if (this.stay <= 0) {
          this.run(dt, gx, DOG_FLAP.z, 5.2, 0.35, 7);
          if (this.tryCatch(dist)) break;
          if (near < 0.8 || this.t > 9) this.stay = 1.25;
        } else {
          // One cheeky look back, then gone
          this.stay -= dt;
          this.stand(dt);
          dog.looks = true;
          dog.lookAt.copy(s.position);
          dog.wag = 1;
          if (this.tryCatch(dist)) break;
          if (this.stay <= 0) {
            this.state = 'hidden';
            this.t = 0;
            this.leaving = 1.1;
            this.flap.knock(1.2);
            host.cue('fenceBurst');
            host.report('dogEscaped');
          }
        }
        break;
      }
      case 'caught': {
        this.stand(dt);
        this.faceTo(dt, s.position.x, s.position.z, 5);
        dog.sit = this.t > 0.35 ? 1 : 0;
        dog.wag = 1;
        dog.pant = 1;
        dog.looks = true;
        dog.lookAt.copy(s.position).y += 0.9;
        if (this.t > 0.9 && this.t - dt <= 0.9) {
          host.cue('happyBark');
          dog.barkTimer = 0.25;
        }
        if (this.t > 4.2) {
          this.gnome = -1;
          this.beFriend();
        }
        break;
      }
      case 'friend':
        this.hangOut(dt, dist);
        break;
    }
    if (this.state !== 'hidden') this.finishFrame(dt);
    else if (this.leaving > 0) {
      this.finishFrame(dt);
    }
  }

  private leaving = 0;

  /** The last leap through the boards, after the game already moved on */
  public updateLeaving(dt: number): void {
    if (this.leaving <= 0 || this.state !== 'hidden') return;
    this.leaving -= dt;
    const d = this.dog;
    const want = Math.atan2(21.8 - d.position.x, DOG_FLAP.z - d.position.z);
    d.heading += clamp(wrap(want - d.heading), -9 * dt, 9 * dt);
    d.speed = Math.min(4.6, d.speed + 12 * dt);
    d.wag = 0;
    d.looks = false;
    d.position.x = Math.min(21.7, d.position.x + Math.sin(d.heading) * d.speed * dt);
    d.position.z += Math.cos(d.heading) * d.speed * dt;
    if (d.position.x > 19.6) this.flap.hold(1.5);
    d.update(dt);
    if (this.leaving <= 0 || d.position.x > 21.6) {
      this.leaving = 0;
      d.group.visible = false;
      if (d.carrying) {
        d.release(this.drop);
        this.host.knockables.loseGnome(this.gnome);
      }
      this.gnome = -1;
      this.host.dust.puff(DOG_FLAP.x - 0.15, 0.2, DOG_FLAP.z, 8, 0.8, 0.4);
    }
  }

  public get isLeaving(): boolean {
    return this.leaving > 0;
  }

  private finishFrame(dt: number): void {
    const d = this.dog;
    d.update(dt);
    this.host.knockables.pushFrom(this.prev, d.position, d.speed);
    if (d.speed > 3.2 && d.position.y > -0.2) {
      this.stepDust -= dt * d.speed;
      if (this.stepDust <= 0) {
        this.stepDust = 1.5;
        this.host.dust.puff(d.position.x, d.position.y + 0.04, d.position.z, 1, 0.3, 0.16);
      }
    }
  }

  private beginFlee(): void {
    this.state = 'flee';
    this.t = 0;
    this.stay = 0;
    this.stuck = 0;
    // Join the round at the point that lies ahead and not next to the rider
    const { x, z } = this.dog.position;
    const s = this.host.skater.position;
    let best = Infinity;
    DOG_ROUTE.forEach(([rx, rz], i) => {
      const d = Math.hypot(rx - x, rz - z) - 0.7 * Math.min(6, Math.hypot(rx - s.x, rz - s.z));
      if (d < best) {
        best = d;
        this.route = i;
      }
    });
    this.host.report('dogSteal');
  }

  private flee(dt: number, dist: number): void {
    const { dog, host } = this;
    const s = host.skater;
    const T = DOG_TUNING;
    if (dist < 7) this.tired = Math.min(1, this.tired + dt / T.tireSec);
    else this.tired = Math.max(0, this.tired - dt / (T.tireSec * 2.5));
    // Time alone makes it slower too: the last seconds are always a chance
    const late = clamp((DOGTOWN_ENCOUNTER.dogSec - this.timeLeft) / DOGTOWN_ENCOUNTER.dogSec, 0, 1);
    const breath = Math.max(this.tired, late * 0.85);
    dog.pant = 0;
    dog.wag = 0.35;

    // Too far away is no fun: it waits and asks for more
    if (!this.teasing && dist > T.teaseFrom) this.teasing = true;
    if (this.teasing && dist < 4.6) {
      this.teasing = false;
      this.dodgeCd = Math.max(this.dodgeCd, 0.8);
    }
    if (this.teasing) {
      const flat = Math.abs(host.groundY(dog.position.x + 0.4, dog.position.z) - host.groundY(dog.position.x - 0.4, dog.position.z)) < 0.12;
      if (flat) {
        this.stand(dt);
        this.faceTo(dt, s.position.x, s.position.z, 5);
        dog.looks = true;
        dog.lookAt.copy(s.position);
        dog.wag = 1;
        dog.bow = Math.sin(this.t * 1.7) > -0.1 ? 1 : 0;
        if (this.barkCd <= 0) {
          this.barkCd = 1.8 + Math.random() * 1.6;
          this.host.cue('bark', 0.5);
          dog.hop = 0.42;
        }
        return;
      }
    }

    if (this.dodge > 0) this.dodge -= dt;
    else if (dist < T.dodgeRange && this.dodgeCd <= 0) {
      this.dodge = 0.5;
      this.dodgeCd = T.dodgeEvery * (0.8 + 0.4 * Math.random()) * (1 + breath * 0.8);
      // To the side the rider does not come from
      const side = Math.sin(wrap(Math.atan2(s.vx, s.vz) - Math.atan2(dog.position.x - s.position.x, dog.position.z - s.position.z)));
      this.dodgeSide = side > 0 ? -1 : 1;
    }
    let speed = THREE.MathUtils.lerp(T.start, T.end, breath);
    // It plays: with the rider behind, it keeps just out of reach instead of racing away
    if (dist > 4.5) speed = Math.min(speed, 3.7);
    let [tx, tz] = DOG_ROUTE[this.route];
    if (this.dodge > 0) {
      const away = Math.atan2(dog.position.x - s.position.x, dog.position.z - s.position.z) + this.dodgeSide * 1.15;
      tx = dog.position.x + Math.sin(away) * 4;
      tz = dog.position.z + Math.cos(away) * 4;
      speed = Math.max(speed, 5.4 - 1.6 * breath);
    }
    this.run(dt, tx, tz, speed, 0.9, this.dodge > 0 ? 9 : 4.6);
    this.stuck += dt;
    if (Math.hypot(DOG_ROUTE[this.route][0] - dog.position.x, DOG_ROUTE[this.route][1] - dog.position.z) < 1.8 || this.stuck > 6) {
      this.stuck = 0;
      this.route = (this.route + 1) % DOG_ROUTE.length;
      // Never straight into the rider's arms
      const [nx, nz] = DOG_ROUTE[this.route];
      if (Math.hypot(nx - s.position.x, nz - s.position.z) < 2.5) this.route = (this.route + 2) % DOG_ROUTE.length;
    }
  }

  private tryCatch(dist: number): boolean {
    const s = this.host.skater;
    if (s.bailing || dist > DOG_TUNING.catchRadius || Math.abs(s.position.y - this.dog.position.y) > 1.3) return false;
    this.state = 'caught';
    this.t = 0;
    this.caughtCount++;
    if (this.dog.carrying) {
      this.dog.release(this.drop);
      this.host.knockables.dropGnome(this.gnome, this.drop, Math.sin(this.dog.heading) * 0.8, Math.cos(this.dog.heading) * 0.8);
    }
    this.gnome = -1;
    const { x, y, z } = this.dog.position;
    this.host.dust.hearts(x, y + 0.95, z, 9);
    this.host.report('dogCaught', this.caughtCount);
    return true;
  }

  private hangOut(dt: number, dist: number): void {
    const { dog, host } = this;
    const s = host.skater;
    const [lx, lz] = DOG_LOUNGE[this.lounge];
    const d = Math.hypot(lx - dog.position.x, lz - dog.position.z);
    dog.wag = dist < 5 ? 0.9 : 0.25;
    // Polite: out of the way before somebody rides over it
    if (dist < 1.5 && s.speed > 1 && this.dodgeCd <= 0) {
      const away = Math.atan2(dog.position.x - s.position.x, dog.position.z - s.position.z);
      const side = Math.sin(wrap(Math.atan2(s.vx, s.vz) - away)) > 0 ? -1 : 1;
      this.dodge = 0.55;
      this.dodgeSide = away + side * 0.9;
      this.dodgeCd = 1.2;
    }
    if (this.dodge > 0) {
      this.dodge -= dt;
      const a = this.dodgeSide;
      this.run(dt, dog.position.x + Math.sin(a) * 3, dog.position.z + Math.cos(a) * 3, 4, 0, 9);
      return;
    }
    if (d > 0.7) {
      this.run(dt, lx, lz, d > 5 ? 3.2 : 1.9, 0.6);
      this.stay = Math.max(this.stay, 1);
      this.t = 0;
      return;
    }
    this.stand(dt);
    dog.looks = dist < 14;
    dog.lookAt.copy(s.position).y += 0.6;
    if (dog.speed < 0.1 && Math.abs(wrap(Math.atan2(s.position.x - dog.position.x, s.position.z - dog.position.z) - dog.heading)) > 1.5) {
      this.faceTo(dt, s.position.x, s.position.z, 2.4);
    }
    dog.sit = this.t > 0.6 ? 1 : 0;
    dog.pant = 0.8;
    this.stay -= dt;
    if (this.stay <= 0) {
      this.stay = 14 + Math.random() * 14;
      this.lounge = (this.lounge + 1 + Math.floor(Math.random() * (DOG_LOUNGE.length - 1))) % DOG_LOUNGE.length;
      if (Math.random() < 0.4) dog.shakeTimer = 0.9;
    }
  }
}

// ---------------------------------------------------------------------------
// Little earthquake
// ---------------------------------------------------------------------------

const QUAKE_LEAD = 1.9;
const QUAKE_SPEED = 6.2;
const QUAKE_FROM = -12.6;
const QUAKE_TO = 12.2;
const QUAKE_PASS = (QUAKE_TO - QUAKE_FROM) / QUAKE_SPEED;
const QUAKE_PASSES = 3;

export class QuakeEncounter {
  public running = false;
  private t = 0;
  private pass = -1;
  private contact = 0;
  private rode = false;
  private pumped = false;
  private rides = 0;
  private dustAt = 0;

  constructor(
    private readonly overlay: DogtownYardOverlay,
    private readonly host: EncounterHost
  ) {}

  public get timeLeft(): number {
    return Math.max(0, QUAKE_LEAD + QUAKE_PASS * QUAKE_PASSES - this.t);
  }

  public get waveX(): number {
    return QUAKE_FROM + (((this.t - QUAKE_LEAD) % QUAKE_PASS) * QUAKE_SPEED);
  }

  public start(): void {
    this.running = true;
    this.t = this.rides = this.dustAt = 0;
    this.pass = -1;
    this.host.cue('rumble');
    this.host.report('quakeStart');
  }

  public stop(): void {
    this.running = false;
    this.overlay.setWave(-50, 0);
    this.host.rumble(0);
  }

  public update(dt: number): void {
    if (!this.running) return;
    const { host } = this;
    this.t += dt;
    const total = QUAKE_LEAD + QUAKE_PASS * QUAKE_PASSES;
    const level = THREE.MathUtils.smoothstep(this.t, 0, QUAKE_LEAD) * THREE.MathUtils.smoothstep(total - this.t, 0, 1.6);
    host.rumble(level);
    this.dustAt -= dt;
    if (this.dustAt <= 0 && level > 0.2) {
      // Dust runs out of the fence boards
      this.dustAt = 0.09;
      const p = Math.random();
      if (p < 0.5) host.dust.puff((Math.random() - 0.5) * 38, 1.2 + Math.random(), Math.random() < 0.5 ? 18.1 : -9.0, 1, 0.15, 0.4);
      else host.dust.puff(20.2, 1.0 + Math.random(), (Math.random() - 0.5) * 30, 1, 0.15, 0.4);
    }
    if (this.t < QUAKE_LEAD) return;
    if (this.t >= total) {
      this.stop();
      host.report('quakeEnd', this.rides);
      return;
    }
    const pass = Math.floor((this.t - QUAKE_LEAD) / QUAKE_PASS);
    if (pass !== this.pass) {
      this.pass = pass;
      this.contact = 0;
      this.rode = this.pumped = false;
      host.cue('wave');
    }
    const x = this.waveX;
    const strength = Math.min(1, (x - QUAKE_FROM) / 1.5, (QUAKE_TO - x) / 1.5) * (1 - pass * 0.12);
    this.overlay.setWave(x, Math.max(0, strength));
    if (pass === 0) host.knockables.shakeAt(x, 0.3);

    const s = host.skater;
    if (s.bailing || s.position.y > -0.12 || Math.abs(s.position.x - x) > 1.35) return;
    this.contact += dt;
    if (!this.rode) {
      this.rode = true;
      this.rides++;
      host.boost(1.5);
      host.report('quakeRide', this.rides);
    }
    // Pumping on it or running along with it
    if (!this.pumped && (s.pumped || (this.contact > 0.55 && s.vx > 2.2))) {
      this.pumped = true;
      host.boost(1);
      host.report('quakePump', this.rides);
    }
  }
}

// ---------------------------------------------------------------------------
// Night visitor
// ---------------------------------------------------------------------------

export const SAUCER_BEAM_RADIUS = 2.15;

export class SaucerEncounter {
  public running = false;
  public held = 0;
  private t = 0;
  private leaving = 0;
  private done = false;
  private inside = false;
  private tick = 0;
  private clock = 0;
  private readonly spot = new THREE.Vector2(0, 0);

  constructor(
    private readonly saucer: DogtownSaucer,
    private readonly overlay: DogtownYardOverlay,
    private readonly host: EncounterHost
  ) {}

  public get timeLeft(): number {
    return Math.max(0, DOGTOWN_ENCOUNTER.ufoSec - this.t);
  }

  public get isInside(): boolean {
    return this.inside;
  }

  public get beam(): THREE.Vector2 {
    return this.spot;
  }

  public start(): void {
    this.running = true;
    this.t = this.held = this.leaving = this.tick = 0;
    this.clock = Math.random() * 20;
    this.done = this.inside = false;
    this.saucer.group.visible = true;
    this.saucer.group.position.set(-34, 34, 46);
    this.host.report('ufoStart');
  }

  public stop(): void {
    this.running = false;
    this.saucer.group.visible = false;
    this.overlay.setBeam(0, 0, 1, 0);
    this.host.cue('saucerHum', 0);
  }

  public update(dt: number): void {
    if (!this.running) return;
    const { host } = this;
    const p = this.saucer.group.position;
    this.t += dt;
    const s = host.skater;
    if (this.leaving > 0) {
      this.leaving += dt;
      const k = Math.max(0, this.leaving - 0.7);
      // A short dip, then away
      const lift = this.leaving < 0.7 ? -0.35 * Math.sin((this.leaving / 0.7) * Math.PI) : 0;
      p.x += (k > 0 ? 260 * k * k : 0) * dt * 3;
      p.y += (k > 0 ? 190 * k * k : 0) * dt * 3 + lift * dt * 4;
      const beam = Math.max(0, 1 - this.leaving * 2.5);
      this.overlay.setBeam(this.spot.x, this.spot.y, SAUCER_BEAM_RADIUS, beam);
      this.saucer.update(dt, beam, this.spot.x, host.groundY(this.spot.x, this.spot.y), this.spot.y, SAUCER_BEAM_RADIUS, k > 0 ? -0.5 : 0);
      host.cue('saucerHum', Math.max(0, 0.8 - k * 1.5));
      if (this.leaving > 1.7) this.stop();
      return;
    }
    const arrive = THREE.MathUtils.smootherstep(this.t, 0, 2.6);
    // Slower while somebody rides in its light: it is curious
    this.clock += dt * (this.inside ? 0.45 : 1);
    const c = this.clock;
    this.spot.set(
      -0.6 + 8.2 * Math.sin(c * 0.21) + 1.8 * Math.sin(c * 0.53 + 1),
      0.8 + 3.9 * Math.sin(c * 0.29 + 0.8) + 1.4 * Math.sin(c * 0.61)
    );
    const hx = this.spot.x * 0.55;
    const hz = this.spot.y * 0.5 + 1.2;
    const fly = 1 - arrive;
    p.set(hx - 34 * fly, 7.1 + Math.sin(this.t * 1.3) * 0.16 + 27 * fly * fly, hz + 45 * fly);
    const beam = THREE.MathUtils.smoothstep(this.t, 2.5, 3.2);
    const d = Math.hypot(s.position.x - this.spot.x, s.position.z - this.spot.y);
    this.inside = beam > 0.9 && !s.bailing && d < SAUCER_BEAM_RADIUS;
    if (this.inside) {
      this.held += dt;
      this.tick -= dt;
      if (this.tick <= 0) {
        this.tick = 0.5;
        host.cue('beamTick', this.held / DOGTOWN_ENCOUNTER.ufoHoldSec);
      }
    }
    const glow = beam * (this.inside ? 1.25 : 0.9);
    this.overlay.setBeam(this.spot.x, this.spot.y, SAUCER_BEAM_RADIUS, glow);
    this.saucer.update(dt, glow, this.spot.x, host.groundY(this.spot.x, this.spot.y), this.spot.y, SAUCER_BEAM_RADIUS, fly * 0.35);
    host.cue('saucerHum', arrive * (this.inside ? 1 : 0.7));
    if (this.held >= DOGTOWN_ENCOUNTER.ufoHoldSec && !this.done) {
      this.done = true;
      this.leaving = 0.001;
      host.cue('saucerZip');
      host.report('ufoDone');
    } else if (this.t >= DOGTOWN_ENCOUNTER.ufoSec) {
      this.leaving = 0.001;
      host.cue('saucerZip');
      host.report('ufoGone');
    }
  }
}

// ---------------------------------------------------------------------------
// Sprinkler
// ---------------------------------------------------------------------------

export class SprinklerEncounter {
  public running = false;
  private t = 0;
  private dry = 0;
  private hits = 0;

  constructor(
    private readonly sprinkler: DogtownSprinkler,
    private readonly host: EncounterHost
  ) {}

  public get timeLeft(): number {
    return Math.max(0, DOGTOWN_ENCOUNTER.sprinklerSec - this.t);
  }

  public start(): void {
    this.running = true;
    this.t = this.dry = this.hits = 0;
    this.host.report('sprinklerStart');
  }

  public stop(camera: THREE.Camera): void {
    this.running = false;
    this.host.cue('hiss', 0);
    this.sprinkler.update(0, 0, camera);
  }

  public update(dt: number, camera: THREE.Camera): void {
    if (!this.running) return;
    const { host } = this;
    this.t += dt;
    const S = DOGTOWN_ENCOUNTER.sprinklerSec;
    const power = THREE.MathUtils.smoothstep(this.t, 0, 1.4) * THREE.MathUtils.smoothstep(S - this.t, 0, 1.2);
    this.sprinkler.update(dt, power, camera);
    host.cue('hiss', power);
    this.dry -= dt;
    const p = host.skater.position;
    if (this.dry <= 0 && !host.skater.bailing && this.hits < DOGTOWN_ENCOUNTER.sprinklerMax && this.sprinkler.isWet(p.x, p.y, p.z)) {
      this.dry = 2;
      this.hits++;
      host.cue('splash');
      host.report('sprinklerWet', this.hits);
    }
    if (this.t >= S || (this.hits >= DOGTOWN_ENCOUNTER.sprinklerMax && this.t < S - 1.2)) {
      if (this.t < S - 1.2) this.t = S - 1.2;
      else {
        this.stop(camera);
        host.report('sprinklerEnd', this.hits);
      }
    }
  }
}
