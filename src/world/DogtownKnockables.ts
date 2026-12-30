import * as THREE from 'three';
import { createSurfaceMaterial } from './DogtownModels';

/**
 * Garden things that fly when they are hit: gnomes, flamingos, a dustbin, a watering can, pots and paint
 * buckets. Each one is a small rigid body whose hull points collide with the park heightfield and the fences.
 * The simulation runs in fixed steps, so a hit looks the same at 30, 60 and 144 frames per second.
 */

export type KnockSound = 'clay' | 'metal' | 'plastic' | 'tin';

interface ShapeDef {
  model: string;
  sound: KnockSound;
  mass: number;
  /** Height of the centre of mass above the foot */
  com: number;
  height: number;
  /** Radius that the skater touches */
  hit: number;
  /** Hull as rings [radius, height] */
  rings: Array<[r: number, y: number]>;
  bounce: number;
}

const GNOME: Omit<ShapeDef, 'model'> = {
  sound: 'clay', mass: 3.2, com: 0.19, height: 0.52, hit: 0.2, bounce: 0.28,
  rings: [[0.115, 0], [0.13, 0.17], [0.07, 0.36], [0.012, 0.52]],
};
const POT: Omit<ShapeDef, 'model'> = {
  sound: 'clay', mass: 4, com: 0.13, height: 0.4, hit: 0.24, bounce: 0.24,
  rings: [[0.105, 0], [0.158, 0.23], [0.1, 0.4]],
};
const BUCKET: Omit<ShapeDef, 'model'> = {
  sound: 'tin', mass: 2, com: 0.11, height: 0.232, hit: 0.17, bounce: 0.36,
  rings: [[0.099, 0], [0.101, 0.228]],
};

const SHAPES = {
  gnomeA: { model: 'Gnome_A', ...GNOME },
  gnomeB: { model: 'Gnome_B', ...GNOME },
  gnomeC: { model: 'Gnome_C', ...GNOME },
  flamingo: {
    model: 'Flamingo', sound: 'plastic', mass: 1.1, com: 0.36, height: 0.94, hit: 0.24, bounce: 0.42,
    rings: [[0.158, 0], [0.12, 0.52], [0.16, 0.62], [0.05, 0.94]],
  },
  bin: {
    model: 'Bin', sound: 'metal', mass: 6.5, com: 0.3, height: 0.67, hit: 0.32, bounce: 0.34,
    rings: [[0.2, 0], [0.235, 0.45], [0.252, 0.6], [0.05, 0.67]],
  },
  can: {
    model: 'WateringCan', sound: 'tin', mass: 1.6, com: 0.11, height: 0.32, hit: 0.24, bounce: 0.34,
    rings: [[0.105, 0], [0.108, 0.19], [0.05, 0.32]],
  },
  agave: { model: 'Pot_Agave', ...POT },
  geranium: { model: 'Pot_Geranium', ...POT },
  bucketA: { model: 'Bucket_A', ...BUCKET },
  bucketB: { model: 'Bucket_B', ...BUCKET },
  bucketC: { model: 'Bucket_C', ...BUCKET },
} satisfies Record<string, ShapeDef>;

type ShapeId = keyof typeof SHAPES;

/** Beside the flow lines, ramps, spawn and the neighbour's ring: hitting one is a choice. `up` = stacked height */
export const DOGTOWN_KNOCKABLE_SPOTS: ReadonlyArray<{ shape: ShapeId; x: number; z: number; yaw: number; up?: number }> = [
  { shape: 'gnomeA', x: 17.7, z: -10.3, yaw: -0.9 },
  { shape: 'gnomeB', x: -13.4, z: 9.9, yaw: 2.4 },
  { shape: 'gnomeC', x: 10.6, z: 9.6, yaw: -2.6 },
  { shape: 'flamingo', x: -1.5, z: -9.4, yaw: 0.6 },
  { shape: 'flamingo', x: 13.4, z: 5.8, yaw: -1.5 },
  { shape: 'bin', x: 11.6, z: -11.9, yaw: 0.4 },
  { shape: 'can', x: -17.0, z: 8.4, yaw: 1.2 },
  { shape: 'agave', x: -8.0, z: -8.3, yaw: 0 },
  { shape: 'geranium', x: 5.4, z: 9.5, yaw: 1 },
  { shape: 'bucketA', x: -6.6, z: 9.6, yaw: 0.3 },
  { shape: 'bucketB', x: -6.62, z: 9.59, yaw: 1.4, up: 0.2325 },
  { shape: 'bucketC', x: -6.58, z: 9.61, yaw: -0.8, up: 0.465 },
];

