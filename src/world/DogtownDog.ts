import * as THREE from 'three';
import { createSurfaceMaterial, DogModel } from './DogtownModels';

/**
 * The neighbour's bulldog as an actor: it is told where it stands, how fast it runs and what mood it is in, and
 * works out gait, legs, spine, ears and tail itself. Paws are placed on the ground with inverse kinematics, so
 * they follow the pool walls and the planter bank.
 */

export const DOG_SCALE = 1.3;

type LegName = 'FL' | 'FR' | 'RL' | 'RR';

interface Leg {
  front: boolean;
  side: number;
  upper: THREE.Bone;
  lower: THREE.Bone;
  /** Only the hind legs have a long middle foot */
  hock: THREE.Bone | null;
  paw: THREE.Bone;
  d1: THREE.Vector3;
  d2: THREE.Vector3;
  l1: number;
  l2: number;
  /** Paw position on the ground at rest */
  homeX: number;
  homeZ: number;
  walk: number;
  trot: number;
  gallop: number;
}

const damp = (from: number, to: number, rate: number, dt: number): number =>
  from + (to - from) * (1 - Math.exp(-rate * dt));
const smooth = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

export class DogtownDogActor {
  public readonly group = new THREE.Group();
  public readonly position = this.group.position;
  public heading = 0;
  public speed = 0;

  /** 0..1 targets, blended inside */
  public sit = 0;
  public bow = 0;
  public wag = 0;
  public pant = 0;
  /** Something in its mouth */
  public carrying = false;
  public shakeTimer = 0;
  /** Seconds left of an opened mouth */
  public barkTimer = 0;
  public hop = 0;
  public readonly lookAt = new THREE.Vector3();
  public looks = false;

  private readonly mesh: THREE.SkinnedMesh;
  private readonly material: THREE.MeshStandardMaterial;
  private readonly bones = new Map<string, THREE.Bone>();
  private readonly restY: number;
  private readonly legs: Leg[] = [];
  private readonly mouth = new THREE.Group();

  private phase = 0;
  private time = Math.random() * 10;
  private sitB = 0;
  private bowB = 0;
  private wagB = 0;
  private pantB = 0;
  private jawB = 0;
  private gallopB = 0;
  private yawRate = 0;
  private lastHeading = 0;
  private pitch = 0;
  private roll = 0;
  private bodyY = 0;
  private placed = false;
  private headYaw = 0;
  private headPitch = 0;
  private earSwing = 0;
  private earVel = 0;
  private lastBounce = 0;

  private readonly v = Array.from({ length: 8 }, () => new THREE.Vector3());
  private readonly q = Array.from({ length: 4 }, () => new THREE.Quaternion());
  private readonly e = new THREE.Euler();
  private readonly m = new THREE.Matrix4();

