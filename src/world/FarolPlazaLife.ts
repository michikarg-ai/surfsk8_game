import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { resolveAssetUrl } from '../utils/assetUrl';
import { disposeMerged, mergeRigid } from '../render/mergeRigid';
import { IS_PHONE } from '../utils/device';
import { registerDetailLevels } from '../render/prewarm';
import { acquireFarolPeopleModels, clusterVertices, FarolContactShadows, FarolPerson, FarolPersonLook, TripodGrip } from './FarolPeople';

export interface FarolPlazaLifeOptions {
  scene: THREE.Scene;
  camera: THREE.Camera;
  sampleGroundY: (x: number, z: number) => number;
  plazaCenter?: { x: number; z: number };
}

export interface FarolPlazaLifeHandle {
  group: THREE.Group;
  update: (elapsed: number, dt: number, skaterPos?: THREE.Vector3) => void;
  resolveCarCollision?: (pos: THREE.Vector3) => void;
  dispose: () => void;
}

interface Vec2 {
  x: number;
  z: number;
}

interface PhotographerSpec {
  look: FarolPersonLook;
  /** Relative to the plaza centre */
  offsetX: number;
  offsetZ: number;
  baseYaw: number;
  panAmp: number;
  panSpeed: number;
  panPhase: number;
  flashIntervalBase: number;
  firstFlashDelay: number;
}

interface PhotographerInstance {
  root: THREE.Group; // the tripod
  person: FarolPerson | null;
  grip: TripodGrip;
  headRig: THREE.Group;
  spec: PhotographerSpec;
  x: number;
  z: number;
  flashSprite: THREE.Sprite;
  flashMaterial: THREE.SpriteMaterial;
  flashLight: THREE.PointLight;
  flashTimer: number;
  flashLife: number;
}

interface CarInstance {
  root: THREE.Group; // midway between the axles, yaw only
  body: THREE.Group; // sprung body: leans and dives, wheels stay on the ground
  steer: THREE.Group[]; // FL, FR, RL, RR: steer pivots, parents of the spinning wheels
  wheels: (THREE.Object3D | null)[];
  steeringWheel: THREE.Object3D | null;
  driverHead: THREE.Object3D | null;
  brakeMat: THREE.MeshStandardMaterial | null;
  indicatorLeftMat: THREE.MeshStandardMaterial | null;
  indicatorRightMat: THREE.MeshStandardMaterial | null;
  s: number; // distance of the rear axle along the route
  speed: number;
  parkTimer: number; // > 0 while parked
  waitTimer: number; // how long the driver has been held up by the skater
  brakeHold: number;
  roll: number;
  rollVel: number;
  pitch: number;
  pitchVel: number;
  headYaw: number;
  worldX: number;
  worldY: number;
  worldZ: number;
  yaw: number;
}

/** Closed route of the rear axle, sampled every CAR_ROUTE_STEP metres. */
interface CarRoute {
  count: number;
  step: number;
  length: number;
  parkS: number;
  x: Float32Array;
  z: Float32Array;
  yaw: Float32Array; // unwrapped
  curvature: Float32Array; // d(yaw)/ds, positive = turning left
  speed: Float32Array; // comfortable speed, already braking for bends and the parking spot
}

/** Camera axis above the foot of the tripod, and how far behind it the photographer stands */
const TRIPOD_CAMERA_Y = 1.62;
const TRIPOD_STAND_OFF = 0.43;
const FLASH_SECONDS = 0.16;

const DEFAULT_PLAZA_CENTER: Vec2 = { x: 0.0, z: 35.5 };

// Vintage wagon: keep in step with scripts/generate_farol_vintage_car.py
const CAR_HALF_WIDTH = 0.86;
const CAR_HALF_LENGTH = 2.02;
const SKATER_COLLISION_MARGIN = 0.45;
const CAR_WHEEL_RADIUS = 0.31;
const CAR_WHEELBASE_HALF = 1.24;
const CAR_TRACK_HALF = 0.69;
const CAR_BODY_PIVOT_Y = 0.35;
const CAR_WHEEL_NAMES = ['Wheel_FL', 'Wheel_FR', 'Wheel_RL', 'Wheel_RR'];
// The car faces +Z, so its left side is +X
const CAR_WHEEL_X = [CAR_TRACK_HALF, -CAR_TRACK_HALF, CAR_TRACK_HALF, -CAR_TRACK_HALF];
const CAR_WHEEL_Z = [CAR_WHEELBASE_HALF, CAR_WHEELBASE_HALF, -CAR_WHEELBASE_HALF, -CAR_WHEELBASE_HALF];

// Rear axle route relative to the plaza centre: one lap of the roundabout (counter-clockwise, as in Portugal),
// then a second one that pulls over at the west edge, between shuttle pad and photographer, facing the gate wall.
const CAR_ROUTE_KNOTS: readonly (readonly [number, number])[] = [
  [5.99, -0.62], [5.04, -3.49], [2.71, -5.41], [-1.55, -5.5], [-4.84, -2.5], [-5.46, 0.8], [-4.58, 3.45], [-2.29, 5.6],
  [2.44, 5.94], [5.35, 3.57], [6.2, 0.44], [5.36, -2.71], [2.79, -5.21], [-1.37, -5.69], [-3.78, -4.19], [-6.82, -0.47],
  [-7.0, 1.2], [-6.9, 2.94], [-6.36, 4.29], [-3.65, 6.29], [0.68, 6.25], [2.93, 5.18], [5.15, 2.81],
];
const CAR_PARK_KNOT = 16;
const CAR_ROUTE_STEP = 0.1;
const CAR_PARK_SECONDS = 24;
const CAR_CRUISE_SPEED = 3.4;
const CAR_COMFORT_LATERAL = 1.6; // m/s^2 through bends
const CAR_COMFORT_BRAKE = 0.9;
const CAR_ACCEL = 0.95;
const CAR_HARD_BRAKE = 4.5;

function createFlashTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const half = size * 0.5;

  const grad = ctx.createRadialGradient(half, half, 0, half, half, half);
  grad.addColorStop(0.0, 'rgba(255, 255, 255, 1.0)');
  grad.addColorStop(0.14, 'rgba(240, 248, 255, 0.92)');
  grad.addColorStop(0.35, 'rgba(205, 232, 255, 0.35)');
  grad.addColorStop(1.0, 'rgba(180, 220, 255, 0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  // Subtle crisp 4-point lens flare cross
  ctx.save();
  ctx.translate(half, half);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.75)';
  ctx.beginPath();
  ctx.ellipse(0, 0, half * 0.92, 2.2, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.ellipse(0, 0, 2.2, half * 0.92, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

function createGlowTexture(innerRgba: string, midRgba: string): THREE.CanvasTexture {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const half = size * 0.5;

  const grad = ctx.createRadialGradient(half, half, 0, half, half, half);
  grad.addColorStop(0.0, innerRgba);
  grad.addColorStop(0.4, midRgba);
  grad.addColorStop(1.0, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

function shortestAngleDelta(from: number, to: number): number {
  let delta = (to - from) % (Math.PI * 2);
  if (delta > Math.PI) delta -= Math.PI * 2;
  if (delta < -Math.PI) delta += Math.PI * 2;
  return delta;
}

function buildResourceTracker() {
  const geometries: THREE.BufferGeometry[] = [];
  const materials: THREE.Material[] = [];
  const textures: THREE.Texture[] = [];

  const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => {
    geometries.push(g);
    return g;
  };
  const trackMat = <T extends THREE.Material>(m: T): T => {
    materials.push(m);
    return m;
  };
  const trackTex = <T extends THREE.Texture>(t: T): T => {
    textures.push(t);
    return t;
  };
  const disposeAll = () => {
    for (const g of geometries) g.dispose();
    for (const m of materials) m.dispose();
    for (const t of textures) t.dispose();
    geometries.length = 0;
    materials.length = 0;
    textures.length = 0;
  };

  return { trackGeo, trackMat, trackTex, disposeAll };
}

function createTripodCamera(
  spec: PhotographerSpec,
  center: Vec2,
  flashTexture: THREE.Texture,
  tripodShadowGeo: THREE.BufferGeometry,
  tripodShadowMat: THREE.Material,
  tracker: ReturnType<typeof buildResourceTracker>,
): PhotographerInstance {
  const root = new THREE.Group();
  const x = center.x + spec.offsetX;
  const z = center.z + spec.offsetZ;
  root.position.set(x, 0, z);
  root.rotation.y = spec.baseYaw;

  const aluMat = tracker.trackMat(
    new THREE.MeshStandardMaterial({ color: 0xbac3cd, roughness: 0.34, metalness: 0.78 }),
  );
  const darkMetalMat = tracker.trackMat(
    new THREE.MeshStandardMaterial({ color: 0x1b2028, roughness: 0.42, metalness: 0.6 }),
  );
  const teleWhiteMat = tracker.trackMat(
    new THREE.MeshStandardMaterial({ color: 0xf1f4f8, roughness: 0.28, metalness: 0.22 }),
  );
  const redRingMat = tracker.trackMat(
    new THREE.MeshStandardMaterial({ color: 0xd92525, roughness: 0.35, metalness: 0.2 }),
  );

  // 3-legged aluminum tripod
  const tripodTopY = 1.44;

  // Soft contact shadow under the tripod
  const tripodShadow = new THREE.Mesh(tripodShadowGeo, tripodShadowMat);
  tripodShadow.name = 'Farol_TripodContactShadow';
  tripodShadow.position.y = 0.015;
  root.add(tripodShadow);
  const legTripodGeo = tracker.trackGeo(new THREE.CylinderGeometry(0.018, 0.014, 1.54, 6));
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2 + Math.PI * 0.15;
    const footX = Math.sin(a) * 0.48;
    const footZ = Math.cos(a) * 0.48;
    const leg = new THREE.Mesh(legTripodGeo, aluMat);
    leg.position.set(footX * 0.5, tripodTopY * 0.5, footZ * 0.5);
    const dir = new THREE.Vector3(footX, -tripodTopY, footZ).normalize();
    leg.quaternion.setFromUnitVectors(new THREE.Vector3(0, -1, 0), dir);
    leg.castShadow = true;
    root.add(leg);
  }

  // Central tripod column + panning camera head
  const colMesh = new THREE.Mesh(tracker.trackGeo(new THREE.CylinderGeometry(0.032, 0.038, 0.22, 8)), darkMetalMat);
  colMesh.position.set(0, tripodTopY, 0);
  root.add(colMesh);

  const headRig = new THREE.Group();
  headRig.position.set(0, TRIPOD_CAMERA_Y - 0.06, 0);
  root.add(headRig);

  // DSLR Body
  const bodyMesh = new THREE.Mesh(tracker.trackGeo(new THREE.BoxGeometry(0.18, 0.14, 0.14)), darkMetalMat);
  bodyMesh.position.set(0, 0.06, -0.04);
  bodyMesh.castShadow = true;
  headRig.add(bodyMesh);

  // Big white/black super-telephoto lens
  const lensGeo = tracker.trackGeo(new THREE.CylinderGeometry(0.088, 0.066, 0.52, 14));
  lensGeo.rotateX(Math.PI * 0.5);
  const lensBarrel = new THREE.Mesh(lensGeo, teleWhiteMat);
  lensBarrel.position.set(0, 0.06, 0.28);
  lensBarrel.castShadow = true;
  headRig.add(lensBarrel);

  // Classic red pro ring
  const ringGeo = tracker.trackGeo(new THREE.CylinderGeometry(0.091, 0.091, 0.025, 14));
  ringGeo.rotateX(Math.PI * 0.5);
  const redRing = new THREE.Mesh(ringGeo, redRingMat);
  redRing.position.set(0, 0.06, 0.45);
  headRig.add(redRing);

  // Black lens hood
  const hoodGeo = tracker.trackGeo(new THREE.CylinderGeometry(0.096, 0.09, 0.14, 14));
  hoodGeo.rotateX(Math.PI * 0.5);
  const hood = new THREE.Mesh(hoodGeo, darkMetalMat);
  hood.position.set(0, 0.06, 0.58);
  headRig.add(hood);

  // Crisp flash pulse sprite + faint local point light
  const flashMaterial = tracker.trackMat(
    new THREE.SpriteMaterial({
      map: flashTexture,
      color: 0xffffff,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    }),
  );
  const flashSprite = new THREE.Sprite(flashMaterial);
  flashSprite.position.set(0, 0.16, 0.48);
  flashSprite.scale.set(1.9, 1.9, 1.0);
  flashSprite.visible = false;
  headRig.add(flashSprite);

  const flashLight = new THREE.PointLight(0xeef6ff, 0, 12, 2);
  flashLight.position.set(0, 0.2, 0.62);
  headRig.add(flashLight);

  return {
    root,
    person: null,
    grip: { right: new THREE.Vector3(), left: new THREE.Vector3() },
    headRig,
    spec,
    x,
    z,
    flashSprite,
    flashMaterial,
    flashLight,
    flashTimer: spec.firstFlashDelay,
    flashLife: 0,
  };
}

function createSoftRadialContactShadowTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const half = size * 0.5;
  const grad = ctx.createRadialGradient(half, half, 0, half, half, half);
  grad.addColorStop(0.0, 'rgba(6, 10, 16, 0.56)');
  grad.addColorStop(0.36, 'rgba(6, 10, 16, 0.40)');
  grad.addColorStop(0.68, 'rgba(6, 10, 16, 0.15)');
  grad.addColorStop(1.0, 'rgba(6, 10, 16, 0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

function createContactShadowTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const half = size * 0.5;
  const grad = ctx.createRadialGradient(half, half, size * 0.08, half, half, half);
  grad.addColorStop(0.0, 'rgba(0, 0, 0, 0.58)');
  grad.addColorStop(0.55, 'rgba(0, 0, 0, 0.34)');
  grad.addColorStop(1.0, 'rgba(0, 0, 0, 0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

/** Periodic cubic spline through the knots (continuous curvature = no jumps in the steering), sampled by arc length. */
function buildCarRoute(center: Vec2): CarRoute {
  const n = CAR_ROUTE_KNOTS.length;
  const h: number[] = [];
  for (let i = 0; i < n; i++) {
    const p = CAR_ROUTE_KNOTS[i];
    const q = CAR_ROUTE_KNOTS[(i + 1) % n];
    h.push(Math.hypot(q[0] - p[0], q[1] - p[1]));
  }
  const second = [0, 1].map((c) => {
    const m = new Array<number>(n).fill(0);
    for (let it = 0; it < 60; it++) {
      for (let i = 0; i < n; i++) {
        const a = (i + n - 1) % n;
        const b = (i + 1) % n;
        const slopeB = (CAR_ROUTE_KNOTS[b][c] - CAR_ROUTE_KNOTS[i][c]) / h[i];
        const slopeA = (CAR_ROUTE_KNOTS[i][c] - CAR_ROUTE_KNOTS[a][c]) / h[a];
        m[i] = (6 * (slopeB - slopeA) - h[a] * m[a] - h[i] * m[b]) / (2 * (h[a] + h[i]));
      }
    }
    return m;
  });
  // value, first and second derivative of one coordinate on segment i
  const evalAxis = (c: number, i: number, u: number): [number, number, number] => {
    const b = (i + 1) % n;
    const H = h[i];
    const w = H - u;
    const m0 = second[c][i];
    const m1 = second[c][b];
    const p0 = CAR_ROUTE_KNOTS[i][c];
    const p1 = CAR_ROUTE_KNOTS[b][c];
    return [
      (m0 * w * w * w + m1 * u * u * u) / (6 * H) + (p0 / H - (m0 * H) / 6) * w + (p1 / H - (m1 * H) / 6) * u,
      (-m0 * w * w + m1 * u * u) / (2 * H) + (p1 - p0) / H - ((m1 - m0) * H) / 6,
      (m0 * w + m1 * u) / H,
    ];
  };

  // Arc length table
  const FINE = 200;
  const cum = new Float64Array(n * FINE + 1);
  for (let k = 0; k < n * FINE; k++) {
    const i = Math.floor(k / FINE);
    const u = ((k % FINE) + 0.5) * (h[i] / FINE);
    cum[k + 1] = cum[k] + (Math.hypot(evalAxis(0, i, u)[1], evalAxis(1, i, u)[1]) * h[i]) / FINE;
  }
  const length = cum[n * FINE];
  const count = Math.round(length / CAR_ROUTE_STEP);
  const step = length / count;
  const x = new Float32Array(count);
  const z = new Float32Array(count);
  const yaw = new Float32Array(count);
  const curvature = new Float32Array(count);
  const speed = new Float32Array(count);
  let k = 0;
  let prevYaw = 0;
  for (let j = 0; j < count; j++) {
    const target = j * step;
    while (cum[k + 1] < target) k++;
    const i = Math.floor(k / FINE);
    const u = ((k % FINE) + (target - cum[k]) / (cum[k + 1] - cum[k])) * (h[i] / FINE);
    const [px, dx, ddx] = evalAxis(0, i, u);
    const [pz, dz, ddz] = evalAxis(1, i, u);
    const v = Math.hypot(dx, dz);
    x[j] = center.x + px;
    z[j] = center.z + pz;
    const a = Math.atan2(dx, dz);
    prevYaw = j === 0 ? a : prevYaw + shortestAngleDelta(prevYaw, a);
    yaw[j] = prevYaw;
    curvature[j] = (dz * ddx - dx * ddz) / (v * v * v);
    speed[j] = Math.min(CAR_CRUISE_SPEED, Math.sqrt(CAR_COMFORT_LATERAL / Math.max(0.05, Math.abs(curvature[j]))));
  }
  const parkS = cum[CAR_PARK_KNOT * FINE];

  // Ease off early enough for every bend and for the parking spot
  for (let pass = 0; pass < 2; pass++) {
    for (let j = count - 1; j >= 0; j--) {
      const next = speed[(j + 1) % count];
      speed[j] = Math.min(speed[j], Math.sqrt(next * next + 2 * CAR_COMFORT_BRAKE * step));
    }
  }
  for (let j = 0; j < count; j++) {
    const toPark = parkS - j * step;
    if (toPark >= 0) speed[j] = Math.min(speed[j], Math.sqrt(2 * CAR_COMFORT_BRAKE * toPark));
  }
  return { count, step, length, parkS, x, z, yaw, curvature, speed };
}

function sampleCarRoute(route: CarRoute, table: Float32Array, s: number): number {
  const f = (((s % route.length) + route.length) % route.length) / route.step;
  const i = Math.floor(f) % route.count;
  const a = table[i];
  if (i + 1 < route.count) return a + (table[i + 1] - a) * (f - i);
  // Seam: the yaw table is unwrapped, so close it by the shortest way
  const b = table === route.yaw ? a + shortestAngleDelta(a, table[0]) : table[0];
  return a + (b - a) * (f - i);
}

function createVintageCar(
  route: CarRoute,
  tracker: ReturnType<typeof buildResourceTracker>,
  headlightGlowTex: THREE.Texture,
): CarInstance {
  const root = new THREE.Group();
  root.name = 'FarolVintageCar';
  const body = new THREE.Group();
  body.name = 'FarolVintageCarBody';
  body.position.y = CAR_BODY_PIVOT_Y;
  root.add(body);

  const steer = CAR_WHEEL_NAMES.map((name, i) => {
    const pivot = new THREE.Group();
    pivot.name = `Steer_${name}`;
    pivot.position.set(CAR_WHEEL_X[i], CAR_WHEEL_RADIUS, CAR_WHEEL_Z[i]);
    root.add(pivot);
    return pivot;
  });

  // Soft contact shadow under the floor pan
  const shadowTex = tracker.trackTex(createContactShadowTexture());
  const shadowMat = tracker.trackMat(
    new THREE.MeshBasicMaterial({
      map: shadowTex,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    }),
  );
  const shadowPlane = new THREE.Mesh(tracker.trackGeo(new THREE.PlaneGeometry(2.05, 4.5)), shadowMat);
  shadowPlane.rotation.x = -Math.PI * 0.5;
  shadowPlane.position.y = 0.02;
  root.add(shadowPlane);

  // Dipped headlights: small glow on each lamp and a faint pool of light on the ground ahead
  const glowMat = tracker.trackMat(
    new THREE.SpriteMaterial({
      map: headlightGlowTex,
      color: 0xffe6a8,
      transparent: true,
      opacity: 0.34,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    }),
  );
  for (const sx of [-0.525, 0.525]) {
    const glow = new THREE.Sprite(glowMat);
    glow.position.set(sx, 0.645 - CAR_BODY_PIVOT_Y, 2.05);
    glow.scale.set(0.62, 0.62, 1.0);
    body.add(glow);
  }
  const poolMat = tracker.trackMat(
    new THREE.MeshBasicMaterial({
      map: headlightGlowTex,
      color: 0xffe2a6,
      transparent: true,
      opacity: 0.1,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
    }),
  );
  const pool = new THREE.Mesh(tracker.trackGeo(new THREE.PlaneGeometry(2.9, 4.6)), poolMat);
  pool.rotation.x = -Math.PI * 0.5;
  pool.position.set(0, 0.03, 4.5);
  root.add(pool);

  return {
    root,
    body,
    steer,
    wheels: [null, null, null, null],
    steeringWheel: null,
    driverHead: null,
    brakeMat: null,
    indicatorLeftMat: null,
    indicatorRightMat: null,
    s: 0,
    speed: route.speed[0],
    parkTimer: 0,
    waitTimer: 0,
    brakeHold: 0,
    roll: 0,
    rollVel: 0,
    pitch: 0,
    pitchVel: 0,
    headYaw: 0,
    worldX: route.x[0],
    worldY: 0,
    worldZ: route.z[0],
    yaw: route.yaw[0],
  };
}

export function createFarolPlazaLife(options: FarolPlazaLifeOptions): FarolPlazaLifeHandle {
  const {
    scene,
    camera,
    sampleGroundY,
    plazaCenter = DEFAULT_PLAZA_CENTER,
  } = options;

  const group = new THREE.Group();
  group.name = 'FarolPlazaLife';
  scene.add(group);

  const tracker = buildResourceTracker();
  const flashTexture = tracker.trackTex(createFlashTexture());
  const headlightGlowTex = tracker.trackTex(
    createGlowTexture('rgba(255, 245, 200, 0.95)', 'rgba(255, 220, 140, 0.35)'),
  );

  const softShadowTex = tracker.trackTex(createSoftRadialContactShadowTexture());
  const tripodShadowGeo = tracker.trackGeo(new THREE.CircleGeometry(0.62, 24));
  tripodShadowGeo.rotateX(-Math.PI * 0.5);
  const tripodShadowMat = tracker.trackMat(
    new THREE.MeshBasicMaterial({
      map: softShadowTex,
      transparent: true,
      opacity: 0.68,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    }),
  );

  let disposed = false;

  // --- 1. Three big-wave photographers with tripods and telephoto lenses ---
  // Two at the seaward rim of the plaza shoot the breakers, one in the fort courtyard shoots the skate pool
  const photographerSpecs: PhotographerSpec[] = [
    {
      look: {
        sex: 'male', height: 1.77, top: 0xb98f1f, topAccent: 0x2b3138, pants: 0x242830, shoes: 0x1b1e23,
        skin: 0xf6d9c4, hair: 0x3a2a1c, padding: 1, hat: 'cap', hatColor: 0x1c242d, hood: true,
        backpack: 0x343d46, prop: 'none',
      },
      offsetX: -15.6,
      offsetZ: -2.2, // aims straight out to sea
      baseYaw: -1.21,
      panAmp: 0.13,
      panSpeed: 0.42,
      panPhase: 0.0,
      flashIntervalBase: 5.2,
      firstFlashDelay: 1.8,
    },
    {
      look: {
        sex: 'female', height: 1.71, top: 0x8f2f2a, topAccent: 0x8f2f2a, pants: 0x1f2228, shoes: 0x1f2226,
        skin: 0xdcb394, hair: 0x241a14, padding: 1, hat: 'beanie', hatColor: 0x2b3036, prop: 'none',
      },
      offsetX: -14.9,
      offsetZ: 4.6, // aims past the lighthouse
      baseYaw: -0.16,
      panAmp: 0.12,
      panSpeed: 0.36,
      panPhase: 2.1,
      flashIntervalBase: 6.4,
      firstFlashDelay: 3.4,
    },
    {
      look: {
        sex: 'male', height: 1.79, top: 0x455a4e, topAccent: 0x33443a, pants: 0x22262c, shoes: 0x222529,
        skin: 0xffeadc, hair: 0x6b4a2a, padding: 0.8, hat: 'beanie', hatColor: 0x8f2d28,
        backpack: 0x2c3034, prop: 'none',
      },
      offsetX: 7.35,
      offsetZ: 36.88, // world (7.35, 72.4), on the south deck of the courtyard aiming NW across the pool
      baseYaw: -2.31,
      panAmp: 0.2,
      panSpeed: 0.31,
      panPhase: 4.3,
      flashIntervalBase: 7.2,
      firstFlashDelay: 5.0,
    },
  ];

  const photographers: PhotographerInstance[] = photographerSpecs.map((spec) => {
    const inst = createTripodCamera(spec, plazaCenter, flashTexture, tripodShadowGeo, tripodShadowMat, tracker);
    mergeRigid(inst.root, [inst.headRig]);
    group.add(inst.root);
    return inst;
  });
  const shadows = new FarolContactShadows(photographers.length);
  group.add(shadows.mesh);

  // --- 2. One Vintage Coastal Wagon: laps the roundabout, pulls over, parks for a while, drives on ---
  const carRoute = buildCarRoute(plazaCenter);
  const car = createVintageCar(carRoute, tracker, headlightGlowTex);
  group.add(car.root);

  // --- 3. Load the car and the people asynchronously ---
  const loader = new GLTFLoader();
  const loadGlb = (url: string): Promise<THREE.Object3D | null> =>
    loader
      .loadAsync(resolveAssetUrl(url))
      .then((gltf) => gltf.scene)
      .catch((err) => {
        console.warn(`[FarolPlazaLife] Could not load GLB ${url}:`, err);
        return null;
      });

  void loadGlb('models/farol_vintage_car.glb?v=2').then((carScene) => {
    if (disposed || !carScene) return;
    carScene.traverse((child) => {
      const mesh = child as THREE.Mesh;
      if (!mesh.isMesh) return;
      const mat = mesh.material as THREE.MeshStandardMaterial;
      tracker.trackGeo(mesh.geometry);
      tracker.trackMat(mat);
      const isGlass = mat.name === 'Car_Glass_Mat';
      mesh.castShadow = !isGlass;
      mesh.receiveShadow = !isGlass;
      if (isGlass) mat.depthWrite = false;
      else if (mat.name === 'Car_BrakeLens_Mat') car.brakeMat = mat;
      else if (mat.name === 'Car_IndicatorL_Mat') car.indicatorLeftMat = mat;
      else if (mat.name === 'Car_IndicatorR_Mat') car.indicatorRightMat = mat;
    });
    CAR_WHEEL_NAMES.forEach((name, i) => {
      const wheel = carScene.getObjectByName(name);
      if (!wheel) return;
      wheel.position.set(0, 0, 0);
      wheel.removeFromParent();
      mergeRigid(wheel);
      car.steer[i].add(wheel);
      car.wheels[i] = wheel;
    });
    car.steeringWheel = carScene.getObjectByName('Steering_Wheel') ?? null;
    car.driverHead = carScene.getObjectByName('Driver_Head') ?? null;
    const moving = [car.steeringWheel, car.driverHead].filter((o): o is THREE.Object3D => o !== null);
    const blinking = [car.brakeMat, car.indicatorLeftMat, car.indicatorRightMat] as unknown[];
    mergeRigid(carScene, moving, (mesh) => blinking.includes(mesh.material));
    carScene.position.y = -CAR_BODY_PIVOT_Y;
    car.body.add(carScene);
    if (IS_PHONE) prepareFarCar();
  });

  const people = acquireFarolPeopleModels();
  void people.ready.then((models) => {
    if (disposed || !models) return;
    photographers.forEach((p, idx) => {
      const person = new FarolPerson(models, p.spec.look, `Farol_Photographer_${idx}`);
      person.tripod = p.grip;
      person.place(
        p.x - Math.sin(p.spec.baseYaw) * TRIPOD_STAND_OFF,
        p.z - Math.cos(p.spec.baseYaw) * TRIPOD_STAND_OFF,
        p.spec.baseYaw,
        sampleGroundY,
      );
      p.person = person;
      updatePhotographer(p, 0, 0);
      group.add(person.root);
    });
  });

  /** The camera pans on its tripod; the photographer steps around it, hands on camera and lens. */
  const updatePhotographer = (p: PhotographerInstance, elapsed: number, dt: number): void => {
    const { spec, person } = p;
    const pan =
      Math.sin(elapsed * spec.panSpeed + spec.panPhase) * spec.panAmp +
      Math.sin(elapsed * spec.panSpeed * 0.43 + spec.panPhase * 1.7) * (spec.panAmp * 0.35);
    p.root.position.y = sampleGroundY(p.x, p.z);
    p.headRig.rotation.y = pan;
    if (!person) return;
    person.yaw = spec.baseYaw + pan;
    person.x = p.x - Math.sin(person.yaw) * TRIPOD_STAND_OFF;
    person.z = p.z - Math.cos(person.yaw) * TRIPOD_STAND_OFF;
    person.lookYaw = person.yaw;
    person.lookPitch = 0.05;
    const y = p.root.position.y + TRIPOD_CAMERA_Y - sampleGroundY(person.x, person.z);
    p.grip.right.set(-0.125, y - 0.05, TRIPOD_STAND_OFF - 0.075);
    p.grip.left.set(0.05, y - 0.125, TRIPOD_STAND_OFF + 0.12);
    person.update(dt, sampleGroundY);
    person.setDistance(camera.position.distanceTo(person.root.position), true);
  };

  // Reusable scratch helper for deterministic pseudo-jitter on flash intervals
  let flashSeed = 17.3;
  const nextFlashInterval = (base: number): number => {
    flashSeed = (flashSeed * 1.6180339 + 3.17) % 100.0;
    const jitter = ((Math.sin(flashSeed * 12.9898) * 43758.5453) % 1 + 1) % 1;
    return base * (0.72 + jitter * 0.68);
  };

  // Skater motion as the driver sees it (for looking half a second ahead)
  let skaterSeen = false;
  let skaterLastX = 0;
  let skaterLastZ = 0;
  let skaterVelX = 0;
  let skaterVelZ = 0;

  /** Highest speed that still lets the car stop short of the skater on its own route. */
  const speedLimitForSkater = (dt: number, skaterPos?: THREE.Vector3): number => {
    if (!skaterPos || Math.abs(skaterPos.y - car.worldY) > 3.0) {
      skaterSeen = false;
      return Infinity;
    }
    if (dt > 0) {
      const vx = skaterSeen ? (skaterPos.x - skaterLastX) / dt : 0;
      const vz = skaterSeen ? (skaterPos.z - skaterLastZ) / dt : 0;
      const jumped = vx * vx + vz * vz > 400; // respawn or shuttle
      skaterVelX = jumped ? 0 : vx;
      skaterVelZ = jumped ? 0 : vz;
      skaterLastX = skaterPos.x;
      skaterLastZ = skaterPos.z;
      skaterSeen = true;
    }
    const ddx = skaterPos.x - car.worldX;
    const ddz = skaterPos.z - car.worldZ;
    if (ddx * ddx + ddz * ddz > 196) return Infinity;

    // Held up for a while: accept a tighter gap, as long as the body clears the skater
    const margin = car.waitTimer > 4 ? SKATER_COLLISION_MARGIN - 0.01 : 0.8;
    const limX = CAR_HALF_WIDTH + margin;
    const limZ = CAR_HALF_LENGTH + margin;
    for (let j = 0; j <= 10; j++) {
      const ahead = j * 0.5;
      const yaw = sampleCarRoute(carRoute, carRoute.yaw, car.s + ahead);
      const fx = Math.sin(yaw);
      const fz = Math.cos(yaw);
      const cx = sampleCarRoute(carRoute, carRoute.x, car.s + ahead) + fx * CAR_WHEELBASE_HALF;
      const cz = sampleCarRoute(carRoute, carRoute.z, car.s + ahead) + fz * CAR_WHEELBASE_HALF;
      for (let t = 0; t < 2; t++) {
        const dx = skaterPos.x + skaterVelX * t * 0.5 - cx;
        const dz = skaterPos.z + skaterVelZ * t * 0.5 - cz;
        const side = dx * fz - dz * fx;
        const along = dx * fx + dz * fz;
        if (Math.abs(side) < limX && along < limZ && along > -CAR_WHEELBASE_HALF) {
          return Math.sqrt(2 * 2.0 * Math.max(0, ahead - 0.4));
        }
      }
    }
    return Infinity;
  };

  // Phones: beyond 70 m the wagon is some 40 pixels long, a tenth of its triangles gives the same picture
  const farParts: { mesh: THREE.Mesh; near: THREE.BufferGeometry; far: THREE.BufferGeometry }[] = [];
  const farHidden: THREE.Object3D[] = [];
  let carIsFar = false;
  const prepareFarCar = (): void => {
    car.root.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh || !mesh.geometry.index || mesh.geometry.index.count < 1500) return;
      const far = tracker.trackGeo(clusterVertices(mesh.geometry, 0.09));
      farParts.push({ mesh, near: mesh.geometry, far });
      registerDetailLevels(mesh, [mesh.geometry, far]);
    });
    if (car.steeringWheel) farHidden.push(car.steeringWheel);
    if (car.driverHead) farHidden.push(car.driverHead);
  };
  const updateFarCar = (eye: THREE.Vector3): void => {
    const metres = Math.hypot(eye.x - car.worldX, eye.z - car.worldZ);
    const far = metres > (carIsFar ? 66 : 70);
    if (far === carIsFar || farParts.length === 0) return;
    carIsFar = far;
    for (const p of farParts) p.mesh.geometry = far ? p.far : p.near;
    for (const o of farHidden) o.visible = !far;
  };

  const updateCar = (elapsed: number, dt: number, skaterPos?: THREE.Vector3): void => {
    // --- Driver: pick a speed
    const limit = speedLimitForSkater(dt, skaterPos);
    const heldUp = limit < 0.2;
    let accel = 0;
    let parked = car.parkTimer > 0;
    const prevS = car.s;
    if (parked) {
      car.speed = 0;
      if (car.parkTimer > dt || !heldUp) car.parkTimer = Math.max(0, car.parkTimer - dt);
      if (car.parkTimer === 0) {
        parked = false;
        car.s = carRoute.parkS + 0.001; // past the stop line of the speed table
      }
    } else if (dt > 0) {
      const beforePark = carRoute.parkS - car.s;
      const pastStop = beforePark < 0 && beforePark > -carRoute.step * 1.5;
      let wanted = pastStop
        ? CAR_CRUISE_SPEED // moving off again
        : sampleCarRoute(carRoute, carRoute.speed, car.s);
      if (beforePark > 0) {
        // exact near the stop line, where the sampled table is too coarse; never quite zero so it gets there
        wanted = Math.max(0.1, Math.min(wanted, Math.sqrt(2 * CAR_COMFORT_BRAKE * beforePark)));
      }
      wanted = Math.min(wanted, limit);
      const before = car.speed;
      if (wanted < before) {
        const brake = limit < before ? CAR_HARD_BRAKE : CAR_COMFORT_BRAKE * 2;
        car.speed = Math.max(wanted, before - brake * dt);
      } else {
        car.speed = Math.min(wanted, before + CAR_ACCEL * dt);
      }
      accel = (car.speed - before) / dt;
      car.s += car.speed * dt;
      if (beforePark > 0 && car.s >= carRoute.parkS) {
        car.s = carRoute.parkS;
        car.speed = 0;
        car.parkTimer = CAR_PARK_SECONDS;
        parked = true;
      }
    }
    const ds = car.s - prevS;
    if (car.s >= carRoute.length) car.s -= carRoute.length;
    // After 4 s of waiting the tighter gap stays accepted for a few seconds, so the car does not stutter
    if (heldUp && !parked) car.waitTimer = car.waitTimer > 4 ? 10 : car.waitTimer + dt;
    else car.waitTimer = Math.max(0, car.waitTimer - dt);

    // --- Chassis: rear axle on the route, body along its tangent
    const yaw = sampleCarRoute(carRoute, carRoute.yaw, car.s);
    const curvature = sampleCarRoute(carRoute, carRoute.curvature, car.s);
    const fwdX = Math.sin(yaw);
    const fwdZ = Math.cos(yaw);
    car.yaw = yaw;
    car.worldX = sampleCarRoute(carRoute, carRoute.x, car.s) + fwdX * CAR_WHEELBASE_HALF;
    car.worldZ = sampleCarRoute(carRoute, carRoute.z, car.s) + fwdZ * CAR_WHEELBASE_HALF;

    // --- Wheels: each one stands on its own patch of ground, steers around the common
    //     turning centre and rolls exactly its own distance
    const wheelbase = CAR_WHEELBASE_HALF * 2;
    let hFront = 0;
    let hRear = 0;
    let hLeft = 0;
    let hRight = 0;
    for (let i = 0; i < 4; i++) {
      const lx = CAR_WHEEL_X[i];
      const lz = CAR_WHEEL_Z[i];
      const front = i < 2;
      const g = sampleGroundY(car.worldX + lx * fwdZ + lz * fwdX, car.worldZ - lx * fwdX + lz * fwdZ);
      const y = Number.isFinite(g) ? g : car.worldY;
      if (front) hFront += y * 0.5;
      else hRear += y * 0.5;
      if (lx > 0) hLeft += y * 0.5;
      else hRight += y * 0.5;
      car.steer[i].position.y = y + CAR_WHEEL_RADIUS; // made relative to the root below
      const inner = 1 - curvature * lx;
      const lead = front ? curvature * wheelbase : 0;
      if (front) car.steer[i].rotation.y = Math.atan2(lead, inner);
      const wheel = car.wheels[i];
      if (wheel) wheel.rotation.x = (wheel.rotation.x + (ds * Math.hypot(inner, lead)) / CAR_WHEEL_RADIUS) % (Math.PI * 2);
    }
    car.worldY = (hFront + hRear) * 0.5;
    for (let i = 0; i < 4; i++) car.steer[i].position.y -= car.worldY;
    car.root.position.set(car.worldX, car.worldY, car.worldZ);
    car.root.rotation.y = yaw;

    // --- Sprung body: leans out of the bend, dives under braking, rocks back when it stops
    const rollTarget = car.speed * car.speed * curvature * 0.017;
    const pitchTarget = THREE.MathUtils.clamp(-accel * 0.011, -0.03, 0.035);
    const sub = dt * 0.25;
    for (let i = 0; i < 4; i++) {
      car.rollVel += ((rollTarget - car.roll) * 70 - car.rollVel * 7) * sub;
      car.roll += car.rollVel * sub;
      car.pitchVel += ((pitchTarget - car.pitch) * 80 - car.pitchVel * 6.5) * sub;
      car.pitch += car.pitchVel * sub;
    }
    const idle = car.speed < 0.05 ? Math.sin(elapsed * 41) * 0.0007 : 0; // engine ticking over
    car.body.rotation.set(
      car.pitch - Math.atan2(hFront - hRear, wheelbase),
      0,
      car.roll + idle + Math.atan2(hLeft - hRight, CAR_TRACK_HALF * 2),
    );

    // --- Driver, lamps
    if (car.steeringWheel) car.steeringWheel.rotation.z = -Math.atan(curvature * wheelbase) * 2.6;
    let look = curvature * 2.4; // into the bend
    if (parked) look = -0.75 + Math.sin(elapsed * 0.45) * 0.4; // watching the waves on his right
    else if (heldUp && skaterPos) {
      look = shortestAngleDelta(yaw, Math.atan2(skaterPos.x - car.worldX, skaterPos.z - car.worldZ));
    }
    look = THREE.MathUtils.clamp(look, -1.15, 1.15);
    car.headYaw += (look - car.headYaw) * Math.min(1, dt * 4);
    if (car.driverHead) car.driverHead.rotation.y = car.headYaw;

    const braking = accel < -0.3 || (!parked && car.speed < 0.05 && dt > 0);
    car.brakeHold = braking ? 0.2 : Math.max(0, car.brakeHold - dt);
    if (car.brakeMat) car.brakeMat.emissiveIntensity = car.brakeHold > 0 ? 2.4 : 0.35;
    const toPark = carRoute.parkS - car.s;
    const blinkOn = (elapsed * 1.4) % 1 < 0.5;
    const pullingOver = !parked && toPark > 0 && toPark < 8;
    const movingOff = parked ? car.parkTimer < 3 : toPark <= 0 && toPark > -3.5;
    if (car.indicatorRightMat) car.indicatorRightMat.emissiveIntensity = pullingOver && blinkOn ? 2.2 : 0.02;
    if (car.indicatorLeftMat) car.indicatorLeftMat.emissiveIntensity = movingOff && blinkOn ? 2.2 : 0.02;
  };

  const update = (elapsed: number, rawDt: number, skaterPos?: THREE.Vector3): void => {
    const dt = Math.min(Math.max(rawDt, 0), 0.1);

    // 1. Photographers: panning cameras and crisp flash pulses
    shadows.begin();
    for (let i = 0; i < photographers.length; i++) {
      const p = photographers[i];
      updatePhotographer(p, elapsed, dt);
      if (p.person) shadows.add(p.person);

      if (p.flashLife > 0) {
        p.flashLife -= dt;
        const norm = Math.max(0, p.flashLife / FLASH_SECONDS);
        const intensity = norm * norm;
        p.flashSprite.visible = intensity > 0.01;
        p.flashMaterial.opacity = intensity * 0.95;
        const s = 1.2 + (1 - norm) * 1.35;
        p.flashSprite.scale.set(s, s, 1);
        p.flashLight.intensity = intensity * 3.8;
      } else {
        p.flashSprite.visible = false;
        p.flashLight.intensity = 0;
        p.flashTimer -= dt;
        if (p.flashTimer <= 0) {
          p.flashLife = FLASH_SECONDS;
          p.flashTimer = nextFlashInterval(p.spec.flashIntervalBase);
        }
      }
    }

    // 2. Drive the vintage wagon
    updateCar(elapsed, Math.min(dt, 0.1), skaterPos);
    if (IS_PHONE) updateFarCar(camera.position);
  };

  const resolveCarCollision = (pos: THREE.Vector3): void => {
    if (pos.y > car.worldY + 2.3 || pos.y + 1.8 < car.worldY) return;

    const dx = pos.x - car.worldX;
    const dz = pos.z - car.worldZ;
    const cosY = Math.cos(car.yaw);
    const sinY = Math.sin(car.yaw);

    const localX = dx * cosY - dz * sinY;
    const localZ = dx * sinY + dz * cosY;

    const limitX = CAR_HALF_WIDTH + SKATER_COLLISION_MARGIN;
    const limitZ = CAR_HALF_LENGTH + SKATER_COLLISION_MARGIN;

    if (Math.abs(localX) >= limitX || Math.abs(localZ) >= limitZ) return;

    const penX = limitX - Math.abs(localX);
    const penZ = limitZ - Math.abs(localZ);

    let pushLocalX = localX;
    let pushLocalZ = localZ;
    if (penX < penZ) {
      pushLocalX = localX >= 0 ? limitX : -limitX;
    } else {
      pushLocalZ = localZ >= 0 ? limitZ : -limitZ;
    }

    pos.x = car.worldX + pushLocalX * cosY + pushLocalZ * sinY;
    pos.z = car.worldZ - pushLocalX * sinY + pushLocalZ * cosY;
  };

  // Seed initial positions cleanly
  update(0, 0);

  const dispose = (): void => {
    disposed = true;
    scene.remove(group);
    for (const p of photographers) p.person?.dispose();
    shadows.dispose();
    people.release();
    for (const p of farParts) p.mesh.geometry = p.near;
    disposeMerged(group);
    tracker.disposeAll();
  };

  return {
    group,
    update,
    resolveCarCollision,
    dispose,
  };
}