export const DOGTOWN_KNOCK = {
  basePoints: 50,
  maxMultiplier: 5,
  chainSec: 3.2,
  chaosPoints: 1000,
  chaosRepeatPoints: 300,
  /** After this many full rounds single hits only pay `lowPoints` */
  fullRounds: 2,
  lowPoints: 10,
} as const;

const STEP = 1 / 120;
const MAX_STEPS = 8;
const GRAVITY = 9.81;
const FENCE_X = 20.42;
const FENCE_Z = 18.4;
const HULL_SIDES = 7;
const MIN_HIT_SPEED = 1.1;
const RETURN_AFTER_SEC = 18;

interface Body {
  index: number;
  def: ShapeDef;
  /** Instance in the shared batch, and its geometry for the dog's mouth */
  slot: number;
  geometry: THREE.BufferGeometry;
  home: THREE.Vector3;
  homeQ: THREE.Quaternion;
  hull: Float32Array;
  invMass: number;
  invI: THREE.Vector3;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  omega: THREE.Vector3;
  quat: THREE.Quaternion;
  awake: boolean;
  quiet: number;
  age: number;
  /** Already moved from its place and not yet back */
  displaced: boolean;
  idle: number;
  cooldown: number;
  /** Lay on or against another thing in the last step */
  propped: boolean;
  /** Carried away by the dog */
  taken: boolean;
}

export interface KnockEvent {
  points: number;
  multiplier: number;
  /** Things knocked in this round */
  count: number;
  total: number;
  chaos: boolean;
  chaosPoints: number;
  x: number;
  y: number;
  z: number;
}

export interface DogtownKnockablesOptions {
  scene: THREE.Scene;
  camera: THREE.Camera;
  models: Map<string, THREE.BufferGeometry>;
  sampleGroundY: (x: number, z: number) => number;
  onKnock: (ev: KnockEvent) => void;
  onSound: (sound: KnockSound, strength: number) => void;
  onDust: (x: number, y: number, z: number, strength: number) => void;
}

export class DogtownKnockables {
  /** All of them in one draw call */
  public readonly batch: THREE.BatchedMesh;
  public readonly bodies: Body[] = [];
  private readonly material = createSurfaceMaterial(false);
  private accumulator = 0;
  private readonly counted = new Set<number>();
  private chain = 0;
  private chainTimer = 0;
  private rounds = 0;
  private soundGap = 0;
  private hasPrev = false;
  private readonly prev = new THREE.Vector3();

  private readonly r = new THREE.Vector3();
  private readonly n = new THREE.Vector3();
  private readonly rv = new THREE.Vector3();
  private readonly t = new THREE.Vector3();
  private readonly c = new THREE.Vector3();
  private readonly w = new THREE.Vector3();
  private readonly pose = new THREE.Matrix4();
  private readonly dq = new THREE.Quaternion();
  private readonly iq = new THREE.Quaternion();
  private readonly frustum = new THREE.Frustum();
  private readonly viewProj = new THREE.Matrix4();
  private readonly sphere = new THREE.Sphere();
  private readonly event: KnockEvent = {
    points: 0, multiplier: 1, count: 0, total: 0, chaos: false, chaosPoints: 0, x: 0, y: 0, z: 0,
  };