  constructor(
    model: DogModel,
    private readonly groundY: (x: number, z: number) => number
  ) {
    this.group.name = 'Dogtown_Dog';
    this.group.scale.setScalar(DOG_SCALE);
    this.group.rotation.order = 'YXZ';
    this.material = createSurfaceMaterial(true);

    const list = model.bones.map((b) => {
      const bone = new THREE.Bone();
      bone.name = b.name;
      this.bones.set(b.name.replace('.', ''), bone);
      return bone;
    });
    let rootBone = list[0];
    model.bones.forEach((b, i) => {
      if (b.parent >= 0) {
        list[i].position.copy(b.rest).sub(model.bones[b.parent].rest);
        list[b.parent].add(list[i]);
      } else {
        list[i].position.copy(b.rest);
        rootBone = list[i];
      }
    });
    this.group.add(rootBone);
    rootBone.updateMatrixWorld(true);
    this.mesh = new THREE.SkinnedMesh(model.geometry, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = true;
    this.mesh.receiveShadow = true;
    this.group.add(this.mesh);
    // Bones are bound in model space, before the group is scaled and moved
    const skeleton = new THREE.Skeleton(
      list,
      model.bones.map((b) => new THREE.Matrix4().makeTranslation(-b.rest.x, -b.rest.y, -b.rest.z))
    );
    this.mesh.bind(skeleton, new THREE.Matrix4());

    this.restY = this.b('hips').position.y;
    const rest = new Map(model.bones.map((b) => [b.name.replace('.', ''), b.rest]));
    const gaits: Record<LegName, [walk: number, trot: number, gallop: number]> = {
      RL: [0, 0.5, 0],
      FL: [0.22, 0, 0.42],
      RR: [0.5, 0, 0.1],
      FR: [0.72, 0.5, 0.54],
    };
    for (const name of ['FL', 'FR', 'RL', 'RR'] as LegName[]) {
      const front = name[0] === 'F';
      const s = name[1];
      const names = front ? [`armU${s}`, `armL${s}`, `armP${s}`] : [`legU${s}`, `legL${s}`, `legH${s}`, `legP${s}`];
      const p = names.map((n) => rest.get(n)!);
      const pawRest = p[p.length - 1];
      this.legs.push({
        front,
        side: s === 'L' ? 1 : -1,
        upper: this.b(names[0]),
        lower: this.b(names[1]),
        hock: front ? null : this.b(names[2]),
        paw: this.b(names[names.length - 1]),
        d1: p[1].clone().sub(p[0]).normalize(),
        d2: p[2].clone().sub(p[1]).normalize(),
        l1: p[1].distanceTo(p[0]),
        l2: p[2].distanceTo(p[1]),
        homeX: pawRest.x,
        homeZ: pawRest.z,
        walk: gaits[name][0],
        trot: gaits[name][1],
        gallop: gaits[name][2],
      });
    }
    // Between the teeth, in head bone space
    this.mouth.position.set(0, -0.075 + 0.033, 0.155 + 0.05);
    this.b('head').add(this.mouth);
  }

  private b(name: string): THREE.Bone {
    const bone = this.bones.get(name);
    if (!bone) throw new Error(`Dog bone missing: ${name}`);
    return bone;
  }

  /** Holds a gnome crosswise in its mouth. The object is placed in metres, standing height `h`. */
  public take(object: THREE.Object3D, h: number): void {
    this.mouth.add(object);
    // A little smaller than on the deck, or it would hide the whole face
    const s = 0.78 / DOG_SCALE;
    object.scale.setScalar(s);
    object.rotation.set(0.5, 0.15, Math.PI / 2 - 0.16);
    // Bitten around the waist
    object.position.set(h * 0.40 * s, -0.045, 0.012);
    this.carrying = true;
  }

  public release(out: THREE.Vector3): void {
    this.mouth.updateWorldMatrix(true, false);
    out.setFromMatrixPosition(this.mouth.matrixWorld);
    this.mouth.clear();
    this.carrying = false;
  }

  /** Forget the last pose, so the next frame starts where the dog is put. */
  public teleport(x: number, z: number, heading: number): void {
    this.position.set(x, this.groundY(x, z), z);
    this.heading = this.lastHeading = heading;
    this.placed = false;
    this.speed = 0;
    this.sitB = this.sit = 0;
    this.bowB = this.bow = 0;
    this.shakeTimer = this.barkTimer = this.hop = 0;
  }

  public update(dt: number): void {
    this.time += dt;
    const S = DOG_SCALE;
    const v = this.speed;
    this.sitB = damp(this.sitB, this.sit, 7, dt);
    this.bowB = damp(this.bowB, this.bow, 8, dt);
    this.wagB = damp(this.wagB, this.wag, 6, dt);
    this.pantB = damp(this.pantB, this.pant, 5, dt);
    this.gallopB = damp(this.gallopB, smooth(2.6, 3.7, v), 6, dt);
    this.shakeTimer = Math.max(0, this.shakeTimer - dt);
    this.barkTimer = Math.max(0, this.barkTimer - dt);
    this.hop = Math.max(0, this.hop - dt);
    const g = this.gallopB;
    const turn = Math.atan2(Math.sin(this.heading - this.lastHeading), Math.cos(this.heading - this.lastHeading));
    this.lastHeading = this.heading;
    if (dt > 0) this.yawRate = damp(this.yawRate, turn / dt, 9, dt);

    const strideLen = S * (0.30 + 0.30 * Math.min(v, 2.2) + 0.21 * Math.max(0, v - 2.2));
    const freq = v / strideLen;
    this.phase = (this.phase + freq * dt) % 1;
    const moving = smooth(0.05, 0.5, v);
    const reach = 0.25 * S;
    const duty = THREE.MathUtils.clamp(reach / strideLen, 0.17, 0.64);
    const cyc = this.phase * Math.PI * 2;

    // --- Stand on the ground under the paws
    const sinH = Math.sin(this.heading);
    const cosH = Math.cos(this.heading);
    const { x, z } = this.position;
    const f = 0.17 * S;
    const r = 0.23 * S;
    const w = 0.12 * S;
    const yF = this.groundY(x + sinH * f, z + cosH * f);
    const yR = this.groundY(x - sinH * r, z - cosH * r);
    const yL = this.groundY(x + cosH * w, z - sinH * w);
    const yRi = this.groundY(x - cosH * w, z + sinH * w);
    const pitchT = -Math.atan2(yF - yR, f + r);
    const rollT = THREE.MathUtils.clamp(Math.atan2(yL - yRi, 2 * w), -0.5, 0.5) * 0.7;
    const yT = (yF * r + yR * f) / (f + r);
    if (!this.placed) {
      this.pitch = pitchT;
      this.roll = rollT;
      this.bodyY = yT;
      this.placed = true;
    }
    this.pitch = damp(this.pitch, pitchT, 14, dt);
    this.roll = damp(this.roll, rollT, 12, dt);
    this.bodyY = damp(this.bodyY, yT, 26, dt);
    const lean = THREE.MathUtils.clamp(-this.yawRate * v * 0.022, -0.3, 0.3);
    const jump = this.hop > 0 ? Math.sin(Math.min(1, this.hop / 0.42) * Math.PI) * 0.22 : 0;
    this.position.y = this.bodyY + jump;
    this.group.rotation.set(this.pitch, this.heading, this.roll + lean);

    // --- Trunk
    const trotBounce = Math.cos(cyc * 2) * 0.010 * moving * (1 - g);
    const gallopBounce = Math.sin(cyc + 0.6) * 0.036 * g;
    const bounce = trotBounce + gallopBounce;
    const breath = Math.sin(this.time * (2.2 + this.pantB * 14)) * (0.004 + 0.007 * this.pantB) * (1 - moving);
    const sit = this.sitB;
    const bow = this.bowB;
    const flex = Math.sin(cyc + 2.2) * 0.26 * g;
    const shake = this.shakeTimer > 0 ? Math.sin(this.time * 62) * Math.min(1, this.shakeTimer * 3) : 0;
    const wagA = Math.sin(this.time * 17) * this.wagB;

    const hips = this.b('hips');
    hips.position.y = this.restY + bounce - 0.185 * sit + 0.012 * bow - 0.018 * smooth(1.5, 5, v) - 0.012 * (1 - moving) * (1 - sit);
    hips.position.z = -0.225 + 0.035 * sit - 0.02 * bow;
    this.rot('hips', -0.66 * sit + 0.40 * bow - flex * 0.55 + Math.sin(cyc + 0.3) * 0.10 * g, wagA * 0.10, shake * 0.16 + wagA * 0.02);
    this.rot('spine', 0.10 * sit - 0.05 * bow + flex * 0.8 + breath, -wagA * 0.08 + THREE.MathUtils.clamp(this.yawRate * 0.05, -0.22, 0.22), shake * 0.22);
    this.rot('chest', 0.14 * sit + 0.10 * bow + flex * 0.35 - breath, THREE.MathUtils.clamp(this.yawRate * 0.05, -0.22, 0.22), shake * 0.26);

    // --- Head follows what it is interested in
    let wantYaw = THREE.MathUtils.clamp(this.yawRate * 0.12, -0.4, 0.4);
    let wantPitch = 0;
    if (this.looks) {
      const dx = this.lookAt.x - x;
      const dz = this.lookAt.z - z;
      const dist = Math.hypot(dx, dz);
      const rel = Math.atan2(dx, dz) - this.heading;
      wantYaw = THREE.MathUtils.clamp(Math.atan2(Math.sin(rel), Math.cos(rel)), -1.35, 1.35);
      wantPitch = THREE.MathUtils.clamp(-Math.atan2(this.lookAt.y - this.position.y - 0.55, Math.max(dist, 0.6)), -0.6, 0.5);
    }
    this.headYaw = damp(this.headYaw, wantYaw, 7, dt);
    this.headPitch = damp(this.headPitch, wantPitch, 7, dt);
    const level = -(this.pitch * 0.7) + 0.42 * sit - 0.46 * bow - flex * 0.55 + (this.carrying ? -0.10 : 0);
    const tilt = this.sitB * Math.sin(this.time * 0.7) * 0.16;
    this.rot('neck', level * 0.5 + this.headPitch * 0.4 - 0.10 * smooth(2, 5, v) * (this.carrying ? 0.4 : -1.2), this.headYaw * 0.45, shake * 0.3);
    this.rot('head', level * 0.5 + this.headPitch * 0.6 - trotBounce * 2.5, this.headYaw * 0.55, shake * 0.5 + tilt);
    const bark = this.barkTimer > 0 ? Math.abs(Math.sin(this.barkTimer * 17)) : 0;
    const jawT = this.carrying ? 0.42 : Math.max(0.30 * this.pantB + 0.05 * this.pantB * Math.sin(this.time * 16), 0.55 * bark);
    this.jawB = damp(this.jawB, jawT, 24, dt);
    this.rot('jaw', this.jawB, 0, shake * 0.15);
    // The tongue lolls out when it is warm and has nothing to carry
    const lick = this.carrying ? 0 : this.pantB;
    this.rot('tongue', 0.95 * lick + Math.sin(this.time * 16) * 0.10 * lick, shake * 0.5 + this.yawRate * 0.05, 0);
    this.b('tongue').scale.set(1, 1, 0.85 + 0.75 * lick);
    this.b('tongue').position.z = 0.090 - (1 - lick) * 0.028;

    // --- Ears flop behind the movement of the head
    const vy = dt > 0 ? (bounce - this.lastBounce) / dt : 0;
    this.lastBounce = bounce;
    const earStep = Math.min(dt, 0.033);
    this.earVel += (-this.earSwing * 190 - this.earVel * 13 - vy * 85 + Math.abs(shake) * 60) * earStep;
    this.earSwing = THREE.MathUtils.clamp(this.earSwing + this.earVel * earStep, -0.7, 0.7);
    const back = 0.45 * smooth(2.5, 5.5, v);
    this.rot('earL', -back, 0, -this.earSwing - shake * 0.7);
    this.rot('earR', -back, 0, this.earSwing - shake * 0.7);

    // --- Tail
    this.rot('tail1', 0.15 - 0.35 * g + this.sitB * 0.3, wagA * 0.75 + Math.sin(cyc) * 0.15 * moving, 0);
    this.rot('tail2', 0.10 - 0.25 * g, Math.sin(this.time * 17 - 0.9) * this.wagB * 0.75 + Math.sin(cyc - 0.8) * 0.2 * moving, 0);

    this.group.updateMatrixWorld(true);
    for (const leg of this.legs) this.placeLeg(leg, { v, strideLen, freq, duty, moving, g, sit, bow });
  }

  private rot(name: string, x: number, y: number, z: number): void {
    this.b(name).quaternion.setFromEuler(this.e.set(x, y, z, 'YXZ'));
  }

  private placeLeg(
    leg: Leg,
    s: { v: number; strideLen: number; freq: number; duty: number; moving: number; g: number; sit: number; bow: number }
  ): void {
    const S = DOG_SCALE;
    const trotW = smooth(0.7, 1.5, s.v) * (1 - s.g);
    const offset = leg.walk * (1 - trotW - s.g) + leg.trot * trotW + leg.gallop * s.g;
    const ph = (this.phase + offset) % 1;
    const sweep = Math.min(s.strideLen * s.duty, 0.34 * S) / S;
    let zOff: number;
    let lift = 0;
    let curl = 0;
    if (ph < s.duty) {
      zOff = sweep * (0.5 - ph / s.duty);
    } else {
      const t = (ph - s.duty) / (1 - s.duty);
      const ease = t * t * (3 - 2 * t);
      zOff = sweep * (-0.5 + ease) - Math.sin(2 * Math.PI * t) * 0.055 * s.g;
      lift = Math.sin(Math.PI * Math.min(1, t * 1.08)) * (0.035 + 0.05 * smooth(1, 4.5, s.v));
      curl = Math.sin(Math.PI * t) * (1 - t * 0.6);
    }
    zOff *= s.moving;
    lift *= s.moving;
    curl *= s.moving;
    const narrow = 1 - 0.32 * smooth(1.5, 4.5, s.v);
    let lx = leg.homeX * narrow;
    let lz = leg.homeZ + zOff + (leg.front ? 0.02 : -0.01) * s.g;
    if (leg.front) {
      lz += 0.085 * s.bow - 0.075 * s.sit;
    } else {
      lx += leg.side * 0.045 * s.sit;
      lz += 0.125 * s.sit;
    }

    // Paw on the real ground below it
    const cosH = Math.cos(this.heading);
    const sinH = Math.sin(this.heading);
    const wx = this.position.x + (lx * cosH + lz * sinH) * S;
    const wz = this.position.z + (-lx * sinH + lz * cosH) * S;
    const ground = this.groundY(wx, wz);
    const jump = this.hop > 0 ? this.position.y - this.bodyY : 0;
    const target = this.v[0].set(wx, ground + lift * S + jump, wz);

    // Ankle above the paw, tipped with the swing. Work in the space of chest or hips from here on.
    const parent = leg.upper.parent!;
    const inv = this.m.copy(parent.matrixWorld).invert();
    target.applyMatrix4(inv);
    parent.getWorldQuaternion(this.q[0]).invert();
    const groundQ = this.group.getWorldQuaternion(this.q[1]).premultiply(this.q[0]);
    const ankle = this.v[1];
    let toe = curl * (leg.front ? 1.25 : 0.9);
    if (leg.front) {
      ankle.set(0, 0.052, -0.004 - 0.016 * curl);
    } else {
      const flat = s.sit;
      const push = THREE.MathUtils.clamp(-zOff * 2.6, -0.35, 0.55);
      ankle.set(0, 0.112 * (1 - 0.62 * flat) - 0.02 * push, -0.018 - 0.075 * flat - 0.05 * push - 0.03 * curl);
      toe += Math.max(0, push) * 0.5;
    }
    ankle.applyQuaternion(groundQ).add(target);

    // Two-bone solution; elbows bend backwards, knees forwards
    const S0 = leg.upper.position;
    const dir = this.v[2].copy(ankle).sub(S0);
    const maxLen = (leg.l1 + leg.l2) * 0.995;
    const dist = THREE.MathUtils.clamp(dir.length(), Math.abs(leg.l1 - leg.l2) + 0.01, maxLen);
    dir.normalize();
    const a = (leg.l1 * leg.l1 - leg.l2 * leg.l2 + dist * dist) / (2 * dist);
    const h = Math.sqrt(Math.max(0, leg.l1 * leg.l1 - a * a));
    const pole = this.v[3].set(leg.side * (leg.front ? 0.25 : 0.12 + 0.5 * s.sit), 0, leg.front ? -1 : 1).applyQuaternion(groundQ);
    pole.addScaledVector(dir, -pole.dot(dir)).normalize();
    const knee = this.v[4].copy(S0).addScaledVector(dir, a).addScaledVector(pole, h);
    const end = this.v[5].copy(S0).addScaledVector(dir, dist);

    const q1 = this.q[2].setFromUnitVectors(leg.d1, this.v[6].copy(knee).sub(S0).normalize());
    leg.upper.quaternion.copy(q1);
    const q2 = this.q[3].setFromUnitVectors(leg.d2, this.v[6].copy(end).sub(knee).normalize());
    leg.lower.quaternion.copy(q1).invert().multiply(q2);

    const foot = this.e.set(toe, 0, 0, 'YXZ');
    if (leg.hock) {
      // Middle foot points from the hock to the paw joint
      const pawJoint = this.v[6].set(0, 0.040, 0.0).applyQuaternion(groundQ).add(target);
      const d3 = this.v[7].copy(leg.paw.position).normalize();
      pawJoint.sub(end).normalize();
      const q3 = q1.setFromUnitVectors(d3, pawJoint);
      leg.hock.quaternion.copy(q2).invert().multiply(q3);
      groundQ.multiply(this.q[0].setFromEuler(foot));
      leg.paw.quaternion.copy(q3).invert().multiply(groundQ);
    } else {
      groundQ.multiply(this.q[0].setFromEuler(foot));
      leg.paw.quaternion.copy(q2).invert().multiply(groundQ);
    }
  }

  public dispose(): void {
    this.group.removeFromParent();
    this.mouth.clear();
    this.mesh.geometry.dispose();
    this.mesh.skeleton.dispose();
    this.material.dispose();
  }
}