  constructor(private readonly opts: DogtownKnockablesOptions) {
    let vertices = 0;
    let indices = 0;
    opts.models.forEach((g) => {
      vertices += g.getAttribute('position').count;
      indices += g.index!.count;
    });
    const batch = new THREE.BatchedMesh(DOGTOWN_KNOCKABLE_SPOTS.length, vertices, indices, this.material);
    this.batch = batch;
    batch.name = 'Dogtown_Knockables';
    // Culling or sorting single things would upload a new list every frame, which costs more than it saves
    batch.sortObjects = false;
    batch.perObjectFrustumCulled = false;
    batch.frustumCulled = false;
    batch.castShadow = true;
    batch.receiveShadow = true;
    const shapes = new Map<string, number>();
    opts.models.forEach((g, name) => shapes.set(name, batch.addGeometry(g)));
    DOGTOWN_KNOCKABLE_SPOTS.forEach((spot, index) => {
      const def: ShapeDef = SHAPES[spot.shape];
      const geometry = opts.models.get(def.model);
      if (!geometry) return;
      const slot = batch.addInstance(shapes.get(def.model)!);
      const hull: number[] = [];
      for (const [radius, y] of def.rings) {
        for (let i = 0; i < HULL_SIDES; i++) {
          const a = (i / HULL_SIDES) * Math.PI * 2;
          hull.push(Math.sin(a) * radius, y - def.com, Math.cos(a) * radius);
        }
      }
      const rMean = def.rings.reduce((s, q) => s + q[0], 0) / def.rings.length + 0.02;
      const side = (def.mass * (3 * rMean * rMean + def.height * def.height)) / 12;
      const axis = 0.55 * def.mass * rMean * rMean;
      const home = new THREE.Vector3(
        spot.x,
        opts.sampleGroundY(spot.x, spot.z) + def.com + (spot.up ?? 0),
        spot.z
      );
      const homeQ = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), spot.yaw);
      const body: Body = {
        index, def, slot, geometry, home, homeQ,
        hull: new Float32Array(hull),
        invMass: 1 / def.mass,
        invI: new THREE.Vector3(1 / side, 1 / axis, 1 / side),
        pos: home.clone(),
        vel: new THREE.Vector3(),
        omega: new THREE.Vector3(),
        quat: homeQ.clone(),
        awake: false, quiet: 0, age: 0, displaced: false, idle: 0, cooldown: 0, propped: false, taken: false,
      };
      this.syncMesh(body);
      this.bodies.push(body);
    });
    opts.scene.add(batch);
  }

  private syncMesh(b: Body): void {
    this.c.set(0, -b.def.com, 0).applyQuaternion(b.quat).add(b.pos);
    // The body's origin is its centre of mass, the model's is its foot
    this.batch.setMatrixAt(b.slot, this.pose.compose(this.c, b.quat, this.w.set(1, 1, 1)));
  }

  public getProgress(): { count: number; total: number; chain: number } {
    return { count: this.counted.size, total: this.bodies.length, chain: this.chain };
  }

  public update(dt: number, skater: THREE.Vector3, opts: { isActive: boolean; isScoring: boolean; isBailing: boolean }): number {
    this.soundGap = Math.max(0, this.soundGap - dt);
    if (this.chainTimer > 0) {
      this.chainTimer -= dt;
      if (this.chainTimer <= 0) this.chain = 0;
    }
    let drag = 0;
    if (dt > 1e-5 && this.hasPrev && opts.isActive && !opts.isBailing) {
      const dx = skater.x - this.prev.x;
      const dz = skater.z - this.prev.z;
      const dist = Math.hypot(dx, dz);
      // A longer hop than any ride is a respawn
      if (dist < 1.2) drag = this.sweep(this.prev, skater, dist / dt, 0.4, opts.isScoring, true);
    }
    this.prev.copy(skater);
    this.hasPrev = true;

    this.accumulator = Math.min(this.accumulator + dt, STEP * MAX_STEPS);
    while (this.accumulator >= STEP) {
      this.accumulator -= STEP;
      for (const b of this.bodies) if (b.awake && !b.taken) this.simulate(b);
      this.collidePairs();
    }

    this.frustum.setFromProjectionMatrix(
      this.viewProj.multiplyMatrices(this.opts.camera.projectionMatrix, this.opts.camera.matrixWorldInverse)
    );
    for (const b of this.bodies) {
      if (b.cooldown > 0) b.cooldown -= dt;
      if (b.awake) this.syncMesh(b);
      else if (b.displaced) {
        b.idle += dt;
        if (b.idle > RETURN_AFTER_SEC && this.isHidden(b, skater)) this.goHome(b);
      }
    }
    return drag;
  }

  /** Neither where it lies nor where it belongs may be in view. */
  private isHidden(b: Body, skater: THREE.Vector3): boolean {
    for (const p of [b.pos, b.home]) {
      if (p.distanceToSquared(skater) < 49) return false;
      this.sphere.set(p, b.def.height + 0.4);
      if (this.frustum.intersectsSphere(this.sphere)) return false;
    }
    return true;
  }

  private goHome(b: Body): void {
    b.pos.copy(b.home);
    b.quat.copy(b.homeQ);
    b.vel.set(0, 0, 0);
    b.omega.set(0, 0, 0);
    b.awake = b.displaced = b.taken = false;
    b.idle = b.quiet = b.age = 0;
    this.batch.setVisibleAt(b.slot, true);
    this.syncMesh(b);
  }

  /** Hits everything along the way from `a` to `p`. Returns how much of its speed the rider loses. */
  private sweep(a: THREE.Vector3, p: THREE.Vector3, speed: number, reach: number, scoring: boolean, rider: boolean): number {
    let drag = 0;
    const sx = p.x - a.x;
    const sz = p.z - a.z;
    const len2 = sx * sx + sz * sz;
    for (const b of this.bodies) {
      if (b.taken || b.cooldown > 0) continue;
      const u = len2 > 1e-8 ? THREE.MathUtils.clamp(((b.pos.x - a.x) * sx + (b.pos.z - a.z) * sz) / len2, 0, 1) : 1;
      let ox = b.pos.x - (a.x + sx * u);
      let oz = b.pos.z - (a.z + sz * u);
      const d = Math.hypot(ox, oz);
      const touch = reach + b.def.hit;
      if (d > touch) continue;
      // Boards that sail over it do not count
      if (p.y > b.pos.y + b.def.height * 0.5 + 0.12 || p.y < b.pos.y - 1.6) continue;
      if (d > 1e-4) {
        ox /= d;
        oz /= d;
      } else {
        ox = 1;
        oz = 0;
      }
      const inv = speed > 0.01 && len2 > 1e-8 ? 1 / Math.sqrt(len2) : 0;
      const dirX = sx * inv;
      const dirZ = sz * inv;
      const wasUp = !b.displaced;
      b.awake = true;
      b.displaced = true;
      b.quiet = b.age = b.idle = 0;
      if (speed < MIN_HIT_SPEED) {
        // Rolled against it: it only tips over
        b.vel.x += ox * 0.9;
        b.vel.z += oz * 0.9;
        b.omega.set(oz * 2.2, 0, -ox * 2.2);
        b.cooldown = 0.35;
        if (wasUp && rider) this.count(b, scoring);
        continue;
      }
      const heavy = 1 / (1 + b.def.mass * 0.045);
      const v = Math.min(9, speed * (1.02 + Math.random() * 0.22) + 0.7) * heavy;
      let hx = dirX * 0.72 + ox * 0.45 + (Math.random() - 0.5) * 0.16;
      let hz = dirZ * 0.72 + oz * 0.45 + (Math.random() - 0.5) * 0.16;
      const hl = Math.hypot(hx, hz) || 1;
      hx /= hl;
      hz /= hl;
      const lift = (1.1 + speed * 0.34 + Math.random() * 0.8) * heavy + (b.def.sound === 'plastic' ? 0.6 : 0);
      b.vel.set(hx * v, lift, hz * v);
      const spin = Math.min(15, 2.2 + v * 1.5);
      b.omega.set(hz * spin + (Math.random() - 0.5) * 3, (Math.random() - 0.5) * 7, -hx * spin + (Math.random() - 0.5) * 3);
      b.cooldown = 0.6;
      this.opts.onSound(b.def.sound, Math.min(1, 0.45 + speed * 0.09));
      this.opts.onDust(b.pos.x, b.pos.y - b.def.com + 0.05, b.pos.z, 0.5);
      if (rider) {
        drag = Math.max(drag, 0.012 + b.def.mass * 0.003);
        if (wasUp) this.count(b, scoring);
      }
    }
    return drag;
  }

  /** Something else runs through the yard (the dog): things fall, nobody scores. */
  public pushFrom(a: THREE.Vector3, p: THREE.Vector3, speed: number): void {
    if (speed > 0.4 && a.distanceToSquared(p) < 1) this.sweep(a, p, speed * 0.6, 0.18, false, false);
  }

  private count(b: Body, scoring: boolean): void {
    if (!scoring || this.counted.has(b.index)) return;
    this.counted.add(b.index);
    this.chain = this.chainTimer > 0 ? this.chain + 1 : 1;
    this.chainTimer = DOGTOWN_KNOCK.chainSec;
    const { fullRounds, basePoints, lowPoints, maxMultiplier, chaosPoints, chaosRepeatPoints } = DOGTOWN_KNOCK;
    const e = this.event;
    e.multiplier = Math.min(maxMultiplier, this.chain);
    e.points = this.rounds < fullRounds ? basePoints * e.multiplier : lowPoints;
    e.count = this.counted.size;
    e.total = this.bodies.length;
    e.chaos = e.count >= e.total;
    e.chaosPoints = e.chaos ? (this.rounds === 0 ? chaosPoints : this.rounds < fullRounds ? chaosRepeatPoints : 0) : 0;
    e.x = b.pos.x;
    e.y = b.pos.y;
    e.z = b.pos.z;
    if (e.chaos) {
      this.rounds++;
      this.counted.clear();
    }
    this.opts.onKnock(e);
  }

  /** Earthquake: everything still standing within the wave hops, most of it falls. */
  public shakeAt(waveX: number, halfWidth: number): void {
    for (const b of this.bodies) {
      if (b.taken || b.cooldown > 0 || Math.abs(b.pos.x - waveX) > halfWidth) continue;
      b.awake = b.displaced = true;
      b.quiet = b.age = b.idle = 0;
      b.cooldown = 1.2;
      const a = Math.random() * Math.PI * 2;
      b.vel.set(0.5 + Math.random() * 0.7, 1.3 + Math.random() * 1.2, (Math.random() - 0.5) * 0.9);
      b.omega.set(Math.sin(a) * (2 + Math.random() * 3), (Math.random() - 0.5) * 4, Math.cos(a) * (2 + Math.random() * 3));
      this.opts.onSound(b.def.sound, 0.35);
    }
  }

  // --- Gnome for the dog ---------------------------------------------------------------------------------------

  /** Nearest gnome that is not carried; -1 if there is none. */
  public findGnome(x: number, z: number): number {
    let best = -1;
    let bestD = Infinity;
    for (let i = 0; i < 3; i++) {
      const b = this.bodies[i];
      if (!b || b.taken) continue;
      // One that still stands is easier to grab than one in the pool
      const d = Math.hypot(b.pos.x - x, b.pos.z - z) + (b.displaced ? 8 : 0) + (b.pos.y < -0.4 ? 12 : 0);
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    return best;
  }

  public gnomeModel(): { geometry: THREE.BufferGeometry; material: THREE.Material; height: number } {
    const b = this.bodies[0];
    return { geometry: b.geometry, material: this.material, height: b.def.height };
  }

  public takeGnome(i: number): { geometry: THREE.BufferGeometry; material: THREE.Material; height: number } {
    const b = this.bodies[i];
    b.taken = true;
    b.awake = false;
    b.displaced = true;
    this.batch.setVisibleAt(b.slot, false);
    return { geometry: b.geometry, material: this.material, height: b.def.height };
  }

  public dropGnome(i: number, at: THREE.Vector3, vx: number, vz: number): void {
    const b = this.bodies[i];
    b.taken = false;
    this.batch.setVisibleAt(b.slot, true);
    b.awake = true;
    b.displaced = true;
    b.idle = b.quiet = b.age = 0;
    b.cooldown = 1.5;
    b.pos.copy(at);
    b.pos.y = Math.max(b.pos.y, this.opts.sampleGroundY(at.x, at.z) + 0.2);
    b.quat.setFromEuler(new THREE.Euler(0.4, 0, 1.2));
    b.vel.set(vx, 1.2, vz);
    b.omega.set(1, 2, -3);
    this.syncMesh(b);
  }

  /** The dog kept it: it comes back like everything else, out of view. */
  public loseGnome(i: number): void {
    const b = this.bodies[i];
    if (!b?.taken) return;
    b.idle = 0;
    b.pos.set(21.5, -5, b.home.z);
    // It cannot be knocked over meanwhile, so it must not block a full round
    this.counted.add(i);
  }

  // --- Physics -------------------------------------------------------------------------------------------------

  private groundNormal(x: number, z: number, out: THREE.Vector3): void {
    const e = 0.1;
    const g = this.opts.sampleGroundY;
    out.set((g(x - e, z) - g(x + e, z)) / (2 * e), 1, (g(x, z - e) - g(x, z + e)) / (2 * e)).normalize();
  }

  /** Torque impulse r x j through the inverse inertia in world axes, added to the spin. */
  private addSpin(b: Body, r: THREE.Vector3, j: THREE.Vector3): void {
    this.c.crossVectors(r, j).applyQuaternion(this.iq);
    this.c.multiply(b.invI).applyQuaternion(b.quat);
    b.omega.add(this.c);
  }

  private invEffectiveMass(b: Body, r: THREE.Vector3, dir: THREE.Vector3): number {
    this.c.crossVectors(r, dir).applyQuaternion(this.iq).multiply(b.invI).applyQuaternion(b.quat);
    this.w.crossVectors(this.c, r);
    return b.invMass + this.w.dot(dir);
  }

  private resolve(b: Body, n: THREE.Vector3): number {
    const { r, rv, t } = this;
    rv.crossVectors(b.omega, r).add(b.vel);
    const vn = rv.dot(n);
    if (vn >= 0) return 0;
    const e = vn < -0.9 ? b.def.bounce : 0;
    const jn = (-(1 + e) * vn) / this.invEffectiveMass(b, r, n);
    t.copy(rv).addScaledVector(n, -vn);
    const vt = t.length();
    // Normal impulse
    this.rv.copy(n).multiplyScalar(jn);
    b.vel.addScaledVector(this.rv, b.invMass);
    this.addSpin(b, r, this.rv);
    if (vt > 1e-4) {
      t.multiplyScalar(1 / vt);
      const jt = Math.min(vt / this.invEffectiveMass(b, r, t), 0.52 * jn);
      this.rv.copy(t).multiplyScalar(-jt);
      b.vel.addScaledVector(this.rv, b.invMass);
      this.addSpin(b, r, this.rv);
    }
    return -vn;
  }

  private simulate(b: Body): void {
    b.age += STEP;
    b.vel.y -= GRAVITY * STEP;
    const sp = b.vel.length();
    if (sp > 12) b.vel.multiplyScalar(12 / sp);
    const om = b.omega.length();
    if (om > 24) b.omega.multiplyScalar(24 / om);
    b.pos.addScaledVector(b.vel, STEP);
    this.dq.set(b.omega.x * STEP * 0.5, b.omega.y * STEP * 0.5, b.omega.z * STEP * 0.5, 0).multiply(b.quat);
    b.quat.set(b.quat.x + this.dq.x, b.quat.y + this.dq.y, b.quat.z + this.dq.z, b.quat.w + this.dq.w).normalize();
    this.iq.copy(b.quat).invert();

    const g = this.opts.sampleGroundY;
    let touching = 0;
    let hit = 0;
    let deepest = 0;
    let push = 0;
    let haveNormal = false;
    const { n, r, hull } = { n: this.n, r: this.r, hull: b.hull };
    // Fence boards and house front
    let wallX = 0;
    let wallZ = 0;
    for (let i = 0; i < hull.length; i += 3) {
      r.set(hull[i], hull[i + 1], hull[i + 2]).applyQuaternion(b.quat);
      const px = b.pos.x + r.x;
      const pz = b.pos.z + r.z;
      const depth = g(px, pz) - (b.pos.y + r.y);
      if (depth > 0) {
        touching++;
        if (!haveNormal) {
          this.groundNormal(b.pos.x + r.x * 0.5, b.pos.z + r.z * 0.5, n);
          haveNormal = true;
        }
        hit = Math.max(hit, this.resolve(b, n));
        if (depth > deepest) {
          deepest = depth;
          push = depth * n.y;
        }
      }
      if (Math.abs(px) > FENCE_X) wallX = Math.abs(px) - FENCE_X > Math.abs(wallX) ? px - Math.sign(px) * FENCE_X : wallX;
      if (Math.abs(pz) > FENCE_Z) wallZ = Math.abs(pz) - FENCE_Z > Math.abs(wallZ) ? pz - Math.sign(pz) * FENCE_Z : wallZ;
    }
    if (deepest > 0.003) b.pos.addScaledVector(n, Math.min(0.06, (push - 0.002) * 0.45));
    if (wallX !== 0) {
      b.pos.x -= wallX;
      if (b.vel.x * wallX > 0) {
        hit = Math.max(hit, Math.abs(b.vel.x));
        b.vel.x *= -0.35;
        b.omega.multiplyScalar(0.8);
      }
    }
    if (wallZ !== 0) {
      b.pos.z -= wallZ;
      if (b.vel.z * wallZ > 0) {
        hit = Math.max(hit, Math.abs(b.vel.z));
        b.vel.z *= -0.35;
        b.omega.multiplyScalar(0.8);
      }
    }
    if (hit > 1.1 && this.soundGap <= 0) {
      this.soundGap = 0.07;
      this.opts.onSound(b.def.sound, Math.min(0.8, hit * 0.13));
    }
    if (touching > 0) {
      // Rolling resistance grows with time, so nothing trundles on for ever
      const k = 1.1 + b.age * 0.35;
      b.omega.multiplyScalar(Math.exp(-k * STEP));
      b.vel.multiplyScalar(Math.exp(-0.25 * k * STEP));
    }
    const calm = b.vel.lengthSq() < 0.012 && b.omega.lengthSq() < 0.09;
    const held = touching > 0 || b.propped;
    b.propped = false;
    b.quiet = held && calm ? b.quiet + STEP : 0;
    if (b.quiet > 0.35 || (b.age > 11 && held)) {
      b.awake = false;
      b.vel.set(0, 0, 0);
      b.omega.set(0, 0, 0);
      this.syncMesh(b);
    }
  }

  /** Flying things push each other; a resting one that is hit joins in. */
  private collidePairs(): void {
    const list = this.bodies;
    for (let i = 0; i < list.length; i++) {
      const a = list[i];
      if (!a.awake || a.taken) continue;
      for (let j = 0; j < list.length; j++) {
        const b = list[j];
        if (j === i || b.taken || (b.awake && j < i)) continue;
        const ra = a.def.hit * 0.8;
        const rb = b.def.hit * 0.8;
        this.t.copy(b.pos).sub(a.pos);
        const d = this.t.length();
        if (d >= ra + rb || d < 1e-4) continue;
        this.t.multiplyScalar(1 / d);
        const rel = this.rv.copy(a.vel).sub(b.vel).dot(this.t);
        if (!b.awake) {
          if (rel < 0.8) {
            // Leaning against something that rests
            a.propped = true;
            a.pos.addScaledVector(this.t, (d - ra - rb) * 0.3);
            continue;
          }
          b.awake = b.displaced = true;
          b.quiet = b.age = b.idle = 0;
          b.omega.set(this.t.z * 4, 0, -this.t.x * 4);
        }
        a.propped = b.propped = true;
        const total = a.invMass + b.invMass;
        if (rel > 0) {
          const jn = (1.25 * rel) / total;
          a.vel.addScaledVector(this.t, -jn * a.invMass);
          b.vel.addScaledVector(this.t, jn * b.invMass);
        }
        const fix = ((ra + rb - d) * 0.4) / total;
        a.pos.addScaledVector(this.t, -fix * a.invMass);
        b.pos.addScaledVector(this.t, fix * b.invMass);
      }
    }
  }

  public resetSession(): void {
    for (const b of this.bodies) this.goHome(b);
    this.counted.clear();
    this.chain = this.chainTimer = this.rounds = this.accumulator = 0;
    this.hasPrev = false;
  }

  public dispose(): void {
    this.batch.removeFromParent();
    this.batch.dispose();
    this.opts.models.forEach((g) => g.dispose());
    this.material.dispose();
  }
}
